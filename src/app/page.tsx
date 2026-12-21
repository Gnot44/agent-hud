"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Bell,
  BellRing,
  Ear,
  EarOff,
  Moon,
  Play,
  QrCode,
  Radio,
  RotateCcw,
  Settings,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useHudStream } from "@/hooks/use-hud-stream";
import { ApprovalAlertBanner } from "@/components/approval-alert-banner";
import { MobilePairModal } from "@/components/mobile-pair-modal";
import { MissionStatusBar } from "@/components/mission-status-bar";
import { Workshop3DStage } from "@/components/workshop-3d-stage";
import { WaterfallTimeline } from "@/components/waterfall-timeline";
import { GuardrailGate, isLiveGuardrailTask } from "@/components/guardrail-gate";
import { SplitTerminal } from "@/components/split-terminal";
import { TeamBotsStudio } from "@/components/phase-a-panels";
import { ROLE_LABELS, deriveMissionSummary } from "@/lib/workshop-state";
import type { HudThemeMode } from "@/lib/workshop-scene";
import { deriveVoiceAnnouncements, speakThaiLines } from "@/lib/voice-tts";
import type { HudSnapshot } from "@/lib/types";

/** Phase F: dual-mode HUD — 📡 Monitor (ops deck) vs 🏢 Team & Bots (studio). */
type ViewMode = "monitor" | "studio";

interface PendingPrefill {
  target?: string;
  prompt?: string;
  nonce: number;
  projectName?: string | null;
  workingDir?: string | null;
  sourceLabel?: string;
  featureTitle?: string;
  technicalSummary?: string | null;
  isPrivate?: boolean;
}

export default function AgentHudPage() {
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [notifPerm, setNotifPerm] = useState<string>("default");
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [pairModalOpen, setPairModalOpen] = useState(false);
  const [themeMode, setThemeMode] = useState<HudThemeMode>("pastel");
  // Phase F state
  const [viewMode, setViewMode] = useState<ViewMode>("monitor");
  const [toolsOpen, setToolsOpen] = useState(false);
  const [guardrailManualOpen, setGuardrailManualOpen] = useState(false);
  const [compact3dCollapsed, setCompact3dCollapsed] = useState(false);
  const [pendingPrefill, setPendingPrefill] = useState<PendingPrefill | null>(
    null
  );
  const prevRawRef = useRef<HudSnapshot | null>(null);

  useEffect(() => {
    if (typeof Notification !== "undefined") {
      setNotifPerm(Notification.permission);
    }
    try {
      const saved = window.localStorage.getItem("agent_hud_voice_tts");
      if (saved === "1" || saved === "true") setVoiceEnabled(true);
      const savedTheme = window.localStorage.getItem("agent_hud_theme");
      if (savedTheme === "dark" || savedTheme === "pastel") setThemeMode(savedTheme);
    } catch {
      // localStorage unavailable — keep Voice OFF default.
    }
  }, []);

  useEffect(() => {
    document.documentElement.dataset.hudTheme = themeMode;
  }, [themeMode]);

  // Phase F Review Focus #5: capture handoff prefill events at the page root so
  // they survive SplitTerminal unmounting in 🏢 Team & Bots (zero lost events).
  useEffect(() => {
    const onPrefill = (ev: Event) => {
      const detail = (ev as CustomEvent<Omit<PendingPrefill, "nonce">>).detail;
      setPendingPrefill({
        target: detail?.target,
        prompt: detail?.prompt,
        projectName: detail?.projectName,
        workingDir: detail?.workingDir,
        sourceLabel: detail?.sourceLabel,
        featureTitle: detail?.featureTitle,
        technicalSummary: detail?.technicalSummary,
        isPrivate: detail?.isPrivate,
        nonce: Date.now(),
      });
      setViewMode("monitor");
    };
    window.addEventListener("agent-hud:prefill-dispatch", onPrefill);
    return () => window.removeEventListener("agent-hud:prefill-dispatch", onPrefill);
  }, []);

  const toggleTheme = () => {
    const next: HudThemeMode = themeMode === "pastel" ? "dark" : "pastel";
    setThemeMode(next);
    try {
      window.localStorage.setItem("agent_hud_theme", next);
    } catch {
      // ignore persistence failure
    }
  };

  const toggleVoice = () => {
    const next = !voiceEnabled;
    setVoiceEnabled(next);
    try {
      window.localStorage.setItem("agent_hud_voice_tts", next ? "1" : "0");
    } catch {
      // ignore persistence failure
    }
    if (next) speakThaiLines(["เปิดเสียงรายงานสถานะ"]);
  };

  const requestDesktopPopup = async () => {
    if (typeof Notification === "undefined") return;
    const perm = await Notification.requestPermission();
    setNotifPerm(perm);
  };

  const handleAivaHealthAction = async (
    action: "check" | "fallback_antigravity"
  ) => {
    await fetch("/api/aiva/health", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
  };
  const {
    mode,
    setMode,
    snapshot,
    rawSnapshot,
    selectedAgent,
    setSelectedAgent,
    startDemo,
    demoRunning,
    clearView,
    triggerAction,
    connected,
  } = useHudStream();

  // Thai TTS announcements on snapshot transitions (live mode + Voice ON only).
  // prevRawRef always tracks the latest snapshot so diffs are edge-triggered.
  useEffect(() => {
    if (mode === "live" && voiceEnabled) {
      speakThaiLines(deriveVoiceAnnouncements(prevRawRef.current, rawSnapshot));
    }
    prevRawRef.current = rawSnapshot;
  }, [rawSnapshot, mode, voiceEnabled]);

  // Mission summary + alert banner + 3D stage always see the FULL roster; only the
  // bottom operational panels (Waterfall / Terminal) honor the agent filter
  const missionSummary = useMemo(() => deriveMissionSummary(rawSnapshot), [rawSnapshot]);

  // Phase F: GuardrailGate only surfaces when a live guardrail task exists or
  // the operator opened it manually via the 🛡️ header pill.
  const liveGuardrailCount = useMemo(
    () => rawSnapshot.tasks.filter(isLiveGuardrailTask).length,
    [rawSnapshot.tasks]
  );
  const pendingApprovalCount = useMemo(
    () =>
      rawSnapshot.tasks.filter(
        (t) => isLiveGuardrailTask(t) && t.status === "awaiting_approval"
      ).length,
    [rawSnapshot.tasks]
  );
  const showGuardrailGate =
    viewMode === "monitor" &&
    (liveGuardrailCount > 0 || guardrailManualOpen);

  // Phase F: auto-hide the mission ribbon when there is nothing to report
  const showMissionBar =
    missionSummary.stepsTotal > 0 ||
    missionSummary.overallStatus === "awaiting_approval" ||
    missionSummary.overallStatus === "failed" ||
    Boolean(selectedAgent);

  return (
    <main
      data-hud-theme={themeMode}
      className="flex min-h-screen flex-col gap-3 bg-[#080C14] p-3 text-slate-100"
    >
      {/* Top Control Header */}
      <header className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-700/80 bg-[#0F1624] px-4 py-2.5 shadow-lg">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-cyan-500/40 bg-cyan-950/60">
            <ShieldCheck className="h-4 w-4 text-cyan-400" />
          </div>
          <div>
            <h1 className="text-sm font-bold text-slate-100">
              Orbit <span className="text-cyan-400">Studio</span>
            </h1>
            <p className="text-[11px] text-slate-400">Multi-team AI workspace</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Phase F: primary view toggle */}
          <div className="inline-flex items-center rounded-lg border border-slate-700 bg-slate-900 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setViewMode("monitor")}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                viewMode === "monitor"
                  ? "bg-cyan-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              📡 Monitor
            </button>
            <button
              type="button"
              onClick={() => setViewMode("studio")}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                viewMode === "studio"
                  ? "bg-violet-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              🏢 Team &amp; Bots
            </button>
          </div>

          {/* Live badge */}
          {mode === "live" ? (
            <span className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/50 bg-cyan-950/60 px-2.5 py-1.5 text-xs font-semibold text-cyan-200">
              <Radio className="h-3.5 w-3.5" />
              LIVE • {connected ? "ON" : "WAIT"}
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setMode("live")}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-500/50 bg-amber-950/50 px-2.5 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-900/60"
              title="กลับโหมด LIVE"
            >
              <Radio className="h-3.5 w-3.5" />
              DEMO — Back to Live
            </button>
          )}

          {/* Guardrail status pill */}
          {pendingApprovalCount > 0 ? (
            <button
              type="button"
              onClick={() => setViewMode("monitor")}
              className="inline-flex animate-pulse items-center gap-1 rounded-lg border border-rose-500/60 bg-rose-950/60 px-2.5 py-1.5 text-xs font-bold text-rose-200"
              title="มีคำสั่งเสี่ยงรออนุมัติ — เปิด 📡 Monitor"
            >
              🛡️ {pendingApprovalCount} Approval
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setViewMode("monitor");
                setGuardrailManualOpen((v) => !v);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-2.5 py-1.5 text-xs font-semibold text-emerald-300"
              title="ไม่มีคำสั่งเสี่ยงค้าง — คลิกเพื่อเปิด/ปิด Guardrail Gate ใน 📡 Monitor"
            >
              🛡️ All Clear
            </button>
          )}

          <button
            type="button"
            onClick={toggleTheme}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              themeMode === "pastel"
                ? "border-amber-500/50 bg-amber-950/50 text-amber-200 hover:bg-amber-900/60"
                : "border-violet-500/50 bg-violet-950/60 text-violet-200 hover:bg-violet-900/60"
            }`}
            title="สลับธีม Pastel Modern Office / Dark HUD"
          >
            {themeMode === "pastel" ? (
              <>
                <Sun className="h-3.5 w-3.5" />
                Pastel Office
              </>
            ) : (
              <>
                <Moon className="h-3.5 w-3.5" />
                Dark HUD
              </>
            )}
          </button>

          {selectedAgent && (
            <button
              type="button"
              onClick={() => setSelectedAgent(null)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Filter: {ROLE_LABELS[selectedAgent]} (Reset)
            </button>
          )}

          <button
            type="button"
            onClick={() => setSoundEnabled((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
              soundEnabled
                ? "border-cyan-500/50 bg-cyan-950/60 text-cyan-200 hover:bg-cyan-900/60"
                : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
            }`}
            title="เปิด/ปิดเสียงเตือนเมื่อมีงานรอ Allow"
          >
            {soundEnabled ? (
              <Volume2 className="h-3.5 w-3.5" />
            ) : (
              <VolumeX className="h-3.5 w-3.5" />
            )}
            {soundEnabled ? "Sound ON" : "Muted"}
          </button>

          <button
            type="button"
            onClick={toggleVoice}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
              voiceEnabled
                ? "border-emerald-500/50 bg-emerald-950/60 text-emerald-200 hover:bg-emerald-900/60"
                : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
            }`}
            title="เปิด/ปิดเสียงพูดภาษาไทยรายงานสถานะงาน (Web Speech TTS)"
          >
            {voiceEnabled ? (
              <Ear className="h-3.5 w-3.5" />
            ) : (
              <EarOff className="h-3.5 w-3.5" />
            )}
            {voiceEnabled ? "Voice ON" : "Voice OFF"}
          </button>

          <button
            type="button"
            onClick={() => setPairModalOpen(true)}
            className="inline-flex items-center gap-1 rounded-lg border border-violet-500/50 bg-violet-950/60 px-2.5 py-1.5 text-xs text-violet-200 hover:bg-violet-900/60"
            title="จับคู่มือถือผ่าน QR (iPhone / Android)"
          >
            <Smartphone className="h-3.5 w-3.5" />
            <QrCode className="h-3.5 w-3.5" />
            Mobile QR
          </button>

          {/* Phase F: Tools popover — secondary controls */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setToolsOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              title="เครื่องมือเพิ่มเติม"
            >
              <Settings className="h-3.5 w-3.5" />
              Tools
            </button>
            {toolsOpen && (
              <>
                <div
                  className="fixed inset-0 z-20"
                  onClick={() => setToolsOpen(false)}
                />
                <div className="absolute right-0 z-30 mt-1 w-56 space-y-1 rounded-lg border border-slate-700 bg-[#0F1624] p-2 shadow-xl">
                  <button
                    type="button"
                    onClick={() => {
                      startDemo();
                      setToolsOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] font-semibold text-amber-200 hover:bg-amber-950/50"
                  >
                    <Play className="h-3.5 w-3.5" />
                    {demoRunning ? "Replaying..." : "▶ Simulate Scenario"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMode(mode === "live" ? "demo" : "live");
                      setToolsOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] font-semibold text-cyan-200 hover:bg-cyan-950/50"
                  >
                    <Radio className="h-3.5 w-3.5" />
                    {mode === "live" ? "สลับไป DEMO" : "กลับโหมด LIVE"}
                  </button>
                  {notifPerm !== "granted" ? (
                    <button
                      type="button"
                      onClick={() => void requestDesktopPopup()}
                      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] font-semibold text-amber-200 hover:bg-amber-950/50"
                    >
                      <Bell className="h-3.5 w-3.5" />
                      🔔 Enable Popup
                    </button>
                  ) : (
                    <span className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[11px] font-semibold text-emerald-300">
                      <BellRing className="h-3.5 w-3.5" />
                      Popup ON
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      clearView();
                      setToolsOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] font-semibold text-slate-300 hover:bg-slate-800"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    🗑️ Clear View
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Flashing Alert Banner when Antigravity IDE or AIVA awaits Approval / Offline Choice */}
      <ApprovalAlertBanner
        tasks={rawSnapshot.tasks}
        aivaHeartbeat={rawSnapshot.heartbeats.aiva}
        soundEnabled={soundEnabled}
        onAction={triggerAction}
        onAivaHealthAction={handleAivaHealthAction}
      />

      {/* Phase F: mission ribbon auto-hides when idle */}
      {showMissionBar && (
        <MissionStatusBar summary={missionSummary} selectedAgent={selectedAgent} />
      )}

      {/* 3D Stage — hero in Monitor, collapsible compact stage in Studio */}
      {viewMode === "monitor" ? (
        <Workshop3DStage
          snapshot={rawSnapshot}
          selectedAgent={selectedAgent}
          onSelectAgent={setSelectedAgent}
          onRetryAiva={() => handleAivaHealthAction("check")}
          onKillTask={(taskId) => triggerAction(taskId, "kill")}
          themeMode={themeMode}
        />
      ) : (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => setCompact3dCollapsed((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-slate-300 hover:border-cyan-500/50 hover:text-cyan-200"
          >
            {compact3dCollapsed ? "🎬 แสดงเวที 3D" : "🎬 ซ่อนเวที 3D"}
          </button>
          {!compact3dCollapsed && (
            <Workshop3DStage
              snapshot={rawSnapshot}
              selectedAgent={selectedAgent}
              onSelectAgent={setSelectedAgent}
              onRetryAiva={() => handleAivaHealthAction("check")}
              onKillTask={(taskId) => triggerAction(taskId, "kill")}
              themeMode={themeMode}
              compact
            />
          )}
        </div>
      )}

      {/* 📡 Monitor: GuardrailGate (auto-collapse) + 2-column ops grid */}
      {viewMode === "monitor" && showGuardrailGate && (
        <div className="h-[300px]">
          <GuardrailGate tasks={snapshot.tasks} onAction={triggerAction} />
        </div>
      )}
      {viewMode === "monitor" && (
        <section className="grid flex-1 grid-cols-1 gap-3 lg:grid-cols-12">
          <div className="h-[360px] lg:col-span-6 lg:h-[400px]">
            <WaterfallTimeline
              tasks={snapshot.tasks}
              selectedAgent={selectedAgent}
            />
          </div>
          <div className="h-[360px] lg:col-span-6 lg:h-[400px]">
            <SplitTerminal
              telemetry={snapshot.telemetry}
              summary={missionSummary}
              selectedAgent={selectedAgent}
              prefill={pendingPrefill}
              onConsumePrefill={() => setPendingPrefill(null)}
            />
          </div>
        </section>
      )}

      {/* 🏢 Team & Bots: full-width studio */}
      {viewMode === "studio" && (
        <section className="flex flex-1 flex-col">
          <TeamBotsStudio />
        </section>
      )}

      {/* Mobile Pairing QR Modal (Phase B B.2a) */}
      <MobilePairModal
        open={pairModalOpen}
        onClose={() => setPairModalOpen(false)}
      />
    </main>
  );
}