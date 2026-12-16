"use client";

import React from "react";
import {
  Activity,
  CheckCircle2,
  Filter,
  Folder,
  Lock,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import type { AgentName, MissionStep } from "@/lib/types";
import {
  processTagClass,
  ROLE_LABELS,
  type MissionOverallStatus,
  type MissionSummary,
} from "@/lib/workshop-state";

const STATUS_BADGE: Record<
  MissionOverallStatus,
  { dot: string; cls: string; Icon: React.ElementType }
> = {
  awaiting_approval: {
    dot: "bg-rose-400 animate-pulse",
    cls: "border-rose-500/60 bg-rose-950/70 text-rose-200",
    Icon: ShieldAlert,
  },
  in_progress: {
    dot: "bg-cyan-400 animate-pulse",
    cls: "border-cyan-500/60 bg-cyan-950/70 text-cyan-200",
    Icon: Activity,
  },
  completed: {
    dot: "bg-emerald-400",
    cls: "border-emerald-500/50 bg-emerald-950/60 text-emerald-200",
    Icon: CheckCircle2,
  },
  failed: {
    dot: "bg-rose-500",
    cls: "border-rose-500/60 bg-rose-950/70 text-rose-200",
    Icon: XCircle,
  },
  idle: {
    dot: "bg-slate-400",
    cls: "border-slate-600/60 bg-slate-900/70 text-slate-300",
    Icon: Activity,
  },
};

const AGENT_PILL: Record<AgentName, string> = {
  antigravity: "border-sky-500/40 bg-sky-950/60 text-sky-200",
  aiva: "border-violet-500/40 bg-violet-950/60 text-violet-200",
  aiva_chief: "border-cyan-500/40 bg-cyan-950/60 text-amber-200",
  aiva_qa: "border-emerald-500/40 bg-emerald-950/60 text-emerald-200",
  aiva_critic: "border-fuchsia-500/40 bg-fuchsia-950/60 text-fuchsia-200",
};

const STEP_DOT: Record<MissionStep["status"], string> = {
  pending: "bg-slate-700",
  in_progress: "bg-cyan-400 animate-pulse",
  done: "bg-emerald-400",
  skipped: "bg-slate-600/50",
  failed: "bg-rose-500",
};

interface MissionStatusBarProps {
  summary: MissionSummary;
  selectedAgent: AgentName | null;
}

export function MissionStatusBar({
  summary,
  selectedAgent,
}: MissionStatusBarProps) {
  const badge = STATUS_BADGE[summary.overallStatus];
  // Hide the stale step counter/dots while new work runs on an already-completed plan
  // (never show a contradictory "IN PROGRESS 3/3 ขั้น" with all-green dots).
  const showSteps =
    summary.stepsTotal > 0 &&
    !(summary.overallStatus === "in_progress" && summary.stepsDone === summary.stepsTotal);
  return (
    <section
      aria-label="mission-status-bar"
      className="flex h-11 shrink-0 items-center gap-3 overflow-hidden rounded-xl border border-slate-700/80 bg-[#0F1624] px-3 shadow-lg"
    >
      {/* Left: overall mission status + progress count */}
      <div
        className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-bold tracking-wide ${badge.cls}`}
      >
        <span className={`h-2 w-2 rounded-full ${badge.dot}`} />
        <badge.Icon className="h-3.5 w-3.5" />
        {summary.overallLabel}
        {showSteps && (
          <span className="rounded bg-slate-950/70 px-1.5 py-0.5 font-mono text-[10px] font-semibold">
            {summary.stepsDone}/{summary.stepsTotal} ขั้น
          </span>
        )}
      </div>

      {/* Project Pill: only when NO actor is active — active actors already render their
          inline [project 🔒] tag inside their own pill, so a standalone pill would be a
          redundant duplicate (e.g. triple "office-ops" in solo-Chief mode) */}
      {summary.activeProject && summary.activeActors.length === 0 && (
        <div
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-950/60 px-2 py-1 text-[10px] font-semibold text-cyan-200"
          title={`Project: ${summary.activeProject}${summary.activeProjectPrivate ? " • Metadata-Only (payloads are never stored)" : ""}`}
        >
          <Folder className="h-3 w-3 shrink-0 text-cyan-300" />
          <span className="max-w-28 truncate font-mono">{summary.activeProject}</span>
          {summary.activeProjectPrivate && (
            <span className="inline-flex items-center gap-0.5 rounded border border-amber-500/50 bg-amber-950/70 px-1 py-px text-[9px] font-bold text-amber-300">
              <Lock className="h-2.5 w-2.5" />
              PRIVATE
            </span>
          )}
        </div>
      )}

      {/* Center: active step / focus + who is doing what + step progress dots */}
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span
          className="min-w-0 truncate text-[11px] text-slate-300"
          title={summary.currentProcessLabel}
        >
          {summary.currentProcessLabel === summary.overallLabel
            ? summary.overallStatus === "completed"
              ? "งานล่าสุดเสร็จสิ้นเรียบร้อย — พร้อมรับคำสั่งถัดไป"
              : "ทุกบทบาทสแตนด์บาย — พร้อมรับคำสั่งจาก Antigravity หรือ OpenCode Desktop"
            : summary.currentProcessLabel}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          {summary.activeActors.map((actor) => (
            <span
              key={actor.agent}
              title={`${actor.label}: ${actor.summary}`}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9px] font-bold tracking-wide ${AGENT_PILL[actor.agent]}`}
            >
              {actor.label}
              {actor.projectName && (
                <span
                  className="inline-flex items-center gap-0.5 rounded border border-slate-500/40 bg-slate-950/70 px-1 font-mono text-[8px] font-semibold text-slate-300"
                  title={`Project: ${actor.projectName}${actor.isPrivate ? " • Metadata-Only (payloads are never stored)" : ""}`}
                >
                  {actor.projectName}
                  {actor.isPrivate && <Lock className="h-2 w-2 text-amber-300" />}
                </span>
              )}
              <span
                className={`rounded border px-1 py-px font-mono ${processTagClass(actor.processTag)}`}
              >
                {actor.processTag}
              </span>
            </span>
          ))}
        </div>
        {showSteps && summary.steps.length > 0 && (
          <span className="ml-1 flex shrink-0 items-center gap-1">
            {summary.steps.map((step, i) => (
              <span
                key={`${i}-${step.title}`}
                title={`${i + 1}. [${step.status}] ${step.title}`}
                className={`h-2 w-2 rounded-full ${STEP_DOT[step.status]}`}
              />
            ))}
          </span>
        )}
      </div>

      {/* Right: active filter warning */}
      {selectedAgent && (
        <span className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-amber-500/50 bg-amber-950/50 px-2 py-1 text-[10px] font-semibold text-amber-200">
          <Filter className="h-3 w-3" />
          กำลังกรอง: {ROLE_LABELS[selectedAgent]}
        </span>
      )}
    </section>
  );
}