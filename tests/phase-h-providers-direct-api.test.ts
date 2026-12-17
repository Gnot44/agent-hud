import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { getDb } from "../src/lib/db";
import { isExternalBaseUrl, isLocalModelId } from "../src/lib/models-catalog";
import { validateProviderBaseUrl } from "../src/lib/providers-registry";
import { waitForDirectApiTask } from "../src/lib/direct-api-runner";
import { executeDispatch } from "../src/lib/dispatch-runner";
import { GET as getModels, POST as postModels } from "../src/app/api/models/route";
import { POST as postBot } from "../src/app/api/bots/route";
import {
  DELETE as deleteProvider,
  GET as getProviders,
  POST as postProviders,
} from "../src/app/api/providers/route";
import { GET as getEphemeral } from "../src/app/api/dispatch/ephemeral/route";
import { POST as postTaskAction } from "../src/app/api/tasks/[id]/action/route";

const GATEWAY_SECRET = "b1c2d3e4f5061728394a5b6c7d8e9f01".repeat(2);

describe("Phase H — Hybrid AI Providers, Built-in Direct API & Trusted LOCAL-ONLY", () => {
  let tmpRoot: string;
  let prevEnv: Record<string, string | undefined>;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-phase-h-"));
    const keys = [
      "AGENT_HUD_DB",
      "AGENT_HUD_BOTS_ROOT",
      "AI_KNOWLEDGE_VAULT",
      "AGENT_HUD_MEMORY_ROOT",
      "AGENT_HUD_PROVIDERS_FILE",
      "AGENT_HUD_SECRETS_FILE",
      "AGENT_HUD_SECRETS_DIR",
      "AGENT_HUD_OPENCODE_CONFIG",
      "AGENT_HUD_OPENCODE_CLI",
      "AGENT_HUD_OPENCODE_MODELS_OUTPUT",
      "HUD_LAN_GATEWAY_SECRET",
      "HUD_LAN_MODE",
    ];
    prevEnv = {};
    for (const k of keys) prevEnv[k] = process.env[k];

    const botsRoot = path.join(tmpRoot, "bots");
    const vaultRoot = path.join(tmpRoot, "vault");
    const memRoot = path.join(tmpRoot, "memory");
    const secretsDir = path.join(tmpRoot, "secrets");
    const ocDir = path.join(tmpRoot, "opencode");
    fs.mkdirSync(botsRoot, { recursive: true });
    fs.mkdirSync(vaultRoot, { recursive: true });
    fs.mkdirSync(memRoot, { recursive: true });
    fs.mkdirSync(secretsDir, { recursive: true });
    fs.mkdirSync(ocDir, { recursive: true });

    process.env.AGENT_HUD_DB = path.join(tmpRoot, "hud.db");
    process.env.AGENT_HUD_BOTS_ROOT = botsRoot;
    process.env.AI_KNOWLEDGE_VAULT = vaultRoot;
    process.env.AGENT_HUD_MEMORY_ROOT = memRoot;
    process.env.AGENT_HUD_PROVIDERS_FILE = path.join(tmpRoot, "orbit-providers.json");
    process.env.AGENT_HUD_SECRETS_FILE = path.join(secretsDir, "orbit-secrets.json");
    process.env.AGENT_HUD_SECRETS_DIR = secretsDir;
    process.env.AGENT_HUD_OPENCODE_CONFIG = path.join(ocDir, "opencode.json");
    process.env.HUD_LAN_GATEWAY_SECRET = GATEWAY_SECRET;
    process.env.HUD_LAN_MODE = "1";
    getDb();
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // ignore Windows SQLite WAL handle cleanup
    }
  });

  it("handles V1+V2 opencode.json, filters disabled_providers, writes Write-Only keys via {file:...}, and cascade-resets bots on delete", async () => {
    const ocPath = process.env.AGENT_HUD_OPENCODE_CONFIG!;
    fs.writeFileSync(
      ocPath,
      JSON.stringify(
        {
          $schema: "https://opencode.ai/config.json",
          disabled_providers: ["vllm", "openrouter"],
          provider: {
            aiva: {
              name: "AIVA",
              npm: "@ai-sdk/openai-compatible",
              options: { baseURL: "http://127.0.0.1:8000/v1" },
              models: { "qwen3.8-flash-next": { name: "Qwen 3.8" } },
            },
            vllm: {
              name: "Disabled vLLM",
              npm: "@ai-sdk/openai-compatible",
              options: { baseURL: "http://127.0.0.1:8001/v1" },
              models: { "Qwen/Qwen3.6-35B-A3B": { name: "Qwen 35B" } },
            },
          },
          providers: {
            v2local: {
              package: "@ai-sdk/openai-compatible",
              settings: { baseURL: "http://127.0.0.1:11434/v1" },
              models: { "llama3.3": { name: "Llama 3.3" } },
            },
          },
          mcp: { servers: { keep_me: { type: "local" } } },
        },
        null,
        2
      ),
      "utf-8"
    );

    const mRes1 = await getModels(new NextRequest("http://localhost:3000/api/models"));
    const mJson1 = await mRes1.json();
    expect(mJson1.connected_providers).toContain("aiva");
    expect(mJson1.connected_providers).toContain("v2local");
    expect(mJson1.connected_providers).not.toContain("vllm");
    expect(mJson1.providers.v2local).toContain("v2local/llama3.3");

    const secretKey = "sk-or-v1-test-never-echo-9988776655";
    const saveRes = await postProviders(
      new NextRequest("http://localhost:3000/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "openrouter",
          name: "OpenRouter",
          protocol: "openai_compatible",
          execution_mode: "opencode",
          base_url: "https://openrouter.ai/api/v1",
          api_key: secretKey,
          models: ["anthropic/claude-sonnet-4"],
          trusted_local: false,
        }),
      })
    );
    expect(saveRes.status).toBe(200);

    // GET /api/providers must NEVER leak raw secret string
    const listRes = await getProviders(new NextRequest("http://localhost:3000/api/providers"));
    const listText = await listRes.text();
    expect(listText).not.toContain(secretKey);
    const listJson = JSON.parse(listText);
    const orEntry = listJson.providers.find((p: { id: string }) => p.id === "openrouter");
    expect(orEntry.has_api_key).toBe(true);

    // opencode.json must preserve mcp + aiva + v2local, remove "openrouter" from disabled_providers, and NOT store raw secret
    const ocRaw = fs.readFileSync(ocPath, "utf-8");
    expect(ocRaw).not.toContain(secretKey);
    const ocAfter = JSON.parse(ocRaw);
    expect(ocAfter.mcp.servers.keep_me.type).toBe("local");
    expect(ocAfter.disabled_providers).toEqual(["vllm"]);
    expect(ocAfter.provider.openrouter.options.apiKey).toMatch(/^\{file:.*openrouter\.key\}$/);

    // Create a cloud bot using openrouter/anthropic/claude-sonnet-4, then delete openrouter -> cascade reset!
    const botRes = await postBot(
      new NextRequest("http://localhost:3000/api/bots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: "cloud-copy-bot",
          name: "Cloud Copy Bot",
          team: "marketing",
          model: "openrouter/anthropic/claude-sonnet-4",
          local_only: false,
          create_only: true,
        }),
      })
    );
    expect(botRes.status).toBe(200);

    const delRes = await deleteProvider(
      new NextRequest("http://localhost:3000/api/providers?id=openrouter", {
        method: "DELETE",
      })
    );
    const delJson = await delRes.json();
    expect(delRes.status).toBe(200);
    expect(delJson.reset_bots).toContain("cloud-copy-bot");

    const botMd = fs.readFileSync(
      path.join(process.env.AGENT_HUD_BOTS_ROOT!, "cloud-copy-bot", "bot.md"),
      "utf-8"
    );
    expect(botMd).toContain("model: aiva/qwen3.8-flash-next");
  });

  it("enforces external-URL confirmation for Trusted LOCAL-ONLY, unlocks local_only bots across layers, and fails closed when unticked", async () => {
    expect(isExternalBaseUrl("http://127.0.0.1:11434/v1")).toBe(false);
    expect(isExternalBaseUrl("http://192.168.10.5:8000/v1")).toBe(false);
    expect(isExternalBaseUrl("http://ai-node.internal:8000/v1")).toBe(false);
    expect(isExternalBaseUrl("https://ai-gateway.company-example.com/v1")).toBe(true);
    expect(isLocalModelId("corp-gw/qwen3-corp", ["corp-gw"])).toBe(true);
    expect(isLocalModelId("corp-gw/qwen3-corp", [])).toBe(false);

    // Without confirm_external_local -> 400
    const unconfirmed = await postProviders(
      new NextRequest("http://localhost:3000/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "corp-gw",
          name: "Company Gateway",
          protocol: "openai_compatible",
          execution_mode: "opencode",
          base_url: "https://ai-gateway.company-example.com/v1",
          models: ["qwen3-corp"],
          trusted_local: true,
        }),
      })
    );
    const unconfirmedJson = await unconfirmed.json();
    expect(unconfirmed.status).toBe(400);
    expect(unconfirmedJson.error).toBe("confirm_external_local_required");
    expect(unconfirmedJson.is_external_url).toBe(true);

    // With confirm_external_local: true -> 200 with amber warning metadata
    const confirmed = await postProviders(
      new NextRequest("http://localhost:3000/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "corp-gw",
          name: "Company Gateway",
          protocol: "openai_compatible",
          execution_mode: "opencode",
          base_url: "https://ai-gateway.company-example.com/v1",
          models: ["qwen3-corp"],
          trusted_local: true,
          confirm_external_local: true,
        }),
      })
    );
    const confirmedJson = await confirmed.json();
    expect(confirmed.status).toBe(200);
    expect(confirmedJson.provider.is_external_url).toBe(true);
    expect(confirmedJson.warning).toBeTruthy();

    // Create a local_only bot using corp-gw/qwen3-corp -> allowed!
    const createBotRes = await postBot(
      new NextRequest("http://localhost:3000/api/bots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: "corp-sec-bot",
          name: "Corp Secretary",
          team: "office",
          model: "corp-gw/qwen3-corp",
          local_only: true,
          create_only: true,
        }),
      })
    );
    expect(createBotRes.status).toBe(200);

    const switchRes = await postModels(
      new NextRequest("http://localhost:3000/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role_key: "bot:corp-sec-bot",
          model: "corp-gw/qwen3-corp",
        }),
      })
    );
    expect(switchRes.status).toBe(200);

    // Untick trusted_local -> subsequent model switch & dispatch must fail closed!
    const untick = await postProviders(
      new NextRequest("http://localhost:3000/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "corp-gw",
          name: "Company Gateway",
          protocol: "openai_compatible",
          execution_mode: "opencode",
          base_url: "https://ai-gateway.company-example.com/v1",
          models: ["qwen3-corp"],
          trusted_local: false,
        }),
      })
    );
    expect(untick.status).toBe(200);

    const rejectedSwitch = await postModels(
      new NextRequest("http://localhost:3000/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role_key: "bot:corp-sec-bot",
          model: "corp-gw/qwen3-corp",
        }),
      })
    );
    expect(rejectedSwitch.status).toBe(400);

    const rejectedDispatch = executeDispatch({
      target: "corp-sec-bot",
      prompt: "สรุปตารางงานวันนี้",
      dry_run: true,
    });
    expect(rejectedDispatch.status).toBe(400);
    expect(rejectedDispatch.payload.error).toBe("local_only_requires_local_model");
  });

  it("blocks SSRF/bad schemes on base_url and rejects LAN requests to /api/providers & /api/dispatch/ephemeral", async () => {
    expect(validateProviderBaseUrl("file:///etc/passwd").ok).toBe(false);
    expect(validateProviderBaseUrl("javascript:alert(1)").ok).toBe(false);
    expect(validateProviderBaseUrl("http://169.254.169.254/latest/meta-data").ok).toBe(false);
    expect(validateProviderBaseUrl("http://[fe80::1]:8080/v1").ok).toBe(false);
    expect(validateProviderBaseUrl("http://admin:secret@example.com/v1").ok).toBe(false);
    expect(validateProviderBaseUrl("https://openrouter.ai/api/v1").ok).toBe(true);

    const lanGet = await getProviders(
      new NextRequest("http://192.168.1.10:3000/api/providers", {
        headers: { "x-hud-lan-gateway": GATEWAY_SECRET },
      })
    );
    expect(lanGet.status).toBe(403);

    const lanEph = await getEphemeral(
      new NextRequest("http://192.168.1.10:3000/api/dispatch/ephemeral?task_id=abc", {
        headers: { "x-hud-lan-gateway": GATEWAY_SECRET },
      })
    );
    expect(lanEph.status).toBe(403);
  });

  it("executes Built-in Direct API (Gemini x-goog-api-key header + OpenAI-compatible), preserves Zero-SQLite persistence for private bots, and supports Force Kill AbortController", async () => {
    let geminiSawHeaderKey = "";
    let geminiReqUrl = "";

    const server = http.createServer((req, res) => {
      const url = req.url || "";
      let body = "";
      req.on("data", (c) => {
        body += c.toString("utf-8");
      });
      req.on("end", () => {
        if (url.includes(":generateContent")) {
          geminiSawHeaderKey = String(req.headers["x-goog-api-key"] ?? "");
          geminiReqUrl = url;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [{ text: "สรุปแคมเปญการตลาด 3 มุมมองเรียบร้อย" }],
                  },
                },
              ],
            })
          );
          return;
        }
        if (url.startsWith("/private-v1/chat/completions")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: "CONFIDENTIAL-VIP-MEMO-9942: สรุปตารางประชุมลับเฉพาะผู้บริหาร",
                  },
                },
              ],
            })
          );
          return;
        }
        if (url.startsWith("/slow-v1/chat/completions")) {
          // Intentionally hold connection open until client aborts via Force Kill
          req.on("close", () => {
            try {
              res.end();
            } catch {
              // ignore
            }
          });
          return;
        }
        res.writeHead(404);
        res.end("not found");
      });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address() as { port: number };
    const baseOrigin = `http://127.0.0.1:${addr.port}`;

    try {
      // 1) Register Direct API Google Gemini provider
      await postProviders(
        new NextRequest("http://localhost:3000/api/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: "direct-google",
            name: "Google Gemini Direct",
            protocol: "google_gemini",
            execution_mode: "direct_api",
            base_url: `${baseOrigin}/v1beta`,
            api_key: "gem-header-only-secret",
            models: ["gemini-2.5-flash"],
            trusted_local: false,
          }),
        })
      );

      await postBot(
        new NextRequest("http://localhost:3000/api/bots", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            slug: "mkt-direct-bot",
            name: "Marketing Direct Bot",
            team: "marketing",
            model: "direct-google/gemini-2.5-flash",
            local_only: false,
            create_only: true,
          }),
        })
      );

      const d1 = executeDispatch({
        target: "mkt-direct-bot",
        prompt: "ช่วยสรุปจุดขาย 3 ข้อ",
      });
      expect(d1.status).toBe(202);
      expect(d1.payload.execution_mode).toBe("direct_api");
      await waitForDirectApiTask(String(d1.payload.task_id));

      expect(geminiSawHeaderKey).toBe("gem-header-only-secret");
      expect(geminiReqUrl).not.toContain("gem-header-only-secret");

      const db = getDb();
      const t1 = db
        .prepare(`SELECT status FROM agent_tasks WHERE id = ?`)
        .get(String(d1.payload.task_id)) as { status: string };
      expect(t1.status).toBe("completed");
      const tel1 = db
        .prepare(`SELECT speech_summary FROM agent_telemetry WHERE task_id = ? ORDER BY id DESC LIMIT 1`)
        .get(String(d1.payload.task_id)) as { speech_summary: string };
      expect(tel1.speech_summary).toContain("สรุปแคมเปญการตลาด 3 มุมมองเรียบร้อย");

      // 2) Confidential local_only Direct API bot -> ZERO secret prompt/reply in SQLite, readable via Desktop ephemeral endpoint
      await postProviders(
        new NextRequest("http://localhost:3000/api/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: "corp-direct",
            name: "Corp Private Direct",
            protocol: "openai_compatible",
            execution_mode: "direct_api",
            base_url: `${baseOrigin}/private-v1`,
            api_key: "corp-local-key",
            models: ["qwen3-internal"],
            trusted_local: true,
          }),
        })
      );

      await postBot(
        new NextRequest("http://localhost:3000/api/bots", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            slug: "sec-direct-bot",
            name: "Secretary Direct Bot",
            team: "office",
            model: "corp-direct/qwen3-internal",
            local_only: true,
            memory_policy: "zero_memory",
            create_only: true,
          }),
        })
      );

      const d2 = executeDispatch({
        target: "sec-direct-bot",
        prompt: "SECRET-PROMPT-8811 สรุปเมลผู้บริหาร",
      });
      expect(d2.status).toBe(202);
      const privTaskId = String(d2.payload.task_id);
      await waitForDirectApiTask(privTaskId);

      const dumpTasks = JSON.stringify(
        db.prepare(`SELECT * FROM agent_tasks WHERE id = ?`).all(privTaskId)
      );
      const dumpTel = JSON.stringify(
        db.prepare(`SELECT * FROM agent_telemetry WHERE task_id = ?`).all(privTaskId)
      );
      expect(dumpTasks).not.toContain("SECRET-PROMPT-8811");
      expect(dumpTasks).not.toContain("CONFIDENTIAL-VIP-MEMO-9942");
      expect(dumpTel).not.toContain("SECRET-PROMPT-8811");
      expect(dumpTel).not.toContain("CONFIDENTIAL-VIP-MEMO-9942");

      const ephRes = await getEphemeral(
        new NextRequest(`http://localhost:3000/api/dispatch/ephemeral?task_id=${privTaskId}`)
      );
      const ephJson = await ephRes.json();
      expect(ephRes.status).toBe(200);
      expect(ephJson.reply.text).toContain("CONFIDENTIAL-VIP-MEMO-9942");

      // 3) Force Kill aborts in-flight Direct API fetch and preserves status="killed"
      await postProviders(
        new NextRequest("http://localhost:3000/api/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: "slow-direct",
            name: "Slow Direct",
            protocol: "openai_compatible",
            execution_mode: "direct_api",
            base_url: `${baseOrigin}/slow-v1`,
            models: ["slow-model"],
            trusted_local: false,
          }),
        })
      );
      await postBot(
        new NextRequest("http://localhost:3000/api/bots", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            slug: "slow-bot",
            name: "Slow Bot",
            team: "marketing",
            model: "slow-direct/slow-model",
            local_only: false,
            create_only: true,
          }),
        })
      );

      const d3 = executeDispatch({
        target: "slow-bot",
        prompt: "วิเคราะห์ข้อมูลยาว",
      });
      const slowTaskId = String(d3.payload.task_id);
      const killRes = await postTaskAction(
        new NextRequest(`http://localhost:3000/api/tasks/${slowTaskId}/action`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "kill" }),
        }),
        { params: Promise.resolve({ id: slowTaskId }) }
      );
      expect(killRes.status).toBe(200);
      await waitForDirectApiTask(slowTaskId);

      const t3 = db
        .prepare(`SELECT status FROM agent_tasks WHERE id = ?`)
        .get(slowTaskId) as { status: string };
      expect(t3.status).toBe("killed");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("discovers live providers and models connected inside OpenCode Desktop UI (opencode-cli models)", async () => {
    process.env.AGENT_HUD_OPENCODE_MODELS_OUTPUT = [
      "aiva/qwen3.8-flash-next",
      "google/gemini-4-neon",
      "google/gemini-4-carbon",
      "google/gemini-3.8-flash",
      "opencode/deepseek-v4.1-flash-free",
    ].join("\n");

    const mRes = await getModels(new NextRequest("http://localhost:3000/api/models?refresh=1"));
    const mJson = await mRes.json();
    expect(mRes.status).toBe(200);
    expect(mJson.connected_providers).toContain("google");
    expect(mJson.connected_providers).toContain("opencode");
    expect(mJson.providers.google).toContain("google/gemini-4-neon");
    expect(mJson.providers.google).toContain("google/gemini-4-carbon");
    expect(mJson.providers.opencode).toContain("opencode/deepseek-v4.1-flash-free");
    // Connected provider 'google' uses its real live catalog instead of fake hardcoded fallback IDs
    expect(mJson.providers.google).not.toContain("google/gemini-2.5-pro");

    const pRes = await getProviders(new NextRequest("http://localhost:3000/api/providers?refresh=1"));
    const pJson = await pRes.json();
    expect(pRes.status).toBe(200);
    expect(pJson.opencode_live_providers.google).toContain("google/gemini-4-neon");
    expect(pJson.opencode_live_providers.opencode).toContain("opencode/deepseek-v4.1-flash-free");
  });
});
