"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  EyeOff,
  FolderOpen,
  HelpCircle,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Trash2,
  X,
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
  "w-full rounded-lg border border-slate-700/80 bg-slate-950/80 px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none";

export function ProjectsStudioPanel() {
  const [projects, setProjects] = useState<ManagedProjectRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; msg: string } | null>(
    null
  );

  const [showGuide, setShowGuide] = useState(false);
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
            ? "Local 100%"
            : policy === "hybrid_cloud_plan"
              ? "Hybrid (ปรึกษาแผนได้)"
              : "ทั่วไป";
        setStatusMsg({
          ok: true,
          msg: `บันทึก "${targetPath}" เป็นโหมด ${policyLabel}${metadataOnly ? " · ซ่อน Log" : ""} แล้ว`,
        });
        await loadProjects();
        window.dispatchEvent(new Event("agent-hud:projects-updated"));
      } else {
        const errHint =
          data.error === "seed_project_floor_violation"
            ? "โปรเจกต์ความลับหลักถูกล็อกขั้นต่ำไว้ที่โหมด Hybrid หรือ Local 100% พร้อมซ่อน Log เสมอ"
            : data.error === "invalid_project_path"
              ? `Path ไม่ถูกต้องหรือไม่ปลอดภัย (${data.reason ?? "unsafe"}) — กรุณาระบุ Full Path ของโฟลเดอร์โปรเจกต์จริง`
              : data.message ?? data.error ?? "บันทึกไม่สำเร็จ";
        setStatusMsg({ ok: false, msg: `บันทึกไม่สำเร็จ: ${errHint}` });
      }
    } catch (e) {
      setStatusMsg({
        ok: false,
        msg: e instanceof Error ? e.message : "เชื่อมต่อไม่ได้",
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

  async function handleRemoveCustom(row: ManagedProjectRow) {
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
          msg: `นำโฟลเดอร์ "${row.name}" ออกจากรายการแล้ว`,
        });
        await loadProjects();
        window.dispatchEvent(new Event("agent-hud:projects-updated"));
      }
    } finally {
      setBusyPath(null);
    }
  }

  return (
    <section
      aria-label="จัดการโปรเจกต์และสิทธิ์การใช้ AI"
      className="overflow-hidden rounded-xl border border-slate-800 bg-[#0F1624]"
    >
      {/* Clean single-row header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/60 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h3 className="text-sm font-bold text-slate-100">
            จัดการโปรเจกต์
          </h3>
          <span className="rounded-full bg-slate-800/90 px-2 py-0.5 text-xs font-medium text-slate-300">
            {projects.length} โฟลเดอร์
          </span>
          <span className="hidden text-xs text-slate-400 md:inline">
            เลือกโหมด AI และสิทธิ์ซ่อน Log รายโฟลเดอร์ (เก็บเฉพาะในเครื่อง ไม่ขึ้น Git)
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowGuide((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
              showGuide
                ? "border-cyan-500/60 bg-cyan-950/70 text-cyan-200"
                : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600 hover:text-slate-100"
            }`}
          >
            <HelpCircle className="h-3.5 w-3.5" />
            อธิบายแต่ละโหมด
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadProjects()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-600 hover:text-slate-100 disabled:opacity-40"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
            />
            รีเฟรช
          </button>
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-cyan-700"
          >
            <Plus className="h-3.5 w-3.5" />
            เพิ่มโฟลเดอร์
          </button>
        </div>
      </div>

      {/* Collapsible 3-mode explanation (hidden by default so the screen stays calm) */}
      {showGuide && (
        <div className="grid gap-3 border-b border-slate-800 bg-slate-950/40 px-4 py-3 text-xs sm:grid-cols-3">
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 font-semibold text-slate-100">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-cyan-600" />
              ทั่วไป (Standard)
            </div>
            <p className="leading-5 text-slate-400">
              ใช้ได้ทั้งโมเดล Local และ Cloud ทุกโหมด เหมาะกับโปรเจกต์ทั่วไปที่ไม่ใช่ความลับ
            </p>
          </div>
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 font-semibold text-slate-100">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-amber-600" />
              Hybrid (ปรึกษาแผนได้)
            </div>
            <p className="leading-5 text-slate-400">
              งานเปิดไฟล์/รันคำสั่งจริงบังคับ Local 100% แต่อนุญาตให้ปรึกษาแผนข้อความผ่าน Direct API ได้ (ห้ามวางข้อมูลลับลงแชต Cloud)
            </p>
          </div>
          <div className="space-y-1">
            <div className="flex items-center gap-1.5 font-semibold text-slate-100">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-violet-600" />
              Local 100%
            </div>
            <p className="leading-5 text-slate-400">
              ห้ามโมเดล Cloud แตะโปรเจกต์นี้ทุกช่องทาง และสามารถเลือกเปิด/ปิด “ซ่อน Log” แยกต่างหากได้
            </p>
          </div>
        </div>
      )}

      {/* Collapsible Add Custom Project form */}
      {showAdd && (
        <div className="border-b border-slate-800 bg-slate-900/70 px-4 py-3.5">
          <div className="mb-2.5 flex items-center justify-between">
            <span className="text-xs font-bold text-slate-100">
              เพิ่มโฟลเดอร์โปรเจกต์ในเครื่อง
            </span>
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              aria-label="ปิดฟอร์มเพิ่มโฟลเดอร์"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                ตำแหน่งโฟลเดอร์ (Full Path)
              </label>
              <input
                className={INPUT_CLS}
                placeholder="เช่น D:\workspace\company-erp"
                value={newPath}
                onChange={(e) => setNewPath(e.target.value)}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                โหมดการใช้ AI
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
                <option value="strict_local">Local 100% (ห้าม Cloud ทุกกรณี)</option>
                <option value="hybrid_cloud_plan">
                  Hybrid (ปรึกษาแผนข้อความได้ · รันจริง Local)
                </option>
                <option value="standard">ทั่วไป (ใช้ได้ทั้ง Local &amp; Cloud)</option>
              </select>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={newMetadataOnly}
                onChange={(e) => setNewMetadataOnly(e.target.checked)}
              />
              <span>ซ่อนเนื้อหา Log &amp; ปิด 1-Click Undo (Metadata-Only)</span>
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowAdd(false)}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-slate-100"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                onClick={() => void handleAddCustomProject()}
                className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                บันทึกโปรเจกต์
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Status toast */}
      {statusMsg && (
        <div
          className={`flex items-center justify-between border-b px-4 py-2 text-xs font-medium ${
            statusMsg.ok
              ? "border-emerald-500/30 bg-emerald-950/40 text-emerald-300"
              : "border-rose-500/30 bg-rose-950/40 text-rose-300"
          }`}
        >
          <span>{statusMsg.msg}</span>
          <button
            type="button"
            onClick={() => setStatusMsg(null)}
            className="rounded p-0.5 opacity-70 hover:opacity-100"
            aria-label="ปิดการแจ้งเตือน"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Column headers (desktop) */}
      <div className="hidden grid-cols-12 items-center gap-4 border-b border-slate-800/80 bg-slate-950/30 px-4 py-2 text-[11px] font-semibold text-slate-400 md:grid">
        <div className="col-span-5">โปรเจกต์</div>
        <div className="col-span-5">โหมดการใช้ AI</div>
        <div className="col-span-2 text-right">ซ่อนเนื้อหา Log</div>
      </div>

      {/* Clean horizontal rows with subtle dividers */}
      <div className="divide-y divide-slate-800/80">
        {projects.map((proj) => {
          const isBusy = busyPath === proj.path;
          return (
            <div
              key={proj.path}
              className="grid grid-cols-1 items-center gap-3 px-4 py-3.5 transition-colors hover:bg-slate-900/40 md:grid-cols-12 md:gap-4"
            >
              {/* Col 1: Project name + path */}
              <div className="min-w-0 md:col-span-5">
                <div className="flex flex-wrap items-center gap-2">
                  <FolderOpen className="h-4 w-4 shrink-0 text-cyan-400" />
                  <span className="truncate text-sm font-bold text-slate-100">
                    {proj.name}
                  </span>
                  {proj.source === "current" && (
                    <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                      กำลังเปิดอยู่
                    </span>
                  )}
                  {proj.seed_protected && (
                    <span
                      className="inline-flex items-center gap-1 rounded-full border border-violet-500/40 bg-violet-950/50 px-2 py-0.5 text-[10px] font-semibold text-violet-300"
                      title="โปรเจกต์ความลับหลัก — ล็อกซ่อน Log อัตโนมัติ และไม่อนุญาตให้ลดเป็นโหมดทั่วไป"
                    >
                      <Lock className="h-2.5 w-2.5" />
                      ล็อกความลับ
                    </span>
                  )}
                  {isBusy && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />
                  )}
                </div>
                <div className="mt-0.5 truncate pl-6 font-mono text-[11px] text-slate-500">
                  {proj.path}
                </div>
              </div>

              {/* Col 2: Single crisp segmented control — unmistakable solid active state */}
              <div className="flex items-center gap-2 md:col-span-5">
                <div
                  role="group"
                  aria-label={`โหมด AI ของ ${proj.name}`}
                  className="inline-flex rounded-lg border border-slate-700/80 bg-slate-900/80 p-0.5"
                >
                  <button
                    type="button"
                    disabled={isBusy || proj.seed_protected}
                    title={
                      proj.seed_protected
                        ? "โปรเจกต์ความลับหลักไม่อนุญาตให้เปลี่ยนเป็นโหมดทั่วไป"
                        : "ใช้ได้ทั้งโมเดล Local และ Cloud ทุกโหมด"
                    }
                    onClick={() =>
                      void saveProjectPolicy(
                        proj.path,
                        "standard",
                        proj.metadata_only
                      )
                    }
                    className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${
                      proj.policy === "standard"
                        ? "bg-cyan-600 text-white shadow-xs"
                        : "text-slate-400 hover:text-slate-100"
                    }`}
                  >
                    ทั่วไป
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    title="งานรันจริง/เปิดไฟล์ใช้ Local 100% แต่ปรึกษาแผนข้อความผ่าน Direct API ได้"
                    onClick={() =>
                      void saveProjectPolicy(
                        proj.path,
                        "hybrid_cloud_plan",
                        proj.seed_protected ? true : proj.metadata_only
                      )
                    }
                    className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-40 ${
                      proj.policy === "hybrid_cloud_plan"
                        ? "bg-amber-600 text-white shadow-xs"
                        : "text-slate-400 hover:text-slate-100"
                    }`}
                  >
                    Hybrid
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    title="บังคับใช้เฉพาะโมเดล Local เท่านั้น ห้าม Cloud ทุกช่องทาง"
                    onClick={() =>
                      void saveProjectPolicy(
                        proj.path,
                        "strict_local",
                        proj.seed_protected ? true : proj.metadata_only
                      )
                    }
                    className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-40 ${
                      proj.policy === "strict_local"
                        ? "bg-violet-600 text-white shadow-xs"
                        : "text-slate-400 hover:text-slate-100"
                    }`}
                  >
                    Local 100%
                  </button>
                </div>
              </div>

              {/* Col 3: Clean pill switch for Metadata-Only + optional remove */}
              <div className="flex items-center justify-start gap-2 md:col-span-2 md:justify-end">
                <button
                  type="button"
                  role="switch"
                  aria-checked={proj.metadata_only}
                  disabled={isBusy || proj.seed_protected}
                  title={
                    proj.seed_protected
                      ? "ล็อกเปิดซ่อน Log อัตโนมัติสำหรับโปรเจกต์ความลับหลัก"
                      : "ซ่อนเนื้อหาคำสั่ง/ผลลัพธ์ใน Log และปิด 1-Click Undo"
                  }
                  onClick={() =>
                    void saveProjectPolicy(
                      proj.path,
                      proj.policy,
                      !proj.metadata_only
                    )
                  }
                  className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors disabled:cursor-not-allowed ${
                    proj.metadata_only
                      ? "border-amber-500/60 bg-amber-950/60 text-amber-300"
                      : "border-slate-700/80 bg-slate-900/70 text-slate-400 hover:border-slate-600 hover:text-slate-200"
                  }`}
                >
                  {proj.seed_protected ? (
                    <Lock className="h-3 w-3" />
                  ) : (
                    <EyeOff className="h-3 w-3" />
                  )}
                  {proj.metadata_only ? "ซ่อนอยู่" : "เปิดดูได้"}
                </button>

                {proj.source === "custom" && (
                  <button
                    type="button"
                    disabled={isBusy}
                    title="นำออกจากรายการที่เพิ่มเอง"
                    onClick={() => void handleRemoveCustom(proj)}
                    className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-400 hover:border-rose-500/50 hover:text-rose-300 disabled:opacity-40"
                    aria-label={`ลบ ${proj.name}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
