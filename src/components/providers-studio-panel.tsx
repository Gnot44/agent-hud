"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Loader2,
  Lock,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  Save,
  Trash2,
} from "lucide-react";
import { invalidateBotsCache } from "@/lib/bots-client-cache";
import {
  DIRECT_API_CAPABILITY_BADGE,
  EXTERNAL_LOCAL_WARNING_TEXT,
  PROVIDER_PRESETS,
  isBuiltinLocalModel,
  isExternalBaseUrl,
  isLocalModelId,
  type ModelExecutionMode,
  type ProviderPresetTemplate,
  type ProviderProtocol,
} from "@/lib/models-catalog";

interface PublicProviderRow {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  execution_mode: ModelExecutionMode;
  base_url: string;
  models: string[];
  trusted_local: boolean;
  enabled: boolean;
  is_external_url: boolean;
  has_api_key: boolean;
  updated_at: string;
}

const INPUT_CLS =
  "w-full rounded-lg border border-slate-700/80 bg-slate-950/80 px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none";
const BTN_CLS =
  "inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-600 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-40";

export function ProvidersStudioPanel({
  onProvidersChanged,
}: {
  onProvidersChanged?: () => void;
}) {
  const [providers, setProviders] = useState<PublicProviderRow[]>([]);
  const [opencodeLiveProviders, setOpencodeLiveProviders] = useState<
    Record<string, string[]>
  >({});
  const [trustedLocalProviders, setTrustedLocalProviders] = useState<string[]>([
    "aiva",
    "local",
    "vllm",
    "ollama",
  ]);
  const [untrustedLocalOverrides, setUntrustedLocalOverrides] = useState<
    string[]
  >([]);
  const [trustModalTarget, setTrustModalTarget] = useState<
    | { kind: "provider"; id: string; models: string[] }
    | { kind: "model"; id: string; model: string }
    | null
  >(null);
  const [trustModalChecked, setTrustModalChecked] = useState(false);
  const [opencodeInstalled, setOpencodeInstalled] = useState<boolean>(true);
  const [loading, setLoading] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);

  const [form, setForm] = useState({
    id: "",
    name: "",
    protocol: "openai_compatible" as ProviderProtocol,
    executionMode: "direct_api" as ModelExecutionMode,
    baseUrl: "",
    apiKey: "",
    clearApiKey: false,
    hasSavedKey: false,
    modelsText: "",
    trustedLocal: false,
    confirmExternalLocal: false,
  });

  const [busy, setBusy] = useState(false);
  const [probeBusy, setProbeBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; msg: string } | null>(
    null
  );
  const [probeMsg, setProbeMsg] = useState<{ ok: boolean; msg: string } | null>(
    null
  );

  const loadProviders = useCallback(
    async (forceRefresh = false) => {
      setLoading(true);
      try {
        const url = forceRefresh ? "/api/providers?refresh=1" : "/api/providers";
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as {
          providers?: PublicProviderRow[];
          opencode_live_providers?: Record<string, string[]>;
          trusted_local_providers?: string[];
          untrusted_local_overrides?: string[];
          opencode_installed?: boolean;
        };
        if (Array.isArray(data.providers)) setProviders(data.providers);
        if (
          data.opencode_live_providers &&
          typeof data.opencode_live_providers === "object"
        ) {
          setOpencodeLiveProviders(data.opencode_live_providers);
        }
        if (Array.isArray(data.trusted_local_providers)) {
          setTrustedLocalProviders(data.trusted_local_providers);
        }
        if (Array.isArray(data.untrusted_local_overrides)) {
          setUntrustedLocalOverrides(data.untrusted_local_overrides);
        }
        if (typeof data.opencode_installed === "boolean") {
          setOpencodeInstalled(data.opencode_installed);
        }
        if (forceRefresh) {
          onProvidersChanged?.();
          window.dispatchEvent(new CustomEvent("agent-hud:bots-updated"));
        }
      } catch {
        // ignore transient offline error
      } finally {
        setLoading(false);
      }
    },
    [onProvidersChanged]
  );

  useEffect(() => {
    void loadProviders();
  }, [loadProviders]);

  const externalUrlDetected = useMemo(
    () => isExternalBaseUrl(form.baseUrl),
    [form.baseUrl]
  );

  const needsExternalConfirm = form.trustedLocal && externalUrlDetected;

  function applyPreset(preset: ProviderPresetTemplate) {
    setEditingId(null);
    setShowForm(true);
    setStatusMsg(null);
    setProbeMsg(null);
    setForm({
      id: preset.id,
      name: preset.name,
      protocol: preset.protocol,
      executionMode: opencodeInstalled
        ? preset.defaultExecutionMode
        : "direct_api",
      baseUrl: preset.defaultBaseUrl,
      apiKey: "",
      clearApiKey: false,
      hasSavedKey: providers.some((p) => p.id === preset.id && p.has_api_key),
      modelsText: preset.defaultModels.join(", "),
      trustedLocal: preset.defaultTrustedLocal,
      confirmExternalLocal: false,
    });
  }

  function startNewBlank() {
    setEditingId(null);
    setShowForm(true);
    setStatusMsg(null);
    setProbeMsg(null);
    setForm({
      id: "",
      name: "",
      protocol: "openai_compatible",
      executionMode: opencodeInstalled ? "opencode" : "direct_api",
      baseUrl: "",
      apiKey: "",
      clearApiKey: false,
      hasSavedKey: false,
      modelsText: "",
      trustedLocal: false,
      confirmExternalLocal: false,
    });
  }

  function startEdit(p: PublicProviderRow) {
    setEditingId(p.id);
    setShowForm(true);
    setStatusMsg(null);
    setProbeMsg(null);
    setForm({
      id: p.id,
      name: p.name,
      protocol: p.protocol,
      executionMode: p.execution_mode,
      baseUrl: p.base_url,
      apiKey: "",
      clearApiKey: false,
      hasSavedKey: p.has_api_key,
      modelsText: p.models.join(", "),
      trustedLocal: p.trusted_local,
      confirmExternalLocal: p.trusted_local && p.is_external_url,
    });
  }

  function parseModelsInput(raw: string): string[] {
    return raw
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  async function handleTestConnection() {
    if (!form.baseUrl.trim()) {
      setProbeMsg({ ok: false, msg: "กรุณาระบุ Base URL ก่อนทดสอบ" });
      return;
    }
    setProbeBusy(true);
    setProbeMsg(null);
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test",
          id: form.id.trim().toLowerCase() || undefined,
          protocol: form.protocol,
          base_url: form.baseUrl.trim(),
          api_key: form.apiKey.trim() || undefined,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        status?: number;
        latency_ms?: number;
        error?: string;
        reason?: string;
      };
      if (data.ok) {
        setProbeMsg({
          ok: true,
          msg: `✓ เชื่อมต่อสำเร็จ (HTTP ${data.status} • ${data.latency_ms ?? 0} ms)`,
        });
      } else {
        setProbeMsg({
          ok: false,
          msg: `เชื่อมต่อไม่ผ่าน (${data.status ? `HTTP ${data.status}` : data.reason ?? data.error ?? "unreachable"} • ${data.latency_ms ?? 0} ms)`,
        });
      }
    } catch (e) {
      setProbeMsg({
        ok: false,
        msg: e instanceof Error ? e.message : "Network error",
      });
    } finally {
      setProbeBusy(false);
    }
  }

  async function handleSave() {
    const models = parseModelsInput(form.modelsText);
    if (!form.id.trim()) {
      setStatusMsg({ ok: false, msg: "กรุณาระบุรหัสค่าย (Provider ID เช่น openrouter หรือ company-gw)" });
      return;
    }
    if (!form.baseUrl.trim()) {
      setStatusMsg({ ok: false, msg: "กรุณาระบุ Base URL" });
      return;
    }
    if (models.length === 0) {
      setStatusMsg({ ok: false, msg: "กรุณาระบุชื่อโมเดลอย่างน้อย 1 ตัว" });
      return;
    }
    if (needsExternalConfirm && !form.confirmExternalLocal) {
      setStatusMsg({
        ok: false,
        msg: "กรุณาติ๊กยืนยันรับทราบคำเตือน External/Internet URL ก่อนบันทึกเป็น Trusted LOCAL-ONLY",
      });
      return;
    }

    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: form.id.trim().toLowerCase(),
          name: form.name.trim() || form.id.trim().toLowerCase(),
          protocol: form.protocol,
          execution_mode: form.executionMode,
          base_url: form.baseUrl.trim(),
          api_key: form.apiKey.trim() || undefined,
          clear_api_key: form.clearApiKey || undefined,
          models,
          trusted_local: form.trustedLocal,
          confirm_external_local: form.confirmExternalLocal,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        message?: string;
        reason?: string;
      };
      if (res.ok && data.ok) {
        setStatusMsg({
          ok: true,
          msg: `✓ บันทึก Provider "${form.id.trim().toLowerCase()}" เรียบร้อย (${form.executionMode === "direct_api" ? "โหมด Direct API — ตอบข้อความ/สรุปงาน" : "โหมด Full Agent — OpenCode"})`,
        });
        setShowForm(false);
        setEditingId(null);
        setForm((f) => ({ ...f, apiKey: "", clearApiKey: false }));
        invalidateBotsCache();
        await loadProviders();
        onProvidersChanged?.();
        window.dispatchEvent(new CustomEvent("agent-hud:bots-updated"));
      } else {
        setStatusMsg({
          ok: false,
          msg: `บันทึกไม่สำเร็จ (${res.status}): ${data.message ?? data.reason ?? data.error ?? "error"}`,
        });
      }
    } catch (e) {
      setStatusMsg({
        ok: false,
        msg: e instanceof Error ? e.message : "Network error",
      });
    } finally {
      setBusy(false);
    }
  }

  async function applyProviderTrust(
    providerId: string,
    trustedLocal: boolean,
    confirmExternalLocal: boolean
  ) {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_trust",
          id: providerId,
          trusted_local: trustedLocal,
          confirm_external_local: confirmExternalLocal,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        warning?: string;
      };
      if (res.ok && data.ok) {
        setStatusMsg({
          ok: true,
          msg: trustedLocal
            ? `✓ อนุมัติทั้งค่าย "${providerId}" ทำงาน Local ได้แล้ว — สามารถเลือกใช้ในบอทและโปรเจกต์ที่ล็อก Local-Only ได้ทันที`
            : `✓ ปิดสิทธิ์ทำงาน Local ทั้งค่าย "${providerId}" แล้ว — กลับสู่สถานะ ☁️ Cloud / Non-Local`,
        });
        setTrustModalTarget(null);
        setTrustModalChecked(false);
        invalidateBotsCache();
        await loadProviders();
        onProvidersChanged?.();
        window.dispatchEvent(new CustomEvent("agent-hud:bots-updated"));
      } else {
        setStatusMsg({
          ok: false,
          msg: `ตั้งค่าสิทธิ์ไม่สำเร็จ (${res.status}): ${data.warning ?? data.error ?? "error"}`,
        });
      }
    } catch (e) {
      setStatusMsg({
        ok: false,
        msg: e instanceof Error ? e.message : "Network error",
      });
    } finally {
      setBusy(false);
    }
  }

  async function applyModelTrust(
    modelRef: string,
    trustedLocal: boolean,
    confirmExternalLocal: boolean
  ) {
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_model_trust",
          model: modelRef,
          trusted_local: trustedLocal,
          confirm_external_local: confirmExternalLocal,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        warning?: string;
      };
      if (res.ok && data.ok) {
        setStatusMsg({
          ok: true,
          msg: trustedLocal
            ? `✓ อนุมัติโมเดล "${modelRef}" ทำงาน Local ได้แล้ว — พร้อมแสดงป้าย [🔒 อนุญาต Local] ในรายการเลือกโมเดล`
            : `✓ ปิดสิทธิ์ทำงาน Local ของโมเดล "${modelRef}" แล้ว — กลับสู่สถานะ ☁️ Cloud / Non-Local`,
        });
        setTrustModalTarget(null);
        setTrustModalChecked(false);
        invalidateBotsCache();
        await loadProviders();
        onProvidersChanged?.();
        window.dispatchEvent(new CustomEvent("agent-hud:bots-updated"));
      } else {
        setStatusMsg({
          ok: false,
          msg: `ตั้งค่าสิทธิ์รายโมเดลไม่สำเร็จ (${res.status}): ${data.warning ?? data.error ?? "error"}`,
        });
      }
    } catch (e) {
      setStatusMsg({
        ok: false,
        msg: e instanceof Error ? e.message : "Network error",
      });
    } finally {
      setBusy(false);
    }
  }

  function handleModelChipClick(providerId: string, modelRef: string) {
    const currentlyAllowed = isLocalModelId(
      modelRef,
      trustedLocalProviders,
      untrustedLocalOverrides
    );
    if (currentlyAllowed) {
      void applyModelTrust(modelRef, false, false);
    } else if (isBuiltinLocalModel(modelRef)) {
      void applyModelTrust(modelRef, true, true);
    } else {
      setTrustModalChecked(false);
      setTrustModalTarget({ kind: "model", id: providerId, model: modelRef });
    }
  }

  async function handleDelete(id: string) {
    if (
      typeof window !== "undefined" &&
      !window.confirm(
        `ลบ Provider "${id}" และล้าง API Key ที่บันทึกไว้ใช่หรือไม่? (บอทที่ใช้โมเดลค่ายนี้จะถูกรีเซ็ตกลับเป็นโมเดลเริ่มต้นอัตโนมัติ)`
      )
    ) {
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/providers?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      const data = (await res.json()) as {
        ok?: boolean;
        reset_bots?: string[];
        reset_targets?: string[];
      };
      if (res.ok) {
        const targets =
          Array.isArray(data.reset_targets) && data.reset_targets.length > 0
            ? data.reset_targets
            : Array.isArray(data.reset_bots) && data.reset_bots.length > 0
              ? data.reset_bots
              : [];
        const resetNote =
          targets.length > 0
            ? ` (รีเซ็ตโมเดลกลับเป็น Local เริ่มต้น: ${targets.join(", ")})`
            : "";
        setStatusMsg({
          ok: true,
          msg: `✓ ลบ Provider "${id}" เรียบร้อย${resetNote}`,
        });
        invalidateBotsCache();
        await loadProviders();
        onProvidersChanged?.();
        window.dispatchEvent(new CustomEvent("agent-hud:bots-updated"));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Top Studio Header + Quick Presets */}
      <section
        aria-label="ศูนย์เชื่อมต่อ AI Models และ API"
        className="overflow-hidden rounded-xl border border-slate-800 bg-[#0F1624]"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/60 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-sm font-bold text-slate-100">
              AI Models &amp; API
            </h3>
            {opencodeInstalled ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-950/50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                <CheckCircle2 className="h-3 w-3" />
                OpenCode พร้อมใช้งาน
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-950/50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200">
                โหมด Direct API (ไม่ใช้ OpenCode)
              </span>
            )}
            <span className="hidden text-xs text-slate-400 lg:inline">
              API Key เก็บแบบ Write-Only ในเครื่องเท่านั้น ไม่ขึ้น Git และไม่ส่งกลับหน้าเว็บ
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className={BTN_CLS}
              onClick={() => void loadProviders(true)}
              title="ดึงรายชื่อ Provider และโมเดลล่าสุดจาก OpenCode Desktop"
            >
              {loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              ซิงก์จาก OpenCode
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-cyan-700"
              onClick={() => (showForm ? setShowForm(false) : startNewBlank())}
            >
              <Plus className="h-3.5 w-3.5" />
              {showForm ? "ซ่อนฟอร์ม" : "เพิ่ม Provider / API Key"}
            </button>
          </div>
        </div>

        {/* Quick 1-click presets */}
        <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
          <span className="text-xs font-medium text-slate-400">
            ตั้งค่าไวจากแม่แบบ:
          </span>
          {PROVIDER_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => applyPreset(preset)}
              title={preset.hint}
              className="rounded-full border border-slate-700/80 bg-slate-900/80 px-3 py-1 text-xs font-medium text-slate-200 transition-colors hover:border-cyan-500/60 hover:text-cyan-200"
            >
              + {preset.name}
            </button>
          ))}
        </div>

        {statusMsg && (
          <div
            className={`border-t px-4 py-2 text-xs font-medium ${
              statusMsg.ok
                ? "border-emerald-500/30 bg-emerald-950/40 text-emerald-300"
                : "border-rose-500/30 bg-rose-950/40 text-rose-300"
            }`}
          >
            {statusMsg.msg}
          </div>
        )}

        {/* Collapsible Create / Edit Provider Form */}
        {showForm && (
          <div className="space-y-3 border-t border-slate-800 bg-slate-900/70 px-4 py-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-slate-100">
                  {editingId
                    ? `แก้ไข Provider: ${editingId}`
                    : "เพิ่ม / ตั้งค่า AI Provider"}
                </span>
                {editingId && (
                  <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-400">
                    ล็อก ID
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowForm(false);
                  setEditingId(null);
                }}
                className="text-xs text-slate-400 hover:text-slate-100"
              >
                ปิดฟอร์ม
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Provider ID (a-z0-9_-)
                </label>
                <input
                  aria-label="Provider ID"
                  value={form.id}
                  readOnly={Boolean(editingId)}
                  disabled={Boolean(editingId)}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, id: e.target.value.toLowerCase() }))
                  }
                  placeholder="เช่น openrouter, google, company-gw"
                  className={`${INPUT_CLS} font-mono ${editingId ? "cursor-not-allowed opacity-60" : ""}`}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  ชื่อที่แสดง
                </label>
                <input
                  aria-label="Provider Display Name"
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  placeholder="เช่น Company AI Gateway"
                  className={INPUT_CLS}
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  รูปแบบ API (Protocol)
                </label>
                <select
                  aria-label="Provider Protocol"
                  value={form.protocol}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      protocol: e.target.value as ProviderProtocol,
                    }))
                  }
                  className={INPUT_CLS}
                >
                  <option value="openai_compatible">
                    OpenAI-Compatible (/chat/completions)
                  </option>
                  <option value="google_gemini">
                    Google Gemini Native (x-goog-api-key)
                  </option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Base URL
                </label>
                <input
                  aria-label="Provider Base URL"
                  value={form.baseUrl}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      baseUrl: e.target.value,
                      confirmExternalLocal: false,
                    }))
                  }
                  placeholder="https://openrouter.ai/api/v1 หรือ http://127.0.0.1:11434/v1"
                  className={`${INPUT_CLS} font-mono`}
                />
              </div>
              <div>
                <label className="mb-1 flex items-center justify-between text-xs font-medium text-slate-300">
                  <span className="inline-flex items-center gap-1">
                    <KeyRound className="h-3.5 w-3.5 text-cyan-400" />
                    API Key (Write-Only)
                  </span>
                  {form.hasSavedKey && (
                    <span className="text-[11px] font-medium text-emerald-400">
                      มีคีย์บันทึกอยู่แล้ว
                    </span>
                  )}
                </label>
                <input
                  type="password"
                  autoComplete="new-password"
                  aria-label="Provider API Key"
                  value={form.apiKey}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      apiKey: e.target.value,
                      clearApiKey: false,
                    }))
                  }
                  placeholder={
                    form.hasSavedKey
                      ? "เว้นว่างไว้เพื่อใช้คีย์เดิม หรือพิมพ์คีย์ใหม่เพื่อทับ..."
                      : "วาง API Key (เว้นว่างได้สำหรับ Ollama / vLLM ภายใน)"
                  }
                  className={`${INPUT_CLS} font-mono`}
                />
                {form.hasSavedKey && (
                  <label className="mt-1.5 inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-400">
                    <input
                      type="checkbox"
                      checked={form.clearApiKey}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, clearApiKey: e.target.checked }))
                      }
                    />
                    ล้าง API Key เดิมออกเมื่อกดบันทึก
                  </label>
                )}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                รายชื่อโมเดล (คั่นด้วย `,` — ระบบจะเติม `
                {form.id.trim() || "<id>"}/` นำหน้าให้อัตโนมัติ)
              </label>
              <input
                aria-label="Provider Models"
                value={form.modelsText}
                onChange={(e) =>
                  setForm((f) => ({ ...f, modelsText: e.target.value }))
                }
                placeholder="เช่น gemini-2.5-flash, anthropic/claude-sonnet-4, qwen3-internal"
                className={`${INPUT_CLS} font-mono`}
              />
            </div>

            {/* Execution Mode Selector */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <label
                className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors ${
                  form.executionMode === "opencode"
                    ? "border-cyan-500/60 bg-cyan-950/35"
                    : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                }`}
              >
                <input
                  type="radio"
                  name="provider-exec-mode"
                  checked={form.executionMode === "opencode"}
                  onChange={() =>
                    setForm((f) => ({ ...f, executionMode: "opencode" }))
                  }
                  className="mt-0.5"
                />
                <div>
                  <div className="text-xs font-bold text-slate-100">
                    Full Agent (ผ่าน OpenCode)
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-400">
                    แก้ไฟล์ รันคำสั่ง และต่อ MCP Browser ได้ครบ (ซิงก์เข้า opencode.json อัตโนมัติ)
                  </div>
                </div>
              </label>
              <label
                className={`flex cursor-pointer items-start gap-2.5 rounded-lg border p-3 transition-colors ${
                  form.executionMode === "direct_api"
                    ? "border-amber-500/60 bg-amber-950/35"
                    : "border-slate-800 bg-slate-950/60 hover:border-slate-700"
                }`}
              >
                <input
                  type="radio"
                  name="provider-exec-mode"
                  checked={form.executionMode === "direct_api"}
                  onChange={() =>
                    setForm((f) => ({ ...f, executionMode: "direct_api" }))
                  }
                  className="mt-0.5"
                />
                <div>
                  <div className="text-xs font-bold text-amber-200">
                    Direct API (ไม่ต้องลง OpenCode)
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-400">
                    {DIRECT_API_CAPABILITY_BADGE}
                  </div>
                </div>
              </label>
            </div>

            {/* User-Controlled Trusted LOCAL-ONLY Toggle + Non-Blocking Warning */}
            <div className="space-y-2 rounded-lg border border-violet-500/30 bg-violet-950/20 p-3">
              <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-violet-200">
                <input
                  type="checkbox"
                  checked={form.trustedLocal}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      trustedLocal: e.target.checked,
                      confirmExternalLocal: false,
                    }))
                  }
                />
                <Lock className="h-3.5 w-3.5 text-violet-300" />
                อนุญาตให้ใช้กับบอทและโปรเจกต์ที่ล็อก Local-Only
              </label>
              <p className="text-[11px] text-slate-400">
                เมื่อเปิดสวิตช์นี้ บอทความลับ (เช่น เลขาส่วนตัว / งานเอกสารภายใน) จะสามารถเลือกใช้โมเดลจากค่ายนี้ได้
              </p>

              {needsExternalConfirm && (
                <div className="space-y-2 rounded-lg border border-amber-500/60 bg-amber-950/50 p-3 text-xs text-amber-200">
                  <div className="flex items-start gap-2 font-semibold">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    <span>{EXTERNAL_LOCAL_WARNING_TEXT}</span>
                  </div>
                  <label className="flex cursor-pointer items-center gap-2 font-medium text-amber-100">
                    <input
                      type="checkbox"
                      aria-label="ยืนยัน External URL สำหรับ Trusted LOCAL-ONLY"
                      checked={form.confirmExternalLocal}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          confirmExternalLocal: e.target.checked,
                        }))
                      }
                    />
                    ฉันตรวจสอบและยืนยันว่า URL นี้ได้รับอนุญาตสำหรับงาน Local-Only
                  </label>
                </div>
              )}
            </div>

            {probeMsg && (
              <div
                className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                  probeMsg.ok
                    ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-300"
                    : "border-amber-500/40 bg-amber-950/40 text-amber-200"
                }`}
              >
                {probeMsg.msg}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                disabled={probeBusy || busy}
                onClick={() => void handleTestConnection()}
                className={BTN_CLS}
              >
                {probeBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <PlugZap className="h-3.5 w-3.5 text-cyan-400" />
                )}
                ทดสอบการเชื่อมต่อ
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setShowForm(false);
                    setEditingId(null);
                  }}
                  className={BTN_CLS}
                >
                  ยกเลิก
                </button>
                <button
                  type="button"
                  disabled={
                    busy || (needsExternalConfirm && !form.confirmExternalLocal)
                  }
                  onClick={() => void handleSave()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
                >
                  {busy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  บันทึก Provider
                </button>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Live Providers Connected inside OpenCode Desktop */}
      {Object.keys(opencodeLiveProviders).length > 0 && (
        <section
          aria-label="Provider จาก OpenCode Desktop"
          className="overflow-hidden rounded-xl border border-slate-800 bg-[#0F1624]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/60 px-4 py-2.5">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-bold text-slate-100">
                เชื่อมต่ออยู่แล้วใน OpenCode Desktop
              </h3>
              <span className="rounded-full bg-slate-800/90 px-2 py-0.5 text-xs font-medium text-slate-300">
                {Object.keys(opencodeLiveProviders).length} ค่าย
              </span>
            </div>
            <span className="text-xs text-slate-400">
              คลิกที่ชื่อโมเดลเพื่อเปิด/ปิดสิทธิ์ทำงาน Local รายตัว
            </span>
          </div>

          <div className="divide-y divide-slate-800/80">
            {Object.entries(opencodeLiveProviders).map(([pid, modelRefs]) => {
              const allowedCount = modelRefs.filter((ref) =>
                isLocalModelId(
                  ref,
                  trustedLocalProviders,
                  untrustedLocalOverrides
                )
              ).length;
              const allAllowed =
                modelRefs.length > 0 && allowedCount === modelRefs.length;
              const someAllowed = allowedCount > 0 && !allAllowed;

              return (
                <div key={pid} className="space-y-2.5 px-4 py-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold uppercase text-slate-100">
                        {pid}
                      </span>
                      <span className="rounded-full bg-slate-800/90 px-2 py-0.5 text-[11px] font-medium text-slate-300">
                        {modelRefs.length} โมเดล · Full Agent
                      </span>
                      {allAllowed ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-violet-500/40 bg-violet-950/60 px-2.5 py-0.5 text-[11px] font-semibold text-violet-300">
                          <Lock className="h-3 w-3" />
                          อนุญาต Local ทั้งค่าย
                        </span>
                      ) : someAllowed ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-violet-500/40 bg-violet-950/60 px-2.5 py-0.5 text-[11px] font-semibold text-violet-300">
                          <Lock className="h-3 w-3" />
                          อนุญาต Local {allowedCount}/{modelRefs.length} โมเดล
                        </span>
                      ) : (
                        <span className="rounded-full border border-amber-500/40 bg-amber-950/50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300">
                          Cloud ปกติ
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (allAllowed) {
                          void applyProviderTrust(pid, false, false);
                        } else if (
                          ["aiva", "local", "vllm", "ollama"].includes(
                            pid.toLowerCase()
                          )
                        ) {
                          void applyProviderTrust(pid, true, true);
                        } else {
                          setTrustModalChecked(false);
                          setTrustModalTarget({
                            kind: "provider",
                            id: pid,
                            models: modelRefs,
                          });
                        }
                      }}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1 text-xs font-semibold transition-colors disabled:opacity-40 ${
                        allAllowed
                          ? "border-slate-700 bg-slate-900 text-slate-300 hover:border-rose-500/50 hover:text-rose-300"
                          : "border-amber-500/50 bg-amber-950/40 text-amber-200 hover:bg-amber-900/50"
                      }`}
                    >
                      <Lock className="h-3 w-3" />
                      {allAllowed
                        ? "ปิดสิทธิ์ Local ทั้งค่าย"
                        : "อนุญาตทั้งค่ายทำงาน Local"}
                    </button>
                  </div>

                  <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
                    {modelRefs.map((ref) => {
                      const modelAllowed = isLocalModelId(
                        ref,
                        trustedLocalProviders,
                        untrustedLocalOverrides
                      );
                      return (
                        <button
                          key={ref}
                          type="button"
                          disabled={busy}
                          onClick={() => handleModelChipClick(pid, ref)}
                          title={
                            modelAllowed
                              ? "อนุญาตทำงาน Local ได้ — คลิกเพื่อปิดสิทธิ์เฉพาะโมเดลนี้"
                              : "โหมด Cloud ปกติ — คลิกเพื่ออนุญาตให้โมเดลนี้ทำงาน Local ได้ (มีหน้าต่างยืนยัน)"
                          }
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-[11px] transition-colors disabled:opacity-40 ${
                            modelAllowed
                              ? "border-violet-500/60 bg-violet-950/50 font-semibold text-violet-200 hover:border-rose-500/50"
                              : "border-slate-700/80 bg-slate-900/70 text-slate-300 hover:border-amber-500/60 hover:text-amber-200"
                          }`}
                        >
                          <span>{modelAllowed ? "🔒" : "☁️"}</span>
                          <span>{ref}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Confirmation Pop-up Modal for enabling Local permission on a single model OR whole provider */}
      {trustModalTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="ยืนยันอนุญาตทำงาน Local ได้"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md space-y-3 rounded-xl border border-amber-500/60 bg-[#0F1624] p-5 shadow-2xl">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
              <div>
                <h4 className="text-sm font-bold text-amber-200">
                  {trustModalTarget.kind === "model" ? (
                    <>
                      ยืนยันอนุญาตโมเดล{" "}
                      <span className="rounded bg-amber-950/60 px-1.5 py-0.5 font-mono text-amber-300">
                        {trustModalTarget.model}
                      </span>{" "}
                      ทำงาน Local ได้
                    </>
                  ) : (
                    <>
                      ยืนยันอนุญาตทั้งค่าย{" "}
                      <span className="rounded bg-amber-950/60 px-1.5 py-0.5 font-mono uppercase text-amber-300">
                        {trustModalTarget.id}
                      </span>{" "}
                      ทำงาน Local ได้
                    </>
                  )}
                </h4>
                <p className="mt-1.5 text-xs leading-5 text-slate-300">
                  {trustModalTarget.kind === "model" ? (
                    <>
                      เฉพาะโมเดล{" "}
                      <strong className="font-mono text-amber-300">
                        {trustModalTarget.model}
                      </strong>{" "}
                      จะใช้กับบอทและโปรเจกต์ที่ล็อก{" "}
                      <strong className="text-violet-300">Local-Only</strong> ได้
                      (โมเดลอื่นในค่ายเดียวกันยังคงเป็น Cloud ตามเดิม)
                    </>
                  ) : (
                    <>
                      โมเดลทั้งหมดของค่าย{" "}
                      <strong className="font-mono text-amber-300">
                        {trustModalTarget.id}/*
                      </strong>{" "}
                      ({trustModalTarget.models.slice(0, 3).join(", ")}
                      {trustModalTarget.models.length > 3
                        ? ` และอีก ${trustModalTarget.models.length - 3} โมเดล`
                        : ""}
                      ) จะได้รับสิทธิ์ทำงานในบอทและโปรเจกต์ที่ล็อก{" "}
                      <strong className="text-violet-300">Local-Only</strong> ทุกตัว
                    </>
                  )}
                </p>
              </div>
            </div>
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/35 px-3 py-2.5 text-xs leading-5 text-rose-200">
              <strong>ความเสี่ยงด้านความลับข้อมูล:</strong> หาก{" "}
              <span className="font-mono">
                {trustModalTarget.kind === "model"
                  ? trustModalTarget.model
                  : trustModalTarget.id}
              </span>{" "}
              ไม่ได้รันบนเครื่องหรือเซิร์ฟเวอร์ที่องค์กรรับรอง ข้อความ โค้ด หรือไฟล์ที่บอทอ่านจะถูกส่งออกไปประมวลผลภายนอกทันที
            </div>
            <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-700 bg-slate-900/80 px-3 py-2.5 text-xs font-medium text-slate-200">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={trustModalChecked}
                onChange={(e) => setTrustModalChecked(e.target.checked)}
              />
              <span>
                ฉันรับทราบความเสี่ยง และยืนยันอนุญาตให้{" "}
                <span className="font-mono text-amber-300">
                  {trustModalTarget.kind === "model"
                    ? trustModalTarget.model
                    : `ทั้งค่าย ${trustModalTarget.id.toUpperCase()}`}
                </span>{" "}
                ทำงานในโหมด Local ได้
              </span>
            </label>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                className={BTN_CLS}
                disabled={busy}
                onClick={() => {
                  setTrustModalTarget(null);
                  setTrustModalChecked(false);
                }}
              >
                ยกเลิก
              </button>
              <button
                type="button"
                disabled={busy || !trustModalChecked}
                onClick={() => {
                  if (trustModalTarget.kind === "model") {
                    void applyModelTrust(trustModalTarget.model, true, true);
                  } else {
                    void applyProviderTrust(trustModalTarget.id, true, true);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Lock className="h-3.5 w-3.5" />
                ยืนยันอนุญาตทำงาน Local
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Configured Providers List */}
      <section
        aria-label="Provider ที่เพิ่มผ่าน Orbit Studio"
        className="overflow-hidden rounded-xl border border-slate-800 bg-[#0F1624]"
      >
        <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/60 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-slate-100">
              Provider ที่ตั้งค่าผ่าน Orbit Studio
            </h3>
            <span className="rounded-full bg-slate-800/90 px-2 py-0.5 text-xs font-medium text-slate-300">
              {providers.length} ค่าย
            </span>
          </div>
        </div>

        {providers.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-slate-400">
            ยังไม่มี Provider ที่เพิ่มผ่านหน้าเว็บ — คลิกปุ่มแม่แบบด้านบน (เช่น OpenRouter, Google Gemini, Ollama) เพื่อตั้งค่าได้ใน 1 คลิก
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80">
            {providers.map((p) => (
              <div
                key={p.id}
                className="flex flex-wrap items-start justify-between gap-3 px-4 py-3.5 transition-colors hover:bg-slate-900/35"
              >
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-slate-100">
                      {p.name}
                    </span>
                    <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-cyan-300">
                      {p.id}/*
                    </span>
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                        p.execution_mode === "direct_api"
                          ? "border-amber-500/40 bg-amber-950/50 text-amber-200"
                          : "border-cyan-500/40 bg-cyan-950/50 text-cyan-200"
                      }`}
                    >
                      {p.execution_mode === "direct_api"
                        ? "Direct API"
                        : "Full Agent"}
                    </span>
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                        p.has_api_key
                          ? "border-emerald-500/40 bg-emerald-950/50 text-emerald-300"
                          : "border-slate-700 bg-slate-800 text-slate-400"
                      }`}
                    >
                      {p.has_api_key ? "มี API Key" : "ไม่ใช้คีย์"}
                    </span>
                    {p.trusted_local && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-violet-500/40 bg-violet-950/60 px-2.5 py-0.5 text-[11px] font-semibold text-violet-300">
                        <Lock className="h-3 w-3" />
                        อนุญาต Local
                      </span>
                    )}
                    {p.trusted_local && p.is_external_url && (
                      <span
                        className="inline-flex items-center gap-1 rounded-full border border-amber-500/50 bg-amber-950/60 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200"
                        title={EXTERNAL_LOCAL_WARNING_TEXT}
                      >
                        External URL
                      </span>
                    )}
                  </div>
                  <div className="truncate font-mono text-[11px] text-slate-500">
                    {p.protocol} · {p.base_url}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {p.models.map((m) => {
                      const ref = `${p.id}/${m}`;
                      const modelAllowed = isLocalModelId(
                        ref,
                        trustedLocalProviders,
                        untrustedLocalOverrides
                      );
                      return (
                        <button
                          key={m}
                          type="button"
                          disabled={busy}
                          onClick={() => handleModelChipClick(p.id, ref)}
                          title={
                            modelAllowed
                              ? "อนุญาตทำงาน Local ได้ — คลิกเพื่อปิดสิทธิ์เฉพาะโมเดลนี้"
                              : "โหมด Cloud ปกติ — คลิกเพื่ออนุญาตให้โมเดลนี้ทำงาน Local ได้ (มีหน้าต่างยืนยัน)"
                          }
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-[11px] transition-colors disabled:opacity-40 ${
                            modelAllowed
                              ? "border-violet-500/60 bg-violet-950/50 font-semibold text-violet-200 hover:border-rose-500/50"
                              : "border-slate-700/80 bg-slate-900/70 text-slate-300 hover:border-amber-500/60 hover:text-amber-200"
                          }`}
                        >
                          <span>{modelAllowed ? "🔒" : "☁️"}</span>
                          <span>{ref}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => startEdit(p)}
                    className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:border-cyan-500/60 hover:text-cyan-200"
                    title={`แก้ไข ${p.id}`}
                    aria-label={`แก้ไข ${p.id}`}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(p.id)}
                    className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:border-rose-500/60 hover:text-rose-300"
                    title={`ลบ ${p.id}`}
                    aria-label={`ลบ ${p.id}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
