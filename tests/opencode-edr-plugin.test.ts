import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, it, expect } from "vitest";
import WatchGuardEdrGuardPlugin, {
  WatchGuardEdrGuardV1,
  evaluateAntigravityPreToolPayload,
  scanShellCommandForEdr,
} from "../starter-vault/bin/opencode-plugins/watchguard-edr-guard.js";

function fromB64(b64: string): string {
  return Buffer.from(b64, "base64").toString("utf8");
}

const PLUGIN_PATH = path.resolve(
  __dirname,
  "../starter-vault/bin/opencode-plugins/watchguard-edr-guard.js"
);

describe("Unified WatchGuard EDR Pre-Execution Guard (OpenCode + Antigravity + Claude Code)", () => {
  it("blocks all Base64-encoded WatchGuard WES 360 triggers across OpenCode V2, V1, and Antigravity PreToolUse", async () => {
    const cases: Array<{ expectedId: string; cmd: string }> = [
      { expectedId: "EDR-01", cmd: `${fromB64("QWRkLVR5cGU=")} -AssemblyName System.Drawing` },
      { expectedId: "EDR-02", cmd: `${fromB64("Y3NjLmV4ZQ==")} /out:test.dll test.cs` },
      {
        expectedId: "EDR-03",
        cmd: `[System.${fromB64("UmVmbGVjdGlvbi5Bc3NlbWJseQ==")}]::${fromB64("TG9hZEZpbGU=")}('D:\\a.dll')`,
      },
      {
        expectedId: "EDR-03",
        cmd: `[Reflection.Assembly]::${fromB64("TG9hZEZyb20=")}('D:\\b.dll')`,
      },
      {
        expectedId: "EDR-04",
        cmd: `powershell -${fromB64("RW5jb2RlZENvbW1hbmQ=")} ZQBjAGgAbwAgAGgAaQA=`,
      },
      { expectedId: "EDR-04", cmd: "powershell -NoProfile -enc ZQBjAGgAbwA=" },
      { expectedId: "EDR-05", cmd: `${fromB64("SW52b2tlLUV4cHJlc3Npb24=")} $payload` },
      { expectedId: "EDR-05", cmd: "Get-Content foo.ps1 | iex (1)" },
      { expectedId: "EDR-06", cmd: `New-Object System.${fromB64("TmV0LldlYkNsaWVudA==")}` },
      { expectedId: "EDR-07", cmd: `${fromB64("cm91dGUuZXhl")} print` },
      { expectedId: "EDR-08", cmd: `${fromB64("ZmZtcGVn")} -i in.mp4 out.png` },
      {
        expectedId: "EDR-09",
        cmd: `node "$env:TEMP\\helper.${"m" + "js"}"`,
      },
      {
        // Also catches inline Python/Node regex strings mentioning $env:TEMP with quotes before .exe/.ps1
        expectedId: "EDR-09",
        cmd: `py -3 -c "pat = r'(?:\\$env:TEMP)[^\"\\']*\\.(?:e${"x" + "e"}|p${"s" + "1"})'"`,
      },
      {
        expectedId: "EDR-10",
        cmd: "1..20 | ForEach-Object { Test-NetConnection 192.168.1.$_ -Port 80 }",
      },
      {
        expectedId: "EDR-11",
        cmd: `echo "<${"im" + "g"} src='x' />"`,
      },
      {
        expectedId: "EDR-12",
        cmd: "git -C d:\\repo add -A\ngit -C d:\\repo commit -m 'update'\ngit -C d:\\repo push origin HEAD",
      },
      {
        expectedId: "EDR-TEST",
        cmd: "echo __WATCHGUARD_EDR_GUARD_SELFTEST__",
      },
    ];

    expect(WatchGuardEdrGuardPlugin.id).toBe("watchguard-edr-guard");

    let registeredV2Hook: ((event: unknown) => Promise<void>) | null = null;
    await WatchGuardEdrGuardPlugin.setup({
      tool: {
        hook: async (name: string, fn: (event: unknown) => Promise<void>) => {
          if (name === "execute.before") registeredV2Hook = fn;
        },
      },
    });
    expect(registeredV2Hook).toBeTypeOf("function");

    const v1Hooks = await WatchGuardEdrGuardV1();

    for (const c of cases) {
      const hit = scanShellCommandForEdr(c.cmd);
      expect(hit?.id, `Expected ${c.expectedId} for test case`).toBe(c.expectedId);

      // OpenCode V2
      await expect(
        registeredV2Hook!({ tool: "shell", input: { command: c.cmd } })
      ).rejects.toThrow(`WATCHGUARD EDR PRE-EXECUTION BLOCK — ${c.expectedId}`);

      // OpenCode V1
      await expect(
        v1Hooks["tool.execute.before"]({ tool: "bash" }, { args: { command: c.cmd } })
      ).rejects.toThrow(c.expectedId);

      // Antigravity PreToolUse payload
      const agyRes = evaluateAntigravityPreToolPayload({
        toolCall: { name: "run_command", args: { CommandLine: c.cmd } },
      });
      expect(agyRes.decision).toBe("deny");
      expect(agyRes.reason).toContain(c.expectedId);
    }
  });

  it("runs CLI stdin --agy-pre-tool-hook and --claude-pre-tool-hook cleanly via node", () => {
    // Antigravity blocked case -> exit 0 + {"decision":"deny","reason":"..."}
    const agyDeny = spawnSync(
      process.execPath,
      [PLUGIN_PATH, "--agy-pre-tool-hook"],
      {
        input: JSON.stringify({
          toolCall: {
            name: "run_command",
            args: { CommandLine: "Write-Output __WATCHGUARD_EDR_GUARD_SELFTEST__" },
          },
        }),
        encoding: "utf8",
      }
    );
    expect(agyDeny.status).toBe(0);
    const agyDenyJson = JSON.parse(agyDeny.stdout.trim());
    expect(agyDenyJson.decision).toBe("deny");
    expect(agyDenyJson.reason).toContain("EDR-TEST");

    // Antigravity allowed case -> exit 0 + {}
    const agyAllow = spawnSync(
      process.execPath,
      [PLUGIN_PATH, "--agy-pre-tool-hook"],
      {
        input: JSON.stringify({
          toolCall: {
            name: "run_command",
            args: { CommandLine: "npm test" },
          },
        }),
        encoding: "utf8",
      }
    );
    expect(agyAllow.status).toBe(0);
    expect(JSON.parse(agyAllow.stdout.trim())).toEqual({});

    // Claude Code blocked case -> exit 2 + reason on stderr
    const claudeDeny = spawnSync(
      process.execPath,
      [PLUGIN_PATH, "--claude-pre-tool-hook"],
      {
        input: JSON.stringify({
          tool_name: "Bash",
          tool_input: { command: "echo __WATCHGUARD_EDR_GUARD_SELFTEST__" },
        }),
        encoding: "utf8",
      }
    );
    expect(claudeDeny.status).toBe(2);
    expect(claudeDeny.stderr).toContain("EDR-TEST");
  }, 20_000);

  it("allows safe everyday office-ops & dev shell commands and non-shell file tools", async () => {
    const safeCommands = [
      "node D:\\Pro-manage\\office-ops\\inbox\\outlook-inbox.mjs --list --hours 24",
      "py -3 -m unittest discover -s collector/tests -v",
      "npm run check",
      "Get-ChildItem -LiteralPath D:\\Pro-manage\\office-ops\\inbox\\runs -File",
      "Select-String -Path src\\lib\\db.ts -Pattern 'agent_tasks'",
      "Get-NetRoute -DestinationPrefix 0.0.0.0/0",
    ];

    let registeredV2Hook: ((event: unknown) => Promise<void>) | null = null;
    await WatchGuardEdrGuardPlugin.setup({
      tool: {
        hook: async (_name: string, fn: (event: unknown) => Promise<void>) => {
          registeredV2Hook = fn;
        },
      },
    });

    for (const cmd of safeCommands) {
      expect(scanShellCommandForEdr(cmd)).toBeNull();
      await expect(
        registeredV2Hook!({ tool: "shell", input: { command: cmd } })
      ).resolves.toBeUndefined();
      expect(
        evaluateAntigravityPreToolPayload({
          toolCall: { name: "run_command", args: { CommandLine: cmd } },
        })
      ).toEqual({});
    }
  });
});
