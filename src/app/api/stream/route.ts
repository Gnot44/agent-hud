import { NextRequest } from "next/server";
import { getDb, getHudSnapshot } from "@/lib/db";
import { verifyLanReadOrLoopback } from "@/lib/lan-auth";
import type { AgentName } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const lanDenied = verifyLanReadOrLoopback(req);
  if (lanDenied) return lanDenied;

  const agentRaw = req.nextUrl.searchParams.get("agent");
  const agent =
    agentRaw === "antigravity" ||
    agentRaw === "aiva" ||
    agentRaw === "aiva_chief" ||
    agentRaw === "aiva_qa" ||
    agentRaw === "aiva_critic"
      ? (agentRaw as AgentName)
      : undefined;

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    start(controller) {
      let lastSignature = "";
      let closed = false;

      const push = () => {
        if (closed) return;
        try {
          const db = getDb();
          const snap = getHudSnapshot(db, { agent, limit: 200 });
          // Include every agent's status + last_seen_at so Chief/QA/Critic-only updates push immediately
          const topMission = snap.missions?.[0];
          const sig = [
            snap.maxTelemetryId,
            snap.tasks.length,
            snap.tasks[0]?.status ?? "",
            snap.missions?.length ?? 0,
            topMission?.id ?? "",
            topMission?.status ?? "",
            topMission?.current_step ?? 0,
            topMission?.step_label ?? "",
            topMission?.finished_at ?? "",
            snap.heartbeats.antigravity.status,
            snap.heartbeats.antigravity.last_seen_at,
            snap.heartbeats.aiva.status,
            snap.heartbeats.aiva.last_seen_at,
            snap.heartbeats.aiva_chief.status,
            snap.heartbeats.aiva_chief.last_seen_at,
            snap.heartbeats.aiva_qa.status,
            snap.heartbeats.aiva_qa.last_seen_at,
            snap.heartbeats.aiva_critic.status,
            snap.heartbeats.aiva_critic.last_seen_at,
          ].join(":");
          if (sig !== lastSignature) {
            lastSignature = sig;
            controller.enqueue(
              encoder.encode(`event: snapshot\ndata: ${JSON.stringify(snap)}\n\n`)
            );
          }
        } catch {
          // keep SSE alive on transient read contention
        }
      };

      push();
      const timer = setInterval(push, 750);
      // SSE keepalive: mobile Wi-Fi/NAT drops idle sockets — comment ping every 15s
      const keepAliveTimer = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(": keepalive\n\n"));
        } catch {
          // stream already closed
        }
      }, 15000);

      req.signal.addEventListener("abort", () => {
        closed = true;
        clearInterval(timer);
        clearInterval(keepAliveTimer);
        try {
          controller.close();
        } catch {
          // already closed
        }
      });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
