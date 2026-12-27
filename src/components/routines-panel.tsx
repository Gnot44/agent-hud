"use client";

/**
 * Phase C C.3 / Redesigned Studio — Desktop Routines tab: list, create and control
 * paused-by-default scheduled routines (`agent_routines`).
 *
 * CRITICAL INVARIANTS: zero `three` imports, zero raw HTML injection.
 * All routines are created in the Paused state and must be enabled manually.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CalendarClock,
  Loader2,
  Lock,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  X,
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
  "อาทิตย์",
  "จันทร์",
  "อังคาร",
  "พุธ",
  "พฤหัสบดี",
  "ศุกร์",
  "เสาร์",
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
      return `ทุกวัน เวลา ${routine.time_hm}`;
    case "weekdays":
      return `จ.–ศ. เวลา ${routine.time_hm}`;
    case "weekly":
      return `ทุกวัน${WEEKDAY_LABELS[routine.weekday] ?? "?"} เวลา ${routine.time_hm}`;
    case "interval":
      return `ทุก ${routine.interval_minutes} นาที`;
  }
}

const FIELD_CLS =
  "w-full rounded-lg border border-slate-700/80 bg-slate-950/80 px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none";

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

  const botNameBySlug = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of bots) map.set(b.slug, b.name || b.slug);
    return map;
  }, [bots]);

  const targetOptions = useMemo(() => {
    const custom = bots
      .map((b) => b.slug)
      .filter(
        (slug) =>
          !BUILTIN_TARGETS.includes(slug as (typeof BUILTIN_TARGETS)[number])
      );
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
        payload.interval_minutes = Math.max(
          5,
          Math.floor(Number(form.interval_minutes) || 0)
        );
      } else {
        payload.time_hm = form.time_hm;
        if (form.schedule_kind === "weekly")
          payload.weekday = Number(form.weekday);
      }
      if (form.working_dir.trim()) payload.working_dir = form.working_dir.trim();
      await postRoutine(payload);
      setShowForm(false);
      setForm(EMPTY_FORM);
      setFeedback("สร้างตารางงานแล้ว (เริ่มในสถานะหยุดพัก — กดเปิดใช้งานเองได้)");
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
      setFeedback("เพิ่มพรีเซ็ตเลขา Morning Brief แล้ว (สถานะหยุดพัก)");
      await fetchRoutines();
    } catch (err) {
      setError(err instanceof Error ? err.message : "เพิ่มพรีเซ็ตไม่สำเร็จ");
    } finally {
      setFormBusy(false);
    }
  };

  return (
    <section
      aria-label="ตั้งเวลาทำงานอัตโนมัติ"
      className="overflow-hidden rounded-xl border border-slate-800 bg-[#0F1624]"
    >
      {/* Top header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/60 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h3 className="text-sm font-bold text-slate-100">
            ตั้งเวลาทำงานอัตโนมัติ
          </h3>
          <span className="rounded-full bg-slate-800/90 px-2 py-0.5 text-xs font-medium text-slate-300">
            {routines.length} รายการ
          </span>
          <span className="hidden text-xs text-slate-400 md:inline">
            ทุกงานที่สร้างใหม่จะเริ่มในสถานะหยุดพัก (Paused) เสมอ เพื่อความปลอดภัย
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void addPreset()}
            disabled={formBusy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-950/50 px-2.5 py-1.5 text-xs font-semibold text-violet-200 hover:bg-violet-900/50 disabled:opacity-40"
            title="สร้างตารางงานพรีเซ็ต: เลขาส่วนตัว Morning Briefing 08:30 จ.-ศ."
          >
            <Zap className="h-3.5 w-3.5" />
            พรีเซ็ต: เลขา 08:30
          </button>
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              void fetchRoutines();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-600 hover:text-slate-100"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            รีเฟรช
          </button>
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-cyan-700"
          >
            <Plus className="h-3.5 w-3.5" />
            สร้างตารางงาน
          </button>
        </div>
      </div>

      {/* Feedback / Error banners */}
      {feedback && (
        <div className="flex items-center justify-between border-b border-emerald-500/30 bg-emerald-950/40 px-4 py-2 text-xs font-medium text-emerald-300">
          <span>{feedback}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="opacity-70 hover:opacity-100"
            aria-label="ปิดการแจ้งเตือน"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {error && (
        <div className="flex items-center justify-between border-b border-rose-500/30 bg-rose-950/40 px-4 py-2 text-xs font-medium text-rose-300">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="opacity-70 hover:opacity-100"
            aria-label="ปิดข้อผิดพลาด"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Creation drawer */}
      {showForm && (
        <form
          className="space-y-3 border-b border-slate-800 bg-slate-900/70 px-4 py-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submitForm();
          }}
        >
          <div className="flex items-center justify-between">
            <span className="text-sm font-bold text-slate-100">
              สร้างตารางงานอัตโนมัติใหม่
            </span>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="text-xs text-slate-400 hover:text-slate-100"
            >
              ปิดฟอร์ม
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                ชื่อตารางงาน
              </label>
              <input
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                maxLength={120}
                placeholder="เช่น สรุปอีเมลเช้าทุกวันจันทร์–ศุกร์"
                className={FIELD_CLS}
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                บอทผู้รับผิดชอบ
              </label>
              <select
                value={form.target}
                onChange={(e) =>
                  setForm((f) => ({ ...f, target: e.target.value }))
                }
                className={FIELD_CLS}
              >
                {targetOptions.map((slug) => (
                  <option key={slug} value={slug}>
                    {botNameBySlug.get(slug)
                      ? `${botNameBySlug.get(slug)} (@${slug})`
                      : `@${slug}`}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                รอบเวลา
              </label>
              <select
                value={form.schedule_kind}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    schedule_kind: e.target.value as RoutineScheduleKind,
                  }))
                }
                className={FIELD_CLS}
              >
                <option value="weekdays">วันทำงาน (จ.–ศ.)</option>
                <option value="daily">ทุกวัน</option>
                <option value="weekly">รายสัปดาห์</option>
                <option value="interval">วนซ้ำทุก N นาที</option>
              </select>
            </div>

            {form.schedule_kind === "interval" ? (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  ทุกกี่นาที (ขั้นต่ำ 5 นาที)
                </label>
                <input
                  type="number"
                  min={5}
                  step={5}
                  value={form.interval_minutes}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      interval_minutes: Number(e.target.value),
                    }))
                  }
                  className={FIELD_CLS}
                />
              </div>
            ) : (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  เวลา (HH:MM)
                </label>
                <input
                  type="time"
                  value={form.time_hm}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, time_hm: e.target.value }))
                  }
                  className={FIELD_CLS}
                />
              </div>
            )}

            {form.schedule_kind === "weekly" && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  วันในสัปดาห์
                </label>
                <select
                  value={form.weekday}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, weekday: Number(e.target.value) }))
                  }
                  className={FIELD_CLS}
                >
                  {WEEKDAY_LABELS.map((label, idx) => (
                    <option key={label} value={idx}>
                      วัน{label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                โฟลเดอร์งาน (ไม่บังคับ)
              </label>
              <input
                value={form.working_dir}
                onChange={(e) =>
                  setForm((f) => ({ ...f, working_dir: e.target.value }))
                }
                placeholder="เช่น D:\Pro-manage\office-ops"
                className={FIELD_CLS}
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              คำสั่งที่ให้บอททำเมื่อถึงเวลา
            </label>
            <textarea
              value={form.prompt}
              onChange={(e) =>
                setForm((f) => ({ ...f, prompt: e.target.value }))
              }
              rows={2}
              placeholder="พิมพ์คำสั่งให้บอททำงานอัตโนมัติ..."
              className={`${FIELD_CLS} resize-y leading-5`}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-xs text-slate-400">
              ระบบจะสร้างในสถานะหยุดพัก (Paused) เสมอ คุณสามารถกดเปิดใช้งานเองเมื่อพร้อม
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-slate-100"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                disabled={formBusy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
              >
                {formBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                สร้างตารางงาน
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Column headers */}
      {!loading && routines.length > 0 && (
        <div className="hidden grid-cols-12 items-center gap-4 border-b border-slate-800/80 bg-slate-950/30 px-4 py-2 text-[11px] font-semibold text-slate-400 md:grid">
          <div className="col-span-5">ชื่องาน &amp; บอท</div>
          <div className="col-span-3">รอบเวลา &amp; ล่าสุด</div>
          <div className="col-span-4 text-right">สถานะ &amp; ควบคุม</div>
        </div>
      )}

      {/* Routine list */}
      {loading ? (
        <div className="flex items-center justify-center gap-2 py-10 text-xs text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
          กำลังโหลดตารางงาน...
        </div>
      ) : routines.length === 0 ? (
        <div className="px-4 py-10 text-center">
          <CalendarClock className="mx-auto h-7 w-7 text-slate-500" />
          <p className="mt-2 text-sm font-medium text-slate-200">
            ยังไม่มีตารางงานอัตโนมัติ
          </p>
          <p className="mt-1 text-xs text-slate-400">
            กด “+ สร้างตารางงาน” หรือลองใช้ “พรีเซ็ต: เลขา 08:30” ด้านบนเพื่อเริ่มต้นได้ทันที
          </p>
        </div>
      ) : (
        <div className="divide-y divide-slate-800/80">
          {routines.map((routine) => {
            const busy = busyId === routine.id;
            const targetDisplay = botNameBySlug.get(routine.target);
            return (
              <div
                key={routine.id}
                className="grid grid-cols-1 items-center gap-3 px-4 py-3.5 transition-colors hover:bg-slate-900/40 md:grid-cols-12 md:gap-4"
              >
                {/* Col 1: Name + target */}
                <div className="min-w-0 md:col-span-5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-bold text-slate-100">
                      {routine.name}
                    </span>
                    {routine.is_private && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-violet-500/40 bg-violet-950/50 px-2 py-0.5 text-[10px] font-semibold text-violet-300">
                        <Lock className="h-2.5 w-2.5" />
                        ความลับ
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-400">
                    <span>{targetDisplay ?? routine.target}</span>
                    <span className="font-mono text-[11px] text-slate-500">
                      @{routine.target}
                    </span>
                  </div>
                </div>

                {/* Col 2: Schedule & run times */}
                <div className="space-y-0.5 text-xs text-slate-300 md:col-span-3">
                  <div className="inline-flex items-center gap-1.5 font-medium">
                    <CalendarClock className="h-3.5 w-3.5 text-cyan-400" />
                    {scheduleSummary(routine)}
                  </div>
                  <div className="flex flex-wrap gap-x-3 text-[11px] text-slate-500">
                    {routine.next_run_at && (
                      <span>
                        รอบถัดไป:{" "}
                        <span className="font-mono">
                          {formatLocalTime(routine.next_run_at)}
                        </span>
                      </span>
                    )}
                    {routine.last_run_at && (
                      <span>
                        ล่าสุด:{" "}
                        <span className="font-mono">
                          {formatLocalTime(routine.last_run_at)}
                        </span>
                        {routine.last_status ? ` (${routine.last_status})` : ""}
                      </span>
                    )}
                  </div>
                </div>

                {/* Col 3: Status badge + controls */}
                <div className="flex flex-wrap items-center justify-start gap-2 md:col-span-4 md:justify-end">
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      routine.enabled
                        ? "bg-emerald-600 text-white"
                        : "border border-amber-500/50 bg-amber-950/50 text-amber-300"
                    }`}
                  >
                    {routine.enabled ? "กำลังทำงาน" : "หยุดพัก"}
                  </span>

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
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-cyan-500/60 hover:text-cyan-200 disabled:opacity-40"
                  >
                    {routine.enabled ? (
                      <>
                        <Pause className="h-3 w-3" />
                        หยุดพัก
                      </>
                    ) : (
                      <>
                        <Play className="h-3 w-3" />
                        เปิดใช้งาน
                      </>
                    )}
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
                    className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/50 bg-cyan-950/50 px-2.5 py-1 text-xs font-semibold text-cyan-200 hover:bg-cyan-900/50 disabled:opacity-40"
                  >
                    <Play className="h-3 w-3" />
                    รันทันที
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
                    className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-400 hover:border-rose-500/60 hover:text-rose-300 disabled:opacity-40"
                    title={`ลบ ${routine.name}`}
                    aria-label={`ลบ ${routine.name}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
