import { NextRequest, NextResponse } from "next/server";
import { getDb, getHudSnapshot } from "@/lib/db";
import { verifyLanReadOrLoopback } from "@/lib/lan-auth";
import type { AgentName } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const lanDenied = verifyLanReadOrLoopback(req);
  if (lanDenied) return lanDenied;

  const { searchParams } = req.nextUrl;
  const sinceIdRaw = searchParams.get("since_id");
  const agentRaw = searchParams.get("agent");
  const limitRaw = searchParams.get("limit");

  const sinceId = sinceIdRaw ? Number(sinceIdRaw) : 0;
  const agent =
    agentRaw === "antigravity" ||
    agentRaw === "aiva" ||
    agentRaw === "aiva_chief" ||
    agentRaw === "aiva_qa" ||
    agentRaw === "aiva_critic"
      ? (agentRaw as AgentName)
      : undefined;
  const limit = limitRaw ? Number(limitRaw) : 200;

  const db = getDb();
  const snapshot = getHudSnapshot(db, { sinceId, agent, limit });
  return NextResponse.json(snapshot);
}
