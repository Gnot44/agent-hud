import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { rejectIfLanRequest } from "@/lib/lan-auth";
import { isPrivateTarget } from "@/lib/privacy";
import { verifyLocalMutationRequest } from "@/lib/request-guard";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_KEEP = 200;
const RECENT_LIMIT = 50;

function clampStr(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

export async function GET(req: NextRequest) {
  const lanBlocked = rejectIfLanRequest(req);
  if (lanBlocked) return lanBlocked;

  const db = getDb();

  const summaryRows = db
    .prepare(
      `SELECT role, AVG(score) AS avg_score, COUNT(*) AS cnt
       FROM agent_scores GROUP BY role ORDER BY role`
    )
    .all() as Array<{ role: string; avg_score: number; cnt: number }>;
  const summary: Record<string, { avgScore: number; count: number }> = {};
  for (const r of summaryRows) {
    summary[String(r.role)] = {
      avgScore: Math.round(Number(r.avg_score) * 10) / 10,
      count: Number(r.cnt),
    };
  }

  const recentRows = db
    .prepare(
      `SELECT id, task_id, role, bot_id, project_name, model, score, note, is_private, created_at
       FROM agent_scores ORDER BY id DESC LIMIT ?`
    )
    .all(RECENT_LIMIT) as Array<Record<string, unknown>>;

  return NextResponse.json({
    summary,
    recent: recentRows.map((r) => ({
      id: Number(r.id),
      task_id: r.task_id ? String(r.task_id) : null,
      role: String(r.role),
      bot_id: r.bot_id ? String(r.bot_id) : null,
      project_name: r.project_name ? String(r.project_name) : null,
      model: r.model ? String(r.model) : null,
      score: Number(r.score),
      note: String(r.note ?? ""),
      is_private: Number(r.is_private) === 1,
      created_at: String(r.created_at),
    })),
  });
}

export async function POST(req: NextRequest) {
  const denied = verifyLocalMutationRequest(req);
  if (denied) return denied;

  let body: {
    role?: string;
    bot_id?: string | null;
    project_name?: string | null;
    working_dir?: string | null;
    model?: string | null;
    score?: number;
    note?: string;
    task_id?: string | null;
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const role = String(body.role ?? "").trim();
  if (!role || role.length > 120) {
    return NextResponse.json(
      { error: "role must be a non-empty string (max 120 chars)" },
      { status: 400 }
    );
  }

  const scoreNum = Number(body.score);
  if (!Number.isFinite(scoreNum) || !Number.isInteger(scoreNum) || scoreNum < 0 || scoreNum > 100) {
    return NextResponse.json(
      { error: "score must be an integer between 0 and 100" },
      { status: 400 }
    );
  }

  const noteRaw = typeof body.note === "string" ? body.note : "";
  // Privacy choke point: private targets persist an EMPTY note (metadata-only row)
  const isPrivate = isPrivateTarget(
    typeof body.working_dir === "string" ? body.working_dir : null,
    noteRaw
  ).isPrivate;
  const note = isPrivate ? "" : noteRaw.slice(0, 2000);

  const db = getDb();
  const result = db
    .prepare(
      `INSERT INTO agent_scores
         (task_id, role, bot_id, project_name, model, score, note, is_private, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      clampStr(body.task_id, 64),
      role.slice(0, 120),
      clampStr(body.bot_id, 120),
      clampStr(body.project_name, 180),
      clampStr(body.model, 120),
      scoreNum,
      note,
      isPrivate ? 1 : 0,
      new Date().toISOString()
    );

  // Self-prune: keep only the newest MAX_KEEP score rows (no FK, safe to delete)
  db.prepare(
    `DELETE FROM agent_scores
     WHERE id NOT IN (
       SELECT id FROM agent_scores ORDER BY id DESC LIMIT ?
     )`
  ).run(MAX_KEEP);

  return NextResponse.json({
    ok: true,
    id: Number(result.lastInsertRowid),
    is_private: isPrivate,
  });
}