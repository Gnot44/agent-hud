"use client";

import React, { useState } from "react";
import {
  Check,
  Edit3,
  Info,
  ShieldAlert,
  ShieldCheck,
  Skull,
  X,
} from "lucide-react";
import type { AgentTask, TaskActionType } from "@/lib/types";
import {
  getProcessTagForTask,
  processTagClass,
  ROLE_BADGE_CLASS,
  ROLE_LABELS,
} from "@/lib/workshop-state";

interface GuardrailGateProps {
  tasks: AgentTask[];
  onAction: (
    taskId: string,
    action: TaskActionType,
    editedPayload?: string
  ) => Promise<void>;
}

/**
 * Phase F: a guardrail task is "live" (worth surfacing as a top banner) when
 * it is NOT the chief's own task and it is either awaiting approval or
 * actively running with a real process / elevated risk. Finished, low-risk
 * local tasks never light the banner.
 */
export function isLiveGuardrailTask(t: AgentTask): boolean {
  return (
    t.executor !== "aiva_chief" &&
    (t.status === "awaiting_approval" ||
      (t.status === "running" && (t.pid !== null || t.risk_level !== "low")))
  );
}

export function GuardrailGate({ tasks, onAction }: GuardrailGateProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftPayload, setDraftPayload] = useState("");
  // Phase F: live guardrail items by default; optional history toggle
  const [showHistory, setShowHistory] = useState(false);

  // Monitor-Only: AIVA Chief (OpenCode Desktop) sessions are never gated/approved here —
  // they surface as a soft INPUT NEEDED indicator on the 3D Stage instead.
  const liveTasks = tasks.filter(isLiveGuardrailTask);
  const historyTasks = tasks.filter(
    (t) =>
      t.executor !== "aiva_chief" &&
      (t.status === "completed" ||
        t.status === "failed" ||
        t.status === "killed" ||
        t.status === "rejected") &&
      (t.risk_level === "medium" || t.risk_level === "high")
  );
  const visibleTasks = showHistory
    ? [...liveTasks, ...historyTasks]
    : liveTasks;

  const pendingApprovals = liveTasks.filter(
    (t) => t.status === "awaiting_approval"
  ).length;

  const gateTask =
    visibleTasks.find((t) => t.status === "awaiting_approval") ?? null;

  return (
    <div className="flex h-full flex-col rounded-xl border border-slate-700/80 bg-[#0F1624] p-3 shadow-lg">
      <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <h2 className="flex items-center gap-1.5 text-xs font-bold tracking-wider text-slate-200 uppercase">
          <ShieldAlert
            className={`h-4 w-4 ${
              pendingApprovals > 0 ? "animate-pulse text-rose-400" : "text-emerald-400"
            }`}
          />
          Guardrail &amp; Approval Gate
        </h2>
        <span
          className={`rounded-md px-2 py-0.5 font-mono text-[10px] font-bold ${
            pendingApprovals > 0
              ? "bg-rose-500/25 text-rose-300"
              : "bg-emerald-950/70 text-emerald-300"
          }`}
        >
          {pendingApprovals > 0
            ? `${pendingApprovals} NEED APPROVAL`
            : `${visibleTasks.length} FLAGGED`}
        </span>
      </div>

      {/* Scope Info Note */}
      <div className="mb-2.5 flex items-start gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1.5 text-[10px] leading-relaxed text-slate-400">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-cyan-400" />
        <span>
          <strong className="text-slate-200">AIVA / Local Queue:</strong> กด{" "}
          <span className="text-emerald-300">Approve / Kill</span> ได้จากหน้านี้ทันที •{" "}
          <strong className="text-slate-200">Antigravity IDE Prompt:</strong>{" "}
          ต้องกดยืนยันในหน้าต่าง Antigravity ตามกฎความปลอดภัยระบบ •{" "}
          <strong className="text-slate-200">AIVA Chief (OpenCode Desktop):</strong>{" "}
          <span className="text-cyan-300">Monitor-Only</span> — ไม่เข้าคิวอนุมัติ ไม่กดยืนยันแทน
          จัดการบน Desktop โดยตรง (แสดงเป็น INPUT NEEDED สีอำพัน)
        </span>
      </div>

      {/* 1-line Gate Status strip */}
      <div
        className={`mb-2.5 shrink-0 truncate rounded-md border px-2.5 py-1 text-[10px] font-bold ${
          gateTask
            ? "animate-pulse border-rose-500/60 bg-rose-950/50 text-rose-200"
            : "border-emerald-500/40 bg-emerald-950/40 text-emerald-300"
        }`}
      >
        {gateTask
          ? `⚠ รออนุมัติจากคุณ: [${ROLE_LABELS[gateTask.executor]}] — ${gateTask.title}`
          : "✓ ไม่มีคำสั่งค้างรออนุมัติ"}
      </div>

      {/* Phase F: optional history toggle for finished medium/high-risk commands */}
      {historyTasks.length > 0 && (
        <button
          type="button"
          onClick={() => setShowHistory((v) => !v)}
          className="mb-2.5 inline-flex shrink-0 items-center gap-1 self-start rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-slate-400 hover:border-slate-600 hover:text-slate-200"
        >
          {showHistory
            ? "ซ่อนประวัติคำสั่งเสี่ยงที่จบแล้ว"
            : `ดูประวัติคำสั่งเสี่ยงที่จบแล้ว (${historyTasks.length})`}
        </button>
      )}

      {visibleTasks.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-emerald-500/20 bg-emerald-950/15 p-4 text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-full border border-emerald-500/30 bg-emerald-950/60">
            <ShieldCheck className="h-6 w-6 text-emerald-400" />
          </div>
          <div>
            <p className="text-xs font-bold text-emerald-300">
              ALL CLEAR • 15 Global Rules Active
            </p>
            <p className="mt-0.5 text-[11px] text-slate-400">
              ยังไม่พบคำสั่งเสี่ยง WatchGuard EDR หรือคำสั่งลบข้อมูล
            </p>
          </div>
        </div>
      ) : (
        <div className="flex-1 space-y-2.5 overflow-y-auto pr-1">
          {visibleTasks.slice(0, 8).map((task) => {
            const isEditing = editingId === task.id;
            const isHigh = task.risk_level === "high";
            return (
              <div
                key={task.id}
                className={`rounded-lg border p-2.5 text-xs ${
                  isHigh
                    ? "border-rose-500/60 bg-rose-950/25"
                    : task.risk_level === "medium"
                      ? "border-amber-500/50 bg-amber-950/20"
                      : "border-slate-700 bg-slate-900/80"
                }`}
              >
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <span className="truncate font-bold text-slate-100">
                    {task.title}
                  </span>
                  <span
                    className={`shrink-0 rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                      isHigh
                        ? "border-rose-500/50 bg-rose-950/75 text-rose-200"
                        : task.risk_level === "medium"
                          ? "border-amber-500/50 bg-amber-950/75 text-amber-200"
                          : "border-slate-600 bg-slate-800 text-slate-200"
                    }`}
                  >
                    {task.risk_level} • {task.status}
                  </span>
                </div>

                {/* WHO owns this command + WHICH process it belongs to */}
                <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                  {task.bot_id ? (
                    <span className="rounded border border-pink-500/45 bg-pink-950/60 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-pink-200">
                      @{task.bot_id}
                    </span>
                  ) : (
                    <span
                      className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase ${ROLE_BADGE_CLASS[task.executor]}`}
                    >
                      {ROLE_LABELS[task.executor]}
                    </span>
                  )}
                  <span
                    className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase ${processTagClass(getProcessTagForTask(task))}`}
                  >
                    {getProcessTagForTask(task)}
                  </span>
                </div>

                {task.matched_rules.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-1">
                    {task.matched_rules.map((r) => (
                      <span
                        key={r.id}
                        className="rounded border border-rose-500/40 bg-rose-950/70 px-1.5 py-0.5 font-mono text-[10px] text-rose-200"
                        title={r.reason}
                      >
                        {r.id}: {r.title}
                      </span>
                    ))}
                  </div>
                )}

                {isEditing ? (
                  <textarea
                    value={draftPayload}
                    onChange={(e) => setDraftPayload(e.target.value)}
                    rows={2}
                    className="mb-2 w-full rounded border border-cyan-500/50 bg-slate-950 p-1.5 font-mono text-[11px] text-cyan-200 focus:outline-none"
                  />
                ) : (
                  <pre className="mb-2 max-h-16 overflow-x-auto whitespace-pre-wrap rounded bg-slate-950/90 p-1.5 font-mono text-[11px] text-slate-200">
                    {task.command_payload || "(no command payload)"}
                  </pre>
                )}

                <div className="flex flex-wrap items-center gap-1.5">
                  {task.status === "awaiting_approval" &&
                    (task.matched_rules.some((r) => r.id === "IDE-ALLOW") ||
                    task.executor === "antigravity" ? (
                      <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/60 bg-amber-950/70 px-2.5 py-1 text-[11px] font-bold text-amber-200">
                        🔔 เปิดหน้าต่าง Antigravity เพื่อกด Allow / ตอบคำถาม
                      </span>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => onAction(task.id, "approve")}
                          className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-500"
                        >
                          <Check className="h-3.5 w-3.5" /> Allow
                        </button>
                        {isEditing ? (
                          <button
                            type="button"
                            onClick={async () => {
                              await onAction(task.id, "edit", draftPayload);
                              setEditingId(null);
                            }}
                            className="inline-flex items-center gap-1 rounded-md bg-cyan-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-cyan-500"
                          >
                            <Check className="h-3.5 w-3.5" /> Save &amp; Allow
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(task.id);
                              setDraftPayload(task.command_payload);
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-600 bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                          >
                            <Edit3 className="h-3 w-3" /> Edit
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onAction(task.id, "reject")}
                          className="inline-flex items-center gap-1 rounded-md bg-rose-700 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-rose-600"
                        >
                          <X className="h-3.5 w-3.5" /> Deny
                        </button>
                      </>
                    ))}
                  {(task.status === "running" ||
                    task.status === "awaiting_approval") &&
                    task.pid !== null && (
                      <button
                        type="button"
                        onClick={() => onAction(task.id, "kill")}
                        className="ml-auto inline-flex items-center gap-1 rounded-md border border-rose-500/70 bg-rose-950/80 px-2 py-1 text-[11px] font-bold text-rose-200 hover:bg-rose-700 hover:text-white"
                      >
                        <Skull className="h-3.5 w-3.5" /> Kill PID {task.pid}
                      </button>
                    )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
