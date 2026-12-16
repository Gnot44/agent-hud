/**
 * Phase B B.2a — Browser Thai Voice TTS Engine.
 * Client-safe: never imports node:fs or other Node-only modules.
 */
import type { AgentName, AgentTask, HudSnapshot } from "./types";

const THAI_ROLE_LABELS: Record<AgentName, string> = {
  antigravity: "แอนติกราวิตี้",
  aiva_chief: "เอไอวีเอ ชีฟ",
  aiva: "บิวเดอร์",
  aiva_qa: "คิวเอ",
  aiva_critic: "คริติก",
};

/** Privacy gate: true when the task belongs to a confidential (office-ops) project. */
export function isConfidentialTask(task: AgentTask, snapshot?: HudSnapshot): boolean {
  const isPrivate = (task as AgentTask & { is_private?: boolean }).is_private;
  if (isPrivate === true) return true;
  if (/\[office-ops\]|\[REDACTED|\bmetadata[ -]only\b|\boffice-ops\b/i.test(task.title)) {
    return true;
  }
  if (/\[REDACTED|\boffice-ops\b/i.test(task.command_payload)) return true;
  return Boolean(
    snapshot?.telemetry.some(
      (t) => t.task_id === task.id && t.raw_payload?.is_private === true
    )
  );
}

function thaiTaskLabel(task: AgentTask): string {
  if (task.bot_id) return `บอท ${task.bot_id.replace(/[-_]+/g, " ")}`;
  return THAI_ROLE_LABELS[task.executor] ?? task.executor;
}

/**
 * Derive Thai announcement lines from snapshot-to-snapshot transitions.
 * Returns [] on initial load (prev === null) so the page never speaks on mount.
 * Confidential tasks NEVER leak title/command_payload into spoken lines.
 */
export function deriveVoiceAnnouncements(
  prev: HudSnapshot | null,
  next: HudSnapshot
): string[] {
  if (prev === null) return [];

  const prevStatusById = new Map<string, AgentTask["status"]>();
  for (const t of prev.tasks) prevStatusById.set(t.id, t.status);

  const lines: string[] = [];

  // 1) Newly awaiting-approval tasks.
  for (const task of next.tasks) {
    if (task.status !== "awaiting_approval") continue;
    if (prevStatusById.get(task.id) === "awaiting_approval") continue;
    if (isConfidentialTask(task, next)) {
      lines.push("มีคำสั่งในโปรเจกต์ชั้นความลับ รออนุมัติ");
    } else {
      lines.push("มีคำสั่งรออนุมัติจาก " + thaiTaskLabel(task));
    }
  }

  // 2) AIVA connection loss (fresh offline/error transition).
  const prevAiva = prev.heartbeats.aiva?.status;
  const nextAiva = next.heartbeats.aiva?.status;
  if (
    (nextAiva === "offline" || nextAiva === "error") &&
    prevAiva !== "offline" &&
    prevAiva !== "error"
  ) {
    lines.push("แจ้งเตือน ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ เอไอวีเอ ได้");
  }

  // 3) Delegated task completion / failure.
  for (const task of next.tasks) {
    const prevStatus = prevStatusById.get(task.id);
    if (prevStatus !== "running" && prevStatus !== "pending") continue;
    if (task.status !== "completed" && task.status !== "failed") continue;
    if (task.executor === "antigravity" && !task.bot_id) continue;
    const confidential = isConfidentialTask(task, next);
    const label = thaiTaskLabel(task);
    if (task.status === "completed") {
      lines.push(
        confidential
          ? "งานในโปรเจกต์ชั้นความลับ เสร็จสมบูรณ์"
          : `${label} ทำงานเสร็จสมบูรณ์`
      );
    } else {
      lines.push(
        confidential
          ? "แจ้งเตือน งานในโปรเจกต์ชั้นความลับ พบข้อผิดพลาด"
          : `แจ้งเตือน ${label} พบข้อผิดพลาด`
      );
    }
  }

  // Deduplicate preserving order, cap at 3 lines.
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const line of lines) {
    if (!seen.has(line)) {
      seen.add(line);
      unique.push(line);
    }
  }
  return unique.slice(0, 3);
}

/** Speak Thai lines via the Web Speech API. Safe no-op when unsupported. */
export function speakThaiLines(lines: string[]): void {
  if (!lines.length) return;
  if (typeof window === "undefined") return;
  if (!("speechSynthesis" in window)) return;
  if (typeof SpeechSynthesisUtterance === "undefined") return;
  try {
    if (lines.some((l) => l.includes("รออนุมัติ") || l.includes("แจ้งเตือน"))) {
      window.speechSynthesis.cancel();
    }
    const thaiVoice = window.speechSynthesis
      .getVoices()
      .find((v) => v.lang?.toLowerCase().startsWith("th"));
    for (const line of lines) {
      const u = new SpeechSynthesisUtterance(line);
      u.lang = "th-TH";
      u.rate = 1.05;
      if (thaiVoice) u.voice = thaiVoice;
      window.speechSynthesis.speak(u);
    }
  } catch {
    // TTS must never break the HUD.
  }
}