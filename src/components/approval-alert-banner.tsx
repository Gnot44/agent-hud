"use client";

import React, { useEffect, useRef, useState } from "react";
import { AlertTriangle, BellRing, Check, ExternalLink, RefreshCw, WifiOff, X, Zap } from "lucide-react";
import type { AgentHeartbeat, AgentTask, TaskActionType } from "@/lib/types";

interface ApprovalAlertBannerProps {
  tasks: AgentTask[];
  aivaHeartbeat?: AgentHeartbeat;
  soundEnabled: boolean;
  onAction: (
    taskId: string,
    action: TaskActionType,
    editedPayload?: string
  ) => Promise<void>;
  onAivaHealthAction?: (action: "check" | "fallback_antigravity") => Promise<void>;
}

function playApprovalChime() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [880, 1174.66]; // A5 -> D6 clear attention chime
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, now + idx * 0.16);
      gain.gain.setValueAtTime(0.001, now + idx * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.16, now + idx * 0.16 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.16 + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.16);
      osc.stop(now + idx * 0.16 + 0.3);
    });
    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 800);
  } catch {
    // Browser autoplay policy may block audio until first click
  }
}

export function isIdeWindowApproval(task: AgentTask): boolean {
  return (
    task.matched_rules.some((r) => r.id === "IDE-ALLOW") ||
    task.executor === "antigravity"
  );
}

export function ApprovalAlertBanner({
  tasks,
  aivaHeartbeat,
  soundEnabled,
  onAction,
  onAivaHealthAction,
}: ApprovalAlertBannerProps) {
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(new Set());
  const [dismissedAivaStatus, setDismissedAivaStatus] = useState<string | null>(null);
  const [checkingAiva, setCheckingAiva] = useState(false);
  const notifiedIdsRef = useRef<Set<string>>(new Set());

  const pending = tasks.filter(
    (t) => t.status === "awaiting_approval" && !dismissedIds.has(t.id)
  );
  const isAivaDown =
    aivaHeartbeat?.status === "error" || aivaHeartbeat?.status === "offline";
  const isFallbackSolo = aivaHeartbeat?.metrics.fallback_mode === "antigravity_solo";
  const aivaDownKey = isAivaDown
    ? `${aivaHeartbeat.status}|${aivaHeartbeat.metrics.last_error ?? "offline"}`
    : null;
  const showAivaChoiceBanner =
    Boolean(aivaDownKey) &&
    !isFallbackSolo &&
    dismissedAivaStatus !== aivaDownKey &&
    pending.length === 0;

  const handleAivaChoice = async (action: "check" | "fallback_antigravity") => {
    if (!onAivaHealthAction) return;
    setCheckingAiva(true);
    try {
      await onAivaHealthAction(action);
    } finally {
      setCheckingAiva(false);
    }
  };

  // Trigger audio chime, Windows desktop notification & flashing tab title on new awaiting_approval task or AIVA error
  useEffect(() => {
    const defaultTitle = "Orbit Studio";
    if (pending.length === 0 && !showAivaChoiceBanner) {
      document.title = defaultTitle;
      return;
    }

    if (showAivaChoiceBanner && aivaDownKey) {
      const isErr = aivaHeartbeat?.status === "error";
      const errMsg =
        aivaHeartbeat?.metrics.last_error ??
        `ไม่สามารถเชื่อมต่อ AIVA (${aivaHeartbeat?.metrics.server_url ?? "127.0.0.1:8000"}) ได้`;
      if (isErr && !notifiedIdsRef.current.has(aivaDownKey)) {
        notifiedIdsRef.current.add(aivaDownKey);
        if (soundEnabled) playApprovalChime();
        if (
          typeof Notification !== "undefined" &&
          Notification.permission === "granted"
        ) {
          new Notification("⚠ AIVA เชื่อมต่อไม่สำเร็จ", {
            body: `${errMsg} — เลือกว่าจะลองต่อใหม่หรือให้ Antigravity ทำเอง`,
            tag: "aiva-conn-error",
          });
        }
      }
      document.title = isErr
        ? "⚠ [AIVA ERROR] Orbit Studio"
        : "🔌 [AIVA OFFLINE] Orbit Studio";
      return () => {
        document.title = defaultTitle;
      };
    }

    const newest = pending[0];
    if (!notifiedIdsRef.current.has(newest.id)) {
      notifiedIdsRef.current.add(newest.id);
      if (soundEnabled) {
        playApprovalChime();
      }
      if (
        typeof Notification !== "undefined" &&
        Notification.permission === "granted"
      ) {
        const ideNeed = isIdeWindowApproval(newest);
        new Notification(
          ideNeed
            ? "🔔 เปิด Antigravity เพื่อกด Allow"
            : "⚠ AIVA รอการอนุมัติคำสั่ง",
          {
            body: newest.title,
            tag: newest.id,
          }
        );
      }
    }

    let toggle = false;
    document.title = `⚠ [ALLOW] ${newest.title.slice(0, 28)}`;
    const timer = window.setInterval(() => {
      toggle = !toggle;
      document.title = toggle
        ? `🔔 เปิด Antigravity กด Allow!`
        : `⚠ [ALLOW] Orbit Studio`;
    }, 1200);

    return () => {
      window.clearInterval(timer);
      document.title = defaultTitle;
    };
  }, [pending, showAivaChoiceBanner, aivaDownKey, aivaHeartbeat, soundEnabled]);

  if (showAivaChoiceBanner && aivaDownKey) {
    const isErr = aivaHeartbeat?.status === "error";
    const srvUrl = aivaHeartbeat?.metrics.server_url ?? "http://127.0.0.1:8000/v1";
    const errMsg =
      aivaHeartbeat?.metrics.last_error ??
      `AIVA server unreachable (${srvUrl})`;
    return (
      <div
        role="alert"
        className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 px-4 py-2.5 shadow-lg ${
          isErr
            ? "border-rose-500 bg-rose-950/95 text-rose-100"
            : "border-amber-500/80 bg-slate-900/95 text-amber-100"
        }`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <div
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
              isErr ? "bg-rose-500/25 text-rose-300" : "bg-amber-500/20 text-amber-300"
            }`}
          >
            <WifiOff className="h-5 w-5 animate-pulse" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-extrabold tracking-wide uppercase">
              {isErr
                ? "⚠ AIVA เชื่อมต่อไม่สำเร็จ — เลือกว่าจะลองต่อ AIVA ใหม่ หรือให้ Antigravity รับงานทำเอง"
                : "🔌 AIVA ออฟไลน์ — ต้องการลอง Connect กับ AIVA ก่อน หรือให้ Antigravity รับงานทำเองได้เลย?"}
            </div>
            <p className="mt-0.5 truncate font-mono text-[11px] opacity-85">
              {errMsg}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={checkingAiva}
            onClick={() => handleAivaChoice("check")}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-amber-400 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checkingAiva ? "animate-spin" : ""}`} />
            {checkingAiva ? "กำลังเช็ค..." : "ลอง Connect AIVA ใหม่"}
          </button>
          <button
            type="button"
            disabled={checkingAiva}
            onClick={() => handleAivaChoice("fallback_antigravity")}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-cyan-500 disabled:opacity-60"
          >
            <Zap className="h-3.5 w-3.5" />
            ให้ Antigravity ทำเองได้เลย
          </button>
          <button
            type="button"
            onClick={() => setDismissedAivaStatus(aivaDownKey)}
            className="rounded-lg border border-slate-600 bg-slate-800/70 px-2 py-1.5 text-[11px] text-slate-200 hover:bg-slate-700"
          >
            ซ่อน
          </button>
        </div>
      </div>
    );
  }

  if (pending.length === 0) return null;

  const task = pending[0];
  const needsIde = isIdeWindowApproval(task);

  return (
    <div
      role="alert"
      className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 px-4 py-2.5 shadow-lg ${
        needsIde
          ? "border-amber-400 bg-gradient-to-r from-amber-950/95 via-rose-950/90 to-amber-950/95 text-amber-100"
          : "border-rose-500 bg-rose-950/95 text-rose-100"
      }`}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <div
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
            needsIde ? "bg-amber-500/25 text-amber-300" : "bg-rose-500/25 text-rose-300"
          }`}
        >
          {needsIde ? (
            <BellRing className="h-5 w-5 animate-bounce" />
          ) : (
            <AlertTriangle className="h-5 w-5 animate-pulse" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-extrabold tracking-wide uppercase">
              {needsIde
                ? "🔔 กรุณาสลับไปที่หน้าต่าง Antigravity IDE เพื่อกด Allow / ตอบคำถาม"
                : "⚠ AIVA Guardrail — รอการอนุมัติคำสั่ง"}
            </span>
            {pending.length > 1 && (
              <span className="rounded border border-slate-600 bg-slate-800/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-200">
                +{pending.length - 1} more
              </span>
            )}
          </div>
          <p className="mt-0.5 truncate text-xs text-slate-100">
            <span className="font-semibold">{task.title}</span>
            {task.command_payload && (
              <span className="ml-2 font-mono text-[11px] text-amber-200/80">
                ({task.command_payload.slice(0, 90)})
              </span>
            )}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {needsIde ? (
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/60 bg-amber-500/20 px-3 py-1.5 text-xs font-bold text-amber-200">
            <ExternalLink className="h-3.5 w-3.5" />
            Switch to Antigravity Window
          </span>
        ) : (
          <>
            <button
              type="button"
              onClick={() => onAction(task.id, "approve")}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-500"
            >
              <Check className="h-3.5 w-3.5" /> Allow
            </button>
            <button
              type="button"
              onClick={() => onAction(task.id, "reject")}
              className="inline-flex items-center gap-1 rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-600"
            >
              <X className="h-3.5 w-3.5" /> Deny
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() =>
            setDismissedIds((prev) => new Set(prev).add(task.id))
          }
          className="rounded-lg border border-slate-600 bg-slate-800/70 px-2 py-1.5 text-[11px] text-slate-200 hover:bg-slate-700"
          title="ซ่อนแถบเตือนรายการนี้ชั่วคราว"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}
