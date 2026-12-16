"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { ClipboardCheck, Cpu, Crown, Folder, Leaf, Lightbulb, Lock, RefreshCw, RotateCcw, ShieldAlert, Wrench } from "lucide-react";
import type { AgentName, HudSnapshot } from "@/lib/types";
import {
  chiefProcessTagForActivity,
  deriveWorkshopState,
  processTagClass,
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

export function Workshop3DStage({
  snapshot,
  selectedAgent,
  onSelectAgent,
  onRetryAiva,
  themeMode = "pastel",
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
  // Idle vs Active contrast: Antigravity counts as WORKING when it has a working status or an active tool
  const agWorking =
    sceneState.antigravityStatus === "working" || Boolean(sceneState.antigravityTool);

  return (
    <section
      className={`relative h-[430px] w-full overflow-hidden rounded-xl border shadow-lg lg:h-[430px] ${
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

      {/* Bottom Overlay: Permanent 5-Engineer Status Strip (AG / Chief / Critic / QA / Builder) */}
      <div className="absolute inset-x-3 bottom-3 flex items-stretch gap-1.5">
        {/* Card #1: ANTIGRAVITY (IDE PM) */}
        <button
          type="button"
          onClick={() =>
            onSelectAgent(selectedAgent === "antigravity" ? null : "antigravity")
          }
          title="Toggle filter: Antigravity PM tasks"
          className={`min-w-0 flex-1 rounded-xl border p-2 text-left backdrop-blur-md transition-all ${
            selectedAgent === "antigravity"
              ? "border-cyan-400 bg-slate-950/90 ring-1 ring-cyan-400/50"
              : agWorking
                ? "border-cyan-500/60 bg-slate-950/85"
                : "border-slate-700/80 bg-slate-950/75 hover:border-cyan-500/60"
          }`}
        >
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="h-2 w-2 shrink-0 rounded-full bg-cyan-400" />
              <span className="truncate text-[11px] font-bold tracking-wide text-cyan-200">
                ANTIGRAVITY
              </span>
            </div>
            <span
              className={`shrink-0 rounded px-1 py-0.5 font-mono text-[9px] uppercase ${
                agWorking ? "bg-cyan-950/90 text-cyan-300" : "bg-slate-800/90 text-slate-400"
              }`}
            >
              {agWorking
                ? (sceneState.antigravityTool ?? sceneState.antigravityStatus)
                : "IDLE"}
            </span>
          </div>
          <p className="mt-0.5 truncate text-[10px] text-slate-300">
            {sceneState.antigravitySpeech}
          </p>
        </button>

        {/* Card #2: AIVA CHIEF (OpenCode Desktop PM — permanent 5th card) */}
        <button
          type="button"
          onClick={() =>
            onSelectAgent(selectedAgent === "aiva_chief" ? null : "aiva_chief")
          }
          title="Toggle filter: AIVA Chief (OpenCode Desktop) tasks"
          className={`hidden min-w-0 flex-1 rounded-xl border p-2 text-left backdrop-blur-md transition-all md:block ${
            sceneState.aivaChiefConnState === "offline"
              ? "border-slate-700 bg-slate-950/80 opacity-80 hover:border-slate-500"
              : sceneState.aivaChiefConnState === "error"
                ? "border-rose-500/70 bg-rose-950/60"
                : selectedAgent === "aiva_chief"
                  ? "border-amber-400 bg-slate-950/90 ring-1 ring-amber-400/50"
                  : sceneState.aivaChiefActive
                    ? "border-cyan-500/60 bg-slate-950/85 hover:border-amber-400/70"
                    : "border-slate-700/80 bg-slate-950/75 hover:border-amber-400/60"
          }`}
        >
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <Crown className="h-3 w-3 shrink-0 text-amber-300" />
              <span className="truncate text-[11px] font-bold tracking-wide text-cyan-100">
                AIVA CHIEF
              </span>
              {sceneState.aivaChiefProject && (
                <span className="hidden items-center gap-0.5 rounded border border-cyan-500/40 bg-cyan-950/70 px-1 font-mono text-[9px] text-cyan-300 xl:inline-flex">
                  <Folder className="h-2.5 w-2.5" />
                  {sceneState.aivaChiefProject}
                  {sceneState.aivaChiefPrivate && (
                    <Lock className="h-2.5 w-2.5 text-amber-300" />
                  )}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {sceneState.aivaChiefConnState === "offline" ? (
                <span className="rounded bg-slate-700 px-1 py-0.5 font-mono text-[9px] font-bold uppercase text-slate-200">
                  OFFLINE
                </span>
              ) : sceneState.aivaChiefConnState === "error" ? (
                <span className="rounded bg-rose-600 px-1 py-0.5 font-mono text-[9px] font-bold uppercase text-white">
                  CONN ERROR
                </span>
              ) : sceneState.aivaChiefActive ? (
                <span
                  className={`rounded border px-1 py-0.5 font-mono text-[9px] font-bold uppercase ${processTagClass(
                    chiefProcessTagForActivity(sceneState.aivaChiefActivity)
                  )}`}
                  title={`OpenCode Desktop activity: ${sceneState.aivaChiefActivity ?? sceneState.aivaChiefStatus}${sceneState.aivaChiefPrivate ? " • Metadata-Only" : ""}`}
                >
                  {chiefProcessTagForActivity(sceneState.aivaChiefActivity)}
                </span>
              ) : (
                <span className="rounded bg-slate-800/90 px-1 py-0.5 font-mono text-[9px] font-bold uppercase text-slate-400">
                  IDLE
                </span>
              )}
              {sceneState.aivaChiefAwaitingInput && (
                <span className="animate-pulse rounded border border-amber-500/60 bg-amber-950/80 px-1 py-0.5 font-mono text-[9px] font-bold text-amber-200">
                  INPUT
                </span>
              )}
            </div>
          </div>
          <p
            className={`mt-0.5 truncate text-[10px] ${
              sceneState.aivaChiefConnState === "offline"
                ? "text-slate-400"
                : sceneState.aivaChiefActive
                  ? "text-cyan-100/90"
                  : "text-slate-300"
            }`}
          >
            {sceneState.aivaChiefSpeech}
          </p>
        </button>

        {/* AIVA #3 Critic (Violet / 2nd Opinion) */}
        <button
          type="button"
          onClick={() =>
            onSelectAgent(selectedAgent === "aiva_critic" ? null : "aiva_critic")
          }
          title="Toggle filter: AIVA Critic tasks"
          className={`hidden min-w-0 flex-1 rounded-xl border p-2 text-left backdrop-blur-md transition-all md:block ${
            sceneState.aivaCriticConnState === "offline"
              ? "border-slate-700 bg-slate-950/80 opacity-80"
              : sceneState.aivaCriticConnState === "error"
                ? "border-rose-500/70 bg-rose-950/60"
                : selectedAgent === "aiva_critic"
                  ? "border-violet-400 bg-slate-950/90 ring-1 ring-violet-400/50"
                  : sceneState.aivaCriticActive
                    ? "border-violet-500/60 bg-slate-950/85 hover:border-violet-400"
                    : "border-slate-700/80 bg-slate-950/75 hover:border-violet-500/60"
          }`}
        >
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <Lightbulb className="h-3 w-3 shrink-0 text-violet-400" />
              <span className="truncate text-[11px] font-bold tracking-wide text-violet-200">
                AIVA CRITIC
              </span>
              <ModelScorePills snapshot={snapshot} role="aiva_critic" />
            </div>
            <span
              className={`shrink-0 rounded px-1 py-0.5 font-mono text-[9px] font-bold uppercase ${
                sceneState.aivaCriticConnState === "offline"
                  ? "bg-slate-700 text-slate-300"
                  : sceneState.aivaCriticConnState === "error"
                    ? "bg-rose-600 text-white"
                    : sceneState.aivaCriticActive
                      ? "bg-violet-950/90 text-violet-300"
                      : "bg-slate-800/90 text-slate-400"
              }`}
            >
              {sceneState.aivaCriticConnState === "offline"
                ? "OFFLINE"
                : sceneState.aivaCriticConnState === "error"
                  ? "CONN ERROR"
                  : sceneState.aivaCriticActive
                    ? (sceneState.aivaCriticTool ?? sceneState.aivaCriticStatus)
                    : "IDLE"}
            </span>
          </div>
          <p className="mt-0.5 truncate text-[10px] text-slate-300">
            {sceneState.aivaCriticSpeech}
          </p>
        </button>

        {/* AIVA #2 QA / Auditor */}
        <button
          type="button"
          onClick={() =>
            onSelectAgent(selectedAgent === "aiva_qa" ? null : "aiva_qa")
          }
          title="Toggle filter: AIVA QA tasks"
          className={`hidden min-w-0 flex-1 rounded-xl border p-2 text-left backdrop-blur-md transition-all md:block ${
            sceneState.aivaQaConnState === "offline"
              ? "border-slate-700 bg-slate-950/80 opacity-80"
              : sceneState.aivaQaConnState === "error"
                ? "border-rose-500/70 bg-rose-950/60"
                : selectedAgent === "aiva_qa"
                ? "border-emerald-400 bg-slate-950/90 ring-1 ring-emerald-400/50"
                : sceneState.aivaQaActive
                  ? "border-emerald-500/60 bg-slate-950/85 hover:border-emerald-400"
                  : "border-slate-700/80 bg-slate-950/75 hover:border-emerald-500/60"
          }`}
        >
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5">
              <ClipboardCheck className="h-3 w-3 shrink-0 text-emerald-400" />
              <span className="truncate text-[11px] font-bold tracking-wide text-emerald-200">
                AIVA QA
              </span>
              <ModelScorePills snapshot={snapshot} role="aiva_qa" />
            </div>
            <span
              className={`shrink-0 rounded px-1 py-0.5 font-mono text-[9px] font-bold uppercase ${
                sceneState.aivaQaConnState === "offline"
                  ? "bg-slate-700 text-slate-300"
                  : sceneState.aivaQaConnState === "error"
                    ? "bg-rose-600 text-white"
                    : sceneState.aivaQaActive
                      ? "bg-emerald-950/90 text-emerald-300"
                      : "bg-slate-800/90 text-slate-400"
              }`}
            >
              {sceneState.aivaQaConnState === "offline"
                ? "OFFLINE"
                : sceneState.aivaQaConnState === "error"
                  ? "CONN ERROR"
                  : sceneState.aivaQaActive
                    ? (sceneState.aivaQaTool ?? sceneState.aivaQaStatus)
                    : "IDLE"}
            </span>
          </div>
          <p className="mt-0.5 truncate text-[10px] text-slate-300">
            {sceneState.aivaQaSpeech}
          </p>
        </button>

        {/* Slot #4: Zone B Builder (dedicated — never collides with Chief) + 1-Click Check AIVA */}
        <div
          role="button"
          tabIndex={0}
          onClick={() => onSelectAgent(selectedAgent === "aiva" ? null : "aiva")}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onSelectAgent(selectedAgent === "aiva" ? null : "aiva");
            }
          }}
          title="Toggle filter: AIVA Builder tasks"
          className={`min-w-0 flex-1 cursor-pointer rounded-xl border p-2 backdrop-blur-md transition-all ${
            sceneState.aivaFallbackSolo
              ? "border-cyan-500/70 bg-cyan-950/80"
              : sceneState.aivaBuilderConnState === "error"
                ? "border-rose-500 bg-rose-950/90 ring-1 ring-rose-500/60"
                : sceneState.aivaBuilderConnState === "offline"
                  ? "border-slate-600 bg-slate-950/85 opacity-90 hover:border-slate-400"
                  : selectedAgent === "aiva"
                    ? "border-amber-400 bg-slate-950/90 ring-1 ring-amber-400/50"
                    : sceneState.aivaActive
                      ? "border-amber-500/60 bg-slate-950/85 hover:border-amber-400"
                      : "border-slate-700/80 bg-slate-950/75 hover:border-amber-500/60"
          }`}
        >
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex min-w-0 items-center gap-1.5 text-left">
              {sceneState.aivaBuilderConnState === "error" ? (
                <span className="h-2 w-2 shrink-0 animate-ping rounded-full bg-rose-500" />
              ) : sceneState.aivaBuilderConnState === "offline" ? (
                <span className="h-2 w-2 shrink-0 rounded-full bg-slate-500" />
              ) : (
                <Wrench className="h-3 w-3 shrink-0 text-amber-400" />
              )}
              <span
                className={`truncate text-[11px] font-bold tracking-wide ${
                  sceneState.aivaFallbackSolo
                    ? "text-cyan-200"
                    : sceneState.aivaBuilderConnState === "error"
                      ? "text-rose-200"
                      : sceneState.aivaBuilderConnState === "offline"
                        ? "text-slate-300"
                        : "text-amber-200"
                }`}
              >
                AIVA BUILDER
              </span>
              <span className="hidden truncate text-[9px] text-slate-400 xl:inline">
                {sceneState.aivaFallbackSolo
                  ? "• Solo Override"
                  : sceneState.aivaBuilderConnState === "error"
                    ? "• Connection Lost"
                    : sceneState.aivaBuilderConnState === "offline"
                      ? "• Offline"
                      : sceneState.aivaPid
                        ? `• PID ${sceneState.aivaPid}`
                        : "• Heavy Fab"}
              </span>
              <ModelScorePills snapshot={snapshot} role="aiva" />
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {onRetryAiva && (
                <button
                  type="button"
                  disabled={retryingAiva}
                  onClick={async (e) => {
                    e.stopPropagation();
                    setRetryingAiva(true);
                    try {
                      await onRetryAiva();
                    } finally {
                      setRetryingAiva(false);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") e.stopPropagation();
                  }}
                  className="inline-flex items-center gap-1 rounded border border-slate-600/80 bg-slate-900/90 px-1.5 py-0.5 text-[9px] font-medium text-slate-200 hover:border-amber-400 hover:text-amber-200 disabled:opacity-50"
                  title="ทดสอบเชื่อมต่อ AIVA Server ตอนนี้"
                >
                  <RefreshCw className={`h-2.5 w-2.5 ${retryingAiva ? "animate-spin" : ""}`} />
                  Check
                </button>
              )}
              <span
                className={`rounded px-1 py-0.5 font-mono text-[9px] font-bold uppercase ${
                  sceneState.aivaFallbackSolo
                    ? "bg-cyan-700 text-white"
                    : sceneState.aivaBuilderConnState === "error"
                      ? "bg-rose-600 text-white"
                      : sceneState.aivaBuilderConnState === "offline"
                        ? "bg-slate-700 text-slate-200"
                        : sceneState.aivaActive
                          ? "bg-amber-950/90 text-amber-300"
                          : "bg-slate-800/90 text-slate-400"
                }`}
              >
                {sceneState.aivaFallbackSolo
                  ? "SOLO MODE"
                  : sceneState.aivaBuilderConnState === "error"
                    ? "CONN ERROR"
                    : sceneState.aivaBuilderConnState === "offline"
                      ? "OFFLINE"
                      : sceneState.aivaActive
                        ? (sceneState.aivaTool ?? sceneState.aivaStatus)
                        : "IDLE"}
              </span>
            </div>
          </div>
          <p
            className={`mt-0.5 truncate text-[10px] ${
              sceneState.aivaFallbackSolo
                ? "text-cyan-100"
                : sceneState.aivaBuilderConnState === "error"
                  ? "text-rose-200"
                  : sceneState.aivaBuilderConnState === "offline"
                    ? "text-slate-400"
                    : "text-slate-300"
            }`}
          >
            {sceneState.aivaSpeech}
          </p>
        </div>
      </div>

      {/* Subtle Hint: dark void below the RAM/Eco/Reset controls — clear of the 3D room & wallboard */}
      <div className="pointer-events-none absolute top-12 right-3 hidden text-[10px] tracking-wide text-slate-500 xl:block">
        Drag to orbit • Scroll to zoom • Click 3D engineer to filter
      </div>
    </section>
  );
}
