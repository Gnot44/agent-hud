"use client";

/**
 * Phase C C.3 — Desktop Routines tab: list, create and control
 * paused-by-default scheduled routines (`agent_routines`).
 *
 * CRITICAL INVARIANTS: zero `three` imports, zero raw HTML injection.
 * All routines are created in the Paused state and must be enabled manually.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CalendarClock,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  Zap,
} from "lucide-react";
import type { AgentRoutine, RoutineScheduleKind } from "@/lib/types";
import { formatLocalTime } from "@/lib/workshop-state";

interface BotPill {
  slug: string;
  name: string;
}

const BUILTIN_TARGETS = ["builder", "qa", "critic"] as const;

const WEEKDAY_LABELS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const PRESET_MORNING_BRIEF = {
  action: "create",
  name: "เลขาส่วนตัว — Morning Briefing (08:30 จ.-ศ.)",
  target: "executive-secretary",
  schedule_kind: "weekdays",
  time_hm: "08:30",
  prompt:
    "สรุป Morning Briefing เช้านี้ (เช็คเมล VIP 24 ชม. แบบไม่เปลี่ยนสถานะ Unread + เช็คตารางประชุมวันนี้และเตือนนัดชนกันใน GMT+7 แบบ Read-Only)",
} as const;

interface RoutineFormState {
  name: string;
  target: string;
  schedule_kind: RoutineScheduleKind;
  time_hm: string;
  weekday: number;
  interval_minutes: number;
  working_dir: string;
  prompt: string;
}

const EMPTY_FORM: RoutineFormState = {
  name: "",
  target: "builder",
  schedule_kind: "weekdays",
  time_hm: "08:30",
  weekday: 1,
  interval_minutes: 60,
  working_dir: "",
  prompt: "",
};

function scheduleSummary(routine: AgentRoutine): string {
  switch (routine.schedule_kind) {
    case "daily":
      return `Daily ${routine.time_hm}`;
    case "weekdays":
      return `Weekdays ${routine.time_hm}`;
    case "weekly":
      return `Weekly ${WEEKDAY_LABELS[routine.weekday] ?? "?"} ${routine.time_hm}`;
    case "interval":
      return `Every ${routine.interval_minutes}m`;
  }
}

export function RoutinesPanel() {
  const [routines, setRoutines] = useState<AgentRoutine[]>([]);
  const [bots, setBots] = useState<BotPill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<RoutineFormState>(EMPTY_FORM);
  const [formBusy, setFormBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const fetchRoutines = useCallback(async () => {
    try {
      const res = await fetch("/api/routines", { cache: "no-store" });
      if (!res.ok) throw new Error(`GET /api/routines -> ${res.status}`);
      const data = (await res.json()) as { routines?: AgentRoutine[] };
      setRoutines(Array.isArray(data.routines) ? data.routines : []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "โหลดรายการตารางงานไม่สำเร็จ");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchRoutines();
    void (async () => {
      try {
        const res = await fetch("/api/bots", { cache: "no-store" });
        if (res.ok) {
          const data = (await res.json()) as { bots?: BotPill[] };
          setBots(Array.isArray(data.bots) ? data.bots : []);
        }
      } catch {
        // Bot list is best-effort; built-in targets still work.
      }
    })();
  }, [fetchRoutines]);

  const targetOptions = useMemo(() => {
    const custom = bots
      .map((b) => b.slug)
      .filter((slug) => !BUILTIN_TARGETS.includes(slug as (typeof BUILTIN_TARGETS)[number]));
    return [...custom, ...BUILTIN_TARGETS];
  }, [bots]);

  const postRoutine = async (body: Record<string, unknown>): Promise<boolean> => {
    const res = await fetch("/api/routines", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as
        | { error?: string }
        | null;
      throw new Error(data?.error ? String(data.error) : `HTTP ${res.status}`);
    }
    return true;
  };

  const runAction = async (id: string, body: Record<string, unknown>) => {
    if (busyId) return;
    setBusyId(id);
    setError(null);
    setFeedback(null);
    try {
      await postRoutine(body);
      await fetchRoutines();
      const action = typeof body.action === "string" ? body.action : "";
      setFeedback(
        action === "delete"
          ? "ลบตารางงานแล้ว"
          : action === "run_now"
            ? "สั่งรันงานทันทีแล้ว"
            : "อัปเดตสถานะตารางงานแล้ว"
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "ดำเนินการไม่สำเร็จ");
    } finally {
      setBusyId(null);
    }
  };

  const submitForm = async () => {
    if (formBusy) return;
    const name = form.name.trim();
    const prompt = form.prompt.trim();
    if (!name || !prompt) {
      setError("กรุณากรอกชื่อและคำสั่ง (prompt) ให้ครบ");
      return;
    }
    setFormBusy(true);
    setError(null);
    setFeedback(null);
    try {
      const payload: Record<string, unknown> = {
        action: "create",
        name,
        target: form.target,
        schedule_kind: form.schedule_kind,
        prompt,
      };
      if (form.schedule_kind === "interval") {
        payload.interval_minutes = Math.max(5, Math.floor(Number(form.interval_minutes) || 0));
      } else {
        payload.time_hm = form.time_hm;
        if (form.schedule_kind === "weekly") payload.weekday = Number(form.weekday);
      }
      if (form.working_dir.trim()) payload.working_dir = form.working_dir.trim();
      await postRoutine(payload);
      setShowForm(false);
      setForm(EMPTY_FORM);
      setFeedback("สร้างตารางงานแล้ว (สถานะ Paused — กดเปิดใช้งานเองได้)");
      await fetchRoutines();
    } catch (err) {
      setError(err instanceof Error ? err.message : "สร้างตารางงานไม่สำเร็จ");
    } finally {
      setFormBusy(false);
    }
  };

  const addPreset = async () => {
    if (formBusy) return;
    setFormBusy(true);
    setError(null);
    setFeedback(null);
    try {
      await postRoutine({ ...PRESET_MORNING_BRIEF });
      setFeedback("เพิ่มพรีเซ็ตเลขา Morning Brief แล้ว (สถานะ Paused)");
      await fetchRoutines();
    } catch (err) {
      setError(err instanceof Error ? err.message : "เพิ่มพรีเซ็ตไม่สำเร็จ");
    } finally {
      setFormBusy(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
      {/* Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setShowForm((v) => !v)}
          className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-semibold transition-colors ${
            showForm
              ? "border-cyan-500/60 bg-cyan-950/70 text-cyan-200"
              : "border-slate-700 bg-slate-900 text-slate-300 hover:border-cyan-500/50 hover:text-cyan-200"
          }`}
        >
          <Plus className="h-3 w-3" />
          New Routine
        </button>
        <button
          type="button"
          onClick={() => void addPreset()}
          disabled={formBusy}
          className="inline-flex items-center gap-1 rounded-md border border-violet-700/60 bg-violet-950/40 px-2 py-1 text-[10px] font-semibold text-violet-200 hover:border-violet-500/60 disabled:opacity-40"
          title="สร้างตารางงานพรีเซ็ต: เลขาส่วนตัว Morning Briefing 08:30 จ.-ศ."
        >
          <Zap className="h-3 w-3" />
          Preset: เลขา Morning Brief (08:30 จ.-ศ.)
        </button>
        <button
          type="button"
          onClick={() => {
            setLoading(true);
            void fetchRoutines();
          }}
          className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] font-semibold text-slate-300 hover:border-slate-600 hover:text-slate-100"
        >
          <RefreshCw className="h-3 w-3" />
          Refresh
        </button>
      </div>

      {feedback && (
        <p className="shrink-0 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[10px] text-emerald-200">
          {feedback}
        </p>
      )}
      {error && (
        <p className="shrink-0 rounded-md border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[10px] text-rose-200">
          {error}
        </p>
      )}

      {/* Compact creation form */}
      {showForm && (
        <form
          className="shrink-0 rounded-lg border border-slate-700 bg-slate-900/70 p-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            void submitForm();
          }}
        >
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-0.5 text-[10px] font-semibold text-slate-400">
              Name
              <input
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                maxLength={120}
                placeholder="เช่น Morning Brief"
                className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] font-normal text-slate-100 outline-none focus:border-cyan-500"
              />
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] font-semibold text-slate-400">
              Target
              <select
                value={form.target}
                onChange={(e) => setForm((f) => ({ ...f, target: e.target.value }))}
                className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] font-normal text-slate-100 outline-none focus:border-cyan-500"
              >
                {targetOptions.map((slug) => (
                  <option key={slug} value={slug}>
                    @{slug}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-0.5 text-[10px] font-semibold text-slate-400">
              Schedule
              <select
                value={form.schedule_kind}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    schedule_kind: e.target.value as RoutineScheduleKind,
                  }))
                }
                className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] font-normal text-slate-100 outline-none focus:border-cyan-500"
              >
                <option value="weekdays">Weekdays (จ.-ศ.)</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="interval">Interval</option>
              </select>
            </label>
            {form.schedule_kind === "interval" ? (
              <label className="flex flex-col gap-0.5 text-[10px] font-semibold text-slate-400">
                Interval (minutes, ≥ 5)
                <input
                  type="number"
                  min={5}
                  step={5}
                  value={form.interval_minutes}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, interval_minutes: Number(e.target.value) }))
                  }
                  className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] font-normal text-slate-100 outline-none focus:border-cyan-500"
                />
              </label>
            ) : (
              <label className="flex flex-col gap-0.5 text-[10px] font-semibold text-slate-400">
                Time (HH:MM)
                <input
                  type="time"
                  value={form.time_hm}
                  onChange={(e) => setForm((f) => ({ ...f, time_hm: e.target.value }))}
                  className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] font-normal text-slate-100 outline-none focus:border-cyan-500"
                />
              </label>
            )}
            {form.schedule_kind === "weekly" && (
              <label className="flex flex-col gap-0.5 text-[10px] font-semibold text-slate-400">
                Weekday
                <select
                  value={form.weekday}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, weekday: Number(e.target.value) }))
                  }
                  className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] font-normal text-slate-100 outline-none focus:border-cyan-500"
                >
                  {WEEKDAY_LABELS.map((label, idx) => (
                    <option key={label} value={idx}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="flex flex-col gap-0.5 text-[10px] font-semibold text-slate-400">
              Working dir (optional)
              <input
                value={form.working_dir}
                onChange={(e) =>
                  setForm((f) => ({ ...f, working_dir: e.target.value }))
                }
                placeholder="D:\workspace\my-project"
                className="rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] font-normal text-slate-100 outline-none focus:border-cyan-500"
              />
            </label>
          </div>
          <label className="mt-2 flex flex-col gap-0.5 text-[10px] font-semibold text-slate-400">
            Prompt
            <textarea
              value={form.prompt}
              onChange={(e) => setForm((f) => ({ ...f, prompt: e.target.value }))}
              rows={2}
              placeholder="คำสั่งที่ส่งให้บอทเมื่อถึงเวลา..."
              className="resize-y rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] font-normal text-slate-100 outline-none focus:border-cyan-500"
            />
          </label>
          <div className="mt-2 flex items-center gap-2">
            <button
              type="submit"
              disabled={formBusy}
              className="inline-flex items-center gap-1 rounded-md bg-cyan-600 px-3 py-1 text-[11px] font-semibold text-white disabled:opacity-40"
            >
              {formBusy && <Loader2 className="h-3 w-3 animate-spin" />}
              Create Routine
            </button>
            <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
              สร้างในสถานะ Paused เสมอ (ต้องกดเปิดเอง)
            </span>
          </div>
        </form>
      )}

      {/* Routine list cards */}
      {loading ? (
        <p className="flex items-center gap-1.5 text-[11px] text-slate-400">
          <Loader2 className="h-3 w-3 animate-spin" />
          กำลังโหลดตารางงาน...
        </p>
      ) : routines.length === 0 ? (
        <p className="text-[11px] text-slate-500">
          ยังไม่มีตารางงานอัตโนมัติ — กด &quot;+ New Routine&quot; หรือพรีเซ็ตด้านบน
        </p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {routines.map((routine) => {
            const busy = busyId === routine.id;
            return (
              <div
                key={routine.id}
                className="rounded-lg border border-slate-800 bg-slate-900/60 p-2.5"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-slate-100">
                    {routine.name}
                  </span>
                  <span className="rounded-full bg-violet-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-violet-300">
                    @{routine.target}
                  </span>
                  {routine.is_private && (
                    <span className="rounded bg-slate-700/60 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
                      🔒 PRIVATE
                    </span>
                  )}
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                      routine.enabled
                        ? "bg-emerald-500/20 text-emerald-300"
                        : "bg-amber-500/20 text-amber-300"
                    }`}
                  >
                    {routine.enabled ? "ACTIVE" : "PAUSED"}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <CalendarClock className="h-2.5 w-2.5" />
                    {scheduleSummary(routine)}
                  </span>
                  {routine.next_run_at && (
                    <span>
                      Next:{" "}
                      <span className="font-mono">
                        {formatLocalTime(routine.next_run_at)}
                      </span>
                    </span>
                  )}
                  {routine.last_run_at && (
                    <span>
                      Last:{" "}
                      <span className="font-mono">
                        {formatLocalTime(routine.last_run_at)}
                      </span>
                      {routine.last_status ? ` (${routine.last_status})` : ""}
                    </span>
                  )}
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction(routine.id, {
                        action: "toggle",
                        id: routine.id,
                        enabled: !routine.enabled,
                      })
                    }
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-semibold disabled:opacity-40 ${
                      routine.enabled
                        ? "border-amber-500/40 bg-amber-500/10 text-amber-300 hover:border-amber-400/60"
                        : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:border-emerald-400/60"
                    }`}
                  >
                    {routine.enabled ? "Pause" : "Enable"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction(routine.id, {
                        action: "run_now",
                        id: routine.id,
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 text-[10px] font-semibold text-sky-300 hover:border-sky-400/60 disabled:opacity-40"
                  >
                    <Play className="h-2.5 w-2.5" />
                    Run Now
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction(routine.id, {
                        action: "delete",
                        id: routine.id,
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[10px] font-semibold text-rose-300 hover:border-rose-400/60 disabled:opacity-40"
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                    Delete
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}