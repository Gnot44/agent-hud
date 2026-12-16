#!/usr/bin/env node
/**
 * 1-Click AI Knowledge Vault initializer.
 *
 * Copies the bundled starter-vault/ template (plus ~/.agents/skills/* into
 * 03-Shared-Skills) into a target directory, runs `git init -b main`, and
 * writes the vault pointer file (~/.gemini/bin/.vault-path) so the bin/*.ps1
 * helpers can locate the vault.
 *
 * Usage:
 *   node scripts/init-vault.mjs [--target <path>] [--pointer-path <path>]
 *                              [--dry] [--no-skills] [--json]
 *
 * Target resolution: --target > $AI_KNOWLEDGE_VAULT > ~/.gemini/ai-knowledge-vault
 * Pointer resolution: --pointer-path > ~/.gemini/bin/.vault-path
 *
 * Safety: refuses drive roots, Windows system directories, and non-empty
 * directories that are not an existing vault. --dry performs no writes.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STARTER_DIR = path.join(ROOT, "starter-vault");
const DEFAULT_POINTER = path.join(os.homedir(), ".gemini", "bin", ".vault-path");

function parseArgs(argv) {
    const opts = {
        target: "",
        pointerPath: DEFAULT_POINTER,
        explicitPointer: false,
        dry: false,
        force: false,
        skills: true,
        json: false,
    };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "--dry") opts.dry = true;
        else if (a === "--force") opts.force = true;
        else if (a === "--json") opts.json = true;
        else if (a === "--no-skills") opts.skills = false;
        else if (a === "--target") opts.target = argv[++i] ?? "";
        else if (a === "--pointer-path") {
            opts.pointerPath = argv[++i] ?? DEFAULT_POINTER;
            opts.explicitPointer = true;
        }
    }
    return opts;
}

function fail(msg, opts) {
    if (opts.json) console.log(JSON.stringify({ ok: false, error: msg }));
    else console.error("ERROR: " + msg);
    process.exit(1);
}

function resolveTarget(explicit) {
    const raw =
        (explicit && explicit.trim()) ||
        (process.env.AI_KNOWLEDGE_VAULT || "").trim() ||
        path.join(os.homedir(), ".gemini", "ai-knowledge-vault");
    return path.resolve(raw);
}

function validateTarget(target) {
    if (!path.isAbsolute(target)) return "target path must be absolute";
    if (path.parse(target).root === target) return "refusing drive root as vault target";
    if (process.platform === "win32") {
        const norm = target.toLowerCase();
        const banned = [
            (process.env.SystemRoot || "C:\\Windows").toLowerCase() + path.sep,
            path.join(process.env.ProgramFiles || "C:\\Program Files", "").toLowerCase(),
            path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "").toLowerCase(),
            path.join(process.env.ProgramData || "C:\\ProgramData", "").toLowerCase(),
        ];
        for (const prefix of banned) {
            if (norm.startsWith(prefix)) return "refusing Windows system directory as vault target";
        }
    }
    if (fs.existsSync(target)) {
        try {
            if (!fs.statSync(target).isDirectory()) return "target exists and is not a directory";
            const isVault = fs.existsSync(path.join(target, "01-Global-Rules", "GLOBAL-RULES.md"));
            if (fs.readdirSync(target).length > 0 && !isVault) {
                return "target directory already exists and is not empty (and is not an existing vault)";
            }
        } catch (err) {
            return "cannot inspect target directory: " + err.message;
        }
    }
    return null;
}

function copyTree(src, dest, dry, counter, force = false) {
    if (!dry) fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        const s = path.join(src, entry.name);
        const d = path.join(dest, entry.name);
        if (entry.isDirectory()) copyTree(s, d, dry, counter, force);
        else if (entry.isFile()) {
            if (!force && fs.existsSync(d)) {
                counter.skipped = (counter.skipped || 0) + 1;
                continue;
            }
            counter.files += 1;
            if (!dry) fs.copyFileSync(s, d);
        }
    }
}

function copySkills(destRoot, dry, counter, force = false) {
    const skillsSrc = path.join(os.homedir(), ".agents", "skills");
    if (!fs.existsSync(skillsSrc)) return 0;
    let n = 0;
    for (const entry of fs.readdirSync(skillsSrc, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        copyTree(path.join(skillsSrc, entry.name), path.join(destRoot, "03-Shared-Skills", entry.name), dry, counter, force);
        n += 1;
    }
    return n;
}

function gitInit(target, dry) {
    if (dry) return "skipped (dry run)";
    try {
        execFileSync("git", ["init", "-b", "main"], { cwd: target, stdio: "pipe" });
        return "initialized (git init -b main)";
    } catch {
        try {
            execFileSync("git", ["init"], { cwd: target, stdio: "pipe" });
            execFileSync("git", ["symbolic-ref", "HEAD", "refs/heads/main"], { cwd: target, stdio: "pipe" });
            return "initialized (legacy git fallback)";
        } catch (err) {
            return "skipped (git unavailable: " + err.message + ")";
        }
    }
}

const opts = parseArgs(process.argv.slice(2));
const target = resolveTarget(opts.target);

const invalid = validateTarget(target);
if (invalid) fail(invalid, opts);
if (!fs.existsSync(STARTER_DIR)) fail("starter-vault template not found at " + STARTER_DIR, opts);

if (!opts.force && !opts.explicitPointer && fs.existsSync(opts.pointerPath)) {
    try {
        const existingPtr = fs.readFileSync(opts.pointerPath, "utf-8").trim();
        if (
            existingPtr &&
            path.resolve(existingPtr).toLowerCase() !== target.toLowerCase() &&
            fs.existsSync(path.join(existingPtr, "01-Global-Rules", "GLOBAL-RULES.md"))
        ) {
            fail(
                `refusing to overwrite active vault pointer (${existingPtr}) with ${target} (pass --force or --target "${existingPtr}")`,
                opts
            );
        }
    } catch {
        // Unreadable pointer file: proceed cleanly
    }
}

const counter = { files: 0, skipped: 0 };
copyTree(STARTER_DIR, target, opts.dry, counter, opts.force);
const skillsCopied = opts.skills ? copySkills(target, opts.dry, counter, opts.force) : 0;
const gitResult = gitInit(target, opts.dry);

if (!opts.dry) {
    fs.mkdirSync(path.dirname(opts.pointerPath), { recursive: true });
    fs.writeFileSync(opts.pointerPath, target + "\n", "utf-8");
}

const result = {
    ok: true,
    dry: opts.dry,
    vaultPath: target,
    filesCopied: counter.files,
    filesSkipped: counter.skipped,
    skillsCopied,
    git: gitResult,
    pointerPath: opts.pointerPath,
    pointerWritten: !opts.dry,
};

if (opts.json) {
    console.log(JSON.stringify(result));
} else {
    console.log(opts.dry ? "[DRY RUN] No files written." : "Vault initialized.");
    console.log("  vault:   " + target);
    console.log("  files:   " + counter.files + " copied, " + skillsCopied + " skills -> 03-Shared-Skills");
    console.log("  git:     " + gitResult);
    console.log("  pointer: " + (opts.dry ? "(would write) " : "") + opts.pointerPath);
}
