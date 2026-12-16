"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CornerUpRight, Lock, Send, Terminal } from "lucide-react";
import type { AgentName, AgentTelemetry } from "@/lib/types";
import { buildCrossTeamHandoffBrief } from "@/lib/handoff-brief";
import {
  chiefProcessTagForActivity,
  formatLocalTime,
  processTagClass,
  resolveRosterTeamMeta,
  ROLE_LABELS,
  type MissionSummary,
} from "@/lib/workshop-state";

interface SplitTerminalProps {
  telemetry: AgentTelemetry[];
  summary: MissionSummary;
  selectedAgent?: AgentName | null;
}

type LogTab = "feed" | "clean" | "alerts" | "all";

const FEED_EVENTS = new Set(["handoff", "dialogue", "rule_alert", "approval_req", "error"]);
const BOOKKEEPING_NOISE = new Set(["update_steps", "update_focus", "manage_task", "send_message"]);

function isTeamFeedEvent(item: AgentTelemetry): boolean {
  const summary = (item.speech_summary || "").trim();
  if (BOOKKEEPING_NOISE.has(summary)) return false;
  return FEED_EVENTS.has(item.event_type) || item.raw_payload.exit_code !== undefined;
}

function roleTextClass(agent: AgentTelemetry["source_agent"]): string {
  switch (agent) {
    case "aiva_chief":
      return "text-cyan-200";
    case "antigravity":
      return "text-cyan-300";
    case "aiva_qa":
      return "text-emerald-300";
    case "aiva_critic":
      return "text-violet-300";
    case "aiva":
      return "text-amber-300";
    case "guardrail":
      return "text-rose-400";
    default:
      return "text-emerald-300";
  }
}

function feedBubbleClass(agent: AgentTelemetry["source_agent"], isAlert: boolean): string {
  if (isAlert) return "border-rose-500/50 bg-rose-950/30";
  switch (agent) {
    case "aiva_chief":
      return "border-cyan-300/50 bg-cyan-950/30";
    case "antigravity":
      return "border-cyan-400/50 bg-cyan-950/20";
    case "aiva_qa":
      return "border-emerald-400/50 bg-emerald-950/25";
    case "aiva_critic":
      return "border-violet-400/50 bg-violet-950/25";
    case "aiva":
      return "border-amber-400/50 bg-amber-950/25";
    default:
      return "border-emerald-400/40 bg-slate-900/50";
  }
}

function roleLabelOf(agent: AgentTelemetry["source_agent"]): string {
  if (agent === "guardrail") return "GUARDRAIL";
  if (agent === "user") return "OPERATOR";
  return ROLE_LABELS[agent];
}

function processTagForTelemetry(item: AgentTelemetry): string {
  if (item.event_type === "handoff") return "HANDOFF =>";
  if (item.event_type === "rule_alert") return "APPROVAL";
  if (
    item.event_type === "error" ||
    item.raw_payload.stderr ||
    (item.raw_payload.exit_code !== undefined && item.raw_payload.exit_code !== 0)
  )
    return "ERROR";
  if (item.raw_payload.exit_code === 0) return "DONE";
  if (item.event_type === "log_stream") return "LOG";
  if (item.source_agent === "aiva_chief")
    return chiefProcessTagForActivity(item.raw_payload.activity_label);
  if (item.source_agent === "aiva_critic") return "BRAINSTORM";
  if (item.source_agent === "aiva_qa") return "QA AUDIT";
  if (item.source_agent === "aiva") return "BUILD";
  if (item.source_agent === "antigravity") return "PLAN";
  return "LOG";
}

function cleanCollectorNoise(text: string): string {
  return text
    .split(/\r?\n/)
    .filter(
      (line) =>
        !line.includes("[agent-hud] Watching transcript:") &&
        !line.includes("DEP0190") &&
        !line.includes("trace-deprecation")
    )
    .join("\n")
    .trim();
}

export function SplitTerminal({ telemetry, summary, selectedAgent }: SplitTerminalProps) {
  const [tab, setTab] = useState<LogTab>("clean");

  // @bot Quick Dispatch Bar state
  const [dispatchTarget, setDispatchTarget] = useState("builder");
  const [dispatchInput, setDispatchInput] = useState("");
  const [dispatchStatus, setDispatchStatus] = useState<string | null>(null);
  const [botChips, setBotChips] = useState<string[]>(["builder", "qa", "critic"]);
  const [preferredMarketingBot, setPreferredMarketingBot] = useState("marketing-strategist");
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Fetch registered bots on mount AND whenever the roster changes (agent-hud:bots-updated)
  const loadBots = useCallback(() => {
    let cancelled = false;
    fetch("/api/bots")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: unknown) => {
        if (cancelled || !data) return;
        const list = Array.isArray(data)
          ? data
          : Array.isArray((data as { bots?: unknown[] }).bots)
            ? (data as { bots: unknown[] }).bots
            : [];
        const slugs = list
          .map((b) => {
            if (typeof b === "string") return b;
            const obj = b as { slug?: string; name?: string; id?: string };
            return obj?.slug ?? obj?.name ?? obj?.id;
          })
          .filter((s): s is string => typeof s === "string" && s.length > 0);
        const merged = ["builder", "qa", "critic"];
        for (const s of slugs) if (!merged.includes(s)) merged.push(s);
        // First registered bot whose resolved roster team is "marketing"
        let preferred: string | null = null;
        for (const b of list) {
          if (typeof b === "string") continue;
          const obj = b as {
            slug?: string;
            team?: string;
            color?: string;
            hat?: string;
            skills?: unknown;
          };
          const slug = typeof obj?.slug === "string" && obj.slug ? obj.slug : null;
          if (!slug) continue;
          const meta = resolveRosterTeamMeta({
            slug,
            team: typeof obj.team === "string" ? obj.team : undefined,
            color: typeof obj.color === "string" ? obj.color : undefined,
            hat: typeof obj.hat === "string" ? obj.hat : undefined,
            skills: Array.isArray(obj.skills) ? (obj.skills as string[]) : undefined,
          });
          if (meta.team === "marketing") {
            preferred = slug;
            break;
          }
        }
        const target = preferred ?? "marketing-strategist";
        if (!merged.includes(target)) merged.push(target);
        setBotChips(merged);
        setPreferredMarketingBot(target);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => loadBots(), [loadBots]);

  useEffect(() => {
    const onUpdate = () => loadBots();
    window.addEventListener("agent-hud:bots-updated", onUpdate);
    return () => window.removeEventListener("agent-hud:bots-updated", onUpdate);
  }, [loadBots]);

  // Cross-team handoff prefill from anywhere in the HUD (e.g. ChangesUndoPanel)
  useEffect(() => {
    const onPrefill = (ev: Event) => {
      const detail = (ev as CustomEvent<{ target?: string; prompt?: string }>).detail;
      const target = detail?.target?.trim() || preferredMarketingBot;
      const prompt = detail?.prompt ?? "";
      setBotChips((prev) => (prev.includes(target) ? prev : [...prev, target]));
      setDispatchTarget(target);
      setDispatchInput(prompt);
      setDispatchStatus("✓ เตรียมใบส่งมอบงานข้ามทีมแล้ว — ตรวจสอบก่อนกด Send");
      inputRef.current?.focus();
    };
    window.addEventListener("agent-hud:prefill-dispatch", onPrefill);
    return () => window.removeEventListener("agent-hud:prefill-dispatch", onPrefill);
  }, [preferredMarketingBot]);

  const sendDispatch = async () => {
    const text = dispatchInput.trim();
    if (!text) return;
    let target = dispatchTarget;
    let prompt = text;
    const match = text.match(/^@([\w-]+)\s*([\s\S]*)$/);
    if (match) {
      target = match[1];
      prompt = match[2] || text;
    }
    setDispatchStatus(null);
    try {
      const res = await fetch("/api/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target, prompt }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setDispatchStatus(`Dispatched to @${target} (isolated session)`);
      setDispatchInput("");
    } catch {
      setDispatchStatus(`Dispatch to @${target} failed`);
    }
  };

  // 1-Click Cross-Team Handoff: turn a telemetry row into a Product Handoff Brief
  const prefillHandoffFromTelemetry = useCallback(
    (item: AgentTelemetry) => {
      const isPrivateTel = item.raw_payload.is_private === true;
      const raw = item.raw_payload as Record<string, unknown>;
      const target = preferredMarketingBot;
      const brief = buildCrossTeamHandoffBrief({
        sourceLabel: roleLabelOf(item.source_agent),
        targetBotSlug: target,
        projectName: typeof raw.project_name === "string" ? raw.project_name : null,
        featureTitle: item.speech_summary || item.event_type,
        technicalSummary:
          !isPrivateTel && typeof raw.stdout === "string"
            ? cleanCollectorNoise(raw.stdout).slice(0, 180)
            : item.speech_summary,
        isPrivate: isPrivateTel,
      });
      setBotChips((prev) => (prev.includes(target) ? prev : [...prev, target]));
      setDispatchTarget(target);
      setDispatchInput(brief);
      setDispatchStatus("✓ เตรียมใบส่งมอบงานข้ามทีมแล้ว — ตรวจสอบก่อนกด Send");
      inputRef.current?.focus();
    },
    [preferredMarketingBot]
  );

  // Monitor-Only invariant: AIVA CHIEF (OpenCode Desktop PM) never awaits HUD approval —
  // prefer the first non-Chief APPROVAL actor, else the first non-Chief actor, else null.
  const approvalActor =
    summary.activeActors.find((a) => a.agent !== "aiva_chief" && a.processTag === "APPROVAL") ??
    summary.activeActors.find((a) => a.agent !== "aiva_chief") ??
    null;
  const nowActor = summary.activeActors[0] ?? null;

  // Filter awareness: when a bottom-card agent filter is active, scope the pinned strip
  // to that agent instead of the global "first active actor" view.
  const filteredActor = selectedAgent
    ? (summary.activeActors.find((a) => a.agent === selectedAgent) ?? null)
    : null;

  const nowStrip = selectedAgent
    ? !filteredActor
      ? {
          cls: "border-emerald-500/40 bg-emerald-950/40 text-emerald-300",
          text: `✓ [${ROLE_LABELS[selectedAgent]}] Idle — ไม่มีงานที่กำลังรัน`,
        }
      : filteredActor.agent !== "aiva_chief" && filteredActor.processTag === "APPROVAL"
        ? {
            cls: "animate-pulse border-rose-500/60 bg-rose-950/60 text-rose-200",
            text: `⚠ รออนุมัติ: [${filteredActor.label}] ${filteredActor.summary}`,
          }
        : {
            cls: "border-cyan-500/60 bg-cyan-950/60 text-cyan-200",
            text: `● กำลังรัน: [${filteredActor.label}] ${filteredActor.processTag} — ${filteredActor.summary}`,
          }
    : summary.overallStatus === "awaiting_approval"
      ? {
          cls: "animate-pulse border-rose-500/60 bg-rose-950/60 text-rose-200",
          text: `⚠ รออนุมัติ: [${approvalActor?.label ?? "AIVA BUILDER"}] ${approvalActor?.summary ?? summary.currentProcessLabel}`,
        }
      : summary.overallStatus === "in_progress"
        ? {
            cls: "border-cyan-500/60 bg-cyan-950/60 text-cyan-200",
            text: nowActor
              ? `● กำลังรัน: [${nowActor.label}] ${nowActor.processTag} — ${summary.currentProcessLabel}`
              : `● กำลังรัน: ${summary.currentProcessLabel}`,
          }
        : {
            cls: "border-emerald-500/40 bg-emerald-950/40 text-emerald-300",
            text: "✓ Idle — ทุก process เสร็จสิ้น",
          };

  const rows = useMemo(() => {
    const reversed = [...telemetry].reverse();
    if (tab === "feed") {
      return reversed.filter(isTeamFeedEvent);
    }
    if (tab === "alerts") {
      return reversed.filter(
        (r) =>
          r.event_type === "rule_alert" ||
          r.event_type === "approval_req" ||
          r.event_type === "error" ||
          Boolean(r.raw_payload.stderr)
      );
    }
    if (tab === "clean") {
      return reversed.filter((r) => {
        const summary = (r.speech_summary || "").trim();
        if (
          summary.startsWith("[agent-hud] Watching transcript:") ||
          summary === "update_steps" ||
          summary === "update_focus" ||
          summary === "manage_task" ||
          summary === "send_message"
        ) {
          return false;
        }
        return true;
      });
    }
    return reversed;
  }, [telemetry, tab]);

  return (
    <div className="flex h-full flex-col rounded-xl border border-slate-700/80 bg-[#0B101B] p-3 shadow-lg">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <h2 className="flex items-center gap-1.5 text-xs font-bold tracking-wider text-slate-200 uppercase">
          <Terminal className="h-4 w-4 text-emerald-400" />
          Live Console
        </h2>

        <div className="inline-flex items-center rounded-md border border-slate-800 bg-slate-950 p-0.5 text-[10px]">
          {(
            [
              ["feed", "Team Feed"],
              ["clean", "Clean"],
              ["alerts", "Alerts"],
              ["all", "Raw All"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`rounded px-2 py-0.5 font-semibold transition-colors ${
                tab === key
                  ? key === "alerts"
                    ? "bg-rose-600 text-white"
                    : "bg-cyan-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Pinned NOW EXECUTING strip */}
      <div
        className={`mb-2 shrink-0 truncate rounded-md border px-2 py-1 font-mono text-[10px] font-bold ${nowStrip.cls}`}
        title={summary.currentProcessLabel}
      >
        {nowStrip.text}
      </div>

      <div className="flex-1 space-y-1.5 overflow-y-auto pr-1 font-mono text-[11px]">
        {rows.length === 0 ? (
          <div className="flex h-full items-center justify-center text-slate-500">
            {tab === "alerts"
              ? "ไม่มี Error หรือ Alert ในคิว"
              : tab === "feed"
                ? "ยังไม่มี Team Handoff / Dialogue ในคิว"
                : "รอรับเหตุการณ์แบบ Real-Time..."}
          </div>
        ) : tab === "feed" ? (
          rows.slice(0, 60).map((item) => {
            const hasErr =
              Boolean(item.raw_payload.stderr) ||
              item.event_type === "error" ||
              item.event_type === "rule_alert";
            const isPrivateTel = item.raw_payload.is_private === true;
            const ts = formatLocalTime(item.created_at);
            const rowTag = processTagForTelemetry(item);
            const raw = item.raw_payload as Record<string, unknown>;
            const botId =
              typeof raw.bot_id === "string"
                ? raw.bot_id
                : raw.bot_id !== undefined
                  ? String(raw.bot_id)
                  : null;
            const targetRaw = raw.target ?? raw.to ?? botId;
            const targetLabel =
              typeof targetRaw === "string" && targetRaw.trim() ? targetRaw : rowTag;

            return (
              <div
                key={item.id}
                className={`rounded-lg border px-2.5 py-1.5 ${feedBubbleClass(item.source_agent, hasErr)}`}
              >
                <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                  <span
                    className={`rounded bg-slate-800/90 px-1.5 py-0.5 font-bold uppercase ${roleTextClass(item.source_agent)}`}
                  >
                    {roleLabelOf(item.source_agent)}
                  </span>
                  <span className="text-slate-500">=&gt;</span>
                  <span className="rounded bg-slate-800/90 px-1.5 py-0.5 font-bold uppercase text-slate-200">
                    {targetLabel}
                  </span>
                  {botId && (
                    <span className="rounded-full border border-cyan-500/40 bg-cyan-950/60 px-1.5 py-0.2 text-[9px] font-semibold text-cyan-300">
                      @{botId}
                    </span>
                  )}
                  {isPrivateTel && (
                    <span
                      className="inline-flex items-center gap-0.5 rounded border border-amber-500/50 bg-amber-950/60 px-1 py-0.2 text-[9px] font-bold uppercase text-amber-300"
                      title="Metadata-Only: this session stores whitelisted metadata only"
                    >
                      <Lock className="h-2.5 w-2.5" />
                      METADATA-ONLY
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => prefillHandoffFromTelemetry(item)}
                    title="ส่งต่อสรุปงานนี้เป็น Product Handoff Brief ไปยังช่อง @bot ด้านล่าง"
                    className="inline-flex items-center gap-0.5 rounded border border-pink-500/40 bg-pink-950/50 px-1 py-0.2 text-[9px] font-bold text-pink-200 hover:bg-pink-900/50"
                  >
                    <CornerUpRight className="h-2.5 w-2.5" />
                    ส่งต่อ
                  </button>
                  <span className="ml-auto text-slate-500">{ts}</span>
                </div>
                <div className="mt-1 rounded-md bg-slate-950/70 px-2 py-1 text-slate-100">
                  {item.speech_summary || (
                    <span className="text-slate-500">({item.event_type})</span>
                  )}
                </div>
              </div>
            );
          })
        ) : (
          rows.slice(0, 60).map((item) => {
            const hasErr =
              Boolean(item.raw_payload.stderr) ||
              item.event_type === "error" ||
              item.event_type === "rule_alert";
            // Metadata-Only privacy: private rows never render stdout/stderr, only whitelisted metadata
            const isPrivateTel = item.raw_payload.is_private === true;
            const ts = formatLocalTime(item.created_at);
            const rowTag = processTagForTelemetry(item);
            const cleanedOut =
              !isPrivateTel && item.raw_payload.stdout
                ? tab === "clean"
                  ? cleanCollectorNoise(item.raw_payload.stdout)
                  : item.raw_payload.stdout
                : "";

            const accentBorder = hasErr
              ? "border-l-rose-500 bg-rose-950/20"
              : item.source_agent === "aiva_chief"
                ? "border-l-cyan-300 bg-slate-900/60"
                : item.source_agent === "antigravity"
                  ? "border-l-cyan-400 bg-slate-900/60"
                  : item.source_agent === "aiva_qa"
                    ? "border-l-emerald-400 bg-slate-900/60"
                    : item.source_agent === "aiva_critic"
                      ? "border-l-violet-400 bg-slate-900/60"
                      : item.source_agent === "aiva"
                        ? "border-l-amber-400 bg-slate-900/60"
                        : "border-l-emerald-400 bg-slate-900/60";

            return (
              <div
                key={item.id}
                className={`rounded-r-md border border-slate-800/80 border-l-2 px-2.5 py-1.5 ${accentBorder}`}
              >
                <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                  <span className="text-slate-500">{ts}</span>
                  <span className={`font-bold uppercase ${roleTextClass(item.source_agent)}`}>
                    {roleLabelOf(item.source_agent)}
                  </span>
                  <span className="rounded bg-slate-800/90 px-1 py-0.2 text-[9px] uppercase text-slate-300">
                    {item.event_type}
                  </span>
                  <span
                    className={`rounded border px-1 py-0.2 text-[9px] font-bold uppercase ${processTagClass(rowTag)}`}
                  >
                    {rowTag}
                  </span>
                  {isPrivateTel && (
                    <span
                      className="inline-flex items-center gap-0.5 rounded border border-amber-500/50 bg-amber-950/60 px-1 py-0.2 text-[9px] font-bold uppercase text-amber-300"
                      title="Metadata-Only: this OpenCode Desktop session stores whitelisted metadata only"
                    >
                      <Lock className="h-2.5 w-2.5" />
                      METADATA-ONLY
                    </span>
                  )}
                  {item.raw_payload.exit_code === 0 && (
                    <button
                      type="button"
                      onClick={() => prefillHandoffFromTelemetry(item)}
                      title="ส่งต่อสรุปงานนี้เป็น Product Handoff Brief ไปยังช่อง @bot ด้านล่าง"
                      className="inline-flex items-center gap-0.5 rounded border border-pink-500/40 bg-pink-950/50 px-1 py-0.2 text-[9px] font-bold text-pink-200 hover:bg-pink-900/50"
                    >
                      <CornerUpRight className="h-2.5 w-2.5" />
                      ส่งต่อ
                    </button>
                  )}
                  {item.raw_payload.exit_code !== undefined && (
                    <span
                      className={`ml-auto font-bold ${
                        item.raw_payload.exit_code === 0
                          ? "text-emerald-400"
                          : "text-rose-400"
                      }`}
                    >
                      EXIT {item.raw_payload.exit_code}
                    </span>
                  )}
                </div>

                {item.speech_summary && (
                  <div className="mt-0.5 text-slate-100">
                    {item.speech_summary}
                  </div>
                )}
                {cleanedOut && (
                  <pre className="mt-1 max-h-24 overflow-y-auto whitespace-pre-wrap rounded bg-slate-950/80 p-1.5 text-[10px] text-emerald-300">
                    {cleanedOut}
                  </pre>
                )}
                {!isPrivateTel && item.raw_payload.stderr && (
                  <pre className="mt-1 max-h-24 overflow-y-auto whitespace-pre-wrap rounded bg-rose-950/50 p-1.5 text-[10px] text-rose-300">
                    {item.raw_payload.stderr}
                  </pre>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* @bot Quick Dispatch Bar — pinned, visible on all tabs */}
      <div className="mt-2 shrink-0 border-t border-slate-800 pt-2">
        <div className="mb-1.5 flex flex-wrap items-center gap-1">
          <span className="text-[9px] font-bold uppercase text-slate-500">
            @bot quick dispatch:
          </span>
          {botChips.map((slug) => (
            <button
              key={slug}
              type="button"
              onClick={() => setDispatchTarget(slug)}
              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold transition-colors ${
                dispatchTarget === slug
                  ? "border-cyan-400 bg-cyan-600 text-white"
                  : "border-slate-700 bg-slate-900 text-slate-300 hover:border-cyan-500/60 hover:text-cyan-200"
              }`}
            >
              @{slug}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1.5">
          <input
            ref={inputRef}
            name="quick-dispatch-prompt"
            aria-label="สั่งงานด่วนถึงบอท"
            value={dispatchInput}
            onChange={(e) => setDispatchInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void sendDispatch();
            }}
            placeholder={`@secretary or @${dispatchTarget} command...`}
            className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-100 placeholder:text-slate-600 focus:border-cyan-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => void sendDispatch()}
            className="inline-flex items-center gap-1 rounded-md bg-cyan-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-cyan-500"
          >
            <Send className="h-3 w-3" />
            Send
          </button>
        </div>
        {dispatchStatus && (
          <div className="mt-1 truncate text-[10px] text-emerald-400">{dispatchStatus}</div>
        )}
      </div>
    </div>
  );
}
