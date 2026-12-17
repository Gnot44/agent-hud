"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  FolderLock,
  FolderOpen,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import type { ProjectModelPolicy } from "@/lib/projects-registry";

interface ManagedProjectRow {
  name: string;
  path: string;
  source: "current" | "sibling" | "bot" | "custom";
  policy: ProjectModelPolicy;
  metadata_only: boolean;
  seed_protected: boolean;
}

const INPUT_CLS =
  "w-full rounded-md border border-slate-700 bg-slate-950/80 px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600 focus:border-cyan-500/60 focus:outline-none";
const BTN_CLS =
  "inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] font-semibold text-slate-300 hover:border-cyan-500/50 hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-40";

const SOURCE_LABELS: Record<ManagedProjectRow["source"], string> = {
  current: "โปรเจกต์ปัจจุบัน",
  sibling: "Workspace ในเครื่อง",
  bot: "ผูกจากบอท",
  custom: "เพิ่มเอง",
};

export function ProjectsStudioPanel() {
  const [projects, setProjects] = useState<ManagedProjectRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; msg: string } | null>(
    null
  );

  const [showAdd, setShowAdd] = useState(false);
  const [newPath, setNewPath] = useState("");
  const [newPolicy, setNewPolicy] = useState<ProjectModelPolicy>("strict_local");
  const [newMetadataOnly, setNewMetadataOnly] = useState(false);

  const loadProjects = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/projects", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { projects?: ManagedProjectRow[] };
      if (Array.isArray(data.projects)) {
        setProjects(data.projects);
      }
    } catch (e) {
      setStatusMsg({
        ok: false,
        msg: e instanceof Error ? e.message : "โหลดรายการโปรเจกต์ไม่สำเร็จ",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  async function saveProjectPolicy(
    targetPath: string,
    policy: ProjectModelPolicy,
    metadataOnly: boolean
  ) {
    setBusyPath(targetPath);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: targetPath,
          policy,
          metadata_only: metadataOnly,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        reason?: string;
        message?: string;
      };
      if (res.ok && data.ok) {
        const policyLabel =
          policy === "strict_local"
            ? "🔒 Local-Only 100%"
            : policy === "hybrid_cloud_plan"
              ? "📐 Hybrid (Cloud ปรึกษาแผน • รันจริง Local)"
              : "☁️ ทั่วไป (Standard)";
        setStatusMsg({
          ok: true,
          msg: `✓ บันทึกนโยบายโปรเจกต์ "${targetPath}" → ${policyLabel}${metadataOnly ? " + 🕵️ ซ่อนเนื้อหา Log" : ""}`,
        });
        await loadProjects();
        window.dispatchEvent(new Event("agent-hud:projects-updated"));
      } else {
        const errHint =
          data.error === "seed_project_floor_violation"
            ? "โปรเจกต์ความลับหลัก (Seed Protected) ถูกล็อกขั้นต่ำไว้ที่โหมด Hybrid หรือ Local 100% พร้อมซ่อน Log เสมอ"
            : data.error === "invalid_project_path"
              ? `Path ไม่ปลอดภัยหรือไม่ถูกต้อง (${data.reason ?? "unsafe"}) — กรุณาระบุ Full Path ของโฟลเดอร์โปรเจกต์จริง`
              : data.message ?? data.error ?? "บันทึกไม่สำเร็จ";
        setStatusMsg({ ok: false, msg: `บันทึกไม่สำเร็จ: ${errHint}` });
      }
    } catch (e) {
      setStatusMsg({
        ok: false,
        msg: e instanceof Error ? e.message : "Network error",
      });
    } finally {
      setBusyPath(null);
    }
  }

  async function handleAddCustomProject() {
    const trimmed = newPath.trim();
    if (!trimmed) {
      setStatusMsg({ ok: false, msg: "กรุณาระบุ Full Path ของโฟลเดอร์โปรเจกต์" });
      return;
    }
    await saveProjectPolicy(trimmed, newPolicy, newMetadataOnly);
    setNewPath("");
    setShowAdd(false);
  }

  async function handleResetOrRemove(row: ManagedProjectRow) {
    setBusyPath(row.path);
    setStatusMsg(null);
    try {
      const res = await fetch(
        `/api/projects?path=${encodeURIComponent(row.path)}`,
        { method: "DELETE" }
      );
      if (res.ok) {
        setStatusMsg({
          ok: true,
          msg:
            row.source === "custom"
              ? `✓ นำโฟลเดอร์ "${row.name}" ออกจากรายการที่เพิ่มเองแล้ว`
              : `✓ รีเซ็ตนโยบายของ "${row.name}" กลับเป็นค่าเริ่มต้นแล้ว`,
        });
        await loadProjects();
        window.dispatchEvent(new Event("agent-hud:projects-updated"));
      }
    } finally {
      setBusyPath(null);
    }
  }

  return (
    <div className="space-y-3">
      {/* Overview banner */}
      <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-100">
              <FolderLock className="h-3.5 w-3.5 text-cyan-400" />
              📁 จัดการโปรเจกต์ &amp; ขอบเขต Local-Only
            </span>
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-950/50 px-2 py-0.5 text-[9px] font-bold text-emerald-300">
              <ShieldCheck className="h-3 w-3" />
              บันทึกเฉพาะในเครื่อง (~/.gemini/orbit-projects.json • ไม่ขึ้น Git)
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className={BTN_CLS}
              onClick={() => void loadProjects()}
              disabled={loading}
            >
              {loading ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <RefreshCw className="h-3 w-3" />
              )}
              รีเฟรช
            </button>
            <button
              type="button"
              onClick={() => setShowAdd((v) => !v)}
              className="inline-flex items-center gap-1 rounded-md border border-cyan-500/50 bg-cyan-950/50 px-2.5 py-1 text-[10px] font-bold text-cyan-200 hover:bg-cyan-900/50"
            >
              <Plus className="h-3 w-3" />
              เพิ่มโฟลเดอร์โปรเจกต์
            </button>
          </div>
        </div>
        <p className="mt-1 text-[10px] text-slate-400">
          กำหนดกฎความปลอดภัยระดับโฟลเดอร์โปรเจกต์ (ทำงานร่วมกับการ์ดบอทโดยยึดฝั่งที่เข้มงวดกว่าเสมอ ทั้งบนหน้าเว็บ, Python Collector และคำสั่ง CLI):
        </p>
        <div className="mt-1.5 grid gap-1.5 text-[9px] text-slate-400 sm:grid-cols-3">
          <div className="rounded border border-slate-800 bg-slate-950/60 px-2 py-1">
            <span className="font-bold text-slate-200">☁️ ทั่วไป (Standard):</span>{" "}
            ใช้ได้ทั้งโมเดล Local และ Cloud ทุกโหมด (เหมาะกับโปรเจกต์โค้ดทั่วไป/โอเพนซอร์ส)
          </div>
          <div className="rounded border border-amber-500/30 bg-amber-950/20 px-2 py-1">
            <span className="font-bold text-amber-200">
              📐 Hybrid (Cloud วางแผน • รันจริง Local):
            </span>{" "}
            งานรันจริง/เปิดไฟล์ในโฟลเดอร์บังคับโมเดล Local 100% แต่เปิดให้ปรึกษาแผนข้อความผ่าน{" "}
            <span className="font-semibold text-amber-300">💬 Direct API</span> ได้
          </div>
          <div className="rounded border border-violet-500/30 bg-violet-950/20 px-2 py-1">
            <span className="font-bold text-violet-200">🔒 Local-Only 100%:</span>{" "}
            ห้ามโมเดล Cloud แตะโปรเจกต์นี้ทุกช่องทาง (เลือกเปิด/ปิดการดู Log &amp; 1-Click Undo แยกได้)
          </div>
        </div>
      </div>

      {/* Add custom project folder form */}
      {showAdd && (
        <div className="rounded-lg border border-cyan-500/40 bg-slate-900/80 p-2.5 space-y-2">
          <div className="text-[10px] font-bold text-cyan-200">
            + เพิ่มโฟลเดอร์โปรเจกต์ในเครื่อง
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <label className="mb-0.5 block text-[9px] font-semibold text-slate-400">
                Full Path ของโฟลเดอร์โปรเจกต์
              </label>
              <input
                className={INPUT_CLS}
                placeholder="เช่น D:\workspace\company-erp"
                value={newPath}
                onChange={(e) => setNewPath(e.target.value)}
              />
            </div>
            <div>
              <label className="mb-0.5 block text-[9px] font-semibold text-slate-400">
                โหมดการใช้โมเดลของโปรเจกต์นี้
              </label>
              <select
                className={INPUT_CLS}
                value={newPolicy}
                onChange={(e) => {
                  const val = e.target.value as ProjectModelPolicy;
                  setNewPolicy(val);
                  if (val === "hybrid_cloud_plan") setNewMetadataOnly(true);
                }}
              >
                <option value="strict_local">
                  🔒 Local-Only 100% (ห้ามโมเดล Cloud ทุกกรณี)
                </option>
                <option value="hybrid_cloud_plan">
                  📐 Hybrid (Cloud ปรึกษาข้อความ Direct API ได้ • รันจริงต้อง Local)
                </option>
                <option value="standard">☁️ ทั่วไป (Standard — Local &amp; Cloud)</option>
              </select>
            </div>
          </div>
          <label className="inline-flex items-center gap-1.5 text-[10px] text-slate-300">
            <input
              type="checkbox"
              checked={newMetadataOnly}
              onChange={(e) => setNewMetadataOnly(e.target.checked)}
            />
            <span>
              🕵️ ซ่อนเนื้อหา Log &amp; ปิด 1-Click Undo (Confidential Metadata-Only — เหมาะกับงานอีเมล/ข้อมูลส่วนบุคคล)
            </span>
          </label>
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              className={BTN_CLS}
              onClick={() => setShowAdd(false)}
            >
              ยกเลิก
            </button>
            <button
              type="button"
              onClick={() => void handleAddCustomProject()}
              className="inline-flex items-center gap-1 rounded-md border border-emerald-500/50 bg-emerald-950/60 px-2.5 py-1 text-[10px] font-bold text-emerald-200 hover:bg-emerald-900/60"
            >
              บันทึกโปรเจกต์
            </button>
          </div>
        </div>
      )}

      {statusMsg && (
        <div
          className={`rounded-md border px-2.5 py-1.5 text-[10px] font-semibold ${
            statusMsg.ok
              ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-300"
              : "border-rose-500/40 bg-rose-950/40 text-rose-300"
          }`}
        >
          {statusMsg.msg}
        </div>
      )}

      {/* Project list */}
      <div className="space-y-2">
        {projects.map((proj) => {
          const isBusy = busyPath === proj.path;
          return (
            <div
              key={proj.path}
              className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <FolderOpen className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
                    <span className="text-[11px] font-bold text-slate-100">
                      {proj.name}
                    </span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.2 text-[9px] text-slate-400">
                      {SOURCE_LABELS[proj.source]}
                    </span>
                    {proj.seed_protected && (
                      <span
                        className="inline-flex items-center gap-0.5 rounded border border-violet-500/50 bg-violet-950/60 px-1.5 py-0.2 text-[9px] font-bold text-violet-200"
                        title="โปรเจกต์ความลับหลักจาก privacy-config.json — ล็อกการซ่อน Log (Metadata-Only) และไม่อนุญาตให้ลดระดับเป็นโหมดทั่วไป"
                      >
                        <Lock className="h-2.5 w-2.5" />
                        Seed Protected
                      </span>
                    )}
                    {proj.policy === "strict_local" && (
                      <span className="inline-flex items-center gap-0.5 rounded border border-violet-500/40 bg-violet-950/50 px-1.5 py-0.2 font-mono text-[9px] font-bold text-violet-300">
                        🔒 LOCAL-ONLY 100%
                      </span>
                    )}
                    {proj.policy === "hybrid_cloud_plan" && (
                      <span className="inline-flex items-center gap-0.5 rounded border border-amber-500/40 bg-amber-950/50 px-1.5 py-0.2 font-mono text-[9px] font-bold text-amber-200">
                        📐 HYBRID (CLOUD PLAN • LOCAL RUN)
                      </span>
                    )}
                    {proj.metadata_only && (
                      <span className="inline-flex items-center gap-0.5 rounded border border-amber-500/40 bg-amber-950/40 px-1.5 py-0.2 font-mono text-[9px] font-bold text-amber-300">
                        🕵️ METADATA-ONLY
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[9px] text-slate-500">
                    {proj.path}
                  </div>
                </div>

                {/* 3-Tier policy pills */}
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    disabled={isBusy || proj.seed_protected}
                    title={
                      proj.seed_protected
                        ? "โปรเจกต์ความลับหลักไม่อนุญาตให้ลดระดับเป็นโหมดทั่วไป"
                        : "อนุญาตทั้งโมเดล Local และ Cloud ทุกโหมด"
                    }
                    onClick={() =>
                      void saveProjectPolicy(proj.path, "standard", proj.metadata_only)
                    }
                    className={`rounded-md border px-2 py-1 text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
                      proj.policy === "standard"
                        ? "border-cyan-500/60 bg-cyan-950/70 text-cyan-200"
                        : "border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-600 hover:text-slate-200"
                    }`}
                  >
                    ☁️ ทั่วไป
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    title="บล็อก Cloud Full-Agent ไม่ให้เปิดไฟล์/รันคำสั่งในโฟลเดอร์ แต่เปิดให้ปรึกษาแผนข้อความผ่าน 💬 Direct API ได้"
                    onClick={() =>
                      void saveProjectPolicy(
                        proj.path,
                        "hybrid_cloud_plan",
                        proj.seed_protected ? true : proj.metadata_only
                      )
                    }
                    className={`rounded-md border px-2 py-1 text-[10px] font-semibold transition-colors disabled:opacity-40 ${
                      proj.policy === "hybrid_cloud_plan"
                        ? "border-amber-500/60 bg-amber-950/70 text-amber-200"
                        : "border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-600 hover:text-slate-200"
                    }`}
                  >
                    📐 Hybrid (ปรึกษาแผนได้)
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    title="บังคับใช้เฉพาะโมเดล Local เท่านั้น ห้าม Cloud ทุกโหมด"
                    onClick={() =>
                      void saveProjectPolicy(
                        proj.path,
                        "strict_local",
                        proj.seed_protected ? true : proj.metadata_only
                      )
                    }
                    className={`rounded-md border px-2 py-1 text-[10px] font-semibold transition-colors disabled:opacity-40 ${
                      proj.policy === "strict_local"
                        ? "border-violet-500/60 bg-violet-950/70 text-violet-200"
                        : "border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-600 hover:text-slate-200"
                    }`}
                  >
                    🔒 Local 100%
                  </button>
                  {proj.source === "custom" && (
                    <button
                      type="button"
                      disabled={isBusy}
                      title="นำออกจากรายการที่เพิ่มเอง"
                      onClick={() => void handleResetOrRemove(proj)}
                      className={BTN_CLS}
                    >
                      <RotateCcw className="h-3 w-3" />
                      ลบออก
                    </button>
                  )}
                </div>
              </div>

              {/* Metadata-Only toggle + Hybrid explanation */}
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-1.5">
                <label
                  className={`inline-flex items-center gap-1.5 text-[10px] ${
                    proj.seed_protected
                      ? "cursor-not-allowed text-slate-400"
                      : "cursor-pointer text-slate-300"
                  }`}
                  title={
                    proj.seed_protected
                      ? "ล็อกเปิดไว้ถาวรสำหรับโปรเจกต์ความลับหลัก เพื่อป้องกันเนื้อหาอีเมลถูกบันทึกลงฐานข้อมูล"
                      : "เมื่อเปิด ระบบจะซ่อนข้อความคำสั่ง/ผลลัพธ์ใน SQLite และปิด 1-Click Undo สำหรับโปรเจกต์นี้ (หากเป็นโปรเจกต์โค้ดภายในที่อยากดู Log และกด Undo ได้ ให้เว้นว่างไว้)"
                  }
                >
                  <input
                    type="checkbox"
                    checked={proj.metadata_only}
                    disabled={isBusy || proj.seed_protected}
                    onChange={(e) =>
                      void saveProjectPolicy(
                        proj.path,
                        proj.policy,
                        e.target.checked
                      )
                    }
                  />
                  <span>
                    🕵️ ซ่อนเนื้อหา Log &amp; ปิด 1-Click Undo (Confidential Metadata-Only)
                    {proj.seed_protected ? " • ล็อกอัตโนมัติ" : ""}
                  </span>
                </label>
                {!proj.metadata_only && proj.policy === "strict_local" && (
                  <span className="text-[9px] text-emerald-400">
                    ✓ โค้ดไม่ส่งออก Cloud แต่ยังอ่าน Log และกด 1-Click Undo บนเครื่องนี้ได้ปกติ
                  </span>
                )}
              </div>

              {proj.policy === "hybrid_cloud_plan" && (
                <div className="mt-1.5 flex items-start gap-1.5 rounded border border-amber-500/30 bg-amber-950/25 px-2 py-1 text-[9px] text-amber-200">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-amber-400" />
                  <span>
                    <strong>โหมด 📐 Hybrid:</strong> งานรันสคริปต์/เปิดไฟล์จริง (`🛠️ Full Agent`) บังคับใช้โมเดล{" "}
                    <strong>🔒 Local</strong> เท่านั้น ส่วนโมเดล Cloud อนุญาตเฉพาะโหมด{" "}
                    <strong>💬 Direct API (ปรึกษาแผน/วาง Architecture แบบข้อความ)</strong>{" "}
                    ซึ่งเปิดไฟล์ในเครื่องไม่ได้ — <em>ห้ามคัดลอกเนื้อหาอีเมลหรือข้อมูลลูกค้าจริงลงในข้อความที่ส่งปรึกษา Cloud</em>
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
