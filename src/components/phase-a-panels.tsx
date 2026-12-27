"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  CornerUpRight,
  Database,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import { buildCrossTeamHandoffBrief } from "@/lib/handoff-brief";
import { fetchBotsCached, invalidateBotsCache } from "@/lib/bots-client-cache";
import {
  DEPARTMENT_BLUEPRINTS,
  buildDepartmentConsultPrompt,
  getDepartmentTheme,
  normalizeTeamId,
  type RecommendedBotSpec,
} from "@/lib/department-blueprints";
import {
  DEFAULT_LOCAL_MODEL,
  DIRECT_API_CAPABILITY_BADGE,
  extractProviderFromModel,
  isBuiltinLocalModel,
  isLocalModelId,
} from "@/lib/models-catalog";
import { ProvidersStudioPanel } from "@/components/providers-studio-panel";
import { ProjectsStudioPanel } from "@/components/projects-studio-panel";
import { MemoryStudioPanel } from "@/components/memory-studio-panel";
import { RoutinesPanel } from "@/components/routines-panel";
import {
  resolveRosterTeamMeta,
  type RosterHatStyle,
  type RosterTeamId,
} from "@/lib/workshop-state";

/* ------------------------------------------------------------------ */
/* Shared helpers                                                       */
/* ------------------------------------------------------------------ */

const INPUT_CLS =
  "w-full rounded-md border border-slate-700 bg-slate-950/80 px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-600 focus:border-cyan-500/60 focus:outline-none";
const BTN_CLS =
  "inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] font-semibold text-slate-300 hover:border-cyan-500/50 hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-40";

async function readJson(res: Response): Promise<Record<string, unknown>> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function fmtTs(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

function modelLabel(m: unknown): string {
  if (typeof m === "string") return m;
  if (m && typeof m === "object") {
    const o = m as Record<string, unknown>;
    const id = o.id ?? o.name ?? o.model ?? o.slug;
    if (typeof id === "string") return id;
  }
  return String(m ?? "");
}

function skillLabel(s: unknown): string {
  if (typeof s === "string") return s;
  if (s && typeof s === "object") {
    const o = s as Record<string, unknown>;
    const id = o.slug ?? o.name ?? o.id;
    if (typeof id === "string") return id;
  }
  return String(s ?? "");
}

/* ------------------------------------------------------------------ */
/* A) Changes & Undo panel                                              */
/* ------------------------------------------------------------------ */

interface SnapshotRow {
  id: string;
  task_id: string | null;
  executor: string;
  bot_id: string | null;
  project_name: string;
  is_private: boolean;
  file_count: number;
  lines_added: number;
  lines_deleted: number;
  files_json: string;
  undoable: boolean;
  undo_reason: string;
  reverted_at: string | null;
  created_at: string;
  backups_bytes: number;
}

interface DiffFile {
  path: string;
  action: string;
  before?: string;
  after?: string;
}

const ACTION_CLS: Record<string, string> = {
  added: "border-emerald-500/40 bg-emerald-950/50 text-emerald-300",
  modified: "border-cyan-500/40 bg-cyan-950/50 text-cyan-300",
  deleted: "border-rose-500/40 bg-rose-950/50 text-rose-300",
};

export function ChangesUndoPanel({
  selectedAgent,
}: {
  selectedAgent?: string | null;
}) {
  const [snapshots, setSnapshots] = useState<SnapshotRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [undoState, setUndoState] = useState<
    Record<string, { ok: boolean; msg: string }>
  >({});
  const [preferredMarketingBot, setPreferredMarketingBot] = useState("marketing-strategist");

  useEffect(() => {
    let cancelled = false;
    fetchBotsCached()
      .then((data) => {
        if (cancelled) return;
        const list = Array.isArray(data.bots) ? data.bots : [];
        const marketingSlugs: string[] = [];
        for (const b of list) {
          if (typeof b !== "object" || b === null) continue;
          const obj = b as { slug?: string; team?: string; color?: string; hat?: string; skills?: unknown };
          if (typeof obj.slug !== "string" || !obj.slug) continue;
          const meta = resolveRosterTeamMeta({
            slug: obj.slug,
            team: typeof obj.team === "string" ? obj.team : undefined,
            color: typeof obj.color === "string" ? obj.color : undefined,
            hat: typeof obj.hat === "string" ? obj.hat : undefined,
            skills: Array.isArray(obj.skills) ? (obj.skills as string[]) : undefined,
          });
          if (meta.team === "marketing") marketingSlugs.push(obj.slug);
        }
        const target = marketingSlugs.includes("marketing-strategist")
          ? "marketing-strategist"
          : (marketingSlugs[0] ?? "marketing-strategist");
        setPreferredMarketingBot(target);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const fetchSnapshots = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch("/api/snapshots", { cache: "no-store" });
      const data = await readJson(res);
      const rows = Array.isArray(data.snapshots)
        ? (data.snapshots as SnapshotRow[])
        : [];
      setSnapshots(rows);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Failed to load snapshots");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchSnapshots();
  }, [fetchSnapshots]);

  const visible = useMemo(() => {
    if (!selectedAgent) return snapshots;
    return snapshots.filter((s) => s.executor === selectedAgent);
  }, [snapshots, selectedAgent]);

  async function handleUndo(snap: SnapshotRow) {
    setUndoState((prev) => ({
      ...prev,
      [snap.id]: { ok: true, msg: "Undoing..." },
    }));
    try {
      const res = await fetch(`/api/snapshots/${encodeURIComponent(snap.id)}/undo`, {
        method: "POST",
      });
      if (res.ok) {
        setUndoState((prev) => ({
          ...prev,
          [snap.id]: { ok: true, msg: "✓ Undo applied — files restored." },
        }));
        void fetchSnapshots();
      } else if (res.status === 409) {
        const data = await readJson(res);
        setUndoState((prev) => ({
          ...prev,
          [snap.id]: {
            ok: false,
            msg: `Conflict (409): ${typeof data.error === "string" ? data.error : "snapshot can no longer be undone"}`,
          },
        }));
      } else {
        const data = await readJson(res);
        setUndoState((prev) => ({
          ...prev,
          [snap.id]: {
            ok: false,
            msg: `Failed (${res.status}): ${typeof data.error === "string" ? data.error : res.statusText}`,
          },
        }));
      }
    } catch (e) {
      setUndoState((prev) => ({
        ...prev,
        [snap.id]: {
          ok: false,
          msg: e instanceof Error ? e.message : "Network error",
        },
      }));
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          Turn snapshots {selectedAgent ? `• ${selectedAgent}` : ""}
        </span>
        <button type="button" className={BTN_CLS} onClick={() => void fetchSnapshots()}>
          {loading ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : (
            <RefreshCw className="h-3 w-3" />
          )}
          Refresh
        </button>
      </div>

      {loadError && (
        <div className="mb-2 flex items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-950/40 px-2 py-1.5 text-[11px] text-rose-300">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {loadError}
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
        {visible.length === 0 && !loading && (
          <div className="flex flex-col items-center gap-1 py-6 text-center text-[11px] text-slate-500">
            <Database className="h-5 w-5 text-slate-600" />
            No turn snapshots recorded yet.
          </div>
        )}

        {visible.map((snap) => {
          const isExpanded = expandedId === snap.id;
          const canUndo = Boolean(snap.undoable) && !snap.reverted_at;
          let files: DiffFile[] = [];
          try {
            const parsed = JSON.parse(snap.files_json || "[]");
            if (Array.isArray(parsed)) files = parsed as DiffFile[];
          } catch {
            files = [];
          }
          const diffPreview = files
            .slice(0, 3)
            .flatMap((f) =>
              (f.after ?? f.before ?? "")
                .split("\n")
                .slice(0, 6)
                .map((l) => `${f.action === "deleted" ? "-" : "+"} ${l}`)
            )
            .join("\n");

          return (
            <div
              key={snap.id}
              className="rounded-lg border border-slate-800 bg-slate-900/60 hover:border-slate-700"
            >
              <button
                type="button"
                onClick={() => setExpandedId(isExpanded ? null : snap.id)}
                className="flex w-full items-start gap-2 p-2 text-left"
              >
                <div className="mt-0.5 shrink-0">
                  {isExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5 text-slate-500" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-slate-500" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate text-xs font-semibold text-slate-100">
                      {snap.project_name}
                    </span>
                    <span className="shrink-0 rounded border border-cyan-500/40 bg-cyan-950/50 px-1.5 py-0.2 font-mono text-[9px] font-bold uppercase text-cyan-300">
                      {snap.bot_id ? `@${snap.bot_id}` : snap.executor}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
                    <span className="font-mono font-bold text-emerald-400">
                      +{snap.lines_added}
                    </span>
                    <span className="font-mono font-bold text-rose-400">
                      -{snap.lines_deleted}
                    </span>
                    <span className="rounded bg-slate-800/90 px-1.5 py-0.2 font-mono uppercase text-slate-300">
                      {snap.file_count} files
                    </span>
                    {snap.is_private === true && (
                      <span
                        className="inline-flex items-center gap-0.5 rounded border border-amber-500/50 bg-amber-950/60 px-1 py-0.2 font-mono text-[9px] font-bold text-amber-300"
                        title="Metadata-Only: payload never stored"
                      >
                        <Lock className="h-2.5 w-2.5" />
                        METADATA-ONLY
                      </span>
                    )}
                    {snap.reverted_at && (
                      <span className="rounded border border-slate-600 bg-slate-800 px-1 py-0.2 font-mono text-[9px] font-bold uppercase text-slate-400">
                        REVERTED
                      </span>
                    )}
                    <span className="ml-auto font-mono text-slate-500">
                      {fmtTs(snap.created_at)}
                    </span>
                  </div>
                </div>
              </button>

              {isExpanded && (
                <div className="space-y-2 border-t border-slate-800/90 px-2.5 py-2">
                  {files.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {files.map((f, i) => (
                        <span
                          key={`${f.path}-${i}`}
                          className={`rounded border px-1.5 py-0.2 font-mono text-[9px] ${ACTION_CLS[f.action] ?? "border-slate-700 bg-slate-800 text-slate-300"}`}
                          title={f.action}
                        >
                          {f.path}
                        </span>
                      ))}
                    </div>
                  )}
                  {diffPreview && (
                    <pre className="max-h-28 overflow-auto whitespace-pre-wrap rounded bg-slate-950/90 p-2 font-mono text-[10px] text-cyan-200">
                      {diffPreview}
                    </pre>
                  )}
                  {undoState[snap.id] && (
                    <div
                      className={`rounded border px-2 py-1 text-[10px] font-semibold ${
                        undoState[snap.id].ok
                          ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-300"
                          : "border-rose-500/40 bg-rose-950/40 text-rose-300"
                      }`}
                    >
                      {undoState[snap.id].msg}
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[9px] text-slate-500">
                      {canUndo
                        ? "Backup available for restore."
                        : (snap.undo_reason || "Not undoable (backup missing or already reverted).")}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        title="สร้างใบส่งมอบงาน 5 ข้อไปยังช่อง @bot Quick Dispatch"
                        onClick={() => {
                          const snapSourceLabel = snap.bot_id
                            ? `@${snap.bot_id}`
                            : snap.executor;
                          const snapFeatureTitle = `${snap.project_name} (+${snap.lines_added}/-${snap.lines_deleted})`;
                          const snapTechSummary =
                            files
                              .slice(0, 4)
                              .map((f) => `${f.action}: ${f.path}`)
                              .join(", ") || "อัปเดตโค้ดเสร็จสมบูรณ์";
                          window.dispatchEvent(
                            new CustomEvent("agent-hud:prefill-dispatch", {
                              detail: {
                                target: preferredMarketingBot,
                                sourceLabel: snapSourceLabel,
                                projectName: snap.project_name,
                                featureTitle: snapFeatureTitle,
                                technicalSummary: snapTechSummary,
                                isPrivate: snap.is_private,
                                prompt: buildCrossTeamHandoffBrief({
                                  sourceLabel: snapSourceLabel,
                                  targetBotSlug: preferredMarketingBot,
                                  projectName: snap.project_name,
                                  featureTitle: snapFeatureTitle,
                                  technicalSummary: snapTechSummary,
                                  filesChanged: snap.file_count,
                                  isPrivate: snap.is_private,
                                }),
                              },
                            })
                          );
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-pink-500/50 bg-pink-950/50 px-2 py-1 text-[10px] font-bold text-pink-200 hover:bg-pink-900/50"
                      >
                        <CornerUpRight className="h-3 w-3" />
                        ส่งต่อ Marketing
                      </button>
                      <button
                        type="button"
                        disabled={!canUndo}
                        onClick={() => void handleUndo(snap)}
                        className={
                          canUndo
                            ? "inline-flex items-center gap-1 rounded-md border border-emerald-500/50 bg-emerald-950/50 px-2 py-1 text-[10px] font-bold text-emerald-300 hover:bg-emerald-900/50 disabled:opacity-40"
                            : BTN_CLS
                        }
                      >
                        <Undo2 className="h-3 w-3" />
                        1-Click Undo
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* B) Bots & Memory panel                                               */
/* ------------------------------------------------------------------ */

interface BotRow {
  slug: string;
  name: string;
  model?: string;
  local_only?: boolean;
  skills?: unknown;
  memory_policy?: string;
  team?: string;
  color?: string;
  hat?: string;
  [k: string]: unknown;
}

interface PresetRow {
  slug: string;
  name: string;
  description?: string;
  role?: string;
  scope?: string;
  style?: string;
  team?: string;
  color?: string;
  hat?: string;
}

interface ScoreRow {
  role_key?: string;
  role?: string;
  model?: string;
  score?: number;
  created_at?: string;
  [k: string]: unknown;
}

const CORE_ROLE_CARDS: Array<{
  key: string;
  slug: string;
  label: string;
  teamPillCls: string;
  teamBadge: string;
  description: string;
  zeroMemory: boolean;
}> = [
  {
    key: "aiva",
    slug: "builder",
    label: "BUILDER",
    teamPillCls: "border-orange-500/40 bg-orange-950/50 text-orange-200",
    teamBadge: "🧡 Engineering",
    description: "หุ่นหลักลงมือเขียนโค้ด แก้ไฟล์ และประกอบฟีเจอร์ตามสเปก",
    zeroMemory: false,
  },
  {
    key: "aiva_qa",
    slug: "qa",
    label: "QA / AUDITOR",
    teamPillCls: "border-emerald-500/40 bg-emerald-950/50 text-emerald-200",
    teamBadge: "🛡️ Quality & Security",
    description: "หุ่นหลักตรวจรับงานอิสระ รันเทสต์ & ตรวจความปลอดภัย (Read-Only)",
    zeroMemory: true,
  },
  {
    key: "aiva_critic",
    slug: "critic",
    label: "CRITIC / ADVISOR",
    teamPillCls: "border-violet-500/40 bg-violet-950/50 text-violet-200",
    teamBadge: "🩵 Command & Strategy",
    description: "ที่ปรึกษามุมมองที่สอง วาง Architecture & วิเคราะห์จุดอ่อน (Read-Only)",
    zeroMemory: true,
  },
];

/** Phase F + H + I: Team & Bots Studio sub-tabs (full-width studio view). */
type StudioTab =
  | "bots"
  | "projects"
  | "providers"
  | "architect"
  | "memory"
  | "routines";

const STUDIO_TABS: Array<{ key: StudioTab; label: string }> = [
  { key: "bots", label: "🤖 จัดการบอท" },
  { key: "projects", label: "📁 จัดการโปรเจกต์" },
  { key: "providers", label: "🔌 AI Models & API" },
  { key: "architect", label: "🏛️ ออกแบบแผนกใหม่" },
  { key: "memory", label: "🧠 ความจำบอท" },
  { key: "routines", label: "⏰ ตั้งเวลาอัตโนมัติ" },
];

const KNOWN_TEAM_IDS = new Set<string>([
  "office",
  "marketing",
  "engineering",
  "command",
  ...DEPARTMENT_BLUEPRINTS.map((bp) => bp.id),
]);

// Phase E: TEAM_DISPLAY removed — team badges/pills now come from
// getDepartmentTheme() (core values are byte-identical, custom departments
// get deterministic fallback palettes).

interface BotsStudioCoreProps {
  /** When set, only the matching section renders (Team & Bots Studio mode). */
  studioTab?: StudioTab | null;
  onStudioTabChange?: (tab: StudioTab) => void;
}

function BotsStudioCore({ studioTab, onStudioTabChange }: BotsStudioCoreProps) {
  const showSection = (s: StudioTab) => studioTab == null || studioTab === s;
  const [bots, setBots] = useState<BotRow[]>([]);
  const [presets, setPresets] = useState<PresetRow[]>([]);
  const [availableSkills, setAvailableSkills] = useState<unknown[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [connectedProviders, setConnectedProviders] = useState<string[]>([]);
  const [trustedLocalProviders, setTrustedLocalProviders] = useState<string[]>([]);
  const [untrustedLocalOverrides, setUntrustedLocalOverrides] = useState<string[]>([]);
  const [directApiProviders, setDirectApiProviders] = useState<string[]>([]);
  const [opencodeInstalled, setOpencodeInstalled] = useState<boolean>(true);
  const [scores, setScores] = useState<ScoreRow[]>([]);
  const [vaultConfigured, setVaultConfigured] = useState<boolean | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [vaultMsg, setVaultMsg] = useState<string | null>(null);
  const [vaultBusy, setVaultBusy] = useState(false);

  const [showNewBot, setShowNewBot] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [botTeamFilter, setBotTeamFilter] = useState<string>("all");
  // Phase F: Edit Bot mode — slug locked, all fields loaded from the bot row
  const [editingSlug, setEditingSlug] = useState<string | null>(null);

  // New-bot form state
  const [form, setForm] = useState({
    slug: "",
    name: "",
    description: "",
    working_dir: "",
    model: DEFAULT_LOCAL_MODEL,
    customModel: "",
    local_only: false,
    memory_policy: "persistent",
    skills: [] as string[],
    persona: "",
    team: "office" as RosterTeamId,
    teamLabel: "",
    customTeam: "",
    hat: "headset" as RosterHatStyle,
    color: "#34d399",
  });
  const [formMsg, setFormMsg] = useState<{ ok: boolean; msg: string } | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  // Phase F: quick-assign input for newly installed skill slugs
  const [skillInput, setSkillInput] = useState("");

  // Department Architect panel state (Phase E)
  const [deptArchitect, setDeptArchitect] = useState({
    dept: "",
    customDept: "",
    goal: "",
  });
  const [deptArchitectMsg, setDeptArchitectMsg] = useState<string | null>(null);
  const [copyMsg, setCopyMsg] = useState(false);

  const [importMd, setImportMd] = useState("");
  const [importMsg, setImportMsg] = useState<{ ok: boolean; msg: string } | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  const [roleModels, setRoleModels] = useState<Record<string, string>>({});
  const [roleLocalOnly, setRoleLocalOnly] = useState<Record<string, boolean>>({});
  const [roleMsg, setRoleMsg] = useState<Record<string, string>>({});

  const loadInFlightRef = useRef(false);

  const loadAll = useCallback(async (forceRefreshModels = false) => {
    if (loadInFlightRef.current && !forceRefreshModels) return;
    loadInFlightRef.current = true;
    setLoadError(null);
    try {
      const modelsUrl = forceRefreshModels ? "/api/models?refresh=1" : "/api/models";
      const [botsData, modelsRes, scoresRes, vaultRes] = await Promise.all([
        fetchBotsCached(),
        fetch(modelsUrl, { cache: "no-store" }),
        fetch("/api/scores", { cache: "no-store" }),
        fetch("/api/vault/status", { cache: "no-store" }),
      ]);
      const [modelsData, scoresData, vaultData] = await Promise.all([
        readJson(modelsRes),
        readJson(scoresRes),
        readJson(vaultRes),
      ]);
      const botsArr = Array.isArray(botsData.bots)
        ? (botsData.bots as BotRow[])
        : Array.isArray(botsData)
          ? (botsData as BotRow[])
          : [];
      setBots(botsArr);
      if (Array.isArray(botsData.presets)) setPresets(botsData.presets as PresetRow[]);
      if (Array.isArray(botsData.availableSkills))
        setAvailableSkills(botsData.availableSkills);
      // New shape: { providers, default_model, saved }; legacy: { models, roles }
      const uniqueModels = new Set<string>();
      if (typeof modelsData.default_model === "string" && modelsData.default_model) {
        uniqueModels.add(modelsData.default_model);
      }
      if (modelsData.providers && typeof modelsData.providers === "object") {
        const providerModels = Object.values(modelsData.providers as Record<string, unknown>).flat();
        for (const m of providerModels) {
          const label = modelLabel(m);
          if (label) uniqueModels.add(label);
        }
      }
      if (Array.isArray(modelsData.models)) {
        for (const m of modelsData.models) {
          const label = modelLabel(m);
          if (label) uniqueModels.add(label);
        }
      }
      setModels([...uniqueModels]);
      if (Array.isArray(modelsData.connected_providers)) {
        setConnectedProviders(
          modelsData.connected_providers.filter(
            (p): p is string => typeof p === "string" && p.length > 0
          )
        );
      }
      if (Array.isArray(modelsData.trusted_local_providers)) {
        setTrustedLocalProviders(
          modelsData.trusted_local_providers.filter(
            (p): p is string => typeof p === "string" && p.length > 0
          )
        );
      }
      if (Array.isArray(modelsData.untrusted_local_overrides)) {
        setUntrustedLocalOverrides(
          modelsData.untrusted_local_overrides.filter(
            (p): p is string => typeof p === "string" && p.length > 0
          )
        );
      }
      if (Array.isArray(modelsData.direct_api_providers)) {
        setDirectApiProviders(
          modelsData.direct_api_providers.filter(
            (p): p is string => typeof p === "string" && p.length > 0
          )
        );
      }
      if (typeof modelsData.opencode_installed === "boolean") {
        setOpencodeInstalled(modelsData.opencode_installed);
      }
      const savedRoles = (modelsData.saved ?? modelsData.roles) as
        | Record<string, string>
        | undefined;
      if (savedRoles && typeof savedRoles === "object") {
        setRoleModels(savedRoles);
      }
      if (
        modelsData.role_local_only &&
        typeof modelsData.role_local_only === "object"
      ) {
        const nextLo: Record<string, boolean> = {};
        for (const [k, v] of Object.entries(
          modelsData.role_local_only as Record<string, unknown>
        )) {
          nextLo[k] = v === true;
        }
        setRoleLocalOnly(nextLo);
      }
      // New shape: { summary, recent }; legacy: { scores }
      setScores(
        Array.isArray(scoresData.recent)
          ? (scoresData.recent as ScoreRow[])
          : Array.isArray(scoresData.scores)
            ? (scoresData.scores as ScoreRow[])
            : []
      );
      setVaultConfigured(vaultData.configured === true);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Failed to load panel data");
    } finally {
      loadInFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Phase F: 8s auto-sync — surfaces skills/bots installed from Chat live
  // (paused while hidden or while any form is open so edits are never clobbered)
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden && !showNewBot && !editingSlug && !showImport) {
        void loadAll();
      }
    }, 8000);
    return () => window.clearInterval(id);
  }, [loadAll, showNewBot, editingSlug, showImport]);

  // Phase F: refresh immediately when another surface updates the roster
  useEffect(() => {
    const onUpdate = () => void loadAll();
    window.addEventListener("agent-hud:bots-updated", onUpdate);
    return () => window.removeEventListener("agent-hud:bots-updated", onUpdate);
  }, [loadAll]);

  async function handleVaultInit() {
    setVaultBusy(true);
    setVaultMsg(null);
    try {
      const res = await fetch("/api/vault/init", { method: "POST" });
      const data = await readJson(res);
      if (res.ok) {
        setVaultMsg("✓ Knowledge Vault initialized.");
        setVaultConfigured(true);
        void loadAll();
      } else {
        setVaultMsg(
          `Init failed (${res.status}): ${typeof data.error === "string" ? data.error : res.statusText}`
        );
      }
    } catch (e) {
      setVaultMsg(e instanceof Error ? e.message : "Network error");
    } finally {
      setVaultBusy(false);
    }
  }

  function applyPreset(slug: string) {
    const p = presets.find((x) => x.slug === slug);
    if (!p) return;
    const { team, color, hat } = resolveRosterTeamMeta({
      slug: p.slug,
      team: p.team,
      color: p.color,
      hat: p.hat,
    });
    // Phase E: confidential presets (blueprint teams with localOnlyDefault,
    // e.g. accounting/hr/legal, plus personal-secretary) default to local-only.
    const bp = DEPARTMENT_BLUEPRINTS.find((b) => b.id === p.team);
    const localOnlyDefault =
      bp?.localOnlyDefault === true || p.slug === "personal-secretary";
    setForm((f) => ({
      ...f,
      slug: p.slug,
      name: p.name,
      team,
      hat,
      color,
      persona: [p.role, p.scope, p.style].filter(Boolean).join("\n\n"),
      ...(localOnlyDefault ? { local_only: true } : {}),
    }));
  }

  // Phase F: ✏️ Edit Bot — load every field from the roster row (slug locked)
  function startEditBot(bot: BotRow) {
    const assignedSkills = Array.isArray(bot.skills)
      ? (bot.skills as unknown[]).map(skillLabel).filter((s) => s.length > 0)
      : [];
    const botTeam = typeof bot.team === "string" ? bot.team : "";
    const teamKnown = KNOWN_TEAM_IDS.has(botTeam);
    setForm((f) => ({
      ...f,
      slug: bot.slug,
      name: typeof bot.name === "string" && bot.name ? bot.name : bot.slug,
      description: typeof bot.description === "string" ? bot.description : "",
      working_dir: typeof bot.working_dir === "string" ? bot.working_dir : "",
      model: typeof bot.model === "string" && bot.model ? bot.model : "",
      customModel: "",
      local_only: bot.local_only === true || bot.localOnly === true,
      memory_policy:
        typeof bot.memory_policy === "string" && bot.memory_policy
          ? bot.memory_policy
          : "persistent",
      skills: assignedSkills,
      persona: typeof bot.persona === "string" ? bot.persona : "",
      team: teamKnown ? botTeam : "__custom__",
      teamLabel:
        typeof bot.team_label === "string" ? bot.team_label : "",
      customTeam: teamKnown ? "" : botTeam,
      hat:
        typeof bot.hat === "string" && bot.hat
          ? (bot.hat as RosterHatStyle)
          : "headset",
      color:
        typeof bot.color === "string" && bot.color ? bot.color : "#34d399",
    }));
    setEditingSlug(bot.slug);
    setShowNewBot(true);
    setFormMsg(null);
  }

  function stopEditBot() {
    setEditingSlug(null);
    setShowNewBot(false);
    setFormMsg(null);
  }

  // Phase F: quick-assign a newly installed skill slug to this bot
  function addSkillSlug() {
    const slug = skillInput.trim().toLowerCase();
    if (!slug) return;
    setForm((f) =>
      f.skills.includes(slug) ? f : { ...f, skills: [...f.skills, slug] }
    );
    setSkillInput("");
  }

  async function handleDeleteBot(slug: string) {
    if (!window.confirm(`Delete bot "${slug}"?`)) return;
    try {
      const res = await fetch(`/api/bots?slug=${encodeURIComponent(slug)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        invalidateBotsCache();
        window.dispatchEvent(new Event("agent-hud:bots-updated"));
        void loadAll();
      } else {
        setFormMsg({ ok: false, msg: `Delete failed (${res.status}).` });
      }
    } catch (e) {
      setFormMsg({
        ok: false,
        msg: e instanceof Error ? e.message : "Network error",
      });
    }
  }

  async function handleSaveBot() {
    setFormBusy(true);
    setFormMsg(null);
    try {
      const model =
        form.model === "__custom__" ? form.customModel.trim() : form.model;
      // Phase E: custom department slug is normalized client-side; empty = invalid
      const team =
        form.team === "__custom__"
          ? normalizeTeamId(form.customTeam)
          : form.team;
      if (!team) {
        setFormMsg({
          ok: false,
          msg: "Custom department slug is required (a-z0-9_-, max 32 chars).",
        });
        setFormBusy(false);
        return;
      }
      const res = await fetch("/api/bots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: form.slug.trim(),
          name: form.name.trim(),
          description: form.description.trim(),
          working_dir: form.working_dir.trim(),
          model,
          local_only: form.local_only,
          memory_policy: form.memory_policy,
          skills: form.skills,
          persona: form.persona,
          team,
          team_label: form.teamLabel.trim() || undefined,
          hat: form.hat,
          color: form.color,
          create_only: editingSlug === null,
        }),
      });
      const data = await readJson(res);
      if (res.ok) {
        invalidateBotsCache();
        setFormMsg({
          ok: true,
          msg: editingSlug
            ? `✓ Bot "${form.slug}" updated.`
            : `✓ Bot "${form.slug}" saved.`,
        });
        setEditingSlug(null);
        setShowNewBot(false);
        window.dispatchEvent(new Event("agent-hud:bots-updated"));
        void loadAll();
      } else {
        setFormMsg({
          ok: false,
          msg: `Save failed (${res.status}): ${typeof data.error === "string" ? data.error : res.statusText}`,
        });
      }
    } catch (e) {
      setFormMsg({
        ok: false,
        msg: e instanceof Error ? e.message : "Network error",
      });
    } finally {
      setFormBusy(false);
    }
  }

  async function handleImportMarkdown() {
    setImportBusy(true);
    setImportMsg(null);
    try {
      const res = await fetch("/api/bots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "import_markdown",
          markdown: importMd,
        }),
      });
      const data = await readJson(res);
      if (res.ok) {
        setImportMsg({ ok: true, msg: "✓ bot.md imported." });
        setImportMd("");
        window.dispatchEvent(new Event("agent-hud:bots-updated"));
        void loadAll();
      } else {
        setImportMsg({
          ok: false,
          msg: `Import failed (${res.status}): ${typeof data.error === "string" ? data.error : res.statusText}`,
        });
      }
    } catch (e) {
      setImportMsg({
        ok: false,
        msg: e instanceof Error ? e.message : "Network error",
      });
    } finally {
      setImportBusy(false);
    }
  }

  // Phase E: Department Architect — builds the 5-point consult brief and
  // prefills the @bot Quick Dispatch bar (human still confirms before Send).
  function buildDeptConsultPromptText(
    targetAdvisor: "chief" | "critic"
  ): string | null {
    const dept =
      deptArchitect.dept === "__custom__"
        ? normalizeTeamId(deptArchitect.customDept)
        : deptArchitect.dept;
    if (!dept) return null;
    const blueprint = DEPARTMENT_BLUEPRINTS.find((b) => b.id === dept);
    const existingTeams = [
      ...new Set(bots.map((b) => b.team).filter((t): t is string => Boolean(t))),
    ];
    const existingBots = bots.map((b) => b.slug).filter(Boolean);
    return buildDepartmentConsultPrompt({
      departmentId: dept,
      departmentLabel:
        deptArchitect.dept === "__custom__" ? undefined : blueprint?.label,
      businessGoal: deptArchitect.goal,
      existingTeams,
      existingBots,
      targetAdvisor,
    });
  }

  function handleDeptConsult(targetAdvisor: "chief" | "critic") {
    const prompt = buildDeptConsultPromptText(targetAdvisor);
    if (!prompt) {
      setDeptArchitectMsg(
        "เลือกแผนกหรือพิมพ์ชื่อแผนก (a-z0-9_-) ก่อนครับ/ค่ะ"
      );
      return;
    }
    window.dispatchEvent(
      new CustomEvent("agent-hud:prefill-dispatch", {
        detail:
          targetAdvisor === "critic"
            ? // Critic is a valid dispatch target — prefill with @critic
              { target: "critic", prompt }
            : // Chief is Monitor-Only (never a dispatch target) — no target,
              // split-terminal falls back to the preferred bot chip; human confirms.
              { prompt },
      })
    );
    const dept = normalizeTeamId(
      deptArchitect.dept === "__custom__"
        ? deptArchitect.customDept
        : deptArchitect.dept
    );
    const blueprint = DEPARTMENT_BLUEPRINTS.find((b) => b.id === dept);
    setDeptArchitectMsg(
      `✓ ส่งบรีฟ 5 ข้อของแผนก "${blueprint?.label ?? dept}" ไปยังช่อง Quick Dispatch แล้ว — ตรวจสอบก่อนกด Send`
    );
  }

  // Phase E: copy the Chief consult brief to the clipboard (anti-Chief 2nd opinion)
  async function handleCopyDeptConsult() {
    const prompt = buildDeptConsultPromptText("chief");
    if (!prompt) {
      setDeptArchitectMsg(
        "เลือกแผนกหรือพิมพ์ชื่อแผนก (a-z0-9_-) ก่อนครับ/ค่ะ"
      );
      return;
    }
    if (!navigator.clipboard) {
      setDeptArchitectMsg(
        "เบราว์เซอร์ไม่อนุญาตให้เข้าถึงคลิปบอร์ด — ใช้วิธีคัดลอกด้วยมือแทน"
      );
      return;
    }
    try {
      await navigator.clipboard.writeText(prompt);
      setCopyMsg(true);
      window.setTimeout(() => setCopyMsg(false), 2000);
    } catch {
      setDeptArchitectMsg("คัดลอกไม่สำเร็จ — Browser denied clipboard access");
    }
  }

  // Phase E: click a recommended bot.md chip → open + prefill the New Bot form
  function handleBotChipPrefill(bot: RecommendedBotSpec) {
    const bp = selectedBlueprint;
    if (!bp) return;
    setForm((f) => ({
      ...f,
      slug: bot.slug,
      name: bot.name,
      team: bp.id,
      teamLabel: bp.label,
      hat: bot.hat,
      color: bot.color,
      local_only: bot.localOnly,
      memory_policy: bot.memoryPolicy,
      model: DEFAULT_LOCAL_MODEL,
      customModel: "",
      persona: [bot.role, bot.scope, bot.style].filter(Boolean).join("\n\n"),
    }));
    setEditingSlug(null);
    setShowNewBot(true);
    // Phase F: jump straight to the Bot Roster tab with the form prefilled
    onStudioTabChange?.("bots");
  }

  async function handleRoleSwitch(
    roleKey: string,
    model: string,
    localOnlyOverride?: boolean
  ) {
    setRoleMsg((prev) => ({ ...prev, [roleKey]: "Saving..." }));
    try {
      const res = await fetch("/api/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role_key: roleKey,
          model,
          ...(typeof localOnlyOverride === "boolean"
            ? { local_only: localOnlyOverride }
            : {}),
        }),
      });
      const data = await readJson(res);
      if (res.ok) {
        invalidateBotsCache();
        setRoleModels((prev) => ({ ...prev, [roleKey]: model }));
        if (typeof localOnlyOverride === "boolean") {
          setRoleLocalOnly((prev) => ({ ...prev, [roleKey]: localOnlyOverride }));
        }
        const nonLocalTag = !isTrustedLocalModel(model) ? " (☁️ Non-Local)" : " (🔒 Local)";
        setRoleMsg((prev) => ({
          ...prev,
          [roleKey]: `✓ ${model}${nonLocalTag}`,
        }));
        window.dispatchEvent(new Event("agent-hud:bots-updated"));
      } else {
        setRoleMsg((prev) => ({
          ...prev,
          [roleKey]: `Failed (${res.status}): ${typeof data.error === "string" ? data.error : res.statusText}`,
        }));
      }
    } catch (e) {
      setRoleMsg((prev) => ({
        ...prev,
        [roleKey]: e instanceof Error ? e.message : "Network error",
      }));
    }
  }

  async function handleCoreRoleLocalOnlyToggle(roleKey: string, checked: boolean) {
    const curModel = roleModels[roleKey] ?? DEFAULT_LOCAL_MODEL;
    const nextModel =
      checked && !isTrustedLocalModel(curModel) ? DEFAULT_LOCAL_MODEL : curModel;
    await handleRoleSwitch(roleKey, nextModel, checked);
  }

  const effectiveModel =
    form.model === "__custom__" ? form.customModel.trim() : form.model;

  const isTrustedLocalModel = useCallback(
    (modelId: string): boolean =>
      isLocalModelId(modelId, trustedLocalProviders, untrustedLocalOverrides),
    [trustedLocalProviders, untrustedLocalOverrides]
  );
  const directApiSet = useMemo(
    () => new Set(directApiProviders.map((p) => p.toLowerCase())),
    [directApiProviders]
  );
  const isDirectApiModel = useCallback(
    (modelId: string): boolean => {
      if (!modelId) return false;
      const { provider } = extractProviderFromModel(modelId);
      if (directApiSet.has(provider)) return true;
      if (!opencodeInstalled) return true;
      return false;
    },
    [directApiSet, opencodeInstalled]
  );
  const connectedSet = useMemo(
    () => new Set(connectedProviders.map((p) => p.toLowerCase())),
    [connectedProviders]
  );
  const isModelProviderConnected = useCallback(
    (modelId: string): boolean => {
      if (!modelId) return true;
      if (connectedSet.size === 0) return isTrustedLocalModel(modelId);
      const { provider } = extractProviderFromModel(modelId);
      return connectedSet.has(provider) || provider === "local";
    },
    [connectedSet, isTrustedLocalModel]
  );
  const formatModelOptionLabel = useCallback(
    (modelId: string): string => {
      const ok = isModelProviderConnected(modelId);
      const localAllowed = isTrustedLocalModel(modelId);
      const localityTag = localAllowed
        ? isBuiltinLocalModel(modelId)
          ? "[🔒 LOCAL]"
          : "[🔒 อนุญาต Local]"
        : "[☁️ CLOUD]";
      const modeSuffix = isDirectApiModel(modelId)
        ? " • 💬 Direct API (ตอบข้อความ/สรุปงาน)"
        : "";
      return ok
        ? `🟢 ${localityTag} ${modelId}${modeSuffix}`
        : `⚠️ ${localityTag} ${modelId}${modeSuffix} (ยังไม่เชื่อม API Key)`;
    },
    [isModelProviderConnected, isDirectApiModel, isTrustedLocalModel]
  );
  const duplicateNewSlug =
    editingSlug === null &&
    form.slug.trim().length > 0 &&
    bots.some((b) => b.slug === form.slug.trim());

  // Phase E + H + I: 3-tier ordering (Native Local -> Approved Local -> Cloud)
  const sortedModels = useMemo(() => {
    const nativeLocal: string[] = [];
    const approvedLocal: string[] = [];
    const cloud: string[] = [];
    for (const m of models) {
      if (isTrustedLocalModel(m)) {
        if (isBuiltinLocalModel(m)) nativeLocal.push(m);
        else approvedLocal.push(m);
      } else {
        cloud.push(m);
      }
    }
    return [...nativeLocal, ...approvedLocal, ...cloud];
  }, [models, isTrustedLocalModel]);

  // Phase E + H: New Bot model options — local-only bots only offer trusted local models
  const modelOptions = useMemo(
    () =>
      form.local_only
        ? sortedModels.filter((m) => isTrustedLocalModel(m))
        : sortedModels,
    [form.local_only, sortedModels, isTrustedLocalModel]
  );

  // Phase E: selected Department Architect blueprint (undefined for custom/"")
  const selectedBlueprint = useMemo(
    () => DEPARTMENT_BLUEPRINTS.find((b) => b.id === deptArchitect.dept),
    [deptArchitect.dept]
  );

  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
      {loadError && (
        <div className="flex items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-950/40 px-2 py-1.5 text-[11px] text-rose-300">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {loadError}
        </div>
      )}

      {/* Vault init banner */}
      {showSection("bots") && vaultConfigured === false && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/50 bg-amber-950/40 p-2.5">
          <div className="flex items-center gap-2 text-[11px] text-amber-200">
            <Database className="h-4 w-4 shrink-0" />
            <span>
              Knowledge Vault not configured — bots &amp; skills cannot be
              persisted to the vault.
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleVaultInit()}
            disabled={vaultBusy}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-500/60 bg-amber-900/50 px-2.5 py-1.5 text-[10px] font-bold text-amber-200 hover:bg-amber-900/80 disabled:opacity-40"
          >
            {vaultBusy ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Database className="h-3 w-3" />
            )}
            1-Click Initialize Knowledge Vault
          </button>
        </div>
      )}
      {showSection("bots") && vaultMsg && (
        <div className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-300">
          {vaultMsg}
        </div>
      )}

      {/* Phase I / Redesigned Bots Management Studio (UI-only — zero data changes) */}
      {showSection("bots") && (() => {
        const teamTabsMap = new Map<string, string>();
        for (const b of bots) {
          const m = resolveRosterTeamMeta({
            slug: b.slug,
            team: b.team,
            color: b.color,
            hat: b.hat,
            skills: Array.isArray(b.skills) ? (b.skills as string[]) : undefined,
          });
          const td = getDepartmentTheme(m.team);
          const lbl =
            typeof b.team_label === "string" && b.team_label.trim()
              ? b.team_label.trim()
              : td.label;
          if (!teamTabsMap.has(m.team)) teamTabsMap.set(m.team, lbl);
        }
        const teamFilterOptions = [...teamTabsMap.entries()];
        const visibleBots =
          botTeamFilter === "all"
            ? bots
            : bots.filter((b) => {
                const m = resolveRosterTeamMeta({
                  slug: b.slug,
                  team: b.team,
                  color: b.color,
                  hat: b.hat,
                  skills: Array.isArray(b.skills) ? (b.skills as string[]) : undefined,
                });
                return m.team === botTeamFilter;
              });

        return (
          <div className="space-y-4">
            {/* 1) Core System Roles — compact 3-column horizontal strip */}
            <section
              aria-label="หุ่นหลักประจำระบบ"
              className="overflow-hidden rounded-xl border border-slate-800 bg-[#0F1624]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/60 px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-bold text-slate-100">
                    หุ่นหลักประจำระบบ
                  </h3>
                  <span className="rounded-full bg-slate-800/90 px-2 py-0.5 text-xs font-medium text-slate-300">
                    3 ตัวถาวร
                  </span>
                  <span className="hidden text-xs text-slate-400 md:inline">
                    เลือกโมเดลและล็อก Local-Only ได้อิสระ (ส่วน PM หลักควบคุมจากแอปต้นทาง)
                  </span>
                </div>
                <button
                  type="button"
                  title="ดึงรายชื่อโมเดลที่เพิ่งเพิ่มใน OpenCode Desktop ล่าสุด"
                  onClick={() => void loadAll(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-600 hover:text-slate-100"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  ซิงก์โมเดล
                </button>
              </div>

              <div className="grid grid-cols-1 divide-y divide-slate-800/80 lg:grid-cols-3 lg:divide-x lg:divide-y-0">
                {CORE_ROLE_CARDS.map((role) => {
                  const lockedLocal = roleLocalOnly[role.key] === true;
                  const currentModel = roleModels[role.key] ?? DEFAULT_LOCAL_MODEL;
                  const isLocal = isTrustedLocalModel(currentModel);
                  const usesDirect = isDirectApiModel(currentModel);
                  const baseRoleOpts = lockedLocal
                    ? sortedModels.filter((m) => isTrustedLocalModel(m))
                    : sortedModels;
                  const roleOpts =
                    currentModel && !baseRoleOpts.includes(currentModel)
                      ? [currentModel, ...baseRoleOpts]
                      : baseRoleOpts;
                  const latestScore = scores.find(
                    (s) => (s.role_key ?? s.role) === role.key
                  );

                  return (
                    <div
                      key={role.key}
                      className="flex flex-col justify-between gap-3 p-4 transition-colors hover:bg-slate-900/35"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate text-sm font-bold text-slate-100">
                              {role.label}
                            </span>
                            <span className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[11px] text-slate-400">
                              @{role.slug}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5">
                            {latestScore && typeof latestScore.score === "number" && (
                              <span
                                className="rounded-full bg-slate-800/90 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-300"
                                title="คะแนนประเมินล่าสุด"
                              >
                                ★ {latestScore.score}
                              </span>
                            )}
                            <span
                              title={
                                lockedLocal
                                  ? "ล็อก Local-Only: อนุญาตเฉพาะโมเดล Local"
                                  : isLocal
                                    ? "กำลังใช้โมเดล Local ในเครื่อง"
                                    : "โมเดล Cloud: ระบบจะบล็อกอัตโนมัติในโปรเจกต์ Local-Only"
                              }
                              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                lockedLocal
                                  ? "border border-violet-500/40 bg-violet-950/60 text-violet-300"
                                  : isLocal
                                    ? "border border-emerald-500/40 bg-emerald-950/50 text-emerald-300"
                                    : "border border-amber-500/50 bg-amber-950/60 text-amber-300"
                              }`}
                            >
                              {lockedLocal && <Lock className="h-2.5 w-2.5" />}
                              {lockedLocal
                                ? "Local-Only"
                                : isLocal
                                  ? "Local"
                                  : "Cloud"}
                            </span>
                          </div>
                        </div>
                        <p className="mt-1 text-xs leading-5 text-slate-400">
                          {role.description}
                        </p>
                      </div>

                      <div className="space-y-2">
                        <select
                          aria-label={`Model ของ ${role.label}`}
                          className="w-full rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                          value={currentModel}
                          onChange={(e) =>
                            void handleRoleSwitch(role.key, e.target.value)
                          }
                        >
                          {roleOpts.map((m) => (
                            <option key={m} value={m}>
                              {formatModelOptionLabel(m)}
                            </option>
                          ))}
                        </select>

                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <label
                            className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-300"
                            title="เมื่อติ๊ก หุ่นหลักตัวนี้จะอนุญาตเฉพาะโมเดล Local เท่านั้น"
                          >
                            <input
                              type="checkbox"
                              checked={lockedLocal}
                              onChange={(e) =>
                                void handleCoreRoleLocalOnlyToggle(
                                  role.key,
                                  e.target.checked
                                )
                              }
                              className="h-3.5 w-3.5 accent-cyan-600"
                            />
                            <span>ล็อก Local-Only</span>
                          </label>
                          <div className="flex items-center gap-2 text-slate-400">
                            {usesDirect && (
                              <span
                                className="rounded bg-amber-950/50 px-1.5 py-0.5 text-[10px] font-medium text-amber-300"
                                title={DIRECT_API_CAPABILITY_BADGE}
                              >
                                Direct API
                              </span>
                            )}
                            <span>
                              {role.zeroMemory ? "ไม่เก็บความจำ" : "ความจำ ≤2KB"}
                            </span>
                          </div>
                        </div>
                        {roleMsg[role.key] && (
                          <div
                            className={`truncate text-[11px] font-medium ${
                              roleMsg[role.key].startsWith("✓")
                                ? "text-emerald-400"
                                : "text-rose-400"
                            }`}
                          >
                            {roleMsg[role.key]}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* 2) Custom Department Bot Roster — clean unified table-list */}
            <section
              aria-label="รายชื่อบอทประจำแผนก"
              className="overflow-hidden rounded-xl border border-slate-800 bg-[#0F1624]"
            >
              {/* Header + Department filter pills + Primary actions */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/60 px-4 py-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h3 className="text-sm font-bold text-slate-100">
                    บอทประจำแผนก
                  </h3>
                  <span className="rounded-full bg-slate-800/90 px-2 py-0.5 text-xs font-medium text-slate-300">
                    {bots.length} ตัว
                  </span>
                  {teamFilterOptions.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1 pl-1">
                      <button
                        type="button"
                        onClick={() => setBotTeamFilter("all")}
                        className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                          botTeamFilter === "all"
                            ? "bg-cyan-600 text-white"
                            : "bg-slate-900 text-slate-400 hover:text-slate-100"
                        }`}
                      >
                        ทั้งหมด
                      </button>
                      {teamFilterOptions.map(([teamKey, label]) => (
                        <button
                          key={teamKey}
                          type="button"
                          onClick={() => setBotTeamFilter(teamKey)}
                          className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                            botTeamFilter === teamKey
                              ? "bg-cyan-600 text-white"
                              : "bg-slate-900 text-slate-400 hover:text-slate-100"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowImport((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      showImport
                        ? "border-cyan-500/60 bg-cyan-950/70 text-cyan-200"
                        : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600 hover:text-slate-100"
                    }`}
                  >
                    <Upload className="h-3.5 w-3.5" />
                    นำเข้า bot.md
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (showNewBot && editingSlug) {
                        stopEditBot();
                      } else {
                        setEditingSlug(null);
                        setShowNewBot((v) => !v);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-cyan-700"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    สร้างบอทใหม่
                  </button>
                </div>
              </div>

              {/* Collapsible Import bot.md drawer */}
              {showImport && (
                <div className="space-y-2.5 border-b border-slate-800 bg-slate-900/70 px-4 py-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-100">
                      นำเข้าบอทจากไฟล์ Markdown (bot.md)
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowImport(false)}
                      className="text-xs text-slate-400 hover:text-slate-100"
                    >
                      ปิด
                    </button>
                  </div>
                  <textarea
                    className="min-h-24 w-full resize-y rounded-lg border border-slate-700/80 bg-slate-950/80 p-3 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                    placeholder="วางเนื้อหา bot.md ที่นี่..."
                    value={importMd}
                    onChange={(e) => setImportMd(e.target.value)}
                  />
                  {importMsg && (
                    <div
                      className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                        importMsg.ok
                          ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-300"
                          : "border-rose-500/40 bg-rose-950/40 text-rose-300"
                      }`}
                    >
                      {importMsg.msg}
                    </div>
                  )}
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={importBusy || !importMd.trim()}
                      onClick={() => void handleImportMarkdown()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-cyan-700 disabled:opacity-40"
                    >
                      {importBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Upload className="h-3.5 w-3.5" />
                      )}
                      นำเข้าบอท
                    </button>
                  </div>
                </div>
              )}

              {/* Collapsible Create / Edit Bot form */}
              {showNewBot && (
                <div className="space-y-3 border-b border-slate-800 bg-slate-900/70 px-4 py-4">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <h4 className="text-sm font-bold text-slate-100">
                        {editingSlug
                          ? `แก้ไขบอท — @${editingSlug}`
                          : "สร้างบอทใหม่"}
                      </h4>
                      {editingSlug && (
                        <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-400">
                          ล็อก slug
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={stopEditBot}
                      className="text-xs text-slate-400 hover:text-slate-100"
                    >
                      ปิดฟอร์ม
                    </button>
                  </div>

                  {!editingSlug && (
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="text-xs font-medium text-slate-300">
                        เริ่มจากแม่แบบ (Preset):
                      </label>
                      <select
                        className="rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                        value=""
                        onChange={(e) =>
                          e.target.value && applyPreset(e.target.value)
                        }
                      >
                        <option value="">— เลือกแม่แบบบอท —</option>
                        {presets.map((p) => (
                          <option key={p.slug} value={p.slug}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-300">
                        ชื่อบอท
                      </label>
                      <input
                        className="w-full rounded-lg border border-slate-700/80 bg-slate-950/80 px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                        placeholder="เช่น นักกลยุทธ์การตลาด"
                        value={form.name}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, name: e.target.value }))
                        }
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-300">
                        รหัสบอท (slug)
                      </label>
                      <input
                        className={`w-full rounded-lg border border-slate-700/80 bg-slate-950/80 px-3 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none ${
                          editingSlug ? "opacity-60" : ""
                        }`}
                        placeholder="a-z0-9_-"
                        value={form.slug}
                        readOnly={editingSlug !== null}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, slug: e.target.value }))
                        }
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-300">
                        โฟลเดอร์งานประจำตัว (ไม่บังคับ)
                      </label>
                      <input
                        className="w-full rounded-lg border border-slate-700/80 bg-slate-950/80 px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                        placeholder="เช่น D:\Pro-manage\office-ops"
                        value={form.working_dir}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, working_dir: e.target.value }))
                        }
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-300">
                        โมเดล AI
                      </label>
                      <div className="flex gap-1.5">
                        <select
                          className="w-full rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                          value={form.model}
                          onChange={(e) =>
                            setForm((f) => ({ ...f, model: e.target.value }))
                          }
                        >
                          <option value="">— เลือกโมเดล —</option>
                          {modelOptions.map((m) => (
                            <option key={m} value={m}>
                              {formatModelOptionLabel(m)}
                            </option>
                          ))}
                          <option value="__custom__">กำหนดเอง…</option>
                        </select>
                        {form.model === "__custom__" && (
                          <input
                            className="w-44 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                            placeholder="model id"
                            value={form.customModel}
                            onChange={(e) =>
                              setForm((f) => ({
                                ...f,
                                customModel: e.target.value,
                              }))
                            }
                          />
                        )}
                      </div>
                    </div>
                  </div>

                  {effectiveModel && (
                    <div
                      className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                        isTrustedLocalModel(effectiveModel)
                          ? "border-violet-500/40 bg-violet-950/35 text-violet-200"
                          : "border-amber-500/40 bg-amber-950/35 text-amber-200"
                      }`}
                    >
                      {isTrustedLocalModel(effectiveModel)
                        ? isBuiltinLocalModel(effectiveModel)
                          ? `🔒 โมเดล Local ภายในเครื่อง (${effectiveModel}) — ทำงานในบอทและโปรเจกต์ที่ล็อก Local-Only ได้`
                          : `🔒 โมเดลนี้อนุญาตทำงาน Local ได้ (${effectiveModel}) — ใช้กับบอทและโปรเจกต์ที่ล็อก Local-Only ได้`
                        : `☁️ โมเดล Cloud (${effectiveModel}) — ใช้ในบอท/โปรเจกต์ที่ล็อก Local-Only ไม่ได้`}
                    </div>
                  )}
                  {effectiveModel && !isModelProviderConnected(effectiveModel) && (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-xs text-amber-200">
                      ⚠️ Provider ของโมเดล <code>{effectiveModel}</code> ยังไม่ได้ผูก API Key — ตั้งค่าได้ที่แท็บ <strong>🔌 AI Models &amp; API</strong>
                    </div>
                  )}
                  {effectiveModel && isDirectApiModel(effectiveModel) && (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-xs font-medium text-amber-200">
                      {DIRECT_API_CAPABILITY_BADGE}
                    </div>
                  )}
                  {duplicateNewSlug && (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-xs text-amber-200">
                      ⚠️ มีบอท <code>@{form.slug.trim()}</code> อยู่ในระบบแล้ว — กดปุ่มแก้ไขบนแถวบอทเดิม หรือตั้ง slug ใหม่
                    </div>
                  )}

                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">
                      คำอธิบายหน้าที่สั้นๆ
                    </label>
                    <input
                      className="w-full rounded-lg border border-slate-700/80 bg-slate-950/80 px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                      placeholder="สรุปหน้าที่สั้นๆ ที่แสดงบนรายชื่อบอท"
                      value={form.description}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, description: e.target.value }))
                      }
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <select
                      aria-label="เลือกทีม/แผนกของบอท"
                      className="rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                      value={form.team}
                      onChange={(e) => {
                        const t = e.target.value;
                        if (t === "__custom__") {
                          setForm((f) => ({ ...f, team: "__custom__" }));
                          return;
                        }
                        const d = getDepartmentTheme(t);
                        const bp = DEPARTMENT_BLUEPRINTS.find((b) => b.id === t);
                        setForm((f) => ({
                          ...f,
                          team: t,
                          hat: d.hat,
                          color: d.color,
                          ...(bp ? { local_only: bp.localOnlyDefault } : {}),
                        }));
                      }}
                    >
                      <option value="office">💚 Executive &amp; Office</option>
                      <option value="marketing">🩷 Marketing &amp; Creative</option>
                      <option value="engineering">🧡 Engineering &amp; QA</option>
                      <option value="command">🩵 Command &amp; Strategy</option>
                      {DEPARTMENT_BLUEPRINTS.map((bp) => (
                        <option key={bp.id} value={bp.id}>
                          {bp.badge}
                        </option>
                      ))}
                      <option value="__custom__">🏢 แผนกใหม่…</option>
                    </select>
                    {form.team === "__custom__" && (
                      <input
                        className="w-40 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                        placeholder="custom-dept"
                        value={form.customTeam}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, customTeam: e.target.value }))
                        }
                      />
                    )}
                    <input
                      className="w-44 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                      placeholder="ชื่อแผนก (ไม่บังคับ)"
                      value={form.teamLabel}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, teamLabel: e.target.value }))
                      }
                    />
                    <select
                      aria-label="เลือกหมวกตัวละคร 3D"
                      className="rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                      value={form.hat}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          hat: e.target.value as RosterHatStyle,
                        }))
                      }
                    >
                      <option value="headset">headset</option>
                      <option value="beret">beret</option>
                      <option value="hardhat">hardhat</option>
                      <option value="glasses">glasses</option>
                      <option value="crown">crown</option>
                      <option value="antenna">antenna</option>
                    </select>
                    <span className="inline-flex items-center gap-1.5">
                      <input
                        type="color"
                        aria-label="สีตัวละคร 3D ของบอท"
                        value={
                          /^#[0-9a-fA-F]{6}$/.test(form.color)
                            ? form.color
                            : "#34d399"
                        }
                        onChange={(e) =>
                          setForm((f) => ({ ...f, color: e.target.value }))
                        }
                        className="h-7 w-7 cursor-pointer rounded border border-slate-700 bg-slate-950 p-0"
                      />
                      <input
                        className="w-24 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2 py-1.5 font-mono text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                        placeholder="#34d399"
                        value={form.color}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, color: e.target.value }))
                        }
                      />
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-4">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-200">
                      <input
                        type="checkbox"
                        checked={form.local_only}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setForm((f) => {
                            if (!checked) return { ...f, local_only: false };
                            const current =
                              f.model === "__custom__"
                                ? f.customModel.trim()
                                : f.model;
                            return {
                              ...f,
                              local_only: true,
                              ...(current && !isTrustedLocalModel(current)
                                ? { model: DEFAULT_LOCAL_MODEL, customModel: "" }
                                : {}),
                            };
                          });
                        }}
                        className="h-3.5 w-3.5 accent-cyan-600"
                      />
                      ล็อก Local-Only (ห้ามใช้ Cloud)
                    </label>
                    <select
                      className="rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                      value={form.memory_policy}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, memory_policy: e.target.value }))
                      }
                      title="นโยบายความจำของบอท"
                    >
                      <option value="persistent">
                        🧠 มีความจำบทเรียน ≤ 2 KB (สายลงมือทำ)
                      </option>
                      <option value="capped">
                        🧠 มีความจำบทเรียน ≤ 2 KB (จำกัดขนาด)
                      </option>
                      <option value="zero_memory">
                        🧼 ไม่เก็บความจำสะสม (สายตรวจสอบ/กันอคติ)
                      </option>
                    </select>
                  </div>

                  <div>
                    <span className="text-xs font-medium text-slate-300">
                      ทักษะ (Skills)
                    </span>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {availableSkills.map((s) => {
                        const label = skillLabel(s);
                        return (
                          <label
                            key={label}
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-300"
                          >
                            <input
                              type="checkbox"
                              checked={form.skills.includes(label)}
                              onChange={(e) =>
                                setForm((f) => ({
                                  ...f,
                                  skills: e.target.checked
                                    ? [...f.skills, label]
                                    : f.skills.filter((x) => x !== label),
                                }))
                              }
                              className="h-3.5 w-3.5 accent-cyan-600"
                            />
                            {label}
                          </label>
                        );
                      })}
                      {form.skills
                        .filter(
                          (sk) =>
                            !availableSkills.some((s) => skillLabel(s) === sk)
                        )
                        .map((sk) => (
                          <span
                            key={sk}
                            className="inline-flex items-center gap-1 rounded-md border border-violet-500/40 bg-violet-950/40 px-2 py-1 text-xs text-violet-300"
                          >
                            ★ {sk}
                            <button
                              type="button"
                              onClick={() =>
                                setForm((f) => ({
                                  ...f,
                                  skills: f.skills.filter((x) => x !== sk),
                                }))
                              }
                              className="font-bold text-violet-400 hover:text-rose-300"
                            >
                              ×
                            </button>
                          </span>
                        ))}
                    </div>
                    <div className="mt-2 flex items-center gap-2">
                      <input
                        className="w-56 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                        placeholder="+ เพิ่มชื่อ skill slug"
                        value={skillInput}
                        onChange={(e) => setSkillInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            addSkillSlug();
                          }
                        }}
                      />
                      <button
                        type="button"
                        disabled={!skillInput.trim()}
                        onClick={addSkillSlug}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-600 disabled:opacity-40"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        เพิ่ม
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">
                      บทบาทและคำสั่งประจำตัว (Persona)
                    </label>
                    <textarea
                      className="min-h-20 w-full resize-y rounded-lg border border-slate-700/80 bg-slate-950/80 p-3 text-xs leading-5 text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                      placeholder="อธิบายบทบาท หน้าที่ และข้อกำหนดของบอทตัวนี้..."
                      value={form.persona}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, persona: e.target.value }))
                      }
                    />
                  </div>

                  {formMsg && (
                    <div
                      className={`rounded-lg border px-3 py-2 text-xs font-medium ${
                        formMsg.ok
                          ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-300"
                          : "border-rose-500/40 bg-rose-950/40 text-rose-300"
                      }`}
                    >
                      {formMsg.msg}
                    </div>
                  )}

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={stopEditBot}
                      className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-slate-100"
                    >
                      ยกเลิก
                    </button>
                    <button
                      type="button"
                      disabled={formBusy || !form.slug.trim() || !effectiveModel}
                      onClick={() => void handleSaveBot()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
                    >
                      {formBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="h-3.5 w-3.5" />
                      )}
                      {editingSlug ? "บันทึกการแก้ไข" : "สร้างบอท"}
                    </button>
                  </div>
                </div>
              )}

              {/* Column headers (desktop) */}
              {visibleBots.length > 0 && (
                <div className="hidden grid-cols-12 items-center gap-4 border-b border-slate-800/80 bg-slate-950/30 px-4 py-2 text-[11px] font-semibold text-slate-400 md:grid">
                  <div className="col-span-5">บอท &amp; หน้าที่</div>
                  <div className="col-span-3">ทักษะ (Skills)</div>
                  <div className="col-span-4 text-right">โมเดล AI &amp; จัดการ</div>
                </div>
              )}

              {visibleBots.length === 0 && !showNewBot && (
                <div className="px-4 py-8 text-center text-xs text-slate-400">
                  ยังไม่มีบอทในหมวดนี้ — กด “สร้างบอทใหม่” ด้านบนเพื่อเพิ่มบอทได้เลย
                </div>
              )}

              {/* Clean rows with dividers */}
              <div className="divide-y divide-slate-800/80">
                {visibleBots.map((bot) => {
                  const meta = resolveRosterTeamMeta({
                    slug: bot.slug,
                    team: bot.team,
                    color: bot.color,
                    hat: bot.hat,
                    skills: Array.isArray(bot.skills)
                      ? (bot.skills as string[])
                      : undefined,
                  });
                  const teamDisplay = getDepartmentTheme(meta.team);
                  const teamLabelOverride =
                    typeof bot.team_label === "string" && bot.team_label.trim()
                      ? bot.team_label.trim()
                      : "";
                  const teamPillText = teamLabelOverride || teamDisplay.label;
                  const botLocalOnly =
                    bot.local_only === true || bot.localOnly === true;
                  const isZeroMemory = bot.memory_policy === "zero_memory";
                  const exclusiveSet = new Set(
                    Array.isArray(bot.exclusive_skills)
                      ? (bot.exclusive_skills as unknown[]).map(skillLabel)
                      : []
                  );
                  const botSkills = Array.isArray(bot.skills)
                    ? (bot.skills as unknown[])
                        .map(skillLabel)
                        .filter((s) => s.length > 0)
                    : [];
                  const roleKey = `bot:${bot.slug}`;
                  const currentBotModel =
                    roleModels[roleKey] ??
                    (typeof bot.model === "string" && bot.model
                      ? bot.model
                      : DEFAULT_LOCAL_MODEL);
                  const baseInlineOptions = botLocalOnly
                    ? sortedModels.filter((m) => isTrustedLocalModel(m))
                    : sortedModels;
                  const isLocalModel = isTrustedLocalModel(currentBotModel);
                  const misconfiguredLocalOnly = botLocalOnly && !isLocalModel;
                  const inlineOptions =
                    currentBotModel &&
                    !baseInlineOptions.includes(currentBotModel)
                      ? [currentBotModel, ...baseInlineOptions]
                      : baseInlineOptions;
                  const usesDirectApi = isDirectApiModel(currentBotModel);

                  return (
                    <div
                      key={bot.slug}
                      className="grid grid-cols-1 items-center gap-3 px-4 py-3.5 transition-colors hover:bg-slate-900/40 md:grid-cols-12 md:gap-4"
                    >
                      {/* Col 1: Identity, Team, Description, quiet metadata */}
                      <div className="min-w-0 md:col-span-5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: meta.color }}
                          />
                          <span className="truncate text-sm font-bold text-slate-100">
                            {bot.name || bot.slug}
                          </span>
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${teamDisplay.pillCls}`}
                          >
                            {teamPillText}
                          </span>
                        </div>

                        {typeof bot.description === "string" &&
                          bot.description && (
                            <p className="mt-1 line-clamp-1 pl-4.5 text-xs text-slate-400">
                              {bot.description}
                            </p>
                          )}

                        <div className="mt-1 flex flex-wrap items-center gap-2 pl-4.5 text-[11px] text-slate-500">
                          <span className="font-mono">@{bot.slug}</span>
                          <span>·</span>
                          <span>
                            {isZeroMemory ? "ไม่เก็บความจำ" : "ความจำ ≤2KB"}
                          </span>
                          {botLocalOnly && (
                            <>
                              <span>·</span>
                              <span className="inline-flex items-center gap-1 font-medium text-violet-300">
                                <Lock className="h-2.5 w-2.5" />
                                ล็อก Local-Only
                              </span>
                            </>
                          )}
                          {usesDirectApi && (
                            <>
                              <span>·</span>
                              <span
                                className="font-medium text-amber-300"
                                title={DIRECT_API_CAPABILITY_BADGE}
                              >
                                Direct API
                              </span>
                            </>
                          )}
                          {misconfiguredLocalOnly && (
                            <span className="font-semibold text-rose-400">
                              ⚠️ โมเดลไม่อยู่ในกลุ่ม Local
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Col 2: Clean skills tags */}
                      <div className="flex flex-wrap items-center gap-1 md:col-span-3">
                        {botSkills.length === 0 ? (
                          <span className="text-xs text-slate-500">—</span>
                        ) : (
                          botSkills.map((sk) => (
                            <span
                              key={sk}
                              className={`rounded-md px-2 py-0.5 font-mono text-[10px] ${
                                exclusiveSet.has(sk)
                                  ? "border border-violet-500/40 bg-violet-950/40 text-violet-300"
                                  : "bg-slate-800/80 text-slate-300"
                              }`}
                              title={
                                exclusiveSet.has(sk)
                                  ? `ทักษะเฉพาะบอท: ${bot.slug}/skills/${sk}/SKILL.md`
                                  : sk
                              }
                            >
                              {exclusiveSet.has(sk) ? "★ " : ""}
                              {sk}
                            </span>
                          ))
                        )}
                      </div>

                      {/* Col 3: Model selector + clear Local/Cloud pill + Edit/Delete */}
                      <div className="flex flex-wrap items-center justify-start gap-2 md:col-span-4 md:justify-end">
                        <span
                          title={
                            botLocalOnly
                              ? "บอทนี้ล็อก Local-Only — ใช้เฉพาะโมเดล Local"
                              : isLocalModel
                                ? "กำลังใช้โมเดล Local ภายในเครื่อง"
                                : "กำลังใช้โมเดล Cloud (ระบบจะบล็อกอัตโนมัติในโปรเจกต์ Local-Only)"
                          }
                          className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                            botLocalOnly
                              ? "border border-violet-500/40 bg-violet-950/60 text-violet-300"
                              : isLocalModel
                                ? "border border-emerald-500/40 bg-emerald-950/50 text-emerald-300"
                                : "border border-amber-500/50 bg-amber-950/60 text-amber-300"
                          }`}
                        >
                          {botLocalOnly && <Lock className="h-2.5 w-2.5" />}
                          {botLocalOnly
                            ? "Local-Only"
                            : isLocalModel
                              ? "Local"
                              : "Cloud"}
                        </span>

                        <select
                          aria-label={`Model ของ ${bot.slug}`}
                          title={
                            botLocalOnly
                              ? "บอทนี้ล็อก Local-Only จึงแสดงเฉพาะโมเดล Local — หากต้องการใช้ Cloud ให้กดแก้ไขเพื่อปลดล็อกก่อน"
                              : `เลือกโมเดลของ @${bot.slug}`
                          }
                          className="min-w-0 flex-1 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 py-1.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none md:max-w-[230px]"
                          value={
                            roleModels[roleKey] ??
                            (typeof bot.model === "string" && bot.model
                              ? bot.model
                              : inlineOptions[0] ?? "")
                          }
                          onChange={(e) =>
                            void handleRoleSwitch(roleKey, e.target.value)
                          }
                        >
                          {inlineOptions.map((m) => (
                            <option key={m} value={m}>
                              {formatModelOptionLabel(m)}
                            </option>
                          ))}
                        </select>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => startEditBot(bot)}
                            className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:border-cyan-500/60 hover:text-cyan-200"
                            title={`แก้ไข ${bot.name || bot.slug}`}
                            aria-label={`แก้ไข ${bot.slug}`}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteBot(bot.slug)}
                            className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:border-rose-500/60 hover:text-rose-300"
                            title={`ลบ ${bot.name || bot.slug}`}
                            aria-label={`ลบ ${bot.slug}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>

                        {roleMsg[roleKey] && (
                          <div
                            className={`w-full text-right text-[11px] font-medium ${
                              roleMsg[roleKey].startsWith("✓")
                                ? "text-emerald-400"
                                : "text-rose-400"
                            }`}
                          >
                            {roleMsg[roleKey]}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        );
      })()}

      {/* Phase I: 3-Tier Project Policy & Local-Only Studio */}
      {showSection("projects") && <ProjectsStudioPanel />}

      {/* Department Architect — Redesigned 2-column blueprint studio */}
      {showSection("architect") && (
        <section
          aria-label="ออกแบบแผนกใหม่"
          className="overflow-hidden rounded-xl border border-slate-800 bg-[#0F1624]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/60 px-4 py-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <h3 className="text-sm font-bold text-slate-100">
                ออกแบบแผนกใหม่
              </h3>
              <span className="rounded-full bg-slate-800/90 px-2 py-0.5 text-xs font-medium text-slate-300">
                {DEPARTMENT_BLUEPRINTS.length} แผนกแม่แบบ
              </span>
              <span className="hidden text-xs text-slate-400 md:inline">
                เลือกแผนกเพื่อดูโครงสร้างบอท ทักษะที่แนะนำ และส่งโจทย์ปรึกษาทีมกลยุทธ์ก่อนสร้างจริง
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12">
            {/* Left rail: clickable department blueprints */}
            <aside className="flex flex-col border-b border-slate-800 bg-slate-950/40 p-3 md:col-span-4 md:border-r md:border-b-0">
              <div className="mb-2 text-xs font-semibold text-slate-400">
                เลือกแผนกแม่แบบ
              </div>
              <div className="space-y-1">
                {DEPARTMENT_BLUEPRINTS.map((bp) => {
                  const active = deptArchitect.dept === bp.id;
                  return (
                    <button
                      key={bp.id}
                      type="button"
                      onClick={() =>
                        setDeptArchitect((d) => ({ ...d, dept: bp.id }))
                      }
                      className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                        active
                          ? "border-cyan-500/60 bg-cyan-950/60 text-cyan-100"
                          : "border-transparent bg-transparent text-slate-200 hover:border-slate-700/70 hover:bg-slate-900/60"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-semibold">
                          {bp.thaiName}
                        </div>
                        <div className="mt-0.5 truncate text-[11px] text-slate-400">
                          {bp.badge} · {bp.recommendedBots.length} บอทแนะนำ
                        </div>
                      </div>
                      {bp.localOnlyDefault && (
                        <span className="shrink-0 rounded-full border border-violet-500/40 bg-violet-950/50 px-2 py-0.5 text-[10px] font-semibold text-violet-300">
                          Local
                        </span>
                      )}
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={() =>
                    setDeptArchitect((d) => ({ ...d, dept: "__custom__" }))
                  }
                  className={`flex w-full items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-2.5 text-left text-xs font-medium transition-colors ${
                    deptArchitect.dept === "__custom__"
                      ? "border-cyan-500/60 bg-cyan-950/50 text-cyan-200"
                      : "border-slate-700/80 text-slate-400 hover:border-slate-600 hover:text-slate-200"
                  }`}
                >
                  <span>+ ออกแบบแผนกกำหนดเอง</span>
                </button>
              </div>
            </aside>

            {/* Right pane: blueprint details + goal + consult actions */}
            <div className="flex flex-col gap-4 p-4 md:col-span-8">
              {deptArchitect.dept === "__custom__" && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    ชื่อรหัสแผนกใหม่ (ภาษาอังกฤษ a-z0-9_-)
                  </label>
                  <input
                    className="w-full max-w-sm rounded-lg border border-slate-700/80 bg-slate-950/80 px-3 py-1.5 font-mono text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                    placeholder="เช่น logistics, customer-success"
                    value={deptArchitect.customDept}
                    onChange={(e) =>
                      setDeptArchitect((d) => ({
                        ...d,
                        customDept: e.target.value,
                      }))
                    }
                  />
                </div>
              )}

              {selectedBlueprint ? (
                <div className="space-y-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-base font-bold text-slate-100">
                        {selectedBlueprint.thaiName}
                      </h4>
                      <span className="rounded-full bg-slate-800/90 px-2.5 py-0.5 text-xs font-medium text-slate-300">
                        {selectedBlueprint.badge}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs leading-5 text-slate-300">
                      {selectedBlueprint.whyImportant}
                    </p>
                    <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-slate-400">
                      {selectedBlueprint.keyStrengths.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ul>
                    <div className="mt-2.5 rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 font-mono text-[11px] text-slate-300">
                      กระแสส่งต่องาน: {selectedBlueprint.handoffFlow}
                    </div>
                  </div>

                  {/* Recommended bots — click to prefill New Bot */}
                  <div>
                    <div className="mb-1.5 text-xs font-semibold text-slate-200">
                      ตำแหน่งบอทแนะนำ (คลิกเพื่อเปิดฟอร์มสร้างบอททันที)
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {selectedBlueprint.recommendedBots.map((rb) => (
                        <button
                          key={rb.slug}
                          type="button"
                          onClick={() => handleBotChipPrefill(rb)}
                          className="rounded-lg border border-slate-700/80 bg-slate-900/70 p-2.5 text-left transition-colors hover:border-cyan-500/60 hover:bg-cyan-950/40"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-slate-100">
                              {rb.name}
                            </span>
                            <span className="font-mono text-[10px] text-cyan-400">
                              + สร้างบอท
                            </span>
                          </div>
                          <p className="mt-1 line-clamp-2 text-[11px] text-slate-400">
                            {rb.description}
                          </p>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Recommended skills */}
                  <div>
                    <div className="mb-1.5 text-xs font-semibold text-slate-200">
                      ทักษะ (Skills) ที่แนะนำสำหรับแผนกนี้
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedBlueprint.recommendedSkills.map((sk) => (
                        <span
                          key={sk.slug}
                          title={sk.summary}
                          className="rounded-md border border-slate-700/80 bg-slate-900 px-2.5 py-1 font-mono text-[11px] text-slate-300"
                        >
                          {sk.slug}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              ) : deptArchitect.dept !== "__custom__" ? (
                <div className="rounded-lg border border-dashed border-slate-700/80 bg-slate-950/40 px-4 py-8 text-center">
                  <p className="text-sm font-medium text-slate-200">
                    เลือกแผนกแม่แบบด้านซ้ายเพื่อดูโครงสร้างบอทและทักษะแนะนำ
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    หรือกด “+ ออกแบบแผนกกำหนดเอง” เพื่อระบุเป้าหมายธุรกิจแล้วส่งปรึกษาทีมกลยุทธ์
                  </p>
                </div>
              ) : null}

              {/* Business goal + Consult CTA bar */}
              <div className="space-y-2.5 border-t border-slate-800/80 pt-3">
                <label className="block text-xs font-semibold text-slate-200">
                  เป้าหมายธุรกิจของแผนกนี้ (ใช้แนบไปในโจทย์ปรึกษา)
                </label>
                <textarea
                  className="min-h-20 w-full resize-y rounded-lg border border-slate-700/80 bg-slate-950/80 p-3 text-xs leading-5 text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                  placeholder="เช่น ลดเวลาทำใบเสนอราคาและคำนวณต้นทุนจาก 2 วัน เหลือ 15 นาที พร้อมคัดกรองกำไรขั้นต่ำอัตโนมัติ..."
                  value={deptArchitect.goal}
                  onChange={(e) =>
                    setDeptArchitect((d) => ({ ...d, goal: e.target.value }))
                  }
                />
                {deptArchitectMsg && (
                  <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-3 py-2 text-xs font-medium text-emerald-300">
                    {deptArchitectMsg}
                  </div>
                )}
                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    title="คัดลอกโจทย์ 5 ข้อของแผนกนี้ ไปวางถาม Anti Chief ในแชตอื่นได้"
                    onClick={() => void handleCopyDeptConsult()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-600"
                  >
                    {copyMsg ? "คัดลอกโจทย์แล้ว" : "คัดลอกโจทย์ถาม Anti Chief"}
                  </button>
                  <button
                    type="button"
                    title="ปรึกษา AIVA Chief"
                    onClick={() => handleDeptConsult("chief")}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/50 bg-cyan-950/60 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-900/60"
                  >
                    ปรึกษา AIVA Chief
                  </button>
                  <button
                    type="button"
                    title="ปรึกษา AIVA Critic (2nd Opinion — @critic)"
                    onClick={() => handleDeptConsult("critic")}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-violet-700"
                  >
                    ปรึกษา AIVA Critic
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Phase I / Redesigned Memory Studio: clickable bot & project picker */}
      {showSection("memory") && <MemoryStudioPanel bots={bots} />}

      {/* Phase H: AI Models & API Providers Studio */}
      {showSection("providers") && (
        <ProvidersStudioPanel onProvidersChanged={() => void loadAll(true)} />
      )}

      {/* Phase F / Redesigned Routines — Paused-by-Default scheduler */}
      {showSection("routines") && <RoutinesPanel />}
    </div>
  );
}

/**
 * Phase F: backward-compatible wrapper — renders every studio section
 * stacked (legacy Bots & Memory behaviour).
 */
export function BotsMemoryPanel() {
  return <BotsStudioCore />;
}

/**
 * Phase F: full-width 🏢 Team & Bots Studio with 4 spacious sub-tabs.
 * The core stays mounted across tab switches so the Department Architect
 * bot.md chip can prefill the New Bot form and jump straight to 🤖 จัดการบอท.
 */
export function TeamBotsStudio() {
  const [tab, setTab] = useState<StudioTab>("bots");
  return (
    <div className="flex min-h-0 flex-1 flex-col rounded-xl border border-slate-700/80 bg-[#0F1624] p-3 shadow-lg">
      <div className="mb-2 flex shrink-0 flex-wrap gap-1 border-b border-slate-800 pb-2">
        {STUDIO_TABS.map(({ key, label }) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`rounded-full border px-3 py-1 text-[11px] font-semibold transition-colors ${
              tab === key
                ? "border-cyan-500/60 bg-cyan-950/70 text-cyan-200"
                : "border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-600 hover:text-slate-200"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <BotsStudioCore studioTab={tab} onStudioTabChange={setTab} />
    </div>
  );
}
