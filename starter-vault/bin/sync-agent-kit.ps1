# sync-agent-kit.ps1
# Portable Vault-first, two-way safe agent kit sync & new-PC bootstrapper (pure ASCII, PowerShell 5.1).
#
# Master Source of Truth: the Obsidian Vault (auto-detected across PCs & drives)
#   01-Global-Rules\GLOBAL-RULES.md        -> .gemini\config\GEMINI.md        (verbatim UTF-8 no BOM)
#                                          -> .claude\CLAUDE.md              (verbatim UTF-8 no BOM)
#                                          -> .config\opencode\AGENTS.md     (verbatim UTF-8 no BOM)
#                                          -> .codex\AGENTS.md               (keeps codebase-memory-mcp header)
#   02-Custom-Skills\<category>\<skill>\   -> .gemini\config\skills\<skill> + 3 client skill roots
#   03-Shared-Skills\<skill>\              -> .agents\skills\<skill>        + 3 client skill roots
#   06-Bots-Roster\<slug>\bot.md           -> NOT synced (validated only; bots load on-demand via invoke-aiva.ps1 -Bot)
#   bin\sync-agent-kit.ps1 + invoke-aiva.ps1 -> $HOME\.gemini\bin\ (+ saves .vault-path & git hooksPath)
#
# New PC 2-line bootstrap (works on any drive or Windows username):
#   git clone https://github.com/Gnot44/ai-knowledge-vault.git
#   .\ai-knowledge-vault\bin\sync-agent-kit.ps1 -ForceVault
param(
    [string]$VaultPath = '',
    [switch]$Pull,
    [switch]$ImportDrift,
    [switch]$ForceVault,
    [switch]$VerifyOnly,
    [string]$Push = ''
)
$ErrorActionPreference = 'Stop'
if ($VerifyOnly -and (-not [string]::IsNullOrWhiteSpace($Push))) {
    throw '-VerifyOnly cannot be combined with -Push.'
}
if (-not [string]::IsNullOrWhiteSpace($Push)) {
    $Pull = $true
}

$root = $HOME
$binTargetDir = Join-Path $root '.gemini\bin'
$vaultPtrFile = Join-Path $binTargetDir '.vault-path'

# ---- Auto-resolve VaultPath across any PC / drive --------------------------
if ([string]::IsNullOrWhiteSpace($VaultPath)) {
    if (-not [string]::IsNullOrWhiteSpace($env:AI_KNOWLEDGE_VAULT)) {
        $VaultPath = $env:AI_KNOWLEDGE_VAULT
    } elseif ($PSScriptRoot -and (Test-Path -LiteralPath (Join-Path (Split-Path $PSScriptRoot -Parent) '01-Global-Rules\GLOBAL-RULES.md'))) {
        $VaultPath = Split-Path $PSScriptRoot -Parent
    } elseif (Test-Path -LiteralPath $vaultPtrFile) {
        $savedPtr = (Get-Content -LiteralPath $vaultPtrFile -Raw -Encoding UTF8).Trim()
        if ($savedPtr -and (Test-Path -LiteralPath (Join-Path $savedPtr '01-Global-Rules\GLOBAL-RULES.md'))) {
            $VaultPath = $savedPtr
        }
    }
    if ([string]::IsNullOrWhiteSpace($VaultPath)) {
        $VaultPath = Join-Path $HOME '.gemini\ai-knowledge-vault'
    }
}
if (Test-Path -LiteralPath $VaultPath) {
    $VaultPath = (Resolve-Path -LiteralPath $VaultPath).Path
}

$budget = 24 * 1024
# Construct banned secret prefixes dynamically so this script file never triggers self-scan
# Optional organization-specific prefixes live outside Git in ~/.gemini/vault-banned-patterns.json
$banned = @(
    ('BEGIN ' + 'PRIVATE KEY'),
    ('BEGIN RSA ' + 'PRIVATE KEY'),
    ('gh' + 'p_'),
    ('github_' + 'pat_')
)
$localBannedFile = Join-Path $root '.gemini\vault-banned-patterns.json'
if (Test-Path -LiteralPath $localBannedFile) {
    try {
        $localBannedJson = Get-Content -LiteralPath $localBannedFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($localBannedJson -and $localBannedJson.banned_prefixes) {
            foreach ($bpItem in @($localBannedJson.banned_prefixes)) {
                $bpStr = ([string]$bpItem).Trim()
                if ($bpStr.Length -ge 4 -and ($banned -notcontains $bpStr)) {
                    $banned += $bpStr
                }
            }
        }
    } catch { }
}

$vaultRules   = Join-Path $VaultPath '01-Global-Rules\GLOBAL-RULES.md'
$customRoot   = Join-Path $VaultPath '02-Custom-Skills'
$sharedRoot   = Join-Path $VaultPath '03-Shared-Skills'
$vaultBinRoot = Join-Path $VaultPath 'bin'
$manifestPath = Join-Path $VaultPath '.sync-manifest.json'

$geminiRules     = Join-Path $root '.gemini\config\GEMINI.md'
$geminiSkillRoot = Join-Path $root '.gemini\config\skills'
$agentsSkillRoot = Join-Path $root '.agents\skills'
$ruleTargets = @(
    $geminiRules,
    (Join-Path $root '.claude\CLAUDE.md'),
    (Join-Path $root '.config\opencode\AGENTS.md'),
    (Join-Path $root '.codex\AGENTS.md')
)
$clientSkillRoots = @(
    (Join-Path $root '.config\opencode\skills'),
    (Join-Path $root '.claude\skills'),
    (Join-Path $root '.codex\skills')
)
$customTargets = @($geminiSkillRoot) + $clientSkillRoots
$sharedTargets = @($agentsSkillRoot) + $clientSkillRoots
$binNames      = @('sync-agent-kit.ps1', 'invoke-aiva.ps1')

function Get-FileSha256([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
}

function Test-Frontmatter([string]$Text) {
    if ($Text -match '(?s)^---\r?\n(.+?)\r?\n---') {
        $fm = $Matches[1]
        return (($fm -match '(?m)^name:\s*\S') -and ($fm -match '(?m)^description:\s*\S'))
    }
    return $false
}

function Get-RelKey([string]$Path) {
    return (($Path.Substring($root.Length + 1)) -replace '\\', '/')
}

# ---- 0) Optional pull from GitHub ------------------------------------------
if ($Pull) {
    Write-Host '== PULL =='
    $gitDir = Join-Path $VaultPath '.git'
    if (Test-Path -LiteralPath $gitDir) {
        $prevEAP = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        $remoteList = @(& git -C $VaultPath remote 2>$null)
        $ErrorActionPreference = $prevEAP
        if ($remoteList -contains 'origin') {
            $prevEAP = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            & git -C $VaultPath pull --rebase --autostash
            $pullCode = $LASTEXITCODE
            $ErrorActionPreference = $prevEAP
            if ($pullCode -ne 0) { Write-Host "GIT PULL FAILED (exit $pullCode)"; exit 1 }
            Write-Host 'PULL: OK'
        } else {
            Write-Host "PULL: skipped (no remote 'origin')"
        }
    } else {
        Write-Host 'PULL: skipped (no .git in Vault)'
    }
}

# ---- 1) Pre-Sync Validation Gate (read-only, aborts before any write) ------
Write-Host "=== VAULT: $VaultPath ==="
Write-Host '== PRE-SYNC VALIDATION GATE =='
$fail = New-Object System.Collections.Generic.List[string]

if (-not (Test-Path -LiteralPath $vaultRules)) {
    $fail.Add("MISSING VAULT RULES: $vaultRules")
} else {
    $ruleLen = (Get-Item -LiteralPath $vaultRules).Length
    if ($ruleLen -ge $budget) { $fail.Add("VAULT RULES OVER BUDGET: $ruleLen bytes (max 24576)") }
    Write-Host "Vault rules: $ruleLen bytes (< 24576 OK)"
}

foreach ($bn in $binNames) {
    $bp = Join-Path $vaultBinRoot $bn
    if (Test-Path -LiteralPath $bp) {
        $astErrs = $null
        $astToks = $null
        $null = [System.Management.Automation.Language.Parser]::ParseFile($bp, [ref]$astToks, [ref]$astErrs)
        if ($astErrs -and $astErrs.Count -gt 0) {
            $fail.Add("POWERSHELL AST ERROR IN VAULT BIN: $bp ($($astErrs.Count) errors)")
        }
    }
}

$customSkills = @()
if (Test-Path -LiteralPath $customRoot) {
    $customSkills = @(Get-ChildItem -LiteralPath $customRoot -Recurse -Filter 'SKILL.md' -File | ForEach-Object {
        [pscustomobject]@{ Name = $_.Directory.Name; VaultDir = $_.Directory.FullName; Src = $_.FullName; Kind = 'custom' }
    })
}
$sharedSkills = @()
if (Test-Path -LiteralPath $sharedRoot) {
    $sharedSkills = @(Get-ChildItem -LiteralPath $sharedRoot -Directory | ForEach-Object {
        [pscustomobject]@{ Name = $_.Name; VaultDir = $_.FullName; Src = (Join-Path $_.FullName 'SKILL.md'); Kind = 'shared' }
    })
}
$allSkills = @($customSkills) + @($sharedSkills)
Write-Host ("Discovered skills: custom=" + $customSkills.Count + " shared=" + $sharedSkills.Count)

$dupWithin = @($customSkills | Group-Object Name | Where-Object { $_.Count -gt 1 })
if ($dupWithin.Count -gt 0) { $fail.Add('DUPLICATE CUSTOM SKILL NAMES: ' + (($dupWithin | ForEach-Object { $_.Name }) -join ', ')) }
$dupes = @($customSkills | Where-Object { $sharedSkills.Name -contains $_.Name })
if ($dupes.Count -gt 0) { $fail.Add('DUPLICATE SKILL NAMES (custom vs shared): ' + (($dupes | ForEach-Object { $_.Name }) -join ', ')) }

foreach ($s in $allSkills) {
    if (-not (Test-Path -LiteralPath $s.Src)) { $fail.Add("MISSING SKILL.md: $($s.Src)"); continue }
    $txt = Get-Content -LiteralPath $s.Src -Raw -Encoding UTF8
    if (-not (Test-Frontmatter $txt)) { $fail.Add("BAD FRONTMATTER: $($s.Src)") }
}

# Mobile Dashboard completeness & broken WikiLink gate (00-Home\00-*.md)
$homeDir = Join-Path $VaultPath '00-Home'
$dashFile = $null
if (Test-Path -LiteralPath $homeDir) {
    $dashFile = Get-ChildItem -LiteralPath $homeDir -Filter '00-*.md' -File | Select-Object -First 1
}
if (-not $dashFile) {
    $fail.Add("MISSING MOBILE DASHBOARD: expected 00-Home\00-*.md in $VaultPath")
} else {
    $dashText = Get-Content -LiteralPath $dashFile.FullName -Raw -Encoding UTF8
    foreach ($s in $allSkills) {
        if (-not $dashText.Contains('/' + $s.Name + '/SKILL')) {
            $fail.Add("SKILL MISSING FROM MOBILE DASHBOARD ($($dashFile.Name)): $($s.Name)")
        }
    }
    $wikiMatches = [regex]::Matches($dashText, '\[\[([^\]|\\]+)(?:\\?\|[^\]]+)?\]\]')
    foreach ($wm in $wikiMatches) {
        $relTarget = ($wm.Groups[1].Value.Trim().TrimEnd('\') -replace '/', '\') + '.md'
        $absTarget = Join-Path $VaultPath $relTarget
        if (-not (Test-Path -LiteralPath $absTarget)) {
            $fail.Add("BROKEN WIKILINK IN MOBILE DASHBOARD: [[$($wm.Groups[1].Value)]]")
        }
    }
    Write-Host ("Mobile dashboard: " + $allSkills.Count + "/" + $allSkills.Count + " skills listed, " + $wikiMatches.Count + " WikiLinks verified")
}

# Bots Roster gate (06-Bots-Roster\<slug>\bot.md; _-prefixed entries are templates, skipped)
$botsRoot = Join-Path $VaultPath '06-Bots-Roster'
$botCount = 0
if (Test-Path -LiteralPath $botsRoot) {
    foreach ($botDir in @(Get-ChildItem -LiteralPath $botsRoot -Directory -ErrorAction SilentlyContinue)) {
        if ($botDir.Name.StartsWith('_')) { continue }
        $botFile = Join-Path $botDir.FullName 'bot.md'
        if (-not (Test-Path -LiteralPath $botFile)) { $fail.Add("MISSING BOT DEFINITION: $botFile"); continue }
        $botTxt = Get-Content -LiteralPath $botFile -Raw -Encoding UTF8
        if ($botTxt -notmatch '(?s)^---\r?\n(.+?)\r?\n---') {
            $fail.Add("BAD BOT FRONTMATTER: $botFile")
            continue
        }
        $botFm = $Matches[1]
        $botSlug = ''
        if ($botFm -match '(?m)^slug:\s*(\S+)') { $botSlug = $Matches[1].Trim() }
        if ([string]::IsNullOrWhiteSpace($botSlug)) { $fail.Add("BOT MISSING 'slug:' FIELD: $botFile"); continue }
        if ($botFm -notmatch '(?m)^name:\s*\S') { $fail.Add("BOT MISSING 'name:' FIELD: $botFile") }
        if ($botFm -notmatch '(?m)^description:\s*\S') { $fail.Add("BOT MISSING 'description:' FIELD: $botFile") }
        $inSkills = $false
        $botSkillNames = @()
        foreach ($ln in ($botFm -split "\r?\n")) {
            if ($ln -match '^\s*skills:\s*$') { $inSkills = $true; continue }
            if ($inSkills) {
                if ($ln -match '^\s*-\s+(\S+)') { $botSkillNames += $Matches[1].Trim() }
                elseif ($ln -match '^\S') { $inSkills = $false }
            }
        }
        foreach ($bs in $botSkillNames) {
            if ($allSkills.Name -notcontains $bs) { $fail.Add("BOT '$botSlug' REFERENCES UNKNOWN SKILL: $bs") }
        }
        if ($dashText -and -not $dashText.Contains('06-Bots-Roster/' + $botSlug + '/bot')) {
            $fail.Add("BOT MISSING FROM MOBILE DASHBOARD ($($dashFile.Name)): $botSlug")
        }
        $botCount++
    }
}
foreach ($sr in $customTargets) {
    $leak = Join-Path $sr '06-Bots-Roster'
    if (Test-Path -LiteralPath $leak) { $fail.Add("BOTS MUST NOT SYNC INTO SKILL ROOT: $leak") }
}
Write-Host ("Bots roster: " + $botCount + " bot(s) validated (templates skipped; bots are never copied to skill roots)")

$scanFiles = @(Get-ChildItem -Path $VaultPath -Recurse -File | Where-Object {
    $_.Extension -in @('.md', '.ps1', '.mjs', '.py', '.json') -and
    $_.FullName -notmatch '\\\.git\\' -and
    $_.Name -ne '.sync-manifest.json'
})
foreach ($f in $scanFiles) {
    $t = Get-Content -LiteralPath $f.FullName -Raw -Encoding UTF8
    if ($null -eq $t) { continue }
    foreach ($b in $banned) {
        if ($t.Contains($b)) { $fail.Add("BANNED SECRET '$b' IN: $($f.FullName)") }
    }
}
Write-Host ('Secret scan: ' + $scanFiles.Count + ' files scanned')

if ($fail.Count -gt 0) {
    Write-Host "RESULT: FAIL (validation) - issues=$($fail.Count)"
    foreach ($f2 in ($fail | Select-Object -First 20)) { Write-Host "  - $f2" }
    exit 1
}
Write-Host 'Validation gate: PASS'

# ---- 2) SHA-256 Drift Guard ------------------------------------------------
Write-Host '== DRIFT GUARD =='
$tracked = @()
$tracked += [pscustomobject]@{ Tgt = $geminiRules; Src = $vaultRules; VaultDir = (Split-Path $vaultRules -Parent); Kind = 'rules' }
foreach ($bn in $binNames) {
    $vBin = Join-Path $vaultBinRoot $bn
    $tBin = Join-Path $binTargetDir $bn
    if (Test-Path -LiteralPath $vBin) {
        $tracked += [pscustomobject]@{ Tgt = $tBin; Src = $vBin; VaultDir = $vaultBinRoot; Kind = 'bin' }
    }
}
foreach ($d in @(Get-ChildItem -LiteralPath $geminiSkillRoot -Directory -ErrorAction SilentlyContinue)) {
    $sk = Join-Path $d.FullName 'SKILL.md'
    if (-not (Test-Path -LiteralPath $sk)) { continue }
    $src = $customSkills | Where-Object { $_.Name -eq $d.Name } | Select-Object -First 1
    if ($src) { $tracked += [pscustomobject]@{ Tgt = $sk; Src = $src.Src; VaultDir = $src.VaultDir; Kind = 'custom' } }
}
foreach ($d in @(Get-ChildItem -LiteralPath $agentsSkillRoot -Directory -ErrorAction SilentlyContinue)) {
    $sk = Join-Path $d.FullName 'SKILL.md'
    if (-not (Test-Path -LiteralPath $sk)) { continue }
    $src = $sharedSkills | Where-Object { $_.Name -eq $d.Name } | Select-Object -First 1
    if ($src) { $tracked += [pscustomobject]@{ Tgt = $sk; Src = $src.Src; VaultDir = $src.VaultDir; Kind = 'shared' } }
}

$manifest = $null
if (Test-Path -LiteralPath $manifestPath) {
    $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
}
$drift = New-Object System.Collections.Generic.List[object]
if ($manifest -and $manifest.files) {
    foreach ($t in $tracked) {
        $th = Get-FileSha256 $t.Tgt
        if (-not $th) { continue }
        $key = Get-RelKey $t.Tgt
        $mh = $null
        $prop = $manifest.files.PSObject.Properties[$key]
        if ($prop) { $mh = $prop.Value }
        $vh = Get-FileSha256 $t.Src
        if (($th -ne $mh) -and ($th -ne $vh)) { $drift.Add($t) }
    }
} else {
    Write-Host 'Drift guard: no manifest yet (run -ForceVault to seed)'
}

if ($drift.Count -gt 0) {
    Write-Host "DRIFT DETECTED ($($drift.Count) file(s)):"
    foreach ($d in $drift) { Write-Host "  - $($d.Tgt)" }
    if ($ImportDrift) {
        Write-Host 'IMPORT-DRIFT: copying drifted targets back into the Vault...'
        foreach ($d in $drift) {
            if ($d.Kind -in @('rules', 'bin')) {
                Copy-Item -LiteralPath $d.Tgt -Destination $d.Src -Force
            } else {
                $tgtDir = Split-Path $d.Tgt -Parent
                $null = & robocopy $tgtDir $d.VaultDir /MIR /NJH /NJS /NDL /NP
                if ($LASTEXITCODE -ge 8) { throw "robocopy import failed ($LASTEXITCODE) for $($d.Tgt)" }
            }
        }
        Write-Host 'IMPORT-DRIFT: done'
    } elseif ($ForceVault) {
        Write-Host 'FORCE-VAULT: ignoring drift, the Vault wins'
    } else {
        Write-Host 'RESULT: FAIL (DRIFT) - re-run with -ImportDrift or -ForceVault'
        exit 2
    }
} else {
    Write-Host 'Drift guard: PASS (no out-of-band edits detected)'
}

# ---- 3) Target-state verification (read-only) ------------------------------
function Test-TargetState {
    $errs = New-Object System.Collections.Generic.List[string]
    $masterText = Get-Content -LiteralPath $vaultRules -Raw -Encoding UTF8
    foreach ($dst in $ruleTargets) {
        if (-not (Test-Path -LiteralPath $dst)) { $errs.Add("RULE TARGET MISSING: $dst"); continue }
        $len = (Get-Item -LiteralPath $dst).Length
        if ($len -ge $budget) { $errs.Add("RULE TARGET OVER BUDGET: $dst ($len bytes)") }
        $txt = Get-Content -LiteralPath $dst -Raw -Encoding UTF8
        if ($null -eq $txt -or -not $txt.Contains($masterText.Trim())) { $errs.Add("RULES NOT SYNCED: $dst") }
    }
    foreach ($bn in $binNames) {
        $vBin = Join-Path $vaultBinRoot $bn
        $tBin = Join-Path $binTargetDir $bn
        if (Test-Path -LiteralPath $vBin) {
            if (-not (Test-Path -LiteralPath $tBin)) { $errs.Add("BIN TARGET MISSING: $tBin") }
            elseif ((Get-FileSha256 $vBin) -ne (Get-FileSha256 $tBin)) { $errs.Add("BIN TARGET OUT OF SYNC: $tBin") }
        }
    }
    $copyCount = 0
    foreach ($s in $customSkills) {
        foreach ($cli in $customTargets) {
            $f = Join-Path (Join-Path $cli $s.Name) 'SKILL.md'
            if (-not (Test-Path -LiteralPath $f)) { $errs.Add("MISSING COPY: $f"); continue }
            $txt = Get-Content -LiteralPath $f -Raw -Encoding UTF8
            if (-not (Test-Frontmatter $txt)) { $errs.Add("BAD FRONTMATTER COPY: $f") }
            $copyCount++
        }
    }
    foreach ($s in $sharedSkills) {
        foreach ($cli in $sharedTargets) {
            $f = Join-Path (Join-Path $cli $s.Name) 'SKILL.md'
            if (-not (Test-Path -LiteralPath $f)) { $errs.Add("MISSING COPY: $f"); continue }
            $txt = Get-Content -LiteralPath $f -Raw -Encoding UTF8
            if (-not (Test-Frontmatter $txt)) { $errs.Add("BAD FRONTMATTER COPY: $f") }
            $copyCount++
        }
    }
    return [pscustomobject]@{ Errors = $errs; Copies = $copyCount }
}

if ($VerifyOnly) {
    Write-Host '== VERIFY ONLY (read-only) =='
    $res = Test-TargetState
    if ($res.Errors.Count -gt 0) {
        Write-Host "RESULT: FAIL (verify) - issues=$($res.Errors.Count)"
        foreach ($e in ($res.Errors | Select-Object -First 20)) { Write-Host "  - $e" }
        exit 1
    }
    Write-Host "RESULT: PASS - 4/4 rule targets < 24KB, 2/2 bin scripts, $($allSkills.Count) Vault + $($res.Copies) agent SKILL.md copies OK, zero duplicates, zero secrets, no drift"
    exit 0
}

# ---- 4) Sync: portable bin scripts + .vault-path + git hooksPath -----------
Write-Host '== SYNC =='
if (-not (Test-Path -LiteralPath $binTargetDir)) { New-Item -ItemType Directory -Path $binTargetDir -Force | Out-Null }
foreach ($bn in $binNames) {
    $vBin = Join-Path $vaultBinRoot $bn
    $tBin = Join-Path $binTargetDir $bn
    if ((Test-Path -LiteralPath $vBin) -and ($vBin -ne $tBin)) {
        Copy-Item -LiteralPath $vBin -Destination $tBin -Force
    }
}
[System.IO.File]::WriteAllText($vaultPtrFile, $VaultPath, (New-Object System.Text.UTF8Encoding($false)))
if (Test-Path -LiteralPath (Join-Path $VaultPath '.git')) {
    $prevEAP = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $null = & git -C $VaultPath config core.hooksPath .githooks 2>$null
    $ErrorActionPreference = $prevEAP
}
Write-Host "Bin: 2/2 portable scripts synced to $binTargetDir (vault pointer + .githooks registered)"

# ---- 5) Sync: global rules -> 4 targets ------------------------------------
$masterText = Get-Content -LiteralPath $vaultRules -Raw -Encoding UTF8
foreach ($dst in $ruleTargets) {
    $dir = Split-Path $dst -Parent
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $out = $masterText
    if ($dst -like '*\.codex\AGENTS.md' -and (Test-Path -LiteralPath $dst)) {
        $old = Get-Content -LiteralPath $dst -Raw -Encoding UTF8
        $m = [regex]::Match($old, '(?s)<!-- codebase-memory-mcp:start -->.*?<!-- codebase-memory-mcp:end -->')
        if ($m.Success) { $out = $m.Value + "`r`n`r`n" + $masterText }
    }
    [System.IO.File]::WriteAllText($dst, $out, (New-Object System.Text.UTF8Encoding($false)))
}
Write-Host 'Rules: 4/4 targets written (codex keeps its header block)'

# ---- 6) Sync: skills -> 4 roots each (category folders flattened) ----------
foreach ($s in $customSkills) {
    foreach ($cli in $customTargets) {
        if (-not (Test-Path -LiteralPath $cli)) { New-Item -ItemType Directory -Path $cli -Force | Out-Null }
        $dst = Join-Path $cli $s.Name
        $null = & robocopy $s.VaultDir $dst /MIR /NJH /NJS /NDL /NP
        if ($LASTEXITCODE -ge 8) { throw "robocopy failed ($LASTEXITCODE) for $dst" }
    }
}
foreach ($s in $sharedSkills) {
    foreach ($cli in $sharedTargets) {
        if (-not (Test-Path -LiteralPath $cli)) { New-Item -ItemType Directory -Path $cli -Force | Out-Null }
        $dst = Join-Path $cli $s.Name
        $null = & robocopy $s.VaultDir $dst /MIR /NJH /NJS /NDL /NP
        if ($LASTEXITCODE -ge 8) { throw "robocopy failed ($LASTEXITCODE) for $dst" }
    }
}
Write-Host ('Skills: custom=' + $customSkills.Count + ' shared=' + $sharedSkills.Count + ' mirrored to 4 roots each')

# ---- 6b) Sync: Unified WatchGuard EDR Pre-Execution Guard (OpenCode + Antigravity + Claude Code) ----
$vaultOcPlugins = Join-Path $vaultBinRoot 'opencode-plugins'
if (Test-Path -LiteralPath $vaultOcPlugins) {
    $ocPluginDst = Join-Path $root '.config\opencode\plugins'
    if (-not (Test-Path -LiteralPath $ocPluginDst)) { New-Item -ItemType Directory -Path $ocPluginDst -Force | Out-Null }
    $ocCopied = 0
    foreach ($pf in @(Get-ChildItem -LiteralPath $vaultOcPlugins -Filter '*.js' -File)) {
        Copy-Item -LiteralPath $pf.FullName -Destination (Join-Path $ocPluginDst $pf.Name) -Force
        $ocCopied++
    }
    Write-Host ("OpenCode plugins: $ocCopied plugin(s) synced to $ocPluginDst")
    $ocReloadCli = Join-Path $env:LOCALAPPDATA 'Programs\ai.opencode.desktop\resources\opencode-cli.exe'
    if (Test-Path -LiteralPath $ocReloadCli) {
        try { $null = & $ocReloadCli reload 2>$null } catch { }
    }

    $masterGuardJs = Join-Path $vaultOcPlugins 'watchguard-edr-guard.js'
    if (Test-Path -LiteralPath $masterGuardJs) {
        # 1) Antigravity global PreToolUse hook (~/.gemini/config/hooks.json + ./hooks/watchguard-edr-guard.mjs)
        $agyHooksDir = Join-Path $root '.gemini\config\hooks'
        if (-not (Test-Path -LiteralPath $agyHooksDir)) { New-Item -ItemType Directory -Path $agyHooksDir -Force | Out-Null }
        Copy-Item -LiteralPath $masterGuardJs -Destination (Join-Path $agyHooksDir 'watchguard-edr-guard.mjs') -Force
        $agyHooksJsonPath = Join-Path $root '.gemini\config\hooks.json'
        $agyHooksObj = [ordered]@{}
        if (Test-Path -LiteralPath $agyHooksJsonPath) {
            try {
                $existingAgy = Get-Content -LiteralPath $agyHooksJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
                if ($existingAgy) {
                    foreach ($prop in $existingAgy.PSObject.Properties) {
                        $agyHooksObj[$prop.Name] = $prop.Value
                    }
                }
            } catch { }
        }
        $agyHooksObj['watchguard-edr-guard'] = [ordered]@{
            PreToolUse = @(
                [ordered]@{
                    matcher = 'run_command'
                    hooks   = @(
                        [ordered]@{
                            type    = 'command'
                            command = 'node ./hooks/watchguard-edr-guard.mjs --agy-pre-tool-hook'
                            timeout = 5
                        }
                    )
                }
            )
        }
        $agyJsonText = $agyHooksObj | ConvertTo-Json -Depth 10
        [System.IO.File]::WriteAllText($agyHooksJsonPath, $agyJsonText, (New-Object System.Text.UTF8Encoding($false)))
        Write-Host ("Antigravity hook: watchguard-edr-guard registered in $agyHooksJsonPath")

        # 2) Claude Code global PreToolUse hook (~/.claude/settings.json + ~/.claude/hooks/watchguard-edr-guard.mjs)
        $claudeDir = Join-Path $root '.claude'
        if (Test-Path -LiteralPath $claudeDir) {
            $claudeHooksDir = Join-Path $claudeDir 'hooks'
            if (-not (Test-Path -LiteralPath $claudeHooksDir)) { New-Item -ItemType Directory -Path $claudeHooksDir -Force | Out-Null }
            $claudeGuardPath = Join-Path $claudeHooksDir 'watchguard-edr-guard.mjs'
            Copy-Item -LiteralPath $masterGuardJs -Destination $claudeGuardPath -Force
            $claudeSettingsPath = Join-Path $claudeDir 'settings.json'
            $claudeObj = [ordered]@{}
            if (Test-Path -LiteralPath $claudeSettingsPath) {
                try {
                    $existingClaude = Get-Content -LiteralPath $claudeSettingsPath -Raw -Encoding UTF8 | ConvertFrom-Json
                    if ($existingClaude) {
                        foreach ($prop in $existingClaude.PSObject.Properties) {
                            $claudeObj[$prop.Name] = $prop.Value
                        }
                    }
                } catch { }
            }
            $claudeCmd = 'node "' + ($claudeGuardPath -replace '\\', '/') + '" --claude-pre-tool-hook'
            $claudeHooksMap = [ordered]@{}
            if ($claudeObj.Contains('hooks') -and $claudeObj['hooks']) {
                foreach ($hp in $claudeObj['hooks'].PSObject.Properties) {
                    $claudeHooksMap[$hp.Name] = $hp.Value
                }
            }
            $otherPreHooks = @()
            if ($claudeHooksMap.Contains('PreToolUse') -and $claudeHooksMap['PreToolUse']) {
                foreach ($entry in @($claudeHooksMap['PreToolUse'])) {
                    $entryJson = ($entry | ConvertTo-Json -Compress -Depth 6)
                    if ($entryJson -notmatch 'watchguard-edr-guard') {
                        $otherPreHooks += $entry
                    }
                }
            }
            $otherPreHooks += [ordered]@{
                matcher = 'Bash'
                hooks   = @(
                    [ordered]@{
                        type    = 'command'
                        command = $claudeCmd
                        timeout = 5
                    }
                )
            }
            $claudeHooksMap['PreToolUse'] = $otherPreHooks
            $claudeObj['hooks'] = $claudeHooksMap
            $claudeJsonText = $claudeObj | ConvertTo-Json -Depth 10
            [System.IO.File]::WriteAllText($claudeSettingsPath, $claudeJsonText, (New-Object System.Text.UTF8Encoding($false)))
            Write-Host ("Claude Code hook: watchguard-edr-guard registered in $claudeSettingsPath")
        }
    }
}

# ---- 7) Refresh tracked list & write .sync-manifest.json -------------------
$trackedAfter = @()
$trackedAfter += [pscustomobject]@{ Tgt = $geminiRules }
foreach ($bn in $binNames) {
    if (Test-Path -LiteralPath (Join-Path $vaultBinRoot $bn)) {
        $trackedAfter += [pscustomobject]@{ Tgt = (Join-Path $binTargetDir $bn) }
    }
}
foreach ($s in $customSkills) { $trackedAfter += [pscustomobject]@{ Tgt = (Join-Path (Join-Path $geminiSkillRoot $s.Name) 'SKILL.md') } }
foreach ($s in $sharedSkills) { $trackedAfter += [pscustomobject]@{ Tgt = (Join-Path (Join-Path $agentsSkillRoot $s.Name) 'SKILL.md') } }

$files = [ordered]@{}
foreach ($t in $trackedAfter) {
    $h = Get-FileSha256 $t.Tgt
    if ($h) { $files[(Get-RelKey $t.Tgt)] = $h }
}
$manifestObj = [ordered]@{
    version      = 1
    generatedUtc = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    vault        = $VaultPath
    files        = $files
}
$json = $manifestObj | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText($manifestPath, $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Host ('Manifest: ' + $files.Count + ' tracked files -> ' + $manifestPath)

# ---- 8) Post-sync verification & optional Git Commit + Push ----------------
$res2 = Test-TargetState
$expectedCopies = ($customSkills.Count * 4) + ($sharedSkills.Count * 4)
if ($res2.Errors.Count -ne 0 -or $res2.Copies -ne $expectedCopies) {
    Write-Host "RESULT: FAIL - issues=$($res2.Errors.Count)"
    foreach ($e in ($res2.Errors | Select-Object -First 20)) { Write-Host "  - $e" }
    exit 1
}

Write-Host "RESULT: PASS - 4/4 rule targets < 24KB, 2/2 bin scripts, $($allSkills.Count) Vault + $($res2.Copies) agent SKILL.md copies verified ($($allSkills.Count + $res2.Copies) total), zero duplicates, zero secrets"

if (-not [string]::IsNullOrWhiteSpace($Push)) {
    Write-Host '== GIT COMMIT & PUSH =='
    $gitDir = Join-Path $VaultPath '.git'
    if (-not (Test-Path -LiteralPath $gitDir)) {
        Write-Host 'PUSH FAILED: Vault is not a git repository'
        exit 1
    }
    & git -C $VaultPath add -A
    if ($LASTEXITCODE -ne 0) { Write-Host 'GIT ADD FAILED'; exit 1 }
    $dirty = @(& git -C $VaultPath status --porcelain)
    if ($dirty.Count -gt 0) {
        & git -C $VaultPath commit -m $Push
        if ($LASTEXITCODE -ne 0) { Write-Host 'GIT COMMIT FAILED'; exit 1 }
    } else {
        Write-Host 'GIT COMMIT: working tree already clean'
    }
    $prevEAP = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $remoteList = @(& git -C $VaultPath remote 2>$null)
    $ErrorActionPreference = $prevEAP
    if ($remoteList -contains 'origin') {
        & git -C $VaultPath push origin HEAD
        if ($LASTEXITCODE -ne 0) { Write-Host 'GIT PUSH FAILED'; exit 1 }
        Write-Host 'GIT PUSH: OK -> origin'
    } else {
        Write-Host "GIT PUSH: skipped (no remote 'origin')"
    }
}
exit 0
