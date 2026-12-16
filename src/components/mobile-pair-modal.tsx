"use client";

import React, { useCallback, useEffect, useState } from "react";
import { RefreshCw, Trash2, X } from "lucide-react";
import type { MobileSessionInfo } from "@/lib/types";

interface PairInfo {
  lanMode: boolean;
  lanPort: number;
  lanIps: string[];
  activeSessions: MobileSessionInfo[];
}

interface PairTicket {
  pairUrl: string;
  shortCode: string;
  expiresAt: string;
  qrSvg: string;
}

/**
 * Phase B B.2a — Desktop modal for pairing a mobile device via QR.
 * The QR SVG is rendered through a Blob URL inside a standard <img>
 * (never raw HTML injection).
 */
export function MobilePairModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [info, setInfo] = useState<PairInfo | null>(null);
  const [baseUrl, setBaseUrl] = useState("");
  const [ticket, setTicket] = useState<PairTicket | null>(null);
  const [qrBlobUrl, setQrBlobUrl] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchInfo = useCallback(async (): Promise<PairInfo | null> => {
    try {
      const res = await fetch("/api/pair", { cache: "no-store" });
      if (!res.ok) return null;
      return (await res.json()) as PairInfo;
    } catch {
      return null;
    }
  }, []);

  const createTicket = useCallback(async (base: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", baseUrl: base }),
      });
      if (!res.ok) {
        setError("สร้าง QR ไม่สำเร็จ — ลองใหม่อีกครั้ง");
        return;
      }
      setTicket((await res.json()) as PairTicket);
    } catch {
      setError("สร้าง QR ไม่สำเร็จ — ลองใหม่อีกครั้ง");
    } finally {
      setBusy(false);
    }
  }, []);

  // On open: load pairing info, pick default base URL, create first ticket.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      const data = await fetchInfo();
      if (cancelled || !data) return;
      setInfo(data);
      const def =
        data.lanIps.length > 0
          ? `http://${data.lanIps[0]}:${data.lanPort}`
          : `http://127.0.0.1:${data.lanPort || 3000}`;
      setBaseUrl(def);
      await createTicket(def);
    })();
    return () => {
      cancelled = true;
    };
  }, [open, fetchInfo, createTicket]);

  // Render the SVG safely via a Blob URL; revoke on change/unmount.
  useEffect(() => {
    if (!ticket?.qrSvg) {
      setQrBlobUrl(null);
      return;
    }
    const url = URL.createObjectURL(
      new Blob([ticket.qrSvg], { type: "image/svg+xml" })
    );
    setQrBlobUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [ticket]);

  // Live countdown (seconds) until expiresAt.
  useEffect(() => {
    if (!open || !ticket) {
      setSecondsLeft(null);
      return;
    }
    const update = () => {
      const ms = new Date(ticket.expiresAt).getTime() - Date.now();
      setSecondsLeft(Number.isFinite(ms) ? Math.max(0, Math.ceil(ms / 1000)) : null);
    };
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [open, ticket]);

  if (!open) return null;

  const handleIpChange = async (ip: string) => {
    const port = info?.lanPort || 3000;
    const next = `http://${ip}:${port}`;
    setBaseUrl(next);
    await createTicket(next);
  };

  const handleCopy = async () => {
    if (!ticket) return;
    try {
      await navigator.clipboard.writeText(ticket.pairUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked — user can select the text manually.
    }
  };

  const handleRevokeAll = async () => {
    setBusy(true);
    try {
      await fetch("/api/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "revoke_all" }),
      });
      const data = await fetchInfo();
      if (data) setInfo(data);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="จับคู่มือถือผ่าน QR"
        className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl border border-slate-700 bg-[#0F1624] p-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-100">
            จับคู่ iPhone / Android ผ่าน QR
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="ปิด"
            className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {!info?.lanMode && (
          <div className="mb-3 rounded-lg border border-amber-500/50 bg-amber-950/50 px-3 py-2 text-[11px] leading-relaxed text-amber-200">
            ขณะนี้รันโหมด Localhost (127.0.0.1) — หากต้องการสแกนจาก iPhone ผ่าน
            Wi-Fi ให้รันด้วยคำสั่ง npm run hud:lan
          </div>
        )}

        {info && info.lanIps.length > 1 && (
          <label className="mb-3 block text-[11px] text-slate-400">
            เลือก IP สำหรับมือถือสแกน
            <select
              value={info.lanIps.find((ip) => baseUrl.startsWith(`http://${ip}:`)) ?? ""}
              onChange={(e) => void handleIpChange(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-xs text-slate-200"
            >
              {info.lanIps.map((ip) => (
                <option key={ip} value={ip}>
                  {ip}:{info.lanPort || 3000}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="mb-3 flex flex-col items-center gap-2">
          {qrBlobUrl ? (
            <img
              src={qrBlobUrl}
              alt="QR Code สำหรับจับคู่มือถือ"
              className="h-56 w-56 rounded-lg bg-white p-2"
            />
          ) : (
            <div className="flex h-56 w-56 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-xs text-slate-500">
              {busy ? "กำลังสร้าง QR..." : "ไม่มี QR"}
            </div>
          )}
          {ticket && (
            <div className="text-center">
              <div className="font-mono text-3xl font-bold tracking-[0.3em] text-cyan-300">
                {ticket.shortCode}
              </div>
              <div className="mt-1 text-[11px] text-slate-400">
                หมดอายุใน {secondsLeft ?? "--"} วินาที
              </div>
            </div>
          )}
          {error && <div className="text-[11px] text-rose-400">{error}</div>}
          <button
            type="button"
            onClick={() => void createTicket(baseUrl)}
            disabled={busy || !baseUrl}
            className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/50 bg-cyan-950/60 px-3 py-1.5 text-xs text-cyan-200 hover:bg-cyan-900/60 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
            สร้าง QR ใหม่
          </button>
        </div>

        {ticket && (
          <div className="mb-3">
            <div className="mb-1 text-[11px] text-slate-400">
              ลิงก์จับคู่ (คัดลอกได้)
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 truncate rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-[11px] text-slate-200">
                {ticket.pairUrl}
              </code>
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] text-slate-200 hover:bg-slate-700"
              >
                {copied ? "คัดลอกแล้ว" : "คัดลอก"}
              </button>
            </div>
          </div>
        )}

        <div className="mb-3">
          <div className="mb-1 text-[11px] font-semibold text-slate-300">
            อุปกรณ์ที่จับคู่แล้ว ({info?.activeSessions.length ?? 0})
          </div>
          {info && info.activeSessions.length === 0 && (
            <div className="text-[11px] text-slate-500">
              ยังไม่มีอุปกรณ์ที่จับคู่
            </div>
          )}
          <ul className="space-y-1">
            {info?.activeSessions.map((s) => (
              <li
                key={s.idPrefix}
                className="flex items-center justify-between gap-2 rounded-lg border border-slate-700/60 bg-slate-900/60 px-2 py-1.5 text-[11px]"
              >
                <span className="truncate text-slate-200">{s.device_label}</span>
                <span className="shrink-0 text-slate-500">
                  {s.client_ip} • seen {s.last_seen_at}
                </span>
              </li>
            ))}
          </ul>
        </div>

        <button
          type="button"
          onClick={() => void handleRevokeAll()}
          disabled={busy}
          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-950/50 px-3 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-900/50 disabled:opacity-50"
        >
          <Trash2 className="h-3.5 w-3.5" />
          ยกเลิกสิทธิ์ทุกอุปกรณ์ (Revoke All)
        </button>
      </div>
    </div>
  );
}