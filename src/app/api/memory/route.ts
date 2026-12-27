import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { rejectIfLanRequest } from "@/lib/lan-auth";
import { verifyLocalMutationRequest } from "@/lib/request-guard";
import { listBots, resolveBotsRoot, scanForInjection } from "@/lib/bots";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const MAX_BYTES = 2048;
const MAX_CONTENT_LINES = 15;
// QA/Critic roles run zero-memory (fresh archived sessions, no memory files)
const ZERO_MEMORY_ROLES = new Set(["qa", "aiva_qa", "critic", "aiva_critic"]);

const WINDOWS_RESERVED = new Set([
  "con", "prn", "aux", "nul",
  "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9",
  "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
]);

type Scope = "project" | "bot";

function memoryRoot(): string {
  const override = process.env.AGENT_HUD_MEMORY_ROOT?.trim();
  if (override) return override;
  return path.join(os.homedir(), ".gemini", "memory");
}

function scopeDir(scope: Scope): string {
  return path.join(memoryRoot(), scope === "project" ? "projects" : "bots");
}

function fileNameFor(scope: Scope): string {
  return scope === "project" ? "builder-lessons.md" : "MEMORY.md";
}

function validateSlug(raw: string): string | null {
  const slug = raw.trim();
  if (!slug || !SLUG_RE.test(slug)) return null;
  // Reject Windows reserved device names (case-insensitive, with or without extension)
  const base = slug.split(".")[0].toLowerCase();
  if (WINDOWS_RESERVED.has(base)) return null;
  return slug;
}

function resolveScopedFile(scope: Scope, slug: string): string | null {
  const root = scopeDir(scope);
  const target = path.join(root, slug, fileNameFor(scope));
  // Defense in depth: resolved path must stay inside the memory root
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(target);
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + path.sep)) {
    return null;
  }
  return target;
}

function countContentLines(content: string): number {
  return content
    .split(/\r?\n/)
    .filter((line) => {
      const t = line.trim();
      return t !== "" && !t.startsWith("#");
    }).length;
}

function zeroMemoryDenied(role: unknown): NextResponse | null {
  if (typeof role === "string" && ZERO_MEMORY_ROLES.has(role.trim().toLowerCase())) {
    return NextResponse.json(
      { error: "Zero-memory role (qa/critic) has no memory files" },
      { status: 400 }
    );
  }
  return null;
}

/**
 * Phase F: per-bot Zero-Memory lock — bots with `memory_policy: zero_memory`
 * (e.g. auditor/QA presets) reject memory writes, matching the core QA/Critic
 * Zero-Memory rule.
 */
function zeroMemoryBotDenied(slug: string): NextResponse | null {
  try {
    const { root } = resolveBotsRoot();
    const bot = listBots(root).find((b) => b.slug === slug);
    if (bot?.memory_policy === "zero_memory") {
      return NextResponse.json(
        { error: "Zero-memory bot has no memory files" },
        { status: 400 }
      );
    }
  } catch {
    // Bots root unavailable: allow (file-level validation still applies)
  }
  return null;
}

export async function GET(req: NextRequest) {
  const lanBlocked = rejectIfLanRequest(req);
  if (lanBlocked) return lanBlocked;

  const scopeRaw = req.nextUrl.searchParams.get("scope")?.trim().toLowerCase();
  const slugRaw = req.nextUrl.searchParams.get("slug")?.trim() ?? "";
  const roleDenied = zeroMemoryDenied(req.nextUrl.searchParams.get("role"));
  if (roleDenied) return roleDenied;

  if (scopeRaw !== "project" && scopeRaw !== "bot") {
    return NextResponse.json(
      { error: "scope must be 'project' or 'bot'" },
      { status: 400 }
    );
  }
  const scope: Scope = scopeRaw;

  // List mode: no slug -> list available slugs under the scope directory
  // Only include slugs whose memory file actually exists and has > 0 bytes.
  if (!slugRaw) {
    const dir = scopeDir(scope);
    const targetName = fileNameFor(scope);
    let slugs: string[] = [];
    try {
      slugs = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((e) => {
          if (!e.isDirectory()) return false;
          try {
            const st = fs.statSync(path.join(dir, e.name, targetName));
            return st.isFile() && st.size > 0;
          } catch {
            return false;
          }
        })
        .map((e) => e.name)
        .sort();
    } catch {
      slugs = [];
    }
    return NextResponse.json({ scope, slugs });
  }

  const slug = validateSlug(slugRaw);
  if (!slug) {
    return NextResponse.json({ error: "Invalid slug" }, { status: 400 });
  }

  const file = resolveScopedFile(scope, slug);
  if (!file) {
    return NextResponse.json({ error: "Invalid slug" }, { status: 400 });
  }

  let exists = false;
  let content = "";
  try {
    content = fs.readFileSync(file, "utf-8");
    exists = true;
  } catch {
    exists = false;
  }

  return NextResponse.json({
    scope,
    slug,
    file: fileNameFor(scope),
    exists,
    content: exists ? content : "",
  });
}

export async function POST(req: NextRequest) {
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  let body: {
    scope?: string;
    slug?: string;
    content?: string;
    role?: string;
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const roleDenied = zeroMemoryDenied(body.role);
  if (roleDenied) return roleDenied;

  const scopeRaw = String(body.scope ?? "").trim().toLowerCase();
  if (scopeRaw !== "project" && scopeRaw !== "bot") {
    return NextResponse.json(
      { error: "scope must be 'project' or 'bot'" },
      { status: 400 }
    );
  }
  const scope: Scope = scopeRaw;

  const slug = validateSlug(String(body.slug ?? ""));
  if (!slug) {
    return NextResponse.json({ error: "Invalid slug" }, { status: 400 });
  }

  if (scope === "bot") {
    const botDenied = zeroMemoryBotDenied(slug);
    if (botDenied) return botDenied;
  }

  const file = resolveScopedFile(scope, slug);
  if (!file) {
    return NextResponse.json({ error: "Invalid slug" }, { status: 400 });
  }

  const content = typeof body.content === "string" ? body.content : "";
  const bytes = Buffer.byteLength(content, "utf-8");
  if (bytes > MAX_BYTES) {
    return NextResponse.json(
      { error: `content exceeds ${MAX_BYTES} bytes` },
      { status: 400 }
    );
  }
  const lineCount = countContentLines(content);
  if (lineCount > MAX_CONTENT_LINES) {
    return NextResponse.json(
      { error: `content exceeds ${MAX_CONTENT_LINES} bullet/non-header lines` },
      { status: 400 }
    );
  }

  const reasons = scanForInjection(content);
  if (reasons.length > 0) {
    return NextResponse.json({ error: "unsafe_memory_content", reasons }, { status: 400 });
  }

  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, "utf-8");
  } catch {
    return NextResponse.json(
      { error: "Failed to write memory file" },
      { status: 500 }
    );
  }

  return NextResponse.json({ ok: true, scope, slug, bytes, lines: lineCount });
}

export async function DELETE(req: NextRequest) {
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  const scopeRaw = req.nextUrl.searchParams.get("scope")?.trim().toLowerCase();
  const slugRaw = req.nextUrl.searchParams.get("slug")?.trim() ?? "";
  const roleDenied = zeroMemoryDenied(req.nextUrl.searchParams.get("role"));
  if (roleDenied) return roleDenied;

  if (scopeRaw !== "project" && scopeRaw !== "bot") {
    return NextResponse.json(
      { error: "scope must be 'project' or 'bot'" },
      { status: 400 }
    );
  }
  const scope: Scope = scopeRaw;

  const slug = validateSlug(slugRaw);
  if (!slug) {
    return NextResponse.json({ error: "Invalid slug" }, { status: 400 });
  }

  const file = resolveScopedFile(scope, slug);
  if (!file) {
    return NextResponse.json({ error: "Invalid slug" }, { status: 400 });
  }

  let cleared = false;
  try {
    if (fs.existsSync(file)) {
      fs.unlinkSync(file);
      cleared = true;
    }
    try {
      fs.rmdirSync(path.dirname(file));
    } catch {
      // Directory missing or non-empty — leave intact safely
    }
  } catch {
    return NextResponse.json(
      { error: "Failed to clear memory file" },
      { status: 500 }
    );
  }

  return NextResponse.json({ ok: true, scope, slug, cleared });
}