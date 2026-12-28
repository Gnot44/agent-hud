"use client";

/**
 * Phase B B.2b — Zero-3D Lightweight iPhone Companion HUD (/mobile).
 *
 * CRITICAL INVARIANT: this file must never import the 3D scene, the
 * workshop scene module, or the 3D stage component — the mobile HUD is a
 * plain card list so it stays cheap on iPhone Safari.
 *
 * Features: QR/short-code pairing, SSE live snapshots with polling fallback,
 * iOS wake-up resilience (visibilitychange + pageshow), 401 auto-unpair,
 * Thai voice announcements, guardrail approvals, AIVA offline recovery,
 * @bot quick dispatch and a read-only team feed.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import {
  deriveVoiceAnnouncements,
  isConfidentialTask,
  speakThaiLines,
} from "@/lib/voice-tts";
import type {
  AgentName,
  AgentRoutine,
  AgentTask,
  HeartbeatStatus,
  HudSnapshot,
} from "@/lib/types";

const VOICE_STORAGE_KEY = "agent_hud_mobile_voice_tts";
const DEVICE_LABEL = "iPhone / Mobile Companion";
const FEED_MASK_RE = /\[office-ops\]|\[REDACTED/i;
const PRIVATE_MASK = "🔒 [Metadata-Only] กิจกรรมในโปรเจกต์ชั้นความลับ";
const PRIVATE_TASK_MASK = "🔒 [PRIVATE • METADATA-ONLY] งานในโปรเจกต์ชั้นความลับ";

const AGENT_CARDS: { key: AgentName; label: string }[] = [
  { key: "antigravity", label: "ANTIGRAVITY" },
  { key: "aiva_chief", label: "AIVA CHIEF" },
  { key: "aiva", label: "AIVA BUILDER" },
  { key: "aiva_qa", label: "AIVA QA" },
  { key: "aiva_critic", label: "AIVA CRITIC" },
];

const STATUS_META: Record<HeartbeatStatus, { label: string; cls: string }> = {
  idle: { label: "IDLE", cls: "bg-slate-700/60 text-slate-300" },
  working: { label: "WORKING", cls: "bg-sky-500/20 text-sky-300" },
  awaiting_approval: {
    label: "WAITING APPROVAL",
    cls: "bg-amber-500/25 text-amber-300",
  },
  offline: { label: "OFFLINE", cls: "bg-rose-500/20 text-rose-300" },
  error: { label: "ERROR", cls: "bg-rose-600/30 text-rose-200" },
};

interface BotPill {
  slug: string;
  name: string;
}

export default function MobileCompanionPage() {
  // Pairing & session lifecycle state.
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [paired, setPaired] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [shortCodeInput, setShortCodeInput] = useState("");
  const [claimBusy, setClaimBusy] = useState(false);

  // Live data state.
  const [snapshot, setSnapshot] = useState<HudSnapshot | null>(null);
  const [live, setLive] = useState(false);
  const [bots, setBots] = useState<BotPill[]>([]);
  const [routines, setRoutines] = useState<AgentRoutine[]>([]);

  // UI state.
  const [voiceOn, setVoiceOn] = useState(false);
  const [selectedTarget, setSelectedTarget] = useState("builder");
  const [promptText, setPromptText] = useState("");
  const [dispatchBusy, setDispatchBusy] = useState(false);
  const [dispatchFeedback, setDispatchFeedback] = useState<string | null>(null);
  const [confirmKillId, setConfirmKillId] = useState<string | null>(null);
  const [aivaBusy, setAivaBusy] = useState(false);

  const prevSnapshotRef = useRef<HudSnapshot | null>(null);
  const voiceOnRef = useRef(false);
  const esRef = useRef<EventSource | null>(null);
  const refreshRef = useRef<() => void>(() => {});

  useEffect(() => {
    voiceOnRef.current = voiceOn;
  }, [voiceOn]);

  /** Any 401 from the LAN gateway => session revoked: drop everything. */
  const handleUnauthorized = useCallback(() => {
    esRef.current?.close();
    esRef.current = null;
    setLive(false);
    setSnapshot(null);
    prevSnapshotRef.current = null;
    setPaired(false);
    setAuthNotice("เซสชันหมดอายุหรือถูกยกเลิกสิทธิ์ กรุณาจับคู่ใหม่");
  }, []);

  /** Scheduled routines list (read + toggle/run only; create is desktop-only). */
  const fetchRoutines = useCallback(async () => {
    try {
      const res = await fetch("/api/routines", { cache: "no-store" });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (res.ok) {
        const data = (await res.json()) as { routines?: AgentRoutine[] };
        setRoutines(Array.isArray(data.routines) ? data.routines : []);
      }
    } catch {
      // Best-effort: keep the last good list on transient failures.
    }
  }, [handleUnauthorized]);

  // --- Pairing bootstrap: ?p=/<pair> token claim, then /api/pair check. ---
  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const token = params.get("p") ?? params.get("pair");

    const checkPaired = async () => {
      try {
        const res = await fetch("/api/pair", { cache: "no-store" });
        if (cancelled) return;
        if (res.ok) {
          const data = (await res.json()) as { paired?: boolean };
          setPaired(Boolean(data.paired));
        }
      } catch {
        // Transient network error — stay unpaired; user can retry.
      }
    };

    const run = async () => {
      if (token) {
        try {
          const res = await fetch("/api/pair/claim", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token, deviceLabel: DEVICE_LABEL }),
          });
          if (cancelled) return;
          // Scrub the token from the URL immediately (history, not reload).
          window.history.replaceState({}, "", "/mobile");
          if (res.ok) {
            setPaired(true);
            setCheckingAuth(false);
            return;
          }
          setAuthNotice(
            res.status === 429
              ? "ใส่รหัสผิดเกินกำหนด กรุณารอ 10 นาที"
              : "ลิงก์จับคู่หมดอายุหรือถูกใช้งานไปแล้ว กรุณาสแกนใหม่"
          );
        } catch {
          if (!cancelled) {
            window.history.replaceState({}, "", "/mobile");
            setAuthNotice(
              "ลิงก์จับคู่หมดอายุหรือถูกใช้งานไปแล้ว กรุณาสแกนใหม่"
            );
          }
        }
        await checkPaired();
      } else {
        await checkPaired();
      }
      if (!cancelled) setCheckingAuth(false);
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, []);

  // --- Live data: SSE + polling fallback + wake-up resilience. ---
  useEffect(() => {
    if (!paired) return;

    const applySnapshot = (snap: HudSnapshot) => {
      setSnapshot(snap);
      setLive(true);
      const lines = deriveVoiceAnnouncements(prevSnapshotRef.current, snap);
      prevSnapshotRef.current = snap;
      if (voiceOnRef.current) speakThaiLines(lines);
    };

    const fetchTelemetry = async () => {
      try {
        const res = await fetch("/api/telemetry?limit=80", {
          cache: "no-store",
        });
        if (res.status === 401) {
          handleUnauthorized();
          return;
        }
        if (res.ok) applySnapshot((await res.json()) as HudSnapshot);
      } catch {
        // Keep the last good snapshot on transient failures.
      }
    };
    refreshRef.current = () => {
      void fetchTelemetry();
      void fetchRoutines();
    };

    const connect = () => {
      esRef.current?.close();
      const es = new EventSource("/api/stream");
      esRef.current = es;
      es.onopen = () => setLive(true);
      es.onerror = () => setLive(false);
      es.addEventListener("snapshot", (evt) => {
        try {
          applySnapshot(JSON.parse((evt as MessageEvent).data) as HudSnapshot);
        } catch {
          // Ignore malformed SSE frames.
        }
      });
    };

    // iPhone lock/unlock + bfcache restore => refresh data and revive SSE.
    const onWake = () => {
      if (document.visibilityState !== "visible") return;
      void fetchTelemetry();
      void fetchRoutines();
      if (!esRef.current || esRef.current.readyState === EventSource.CLOSED) {
        connect();
      }
    };

    void fetchTelemetry();
    void fetchRoutines();
    connect();
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("pageshow", onWake);

    // Custom bot pills (once per pairing).
    void (async () => {
      try {
        const res = await fetch("/api/bots", { cache: "no-store" });
        if (res.status === 401) {
          handleUnauthorized();
          return;
        }
        if (res.ok) {
          const data = (await res.json()) as { bots?: BotPill[] };
          setBots(Array.isArray(data.bots) ? data.bots : []);
        }
      } catch {
        // Bot list is best-effort; fixed role pills still work.
      }
    })();

    return () => {
      esRef.current?.close();
      esRef.current = null;
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("pageshow", onWake);
    };
  }, [paired, handleUnauthorized, fetchRoutines]);

  // Restore persisted voice preference (default OFF).
  useEffect(() => {
    try {
      if (localStorage.getItem(VOICE_STORAGE_KEY) === "1") setVoiceOn(true);
    } catch {
      // Storage unavailable (private mode) — stay off.
    }
  }, []);

  const toggleVoice = () => {
    setVoiceOn((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(VOICE_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage failures.
      }
      if (next) speakThaiLines(["เปิดเสียงรายงานสถานะ"]);
      return next;
    });
  };

  const submitShortCode = async () => {
    const code = shortCodeInput.trim().toUpperCase();
    if (claimBusy || code.length !== 6) return;
    setClaimBusy(true);
    setAuthNotice(null);
    try {
      const res = await fetch("/api/pair/claim", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shortCode: code, deviceLabel: DEVICE_LABEL }),
      });
      if (res.ok) {
        setPaired(true);
        setAuthNotice(null);
      } else if (res.status === 429) {
        setAuthNotice("ลองผิดเกิน 5 ครั้ง กรุณารอ 10 นาที");
      } else {
        setAuthNotice("รหัส 6 หลักไม่ถูกต้องหรือหมดอายุแล้ว");
      }
    } catch {
      setAuthNotice("รหัส 6 หลักไม่ถูกต้องหรือหมดอายุแล้ว");
    } finally {
      setClaimBusy(false);
    }
  };

  const postTaskAction = async (
    taskId: string,
    action: "approve" | "reject" | "kill"
  ) => {
    try {
      const res = await fetch(
        `/api/tasks/${encodeURIComponent(taskId)}/action`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action }),
        }
      );
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (res.ok) {
        setConfirmKillId(null);
        refreshRef.current();
      }
    } catch {
      // Next refresh will reconcile state.
    }
  };

  const postAivaHealth = async (action: "check" | "fallback_antigravity") => {
    if (aivaBusy) return;
    setAivaBusy(true);
    try {
      const res = await fetch("/api/aiva/health", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      refreshRef.current();
    } catch {
      // Ignore; heartbeat poller will update status.
    } finally {
      setAivaBusy(false);
    }
  };

  const sendDispatch = async () => {
    const prompt = promptText.trim();
    if (dispatchBusy || !prompt) return;
    setDispatchBusy(true);
    setDispatchFeedback(null);
    try {
      const res = await fetch("/api/dispatch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: selectedTarget, prompt }),
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (res.ok) {
        setDispatchFeedback("ส่งคำสั่งแล้ว");
        setPromptText("");
      } else {
        const data = (await res.json().catch(() => null)) as
          | { error?: string }
          | null;
        setDispatchFeedback(
          data?.error === "aiva_model_offline"
            ? "โมเดล Local AIVA ออฟไลน์อยู่ — หยุดรับงานชั่วคราว (กรุณาต่อ VPN/LAN)"
            : data?.error
              ? `ส่งไม่สำเร็จ: ${data.error}`
              : "ส่งคำสั่งไม่สำเร็จ"
        );
      }
    } catch {
      setDispatchFeedback("ส่งคำสั่งไม่สำเร็จ");
    } finally {
      setDispatchBusy(false);
    }
  };

  // --- Scheduled routines control (toggle / run-now; never shows raw prompts). ---
  const postRoutineAction = async (body: Record<string, unknown>) => {
    try {
      const res = await fetch("/api/routines", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (res.ok) void fetchRoutines();
    } catch {
      // Next refresh will reconcile state.
    }
  };

  // --- Derived view data. ---
  const awaitingTasks = (snapshot?.tasks ?? []).filter(
    (t) => t.status === "awaiting_approval"
  );
  const aivaStatus = snapshot?.heartbeats.aiva?.status;
  const aivaDown = aivaStatus === "offline" || aivaStatus === "error";
  const feedItems = (snapshot?.telemetry ?? []).slice(0, 12);

  if (checkingAuth) {
    return (
      <main className="min-h-screen bg-[#080C14] px-3 py-4 text-slate-100">
        <div className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
          <p className="text-sm text-slate-400">
            กำลังตรวจสอบสถานะการจับคู่...
          </p>
        </div>
      </main>
    );
  }

  if (!paired) {
    return (
      <main className="min-h-screen bg-[#080C14] px-3 py-4 text-slate-100">
        <div className="mx-auto flex min-h-[70vh] max-w-md flex-col justify-center gap-4">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 text-center">
            <h1 className="text-lg font-bold">Orbit Studio Mobile</h1>
            <p className="mt-2 text-sm text-slate-400">
              Multi-team companion — สแกน QR จากหน้าคอม หรือกรอกรหัส 6 หลักเพื่อจับคู่
            </p>
          </div>
          {authNotice && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
              {authNotice}
            </div>
          )}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
            <label
              htmlFor="short-code"
              className="text-xs font-semibold uppercase tracking-wide text-slate-400"
            >
              รหัสจับคู่ 6 หลัก
            </label>
            <input
              id="short-code"
              value={shortCodeInput}
              onChange={(e) =>
                setShortCodeInput(
                  e.target.value
                    .toUpperCase()
                    .replace(/[^A-Z0-9]/g, "")
                    .slice(0, 6)
                )
              }
              inputMode="text"
              autoCapitalize="characters"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="ABC123"
              className="mt-2 w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-center font-mono text-xl uppercase tracking-[0.4em] outline-none focus:border-sky-500"
            />
            <button
              type="button"
              onClick={() => void submitShortCode()}
              disabled={claimBusy || shortCodeInput.trim().length !== 6}
              className="mt-3 min-h-11 w-full rounded-xl bg-sky-600 font-semibold text-white disabled:opacity-40"
            >
              {claimBusy ? "กำลังจับคู่..." : "จับคู่"}
            </button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-[#080C14] px-3 py-4 text-slate-100">
      <div className="mx-auto flex max-w-md flex-col gap-3">
        {/* a) Sticky header: title, SSE pill, voice toggle, refresh. */}
        <header className="sticky top-0 z-10 rounded-2xl border border-slate-800 bg-slate-900/90 p-3 backdrop-blur">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-sm font-bold tracking-wide">
              Orbit Studio Mobile
            </h1>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                live
                  ? "bg-emerald-500/20 text-emerald-300"
                  : "bg-amber-500/20 text-amber-300"
              }`}
            >
              {live ? "LIVE" : "SYNCING"}
            </span>
          </div>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              onClick={toggleVoice}
              className={`min-h-9 flex-1 rounded-lg px-3 text-xs font-semibold ${
                voiceOn
                  ? "bg-emerald-600/30 text-emerald-200"
                  : "bg-slate-800 text-slate-300"
              }`}
            >
              {voiceOn ? "Voice ON" : "Voice OFF"}
            </button>
            <button
              type="button"
              onClick={() => refreshRef.current()}
              className="min-h-9 flex-1 rounded-lg bg-slate-800 px-3 text-xs font-semibold text-slate-200"
            >
              รีเฟรช
            </button>
          </div>
        </header>

        {/* b) Urgent guardrail approvals + AIVA offline recovery. */}
        {(awaitingTasks.length > 0 || aivaDown) && (
          <section className="rounded-2xl border border-amber-500/40 bg-amber-500/5 p-3">
            {aivaDown && (
              <div className="mb-3 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3">
                <p className="text-sm font-semibold text-rose-200">
                  {aivaStatus === "error"
                    ? "AIVA พบข้อผิดพลาด"
                    : "AIVA ออฟไลน์"}
                </p>
                <div className="mt-2 flex flex-col gap-2">
                  <button
                    type="button"
                    disabled={aivaBusy}
                    onClick={() => void postAivaHealth("check")}
                    className="min-h-11 rounded-xl bg-rose-600/80 px-4 text-sm font-semibold text-white disabled:opacity-40"
                  >
                    ลองต่อ AIVA ใหม่
                  </button>
                  <button
                    type="button"
                    disabled={aivaBusy}
                    onClick={() => void postAivaHealth("fallback_antigravity")}
                    className="min-h-11 rounded-xl bg-slate-700 px-4 text-sm font-semibold text-slate-100 disabled:opacity-40"
                  >
                    ให้ Antigravity ทำเอง
                  </button>
                </div>
              </div>
            )}
            <div className="flex flex-col gap-2">
              {awaitingTasks.map((task) => {
                const confidential = isConfidentialTask(
                  task,
                  snapshot ?? undefined
                );
                const ideAllow =
                  task.executor === "antigravity" ||
                  task.matched_rules.some((r) => r.id === "IDE-ALLOW");
                return (
                  <div
                    key={task.id}
                    className="rounded-xl border border-slate-700 bg-slate-900/70 p-3"
                  >
                    {confidential ? (
                      <p className="text-sm font-semibold text-slate-200">
                        {PRIVATE_TASK_MASK}
                      </p>
                    ) : (
                      <>
                        <p className="text-sm font-semibold text-slate-200">
                          {task.title}
                        </p>
                        {task.command_payload && (
                          <p className="mt-1 truncate font-mono text-[11px] text-slate-500">
                            {task.command_payload}
                          </p>
                        )}
                      </>
                    )}
                    {ideAllow ? (
                      <p className="mt-2 rounded-lg bg-amber-500/20 px-3 py-2 text-xs font-semibold text-amber-200">
                        ต้องกด Allow ในหน้าต่าง Antigravity บนหน้าจอคอม
                      </p>
                    ) : (
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => void postTaskAction(task.id, "approve")}
                          className="min-h-11 rounded-xl bg-emerald-600 px-3 text-sm font-bold text-white"
                        >
                          Allow (อนุมัติ)
                        </button>
                        <button
                          type="button"
                          onClick={() => void postTaskAction(task.id, "reject")}
                          className="min-h-11 rounded-xl bg-rose-600 px-3 text-sm font-bold text-white"
                        >
                          Deny (ปฏิเสธ)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (confirmKillId === task.id) {
                              void postTaskAction(task.id, "kill");
                            } else {
                              setConfirmKillId(task.id);
                            }
                          }}
                          className={`col-span-2 min-h-11 rounded-xl px-3 text-sm font-bold ${
                            confirmKillId === task.id
                              ? "bg-red-800 text-white"
                              : "bg-slate-800 text-red-300"
                          }`}
                        >
                          {confirmKillId === task.id ? "ยืนยัน Kill?" : "Kill"}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* c) 5+1 agent live status cards. */}
        <section className="flex flex-col gap-2">
          {AGENT_CARDS.map(({ key, label }) => {
            const hb = snapshot?.heartbeats[key];
            const status: HeartbeatStatus = hb?.status ?? "offline";
            const meta = STATUS_META[status];
            const running = (snapshot?.tasks ?? [])
              .filter((t) => t.executor === key && t.status === "running")
              .sort((a, b) => b.started_at.localeCompare(a.started_at))[0];
            return (
              <div
                key={key}
                className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2"
              >
                <div className="min-w-0">
                  <p className="text-xs font-bold tracking-wide text-slate-200">
                    {label}
                  </p>
                  {(running?.bot_id ||
                    (running &&
                      isConfidentialTask(running, snapshot ?? undefined))) && (
                    <div className="mt-0.5 flex flex-wrap gap-1">
                      {running?.bot_id && (
                        <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-violet-300">
                          BOT: {running.bot_id}
                        </span>
                      )}
                      {running &&
                        isConfidentialTask(running, snapshot ?? undefined) && (
                          <span className="rounded bg-slate-700/60 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
                            🔒 PRIVATE
                          </span>
                        )}
                    </div>
                  )}
                </div>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${meta.cls}`}
                >
                  {meta.label}
                </span>
              </div>
            );
          })}
        </section>

        {/* d) Quick @bot dispatch. */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3">
          <h2 className="text-xs font-bold uppercase tracking-wide text-slate-400">
            ส่งคำสั่งด่วน
          </h2>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {bots.map((bot) => (
              <button
                key={bot.slug}
                type="button"
                onClick={() => setSelectedTarget(bot.slug)}
                className={`rounded-full px-3 py-1.5 text-xs font-semibold ${
                  selectedTarget === bot.slug
                    ? "bg-sky-600 text-white"
                    : "bg-slate-800 text-slate-300"
                }`}
              >
                @{bot.slug}
              </button>
            ))}
            {["builder", "qa", "critic"].map((slug) => (
              <button
                key={slug}
                type="button"
                onClick={() => setSelectedTarget(slug)}
                className={`rounded-full px-3 py-1.5 text-xs font-semibold ${
                  selectedTarget === slug
                    ? "bg-sky-600 text-white"
                    : "bg-slate-800 text-slate-300"
                }`}
              >
                @{slug}
              </button>
            ))}
          </div>
          <div className="mt-2 flex gap-2">
            <input
              name="quick-dispatch-prompt"
              aria-label="สั่งงานด่วนถึงบอท"
              value={promptText}
              onChange={(e) => setPromptText(e.target.value)}
              placeholder={`คำสั่งถึง @${selectedTarget}...`}
              className="min-h-11 flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 text-sm outline-none focus:border-sky-500"
            />
            <button
              type="button"
              onClick={() => void sendDispatch()}
              disabled={dispatchBusy || !promptText.trim()}
              className="min-h-11 rounded-xl bg-sky-600 px-4 text-sm font-semibold text-white disabled:opacity-40"
            >
              ส่งคำสั่ง
            </button>
          </div>
          {dispatchFeedback && (
            <p className="mt-2 text-xs text-slate-300">{dispatchFeedback}</p>
          )}
        </section>

        {/* d2) Scheduled routines (Phase C C.3): read list + toggle/run only. */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3">
          <h2 className="text-xs font-bold uppercase tracking-wide text-slate-400">
            Scheduled Routines (ตารางงานอัตโนมัติ)
          </h2>
          {routines.length === 0 ? (
            <p className="mt-2 text-xs text-slate-500">
              ยังไม่มีตารางงานอัตโนมัติ (สร้างได้จากแท็บ Routines บนหน้าจอคอม)
            </p>
          ) : (
            <ul className="mt-2 flex flex-col gap-2">
              {routines.map((routine) => (
                <li
                  key={routine.id}
                  className="rounded-xl border border-slate-700 bg-slate-900/70 p-3"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold text-slate-100">
                      {routine.name}
                    </span>
                    <span className="rounded-full bg-violet-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-violet-300">
                      @{routine.target}
                    </span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                        routine.enabled
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "bg-amber-500/20 text-amber-300"
                      }`}
                    >
                      {routine.enabled ? "ACTIVE" : "PAUSED"}
                    </span>
                    {routine.is_private && (
                      <span className="rounded bg-slate-700/60 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
                        🔒 Metadata-Only
                      </span>
                    )}
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        void postRoutineAction({
                          action: "toggle",
                          id: routine.id,
                          enabled: !routine.enabled,
                        })
                      }
                      className="min-h-10 rounded-xl bg-slate-800 px-3 text-xs font-semibold text-slate-200"
                    >
                      {routine.enabled ? "พัก (Pause)" : "เปิดใช้งาน"}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void postRoutineAction({
                          action: "run_now",
                          id: routine.id,
                        })
                      }
                      className="min-h-10 rounded-xl bg-sky-600 px-3 text-xs font-semibold text-white"
                    >
                      Run Now
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* e) Recent team feed (read-only, last 12 items). */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3">
          <h2 className="text-xs font-bold uppercase tracking-wide text-slate-400">
            กิจกรรมล่าสุด
          </h2>
          <ul className="mt-2 flex flex-col gap-1.5">
            {feedItems.length === 0 && (
              <li className="text-xs text-slate-500">ยังไม่มีกิจกรรม</li>
            )}
            {feedItems.map((item) => {
              const masked =
                item.raw_payload?.is_private === true ||
                FEED_MASK_RE.test(item.speech_summary);
              return (
                <li
                  key={item.id}
                  className="rounded-lg bg-slate-800/60 px-3 py-2"
                >
                  <p className="text-[10px] font-semibold uppercase text-slate-500">
                    {item.source_agent}
                  </p>
                  <p className="text-xs text-slate-200">
                    {masked ? PRIVATE_MASK : item.speech_summary}
                  </p>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </main>
  );
}
