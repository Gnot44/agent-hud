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
import { GuardrailGate } from "@/components/guardrail-gate";
import { SplitTerminal } from "@/components/split-terminal";
import { ROLE_LABELS, deriveMissionSummary } from "@/lib/workshop-state";
import type { HudThemeMode } from "@/lib/workshop-scene";
import { deriveVoiceAnnouncements, speakThaiLines } from "@/lib/voice-tts";
import type { HudSnapshot } from "@/lib/types";

export default function AgentHudPage() {
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [notifPerm, setNotifPerm] = useState<string>("default");
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [pairModalOpen, setPairModalOpen] = useState(false);
  const [themeMode, setThemeMode] = useState<HudThemeMode>("pastel");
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
  // 3 bottom operational panels (Waterfall / Gate / Terminal) honor the agent filter
  const missionSummary = useMemo(() => deriveMissionSummary(rawSnapshot), [rawSnapshot]);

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
            <h1 className="text-sm font-bold tracking-wider text-slate-100">
              AGENT WORKSHOP <span className="text-cyan-400">3D</span>{" "}
              <span className="text-slate-500">×</span> GLOBAL-RULE HUD
            </h1>
            <p className="text-[11px] text-slate-400">
              Pastel Modern Multi-Team Campus • Antigravity &amp; AIVA Co-Op • SQLite WAL
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Connection / Mode Pill */}
          <div className="inline-flex items-center rounded-lg border border-slate-700 bg-slate-900 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setMode("live")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors ${
                mode === "live"
                  ? "bg-cyan-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Radio className="h-3.5 w-3.5" />
              LIVE {mode === "live" && (connected ? "• ON" : "• WAIT")}
            </button>
            <button
              type="button"
              onClick={() => setMode("demo")}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                mode === "demo"
                  ? "bg-amber-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              DEMO
            </button>
          </div>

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

          <button
            type="button"
            onClick={startDemo}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
          >
            <Play className="h-3.5 w-3.5" />
            {demoRunning ? "Replaying..." : "Simulate Scenario"}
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

          {notifPerm !== "granted" && (
            <button
              type="button"
              onClick={requestDesktopPopup}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-500/50 bg-amber-950/50 px-2.5 py-1.5 text-xs text-amber-200 hover:bg-amber-900/60"
              title="เปิดแจ้งเตือน Windows Popup มุมจอเมื่อ Antigravity รอคุณกด Allow"
            >
              <Bell className="h-3.5 w-3.5" />
              Enable Popup
            </button>
          )}
          {notifPerm === "granted" && (
            <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-2.5 py-1.5 text-xs text-emerald-300">
              <BellRing className="h-3.5 w-3.5" />
              Popup ON
            </span>
          )}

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

          <button
            type="button"
            onClick={clearView}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
            title="UI-only clear — preserves SQLite history"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear View
          </button>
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

      {/* Mission Progress Ribbon: overall status + who is doing what right now */}
      <MissionStatusBar summary={missionSummary} selectedAgent={selectedAgent} />

      {/* Top Hero Section: Interactive 3D Engineering Workshop */}
      <Workshop3DStage
        snapshot={rawSnapshot}
        selectedAgent={selectedAgent}
        onSelectAgent={setSelectedAgent}
        onRetryAiva={() => handleAivaHealthAction("check")}
        themeMode={themeMode}
      />

      {/* Bottom Section: 3-Column Industrial Operations Deck (All Visible Above Fold) */}
      <section className="grid flex-1 grid-cols-1 gap-3 lg:grid-cols-12">
        <div className="h-[360px] lg:col-span-4 lg:h-[400px]">
          <WaterfallTimeline tasks={snapshot.tasks} selectedAgent={selectedAgent} />
        </div>
        <div className="h-[360px] lg:col-span-4 lg:h-[400px]">
          <GuardrailGate tasks={snapshot.tasks} onAction={triggerAction} />
        </div>
        <div className="h-[360px] lg:col-span-4 lg:h-[400px]">
          <SplitTerminal telemetry={snapshot.telemetry} summary={missionSummary} selectedAgent={selectedAgent} />
        </div>
      </section>

      {/* Mobile Pairing QR Modal (Phase B B.2a) */}
      <MobilePairModal
        open={pairModalOpen}
        onClose={() => setPairModalOpen(false)}
      />
    </main>
  );
}
