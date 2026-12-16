"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Cpu, Folder, Leaf, Lock, RefreshCw, RotateCcw, ShieldAlert } from "lucide-react";
import type { AgentName, HudSnapshot } from "@/lib/types";
import {
  deriveActiveWorkers,
  deriveWorkshopState,
  processTagClass,
  ROLE_LABELS,
  type ActiveWorkerItem,
  type RosterBotInput,
  type TeamZoneId,
  type WorkshopMode,
} from "@/lib/workshop-state";
import {
  createWorkshopScene,
  type HudThemeMode,
  type WorkshopSceneController,
} from "@/lib/workshop-scene";
import { getDepartmentTheme } from "@/lib/department-blueprints";

const NOISE_TITLES = new Set([
  "update_steps",
  "update_focus",
  "manage_task",
  "send_message",
]);

interface Workshop3DStageProps {
  snapshot: HudSnapshot;
  selectedAgent: AgentName | null;
  onSelectAgent: (agent: AgentName | null) => void;
  onRetryAiva?: () => Promise<void>;
  themeMode?: HudThemeMode;
  /** Phase F: compact 260px stage for the Team & Bots studio view. */
  compact?: boolean;
  /** Phase F: wires the per-card Stop button to triggerAction(taskId, "kill"). */
  onKillTask?: (taskId: string) => Promise<void>;
}

// Phase E: core zoom pills are static; custom-department pills are derived
// from the roster at render time (one pill per unique team id).
const CORE_ZONE_CORE_COUNTS: Record<string, number> = {
  command: 3,
  engineering: 2,
  office: 0,
  marketing: 0,
};

const MODE_BADGE: Record<
  WorkshopMode,
  { label: string; dot: string; cls: string }
> = {
  antigravity_solo: {
    label: "ANTIGRAVITY SOLO BUILD",
    dot: "bg-cyan-400",
    cls: "border-cyan-500/50 bg-cyan-950/75 text-cyan-200",
  },
  handoff: {
    label: "CONVEYOR HANDOFF ➜ AIVA",
    dot: "bg-amber-400",
    cls: "border-amber-500/50 bg-amber-950/75 text-amber-200",
  },
  aiva_working: {
    label: "AIVA BUILDER ACTIVE",
    dot: "bg-amber-400",
    cls: "border-amber-500/50 bg-amber-950/75 text-amber-200",
  },
  aiva_qa_auditing: {
    label: "AIVA QA • QUALITY AUDIT",
    dot: "bg-emerald-400",
    cls: "border-emerald-500/50 bg-emerald-950/75 text-emerald-200",
  },
  aiva_chief_active: {
    label: "AIVA CHIEF • OPENCODE",
    dot: "bg-cyan-300",
    cls: "border-cyan-400/60 bg-cyan-950/75 text-amber-200",
  },
  brainstorming: {
    label: "BRAINSTORM • 2ND OPINION",
    dot: "bg-violet-400",
    cls: "border-violet-500/50 bg-violet-950/75 text-violet-200",
  },
  both_working: {
    label: "CO-OP ASSEMBLY (TEAM ACTIVE)",
    dot: "bg-emerald-400",
    cls: "border-emerald-500/50 bg-emerald-950/75 text-emerald-200",
  },
  alert: {
    label: "SAFETY SIREN • RULE ALERT",
    dot: "bg-rose-500 animate-ping",
    cls: "border-rose-500/70 bg-rose-950/85 text-rose-200",
  },
  idle: {
    label: "WORKSHOP STANDBY",
    dot: "bg-slate-400",
    cls: "border-slate-700 bg-slate-900/80 text-slate-300",
  },
};

/** Read-only model & average-score pills for the 3 AIVA status cards (spans only — no buttons). */
function ModelScorePills({
  snapshot,
  role,
}: {
  snapshot: HudSnapshot;
  role: "aiva_critic" | "aiva_qa" | "aiva";
}) {
  const model = (snapshot.roleConfigs?.[role] ?? "qwen3.8-flash-next")
    .split("/")
    .pop();
  const score = snapshot.scoreSummary?.[role];
  return (
    <span className="flex shrink-0 items-center gap-1">
      <span className="rounded bg-slate-800/90 px-1 py-0.5 font-mono text-[8px] leading-none text-slate-400">
        {model}
      </span>
      {score !== undefined && score.count > 0 && (
        <span className="rounded bg-amber-950/90 px-1 py-0.5 font-mono text-[8px] font-bold leading-none text-amber-300">
          {"★ " + score.avgScore}
        </span>
      )}
    </span>
  );
}

/**
 * Phase F: Active Workers Bar card — header row (identity + badges + live
 * timer) and the activity strip row (กำลังทำ: ... + progress pulse).
 */
function ActiveWorkerCard({
  worker,
  snapshot,
  selected,
  nowMs,
  onSelect,
  onRetryAiva,
  onKillTask,
}: {
  worker: ActiveWorkerItem;
  snapshot: HudSnapshot;
  selected: boolean;
  nowMs: number;
  onSelect: () => void;
  onRetryAiva?: () => Promise<void>;
  onKillTask?: (taskId: string) => Promise<void>;
}) {
  const [retrying, setRetrying] = useState(false);
  const [killing, setKilling] = useState(false);
  const killTaskId = worker.killTaskId;
  const elapsedSec =
    worker.startedAt !== null
      ? Math.max(0, Math.floor((nowMs - Date.parse(worker.startedAt)) / 1000))
      : null;
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        }
      }}
      title={`Toggle filter: ${worker.displayName} tasks`}
      className={`max-w-xl min-w-[260px] flex-1 cursor-pointer rounded-xl border p-2 text-left backdrop-blur-md transition-all ${
        selected
          ? "border-cyan-400 bg-slate-950/90 ring-1 ring-cyan-400/50"
          : "border-slate-700/80 bg-slate-950/80 hover:border-cyan-500/60"
      }`}
    >
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: worker.accentColor }}
          />
          <span className="truncate text-[11px] font-bold tracking-wide text-slate-100">
            {worker.displayName}
          </span>
          <span className="shrink-0 text-[9px] text-slate-400">{worker.subtitle}</span>
          <span className="shrink-0 rounded-full border border-slate-600/60 bg-slate-800/80 px-1.5 py-0.5 text-[8px] font-semibold text-slate-300">
            {worker.teamBadge}
          </span>
          {worker.projectName && (
            <span className="hidden shrink-0 items-center gap-0.5 rounded border border-cyan-500/40 bg-cyan-950/70 px-1 font-mono text-[8px] text-cyan-300 xl:inline-flex">
              <Folder className="h-2.5 w-2.5" />
              {worker.projectName}
            </span>
          )}
          {worker.isPrivate && <Lock className="h-2.5 w-2.5 shrink-0 text-amber-300" />}
          {worker.kind === "core" &&
            (worker.role === "aiva" ||
              worker.role === "aiva_qa" ||
              worker.role === "aiva_critic") && (
              <ModelScorePills snapshot={snapshot} role={worker.role} />
            )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span
            className={`rounded border px-1 py-0.5 font-mono text-[8px] font-bold uppercase ${processTagClass(
              worker.processTag
            )}`}
          >
            {worker.processTag}
          </span>
          {elapsedSec !== null && (
            <span className="rounded bg-slate-800/90 px-1 py-0.5 font-mono text-[8px] text-slate-300">
              {elapsedSec}s
            </span>
          )}
          {worker.status === "error" && onRetryAiva && (
            <button
              type="button"
              disabled={retrying}
              onClick={async (e) => {
                e.stopPropagation();
                setRetrying(true);
                try {
                  await onRetryAiva();
                } finally {
                  setRetrying(false);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") e.stopPropagation();
              }}
              className="inline-flex items-center gap-0.5 rounded border border-slate-600/80 bg-slate-900/90 px-1 py-0.5 text-[9px] font-medium text-slate-200 hover:border-amber-400 hover:text-amber-200 disabled:opacity-50"
              title="ทดสอบเชื่อมต่อ AIVA Server ตอนนี้"
            >
              <RefreshCw className={`h-2.5 w-2.5 ${retrying ? "animate-spin" : ""}`} />
              Check
            </button>
          )}
          {killTaskId && onKillTask && (
            <button
              type="button"
              disabled={killing}
              onClick={async (e) => {
                e.stopPropagation();
                setKilling(true);
                try {
                  await onKillTask(killTaskId);
                } finally {
                  setKilling(false);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") e.stopPropagation();
              }}
              className="inline-flex items-center gap-0.5 rounded border border-rose-500/60 bg-rose-950/80 px-1 py-0.5 text-[9px] font-medium text-rose-200 hover:border-rose-400 disabled:opacity-50"
              title="Force Kill งานที่กำลังรัน"
            >
              {killing ? "..." : "Stop"}
            </button>
          )}
        </div>
      </div>
      <div
        className="mt-1.5 rounded-md border-l-2 bg-slate-900/90 px-2 py-1"
        style={{ borderLeftColor: worker.accentColor }}
      >
        <p className="truncate text-[10px] text-slate-200">
          กำลังทำ: {worker.activityText}
        </p>
        {worker.status === "working" && (
          <div className="mt-0.5 h-0.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full w-1/3 animate-pulse rounded-full"
              style={{ backgroundColor: worker.accentColor }}
            />
          </div>
        )}
      </div>
    </div>
  );
}

export function Workshop3DStage({
  snapshot,
  selectedAgent,
  onSelectAgent,
  onRetryAiva,
  themeMode = "pastel",
  compact = false,
  onKillTask,
}: Workshop3DStageProps) {
  const [ecoMode, setEcoMode] = useState(false);
  const [retryingAiva, setRetryingAiva] = useState(false);
  const [customBots, setCustomBots] = useState<RosterBotInput[]>([]);
  const [teamFocus, setTeamFocus] = useState<TeamZoneId>("all");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<WorkshopSceneController | null>(null);
  const selectCbRef = useRef(onSelectAgent);
  const selectedRef = useRef(selectedAgent);
  const themeModeRef = useRef(themeMode);

  selectCbRef.current = onSelectAgent;
  selectedRef.current = selectedAgent;
  themeModeRef.current = themeMode;

  const sceneState = useMemo(
    () => deriveWorkshopState(snapshot, customBots),
    [snapshot, customBots]
  );

  // Phase F: Active Workers Bar — pure derivation, 0 timers when idle
  const activeWorkers = useMemo(
    () => deriveActiveWorkers(snapshot, sceneState),
    [snapshot, sceneState]
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (activeWorkers.length === 0) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeWorkers.length]);

  // Idea B: Session Task Stats Summary (excluding internal bookkeeping noise)
  const stats = useMemo(() => {
    let agSolo = 0;
    let chiefJobs = 0;
    let aivaJobs = 0;
    let qaJobs = 0;
    let criticJobs = 0;
    let alerts = 0;
    for (const t of snapshot.tasks) {
      const lowTitle = t.title.trim().toLowerCase();
      if (NOISE_TITLES.has(lowTitle) && t.risk_level === "low") continue;
      if (t.executor === "aiva_critic") criticJobs += 1;
      else if (t.executor === "aiva_qa") qaJobs += 1;
      else if (t.executor === "aiva_chief") chiefJobs += 1;
      else if (t.executor === "aiva") aivaJobs += 1;
      else agSolo += 1;
      // Monitor-Only: Chief (OpenCode Desktop) sessions never count toward the red Alerts counter
      if (
        t.executor !== "aiva_chief" &&
        (t.risk_level !== "low" || t.status === "awaiting_approval")
      )
        alerts += 1;
    }
    return { agSolo, chiefJobs, aivaJobs, qaJobs, criticJobs, alerts };
  }, [snapshot.tasks]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const ctrl = createWorkshopScene(el, (clickedAgent) => {
      const next = selectedRef.current === clickedAgent ? null : clickedAgent;
      selectCbRef.current(next);
    });
    controllerRef.current = ctrl;
    ctrl.setThemeMode?.(themeModeRef.current);

    const ro = new ResizeObserver(() => ctrl.resize());
    ro.observe(el);

    return () => {
      ro.disconnect();
      ctrl.dispose();
      controllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    controllerRef.current?.setThemeMode?.(themeMode);
  }, [themeMode]);

  useEffect(() => {
    controllerRef.current?.updateState(sceneState, selectedAgent, ecoMode);
  }, [sceneState, selectedAgent, ecoMode]);

  // Bots Roster Sync: poll GET /api/bots on mount, every 8s (visible tabs only)
  // and immediately after any 'agent-hud:bots-updated' event.
  useEffect(() => {
    let cancelled = false;
    const loadBots = async () => {
      try {
        const res = await fetch("/api/bots", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) {
          setCustomBots(Array.isArray(data?.bots) ? data.bots : []);
        }
      } catch {
        // ignore transient poll failures — keep last known roster
      }
    };
    loadBots();
    const onBotsUpdated = () => {
      void loadBots();
    };
    const timer = window.setInterval(() => {
      if (!document.hidden) void loadBots();
    }, 8000);
    window.addEventListener("agent-hud:bots-updated", onBotsUpdated);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("agent-hud:bots-updated", onBotsUpdated);
    };
  }, []);

  const handleTeamZoom = (zone: TeamZoneId) => {
    setTeamFocus(zone);
    controllerRef.current?.setTeamFocus?.(zone);
  };

  // Dual-PM (AG + Chief concurrent, no other AIVA siblings): dedicated badge override
  const dualPmSolo =
    sceneState.dualPmActive &&
    !sceneState.aivaActive &&
    !sceneState.aivaQaActive &&
    !sceneState.aivaCriticActive;
  const badge = dualPmSolo
    ? {
        label: "DUAL PM • AG + AIVA CHIEF",
        dot: "bg-cyan-300",
        cls: "border-cyan-400/60 bg-cyan-950/75 text-amber-200",
      }
    : MODE_BADGE[sceneState.mode];
  const ramPct = sceneState.hostRamPct ?? 0;
  // Per-team total counts (5 permanent core avatars + custom roster bots)
  const rosterBots = sceneState.rosterBots;
  // Phase E: dynamic zoom pills — 4 core teams + one pill per custom department
  const teamZones = useMemo(() => {
    const zones: Array<{ id: TeamZoneId; label: string }> = [
      { id: "all", label: "All Campus" },
      { id: "command", label: "🩵 Command" },
      { id: "engineering", label: "🧡 Engineering" },
      { id: "office", label: "💚 Office" },
      { id: "marketing", label: "🩷 Marketing" },
    ];
    const seen = new Set<string>(zones.map((z) => z.id));
    for (const bot of rosterBots) {
      if (seen.has(bot.team)) continue;
      seen.add(bot.team);
      zones.push({ id: bot.team, label: getDepartmentTheme(bot.team).badge });
    }
    return zones;
  }, [rosterBots]);
  const teamCounts = useMemo(() => {
    const counts: Record<string, number> = { all: 5 + rosterBots.length };
    for (const zone of teamZones) {
      if (zone.id === "all") continue;
      counts[zone.id] =
        (CORE_ZONE_CORE_COUNTS[zone.id] ?? 0) +
        rosterBots.filter((b) => b.team === zone.id).length;
    }
    return counts;
  }, [rosterBots, teamZones]);
  // Phase E: when the zoomed custom department loses its last bot (pill
  // disappears), snap the active camera pill back to "All Campus" at once.
  useEffect(() => {
    if (teamFocus !== "all" && !teamZones.some((z) => z.id === teamFocus)) {
      setTeamFocus("all");
      controllerRef.current?.setTeamFocus?.("all");
    }
  }, [teamZones, teamFocus]);

  return (
    <section
      className={`relative ${compact ? "h-[260px]" : "h-[430px]"} w-full overflow-hidden rounded-xl border shadow-lg ${
        themeMode === "pastel"
          ? "border-[#D6CBB8] bg-[#EDE6DA] shadow-[0_8px_28px_rgba(148,128,100,0.14)]"
          : "border-slate-700/80 bg-[#0B101B] shadow-[0_0_40px_rgba(8,145,178,0.08)]"
      }`}
    >
      {/* Interactive Three.js WebGL Canvas */}
      <div
        ref={containerRef}
        className="h-full w-full cursor-grab active:cursor-grabbing"
        aria-label="3D Engineering Workshop Stage"
      />

      {/* Top-Left Overlay: Workshop Mode + Idea B Session Stats + Alert Banner */}
      <div className="pointer-events-none absolute top-3 left-3 flex flex-wrap items-center gap-2">
        <div
          className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-bold tracking-wider backdrop-blur-md ${badge.cls}`}
        >
          <span className={`h-2 w-2 rounded-full ${badge.dot}`} />
          {badge.label}
        </div>
        <div className="hidden items-center gap-2 rounded-lg border border-slate-700/80 bg-slate-950/75 px-2.5 py-1.5 font-mono text-[10px] text-slate-300 backdrop-blur-md md:inline-flex">
          <span className="text-cyan-300">AG: {stats.agSolo}</span>
          <span className="text-slate-600">|</span>
          <span className="text-cyan-200">Chief: {stats.chiefJobs}</span>
          <span className="text-slate-600">|</span>
          <span className="text-amber-300">Builder: {stats.aivaJobs}</span>
          <span className="text-slate-600">|</span>
          <span className="text-emerald-300">QA: {stats.qaJobs}</span>
          <span className="text-slate-600">|</span>
          <span className="text-violet-300">Critic: {stats.criticJobs}</span>
          <span className="text-slate-600">|</span>
          <span className={stats.alerts > 0 ? "font-bold text-rose-400" : "text-emerald-400"}>
            Alerts: {stats.alerts}
          </span>
        </div>
        {sceneState.activeCustomBot && (
          <div
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/60 bg-emerald-950/80 px-2.5 py-1.5 text-[10px] font-bold tracking-wide text-emerald-200 backdrop-blur-md"
            title="Specialist guest bot task running on the workshop floor"
          >
            BOT: {sceneState.activeCustomBot.slug}
          </div>
        )}
        {sceneState.activeProjectPrivate && (
          <div
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/60 bg-amber-950/80 px-2.5 py-1.5 text-[10px] font-bold tracking-wide text-amber-200 backdrop-blur-md"
            title="OpenCode Desktop session is Metadata-Only — commands, payloads and transcripts are never stored"
          >
            <Lock className="h-3 w-3" />
            PRIVATE • METADATA-ONLY
          </div>
        )}
        {sceneState.alertRuleLabel && (
          <div className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/70 bg-rose-950/90 px-2.5 py-1.5 text-xs font-semibold text-rose-200 backdrop-blur-md">
            <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
            {sceneState.alertRuleLabel}
          </div>
        )}
      </div>

      {/* Row 2 (below Mode Badge): Floating Team Pod Zoom Bar — clear of RAM/Eco controls & Wallboard */}
      <div className="absolute top-12 left-3 z-10 flex flex-wrap items-center gap-1.5">
        {teamZones.map((zone) => (
          <button
            key={zone.id}
            type="button"
            aria-pressed={teamFocus === zone.id}
            onClick={() => handleTeamZoom(zone.id)}
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[10px] font-semibold backdrop-blur-md transition-colors ${
              teamFocus === zone.id
                ? "border-cyan-400 bg-cyan-600 text-white"
                : "border-slate-700/80 bg-slate-950/80 text-slate-200 hover:border-cyan-500/60"
            }`}
            title={`Zoom 3D camera to ${zone.label}`}
          >
            {zone.label}
            <span
              className={`rounded-full px-1 font-mono text-[9px] leading-tight ${
                teamFocus === zone.id
                  ? "bg-white/25 text-white"
                  : "bg-slate-800/90 text-slate-400"
              }`}
            >
              {teamCounts[zone.id]}
            </span>
          </button>
        ))}
        {sceneState.crossTeamDelivery?.active && (
          <span className="inline-flex animate-pulse items-center gap-1 rounded-full border border-pink-400/70 bg-pink-950/85 px-2 py-1 text-[10px] font-semibold text-pink-200 backdrop-blur-md">
            ↪ {sceneState.crossTeamDelivery.label}
          </span>
        )}
      </div>

      {/* Top-Right Overlay: RAM Gauge + Eco 3D + Reset Cam */}
      <div className="absolute top-3 right-3 flex items-center gap-2">
        <div
          className={`hidden items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] backdrop-blur-md sm:flex ${
            ramPct >= 90
              ? "border-rose-500/60 bg-rose-950/80 text-rose-200"
              : "border-slate-700/80 bg-slate-950/80 text-slate-300"
          }`}
          title={ramPct >= 90 ? "High Host RAM — 3D auto-throttled to 15 FPS" : "Host RAM Usage"}
        >
          <Cpu className={`h-3.5 w-3.5 ${ramPct >= 90 ? "text-rose-400" : "text-cyan-400"}`} />
          <span className="font-mono">
            RAM {ramPct > 0 ? `${ramPct}%` : "--"}
            {ramPct >= 90 ? " (15fps)" : ""}
          </span>
          <div className="h-1.5 w-14 overflow-hidden rounded-full bg-slate-800">
            <div
              className={`h-full transition-all ${
                ramPct >= 85 ? "bg-rose-500" : ramPct >= 70 ? "bg-amber-400" : "bg-emerald-400"
              }`}
              style={{ width: `${Math.min(100, ramPct)}%` }}
            />
          </div>
        </div>
        <button
          type="button"
          onClick={() => setEcoMode((v) => !v)}
          className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium backdrop-blur-md transition-colors ${
            ecoMode
              ? "border-emerald-500/60 bg-emerald-950/80 text-emerald-200"
              : "border-slate-700/80 bg-slate-950/80 text-slate-300 hover:border-emerald-500/50"
          }`}
          title="พักการ Render 3D ชั่วคราวเพื่อประหยัด RAM / GPU"
        >
          <Leaf className="h-3.5 w-3.5" />
          {ecoMode ? "3D Paused" : "Eco 3D"}
        </button>
        <button
          type="button"
          onClick={() => {
            setTeamFocus("all");
            controllerRef.current?.resetCamera();
          }}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 backdrop-blur-md hover:border-cyan-500/60 hover:text-cyan-200"
          title="Reset 3D Camera Angle"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset Cam
        </button>
      </div>

      {/* Phase F: Active Workers Bar — dynamic cards replace the 5 permanent status cards */}
      {activeWorkers.length === 0 ? (
        <div className="absolute bottom-3 left-3">
          <div className="inline-flex items-center gap-2 rounded-lg border border-slate-700/80 bg-slate-950/85 px-3 py-1.5 text-[11px] font-semibold text-slate-200 backdrop-blur-md">
            <span className="h-2 w-2 rounded-full bg-emerald-400" />
            พร้อมรับคำสั่ง • All Standby (5 Core + {rosterBots.length} Bots)
            {sceneState.aivaConnState === "offline" && (
              <span className="inline-flex items-center gap-1 text-slate-400">
                • AIVA Offline
                {onRetryAiva && (
                  <button
                    type="button"
                    disabled={retryingAiva}
                    onClick={async () => {
                      setRetryingAiva(true);
                      try {
                        await onRetryAiva();
                      } finally {
                        setRetryingAiva(false);
                      }
                    }}
                    className="inline-flex items-center gap-0.5 rounded border border-slate-600/80 bg-slate-900/90 px-1 py-0.5 text-[9px] font-medium text-slate-200 hover:border-amber-400 hover:text-amber-200 disabled:opacity-50"
                    title="ทดสอบเชื่อมต่อ AIVA Server ตอนนี้"
                  >
                    <RefreshCw className={`h-2.5 w-2.5 ${retryingAiva ? "animate-spin" : ""}`} />
                    Check
                  </button>
                )}
              </span>
            )}
            {selectedAgent && (
              <button
                type="button"
                onClick={() => onSelectAgent(null)}
                className="inline-flex items-center gap-1 rounded border border-cyan-500/50 bg-cyan-950/70 px-1.5 py-0.5 text-[9px] font-medium text-cyan-200 hover:border-cyan-400"
                title="ล้างตัวกรองบทบาท"
              >
                Filter: {ROLE_LABELS[selectedAgent]} ×
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="absolute inset-x-3 bottom-3 flex flex-wrap items-stretch gap-2">
          {activeWorkers.map((worker) => (
            <ActiveWorkerCard
              key={worker.id}
              worker={worker}
              snapshot={snapshot}
              selected={selectedAgent === worker.role}
              nowMs={nowMs}
              onSelect={() =>
                onSelectAgent(selectedAgent === worker.role ? null : worker.role)
              }
              onRetryAiva={onRetryAiva}
              onKillTask={onKillTask}
            />
          ))}
        </div>
      )}

      {/* Subtle Hint: dark void below the RAM/Eco/Reset controls — clear of the 3D room & wallboard */}
      <div className="pointer-events-none absolute top-12 right-3 hidden text-[10px] tracking-wide text-slate-500 xl:block">
        Drag to orbit • Scroll to zoom • Click 3D engineer to filter
      </div>
    </section>
  );
}
