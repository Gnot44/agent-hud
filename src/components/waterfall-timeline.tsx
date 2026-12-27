"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  CornerUpRight,
  Eye,
  EyeOff,
  FileCode2,
  GitBranch,
  Globe,
  Layers,
  Loader2,
  Lock,
  RotateCcw,
  ShieldAlert,
  Terminal,
  Wrench,
  XCircle,
} from "lucide-react";
import type { AgentTask, AgentTelemetry, ToolCategory } from "@/lib/types";
import {
  formatLocalTime,
  getProcessTagForTask,
  processTagClass,
  resolveRosterTeamMeta,
  ROLE_BADGE_CLASS,
  ROLE_LABELS,
} from "@/lib/workshop-state";
import { fetchBotsCached } from "@/lib/bots-client-cache";
import { buildCrossTeamHandoffBrief, parseTaskHandoffContext } from "@/lib/handoff-brief";
import { ChangesUndoPanel } from "@/components/phase-a-panels";

interface WaterfallTimelineProps {
  tasks: AgentTask[];
  telemetry?: AgentTelemetry[];
  selectedAgent?: string | null;
}

type TimelineTab = "orders" | "changes";

const TIMELINE_TABS: Array<{ key: TimelineTab; label: string }> = [
  { key: "orders", label: "📋 Work Orders" },
  { key: "changes", label: "🔄 Changes & Undo" },
];

const NOISE_TITLES = new Set([
  "update_steps",
  "update_focus",
  "manage_task",
  "send_message",
]);

function ToolIcon({ category }: { category: ToolCategory }) {
  switch (category) {
    case "file":
      return <FileCode2 className="h-3.5 w-3.5 text-sky-400" />;
    case "network":
      return <Globe className="h-3.5 w-3.5 text-emerald-400" />;
    case "deploy":
      return <GitBranch className="h-3.5 w-3.5 text-violet-400" />;
    case "powershell":
    case "script":
      return <Terminal className="h-3.5 w-3.5 text-amber-400" />;
    default:
      return <Wrench className="h-3.5 w-3.5 text-cyan-400" />;
  }
}

function StatusBadge({ task }: { task: AgentTask }) {
  if (task.status === "awaiting_approval" || task.risk_level === "high") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/50 bg-rose-950/70 px-1.5 py-0.5 text-[10px] font-bold text-rose-300">
        <ShieldAlert className="h-3 w-3" />
        {task.status === "awaiting_approval" ? "APPROVAL" : "HIGH RISK"}
      </span>
    );
  }
  if (task.status === "running") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-cyan-500/50 bg-cyan-950/70 px-1.5 py-0.5 text-[10px] font-bold text-cyan-300">
        <Loader2 className="h-3 w-3 animate-spin" />
        RUNNING
      </span>
    );
  }
  if (task.status === "failed" || task.status === "killed" || task.status === "rejected") {
    return (
      <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-950/50 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-rose-300">
        <XCircle className="h-3 w-3" />
        {task.status}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-950/40 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
      <CheckCircle2 className="h-3 w-3" />
      DONE
    </span>
  );
}

export function WaterfallTimeline({
  tasks,
  telemetry,
  selectedAgent,
}: WaterfallTimelineProps) {
  const [hideNoise, setHideNoise] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [tab, setTab] = useState<TimelineTab>("orders");
  const [preferredMarketingBot, setPreferredMarketingBot] = useState("marketing-strategist");
  const [botModels, setBotModels] = useState<Record<string, string>>({});
  const [botTeams, setBotTeams] = useState<Record<string, string>>({});
  const [roleModels, setRoleModels] = useState<Record<string, string>>({});

  // Map completed task_id -> latest non-private dialogue stdout/summary (plus recorded model)
  // so Work Orders "ส่งต่อ" passes the bot's actual verified answer and cards show the real model.
  const { replyByTaskId, modelByTaskId } = useMemo(() => {
    const map = new Map<string, string>();
    const modelMap = new Map<string, string>();
    if (!Array.isArray(telemetry)) return { replyByTaskId: map, modelByTaskId: modelMap };
    for (const item of telemetry) {
      if (!item.task_id) continue;
      const raw = item.raw_payload as Record<string, unknown>;
      if (typeof raw?.model === "string" && raw.model.trim()) {
        modelMap.set(item.task_id, raw.model.trim());
      }
      if (item.raw_payload?.is_private === true) continue;
      if (typeof raw.stdout === "string" && raw.stdout.trim()) {
        map.set(item.task_id, raw.stdout);
      } else if (item.event_type === "dialogue" && item.speech_summary?.trim() && !map.has(item.task_id)) {
        map.set(item.task_id, item.speech_summary);
      }
    }
    return { replyByTaskId: map, modelByTaskId: modelMap };
  }, [telemetry]);

  // 1-Click Handoff + Bot/Model attribution: resolve roster teams & models and saved role models.
  useEffect(() => {
    let cancelled = false;
    const refreshMeta = () => {
      fetchBotsCached()
        .then((data) => {
          if (cancelled) return;
          const list = Array.isArray(data.bots) ? data.bots : [];
          const marketingSlugs: string[] = [];
          const nextTeams: Record<string, string> = {};
          const nextModels: Record<string, string> = {};
          for (const b of list) {
            if (typeof b !== "object" || b === null) continue;
            const obj = b as {
              slug?: string;
              team?: string;
              color?: string;
              hat?: string;
              skills?: unknown;
              model?: string;
            };
            if (typeof obj.slug !== "string" || !obj.slug) continue;
            const meta = resolveRosterTeamMeta({
              slug: obj.slug,
              team: typeof obj.team === "string" ? obj.team : undefined,
              color: typeof obj.color === "string" ? obj.color : undefined,
              hat: typeof obj.hat === "string" ? obj.hat : undefined,
              skills: Array.isArray(obj.skills) ? (obj.skills as string[]) : undefined,
            });
            nextTeams[obj.slug] = meta.team;
            if (typeof obj.model === "string" && obj.model) {
              nextModels[obj.slug] = obj.model;
            }
            if (meta.team === "marketing") marketingSlugs.push(obj.slug);
          }
          setBotTeams(nextTeams);
          setBotModels(nextModels);
          const target = marketingSlugs.includes("marketing-strategist")
            ? "marketing-strategist"
            : (marketingSlugs[0] ?? "marketing-strategist");
          setPreferredMarketingBot(target);
        })
        .catch(() => {});
      fetch("/api/models", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: unknown) => {
          if (cancelled || !d || typeof d !== "object") return;
          const saved = (d as { saved?: Record<string, string> }).saved;
          if (saved && typeof saved === "object") setRoleModels(saved);
        })
        .catch(() => {});
    };
    refreshMeta();
    window.addEventListener("agent-hud:bots-updated", refreshMeta);
    return () => {
      cancelled = true;
      window.removeEventListener("agent-hud:bots-updated", refreshMeta);
    };
  }, []);

  const { visible, hiddenCount } = useMemo(() => {
    const filtered = hideNoise
      ? tasks.filter(
          (t) =>
            !NOISE_TITLES.has(t.title.trim().toLowerCase()) ||
            t.risk_level !== "low" ||
            t.status === "awaiting_approval"
        )
      : tasks;
    return {
      visible: filtered.slice(0, 60),
      hiddenCount: Math.max(0, tasks.length - filtered.length),
    };
  }, [tasks, hideNoise]);

  const liveTask = useMemo(
    () =>
      tasks.find(
        (t) => t.status === "awaiting_approval" || t.status === "running"
      ) ?? null,
    [tasks]
  );
  const doneCount = useMemo(
    () => tasks.filter((t) => t.status === "completed").length,
    [tasks]
  );

  return (
    <div className="flex h-full flex-col rounded-xl border border-slate-700/80 bg-[#0F1624] p-3 shadow-lg">
      <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-cyan-400" />
          <h2 className="text-xs font-bold tracking-wider text-slate-200 uppercase">
            Work Orders
          </h2>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
            {visible.length}
          </span>
        </div>

        {tab === "orders" && (
          <button
            type="button"
            onClick={() => setHideNoise((v) => !v)}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] font-medium text-slate-300 hover:border-cyan-500/50 hover:text-cyan-200"
            title="ซ่อน/แสดงงานระบบภายใน เช่น update_steps, update_focus"
          >
            {hideNoise ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            {hideNoise ? `Clean (${hiddenCount} hidden)` : "Showing All"}
          </button>
        )}
      </div>

      {/* Phase F: 2-tab switcher — Bots moved to Team Bots Studio, Routines to its own section */}
      <div className="mb-2 flex shrink-0 gap-1">
        {TIMELINE_TABS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold transition-colors ${
              tab === key
                ? "border-cyan-500/60 bg-cyan-950/70 text-cyan-200"
                : "border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-600 hover:text-slate-200"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "changes" && <ChangesUndoPanel selectedAgent={selectedAgent} />}

      {tab === "orders" && (
      <>
      {/* Phase F: 1-line status strip (no redundant "กำลังทำ" — Active Workers Bar owns that) */}
      <div className="mb-2 shrink-0 truncate rounded-md border border-slate-800 bg-slate-900/70 px-2 py-1 text-[10px] font-semibold">
        {liveTask ? (
          <span className="inline-flex items-center gap-1.5 text-cyan-300">
            <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-cyan-400" />
            งาน Active: [{liveTask.bot_id ? `@${liveTask.bot_id}` : ROLE_LABELS[liveTask.executor]}] {liveTask.title}
          </span>
        ) : (
          <span className="text-emerald-300">
            ✓ เสร็จทั้งหมด ({doneCount} DONE) — ไม่มีงานค้าง
          </span>
        )}
      </div>

      {visible.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-1.5 text-center text-xs text-slate-500">
          <Wrench className="h-5 w-5 text-slate-600" />
          <p>ยังไม่มีใบงานหลักในคิว</p>
          <p className="text-[11px] text-slate-600">
            กด &ldquo;Simulate Scenario&rdquo; หรือสั่งงาน Antigravity / AIVA ได้เลย
          </p>
        </div>
      ) : (
        <div className="flex-1 space-y-2 overflow-y-auto pr-1">
          {visible.map((task) => {
            const isExpanded = expandedId === task.id;
            // Metadata-Only privacy: Chief tasks store no payload — the payload drawer stays closed
            const isMetadataOnly =
              task.executor === "aiva_chief" && !task.command_payload;
            const ts = formatLocalTime(task.started_at);
            // 1-Click Cross-Team Handoff: dispatch this completed work order to the
            // @bot Quick Dispatch bar with the project folder auto-selected.
            const fireHandoff = () => {
              const ctx = parseTaskHandoffContext(task, replyByTaskId.get(task.id));
              const sourceLabel = task.bot_id
                ? `@${task.bot_id}`
                : ROLE_LABELS[task.executor];
              window.dispatchEvent(
                new CustomEvent("agent-hud:prefill-dispatch", {
                  detail: {
                    target: preferredMarketingBot,
                    projectName: ctx.projectName,
                    workingDir: ctx.workingDirHint,
                    sourceLabel,
                    featureTitle: ctx.featureTitle,
                    technicalSummary: ctx.technicalSummary,
                    isPrivate: ctx.isPrivate,
                    prompt: buildCrossTeamHandoffBrief({
                      sourceLabel,
                      targetBotSlug: preferredMarketingBot,
                      projectName: ctx.projectName,
                      featureTitle: ctx.featureTitle,
                      technicalSummary: ctx.technicalSummary,
                      isPrivate: ctx.isPrivate,
                    }),
                  },
                })
              );
            };
            return (
              <div
                key={task.id}
                className={`rounded-lg border transition-colors ${
                  task.risk_level === "high" || task.status === "awaiting_approval"
                    ? "border-rose-500/50 bg-rose-950/20"
                    : task.status === "running"
                      ? "border-cyan-500/40 bg-slate-900/90"
                      : "border-slate-800 bg-slate-900/60 hover:border-slate-700"
                }`}
              >
                <button
                  type="button"
                  onClick={() => setExpandedId(isExpanded ? null : task.id)}
                  className="flex w-full items-start gap-2 p-2 text-left"
                >
                  <div className="mt-0.5 shrink-0">
                    <ToolIcon category={task.tool_category} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-xs font-semibold text-slate-100">
                        {task.title}
                      </span>
                      <StatusBadge task={task} />
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
                      {(() => {
                        if (task.bot_id) {
                          const team =
                            botTeams[task.bot_id] ??
                            resolveRosterTeamMeta({ slug: task.bot_id }).team;
                          const badgeCls =
                            team === "marketing"
                              ? "border-pink-500/45 bg-pink-950/55 text-pink-200"
                              : team === "office"
                                ? "border-emerald-500/45 bg-emerald-950/55 text-emerald-200"
                                : team === "command"
                                  ? "border-sky-500/45 bg-sky-950/55 text-sky-200"
                                  : "border-cyan-500/45 bg-cyan-950/55 text-cyan-200";
                          return (
                            <span
                              className={`rounded border px-1.5 py-0.2 font-mono font-bold uppercase ${badgeCls}`}
                            >
                              @{task.bot_id}
                            </span>
                          );
                        }
                        return (
                          <span
                            className={`rounded border px-1.5 py-0.2 font-mono font-bold uppercase ${ROLE_BADGE_CLASS[task.executor]}`}
                          >
                            {ROLE_LABELS[task.executor]}
                          </span>
                        );
                      })()}
                      {(() => {
                        const taskModel =
                          modelByTaskId.get(task.id) ??
                          (task.bot_id
                            ? (roleModels[`bot:${task.bot_id}`] ?? botModels[task.bot_id])
                            : task.executor === "aiva" ||
                                task.executor === "aiva_qa" ||
                                task.executor === "aiva_critic"
                              ? roleModels[task.executor]
                              : undefined);
                        if (!taskModel) return null;
                        return (
                          <span
                            className="rounded border border-violet-500/35 bg-violet-950/55 px-1.5 py-0.2 font-mono text-[9px] font-semibold text-violet-200"
                            title={`โมเดลของใบงานนี้: ${taskModel}`}
                          >
                            {taskModel}
                          </span>
                        );
                      })()}
                      <span
                        className={`rounded border px-1 py-0.2 font-mono text-[9px] font-bold uppercase ${processTagClass(getProcessTagForTask(task))}`}
                      >
                        {getProcessTagForTask(task)}
                      </span>
                      {isMetadataOnly && (
                        <span
                          className="inline-flex items-center gap-0.5 rounded border border-amber-500/50 bg-amber-950/60 px-1 py-0.2 font-mono text-[9px] font-bold text-amber-300"
                          title="Metadata-Only: OpenCode Desktop commands & payloads are never stored"
                        >
                          <Lock className="h-2.5 w-2.5" />
                          METADATA-ONLY
                        </span>
                      )}
                      <span className="rounded bg-slate-800/90 px-1.5 py-0.2 font-mono uppercase text-slate-300">
                        {task.tool_category}
                      </span>
                      <span className="inline-flex items-center gap-0.5 font-mono">
                        <Clock className="h-2.5 w-2.5" />
                        {ts}
                      </span>
                      {task.duration_ms != null && (
                        <span className="font-mono text-slate-500">
                          {task.duration_ms}ms
                        </span>
                      )}
                      {task.status === "failed" && task.bot_id && !isMetadataOnly && (
                        <span
                          role="button"
                          tabIndex={0}
                          onClick={(e) => {
                            e.stopPropagation();
                            const rawCmd = (task.command_payload || task.title || "").trim();
                            window.dispatchEvent(
                              new CustomEvent("agent-hud:prefill-dispatch", {
                                detail: {
                                  target: task.bot_id,
                                  prompt: rawCmd.startsWith("@")
                                    ? rawCmd
                                    : `@${task.bot_id} ${rawCmd}`,
                                },
                              })
                            );
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.stopPropagation();
                            }
                          }}
                          title="ส่งคำสั่งนี้กลับไปที่ช่อง Quick Dispatch เพื่อตรวจสอบ/สลับโมเดลแล้วลองใหม่"
                          className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-amber-500/50 bg-amber-950/60 px-1.5 py-0.2 text-[9px] font-bold text-amber-200 hover:bg-amber-900/60"
                        >
                          <RotateCcw className="h-2.5 w-2.5" />
                          ลองใหม่
                        </span>
                      )}
                      {task.status === "completed" && (
                        <span
                          role="button"
                          tabIndex={0}
                          onClick={(e) => {
                            e.stopPropagation();
                            fireHandoff();
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.stopPropagation();
                              e.preventDefault();
                              fireHandoff();
                            }
                          }}
                          title="ส่งต่อใบงานนี้ไปยังช่อง @bot Quick Dispatch ด้านล่าง พร้อมเลือกโฟลเดอร์โปรเจกต์อัตโนมัติ"
                          className="inline-flex cursor-pointer items-center gap-0.5 rounded border border-pink-500/40 bg-pink-950/50 px-1.5 py-0.2 text-[9px] font-bold text-pink-200 hover:bg-pink-900/50"
                        >
                          <CornerUpRight className="h-2.5 w-2.5" />
                          ส่งต่อ
                        </span>
                      )}
                      {task.command_payload && (
                        <span className="ml-auto text-slate-500">
                          {isExpanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                        </span>
                      )}
                    </div>
                  </div>
                </button>

                {isExpanded && task.command_payload && (
                  <div className="border-t border-slate-800/90 px-2.5 py-2">
                    <pre className="max-h-24 overflow-x-auto whitespace-pre-wrap rounded bg-slate-950/90 p-2 font-mono text-[10px] text-cyan-200">
                      {task.command_payload}
                    </pre>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      </>
      )}
    </div>
  );
}
