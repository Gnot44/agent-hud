"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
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
                      {snap.executor}
                      {snap.bot_id ? `/${snap.bot_id}` : ""}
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
                          window.dispatchEvent(
                            new CustomEvent("agent-hud:prefill-dispatch", {
                              detail: {
                                target: preferredMarketingBot,
                                prompt: buildCrossTeamHandoffBrief({
                                  sourceLabel: `${snap.executor}${snap.bot_id ? "/" + snap.bot_id : ""}`,
                                  targetBotSlug: preferredMarketingBot,
                                  projectName: snap.project_name,
                                  featureTitle: `${snap.project_name} (+${snap.lines_added}/-${snap.lines_deleted})`,
                                  technicalSummary:
                                    files
                                      .slice(0, 4)
                                      .map((f) => `${f.action}: ${f.path}`)
                                      .join(", ") || "อัปเดตโค้ดเสร็จสมบูรณ์",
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

const MEMORY_CAP_BYTES = 2048; // <= 2 KB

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

  // Memory editor state
  const [memScope, setMemScope] = useState<"project" | "bot">("project");
  const [memSlug, setMemSlug] = useState("");
  const [memContent, setMemContent] = useState("");
  const [memMsg, setMemMsg] = useState<{ ok: boolean; msg: string } | null>(null);
  const [memBusy, setMemBusy] = useState(false);

  const memBytes = useMemo(
    () => new TextEncoder().encode(memContent).length,
    [memContent]
  );

  // Phase F: Strict Zero-Memory bots (QA/Critic-style auditors) never store
  // memory files — mirror the POST /api/memory 400 guard in the UI.
  const memZeroMemoryBlocked =
    memScope === "bot" &&
    memSlug.trim().length > 0 &&
    bots.some(
      (b) => b.slug === memSlug.trim() && b.memory_policy === "zero_memory"
    );

  const loadAll = useCallback(async (forceRefreshModels = false) => {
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

  async function handleMemLoad() {
    setMemBusy(true);
    setMemMsg(null);
    try {
      const params = new URLSearchParams({ scope: memScope });
      if (memSlug.trim()) params.set("slug", memSlug.trim());
      const res = await fetch(`/api/memory?${params.toString()}`, {
        cache: "no-store",
      });
      const data = await readJson(res);
      if (res.ok) {
        const content =
          typeof data.content === "string"
            ? data.content
            : typeof data.memory === "string"
              ? data.memory
              : typeof data.text === "string"
                ? data.text
                : "";
        setMemContent(content);
        setMemMsg({ ok: true, msg: content ? "✓ Memory loaded." : "Loaded (empty)." });
      } else {
        setMemMsg({
          ok: false,
          msg: `Load failed (${res.status}): ${typeof data.error === "string" ? data.error : res.statusText}`,
        });
      }
    } catch (e) {
      setMemMsg({
        ok: false,
        msg: e instanceof Error ? e.message : "Network error",
      });
    } finally {
      setMemBusy(false);
    }
  }

  async function handleMemSave() {
    setMemBusy(true);
    setMemMsg(null);
    try {
      const res = await fetch("/api/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scope: memScope,
          slug: memSlug.trim(),
          content: memContent,
        }),
      });
      const data = await readJson(res);
      setMemMsg(
        res.ok
          ? { ok: true, msg: `✓ Memory saved (${memBytes} B).` }
          : {
              ok: false,
              msg: `Save failed (${res.status}): ${typeof data.error === "string" ? data.error : res.statusText}`,
            }
      );
    } catch (e) {
      setMemMsg({
        ok: false,
        msg: e instanceof Error ? e.message : "Network error",
      });
    } finally {
      setMemBusy(false);
    }
  }

  async function handleMemClear() {
    setMemBusy(true);
    setMemMsg(null);
    try {
      const params = new URLSearchParams({ scope: memScope });
      if (memSlug.trim()) params.set("slug", memSlug.trim());
      const res = await fetch(`/api/memory?${params.toString()}`, {
        method: "DELETE",
      });
      const data = await readJson(res);
      if (res.ok) {
        setMemContent("");
        setMemMsg({ ok: true, msg: "✓ Memory cleared." });
      } else {
        setMemMsg({
          ok: false,
          msg: `Clear failed (${res.status}): ${typeof data.error === "string" ? data.error : res.statusText}`,
        });
      }
    } catch (e) {
      setMemMsg({
        ok: false,
        msg: e instanceof Error ? e.message : "Network error",
      });
    } finally {
      setMemBusy(false);
    }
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

      {/* Phase I: Unified Core System Roles + Custom Bot Roster */}
      {showSection("bots") && (
      <>
      <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-2">
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-slate-300">
              🛠️ หุ่นหลักประจำระบบ (Core System Roles){" "}
              <span className="rounded bg-slate-800 px-1.5 font-mono text-[9px] text-slate-400">
                3
              </span>
            </h3>
            <span className="text-[9px] text-slate-500">
              (หุ่นระบบถาวร ลบไม่ได้ — เลือกโมเดลและติ๊ก 🔒 LOCAL-ONLY ได้เหมือนบอททุกตัว; ส่วน PM หลัก Antigravity &amp; AIVA Chief ควบคุมจากแอปต้นทาง)
            </span>
          </div>
        </div>
        <div className="space-y-1.5">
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
            const roleScores = scores
              .filter((s) => (s.role_key ?? s.role) === role.key)
              .slice(0, 2);

            return (
              <div
                key={role.key}
                className="rounded-md border border-slate-800 bg-slate-950/60 px-2 py-1.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-[11px] font-bold text-cyan-300">
                        {role.label}
                      </span>
                      <span className="rounded bg-slate-800 px-1 py-0.2 font-mono text-[9px] text-slate-400">
                        @{role.slug}
                      </span>
                      <span
                        className={`inline-flex items-center rounded border px-1 py-0.2 text-[9px] font-bold ${role.teamPillCls}`}
                      >
                        {role.teamBadge}
                      </span>
                      {lockedLocal ? (
                        <span className="inline-flex items-center gap-0.5 rounded border border-violet-500/40 bg-violet-950/50 px-1 py-0.2 font-mono text-[9px] font-bold text-violet-300">
                          <Lock className="h-2.5 w-2.5" />
                          LOCAL-ONLY
                        </span>
                      ) : isLocal ? (
                        <span className="inline-flex items-center gap-0.5 rounded border border-emerald-500/40 bg-emerald-950/40 px-1 py-0.2 font-mono text-[9px] font-bold text-emerald-300">
                          🔒 LOCAL MODEL
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-0.5 rounded border border-amber-500/50 bg-amber-950/60 px-1 py-0.2 font-mono text-[9px] font-bold text-amber-300">
                          ☁️ NON-LOCAL (CLOUD)
                        </span>
                      )}
                      <span
                        className={`inline-flex items-center gap-0.5 rounded border px-1 py-0.2 font-mono text-[9px] font-bold ${
                          role.zeroMemory
                            ? "border-slate-500/50 bg-slate-800/80 text-slate-300"
                            : "border-emerald-500/40 bg-emerald-950/50 text-emerald-300"
                        }`}
                      >
                        {role.zeroMemory ? "🧼 STRICT ZERO-MEMORY" : "🧠 MEMORY ≤2KB"}
                      </span>
                      {usesDirect && (
                        <span
                          className="inline-flex items-center gap-0.5 rounded border border-amber-500/40 bg-amber-950/50 px-1 py-0.2 text-[9px] font-bold text-amber-200"
                          title={DIRECT_API_CAPABILITY_BADGE}
                        >
                          💬 ตอบข้อความ/สรุปงานเท่านั้น (Direct API)
                        </span>
                      )}
                      {roleScores.map((s, idx) => (
                        <span
                          key={idx}
                          className="rounded border border-amber-500/30 bg-amber-950/30 px-1 py-0.2 font-mono text-[9px] text-amber-300"
                        >
                          ★ {typeof s.score === "number" ? s.score : "—"}
                        </span>
                      ))}
                    </div>
                    <p className="mt-0.5 text-[9px] text-slate-500">
                      {role.description}
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <select
                      aria-label={`Model ของ ${role.label}`}
                      className="w-56 rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[9px] text-slate-200 focus:border-cyan-500/60 focus:outline-none"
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
                    <div className="flex items-center gap-2">
                      <label
                        className="inline-flex cursor-pointer items-center gap-1 text-[9px] font-semibold text-slate-300"
                        title="เมื่อติ๊ก หุ่นหลักตัวนี้จะอนุญาตเฉพาะโมเดล Local เท่านั้น (หากเลือก Cloud ค้างไว้ ระบบจะสลับกลับเป็น Local เริ่มต้นให้อัตโนมัติ)"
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
                        />
                        <span>🔒 ล็อก LOCAL-ONLY</span>
                      </label>
                      {roleMsg[role.key] && (
                        <span
                          className={`max-w-44 truncate text-[8px] ${
                            roleMsg[role.key].startsWith("✓")
                              ? "text-emerald-400"
                              : "text-rose-400"
                          }`}
                        >
                          {roleMsg[role.key]}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {!isLocal && (
                  <div className="mt-1.5 flex items-center gap-1.5 rounded border border-amber-500/40 bg-amber-950/35 px-2 py-1 text-[9px] font-semibold text-amber-200">
                    <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" />
                    <span>
                      ⚠️ โมเดล Cloud (Non-Local): ข้อมูลงานจะถูกส่งประมวลผลนอกเครื่อง — ใช้กับโปรเจกต์ทั่วไปได้ แต่ระบบจะบล็อกอัตโนมัติในโปรเจกต์ที่ตั้งค่า 🔒 Local-Only (ยกเว้นปรึกษาข้อความผ่าน 💬 Direct API ในโหมด 📐 Hybrid)
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-2">
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[10px] font-bold uppercase tracking-wider text-slate-300">
              Bot Roster{" "}
              <span className="rounded bg-slate-800 px-1.5 font-mono text-[9px] text-slate-400">
                {bots.length}
              </span>
            </h3>
            <span className="text-[9px] text-slate-500">
              (บอท 🔒 LOCAL-ONLY จะแสดงเฉพาะโมเดล Local; บอททั่วไป/Marketing เลือก Cloud Model ได้ครบ)
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className={BTN_CLS}
              title="ดึงรายชื่อโมเดลที่เพิ่งเพิ่มใน OpenCode Desktop ล่าสุด"
              onClick={() => void loadAll(true)}
            >
              <RefreshCw className="h-3 w-3" />
              ซิงก์โมเดล
            </button>
            <button
              type="button"
              className={BTN_CLS}
              onClick={() => setShowNewBot((v) => !v)}
            >
              <Plus className="h-3 w-3" />
              New Bot
            </button>
          </div>
        </div>

        {bots.length === 0 && !showNewBot && (
          <p className="py-2 text-center text-[11px] text-slate-500">
            No bots registered yet.
          </p>
        )}

        <div className="space-y-1.5">
          {bots.map((bot) => {
            const meta = resolveRosterTeamMeta({
              slug: bot.slug,
              team: bot.team,
              color: bot.color,
              hat: bot.hat,
              skills: Array.isArray(bot.skills) ? (bot.skills as string[]) : undefined,
            });
            const teamDisplay = getDepartmentTheme(meta.team);
            // Task 1.3: honor the bot's explicit team_label over the slug-derived badge
            const teamLabelOverride =
              typeof bot.team_label === "string" && bot.team_label.trim()
                ? bot.team_label.trim()
                : "";
            const teamPillText = teamLabelOverride || teamDisplay.badge;
            const botLocalOnly = bot.local_only === true || bot.localOnly === true;
            const isZeroMemory = bot.memory_policy === "zero_memory";
            const exclusiveSet = new Set(
              Array.isArray(bot.exclusive_skills)
                ? (bot.exclusive_skills as unknown[]).map(skillLabel)
                : []
            );
            const botSkills = Array.isArray(bot.skills)
              ? (bot.skills as unknown[]).map(skillLabel).filter((s) => s.length > 0)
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
            const misconfiguredLocalOnly =
              botLocalOnly && !isTrustedLocalModel(currentBotModel);
            const inlineOptions =
              currentBotModel && !baseInlineOptions.includes(currentBotModel)
                ? [currentBotModel, ...baseInlineOptions]
                : baseInlineOptions;
            const usesDirectApi = isDirectApiModel(currentBotModel);
            return (
              <div
                key={bot.slug}
                className="rounded-md border border-slate-800 bg-slate-950/60 px-2 py-1.5"
              >
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[11px] font-semibold text-slate-100">
                        {bot.name || bot.slug}
                      </span>
                      <span className="rounded bg-slate-800 px-1 py-0.2 font-mono text-[9px] text-slate-400">
                        @{bot.slug}
                      </span>
                      <span
                        className={`inline-flex items-center rounded border px-1 py-0.2 text-[9px] font-bold ${teamDisplay.pillCls}`}
                        title={`ทีม: ${teamPillText}`}
                      >
                        {teamPillText}
                      </span>
                      <span className="rounded bg-slate-800/70 px-1 py-0.2 font-mono text-[9px] text-slate-400">
                        {meta.hat}
                      </span>
                      {botLocalOnly ? (
                        <span className="inline-flex items-center gap-0.5 rounded border border-violet-500/40 bg-violet-950/50 px-1 py-0.2 font-mono text-[9px] font-bold text-violet-300">
                          <Lock className="h-2.5 w-2.5" />
                          LOCAL-ONLY
                        </span>
                      ) : !isTrustedLocalModel(currentBotModel) ? (
                        <span className="inline-flex items-center gap-0.5 rounded border border-amber-500/50 bg-amber-950/60 px-1 py-0.2 font-mono text-[9px] font-bold text-amber-300">
                          ☁️ NON-LOCAL (CLOUD)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-0.5 rounded border border-emerald-500/40 bg-emerald-950/40 px-1 py-0.2 font-mono text-[9px] font-bold text-emerald-300">
                          🔒 LOCAL MODEL
                        </span>
                      )}
                      <span
                        className={`inline-flex items-center gap-0.5 rounded border px-1 py-0.2 font-mono text-[9px] font-bold ${
                          isZeroMemory
                            ? "border-slate-500/50 bg-slate-800/80 text-slate-300"
                            : "border-emerald-500/40 bg-emerald-950/50 text-emerald-300"
                        }`}
                        title={
                          isZeroMemory
                            ? "Strict Zero-Memory ไร้ความจำสะสม — ผู้ตรวจสอบ/กันอคติ"
                            : "🧠 มีความจำบทเรียน ≤ 2 KB"
                        }
                      >
                        {isZeroMemory ? "🧼 ZERO-MEMORY" : "🧠 MEMORY ≤2KB"}
                      </span>
                      {usesDirectApi && (
                        <span
                          className="inline-flex items-center gap-0.5 rounded border border-amber-500/40 bg-amber-950/50 px-1 py-0.2 text-[9px] font-bold text-amber-200"
                          title={DIRECT_API_CAPABILITY_BADGE}
                        >
                          💬 ตอบข้อความ/สรุปงานเท่านั้น (Direct API)
                        </span>
                      )}
                      {misconfiguredLocalOnly && (
                        <span
                          className="inline-flex items-center gap-0.5 rounded border border-rose-500/60 bg-rose-950/60 px-1 py-0.2 text-[9px] font-bold text-rose-300"
                          title="โมเดลปัจจุบันไม่ได้เปิดสวิตช์ Trusted LOCAL-ONLY — กรุณาเลือกโมเดลใหม่หรือเปิดสวิตช์ในแท็บ AI Models & API"
                        >
                          ⚠️ โมเดลไม่อยู่ในกลุ่ม LOCAL-ONLY
                        </span>
                      )}
                    </div>
                    {typeof bot.description === "string" && bot.description && (
                      <p className="mt-0.5 truncate text-[9px] text-slate-500">
                        {bot.description}
                      </p>
                    )}
                    {botSkills.length > 0 && (
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        {botSkills.map((sk) => (
                          <span
                            key={sk}
                            className={`rounded px-1 py-0.2 font-mono text-[9px] ${
                              exclusiveSet.has(sk)
                                ? "border border-violet-500/40 bg-violet-950/40 text-violet-300"
                                : "bg-slate-800/70 text-slate-400"
                            }`}
                            title={
                              exclusiveSet.has(sk)
                                ? `Bot-exclusive skill: ${bot.slug}/skills/${sk}/SKILL.md`
                                : sk
                            }
                          >
                            {exclusiveSet.has(sk) ? "★ " : ""}
                            {sk}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    {/* Phase F: inline per-bot model selector (2-way sync with bot.md) */}
                    <select
                      aria-label={`Model ของ ${bot.slug}`}
                      title={
                        botLocalOnly
                          ? "บอทนี้ล็อก 🔒 LOCAL-ONLY จึงแสดงเฉพาะโมเดล Local — หากต้องการใช้ Google/Cloud ให้กด ✏️ Edit ปลด local_only ก่อน"
                          : `เลือกโมเดลของ @${bot.slug}`
                      }
                      className="w-48 rounded border border-slate-700 bg-slate-950 px-1.5 py-0.5 font-mono text-[9px] text-slate-200 focus:border-cyan-500/60 focus:outline-none"
                      value={
                        roleModels[roleKey] ??
                        (typeof bot.model === "string" && bot.model
                          ? bot.model
                          : inlineOptions[0] ?? "")
                      }
                      onChange={(e) => void handleRoleSwitch(roleKey, e.target.value)}
                    >
                      {inlineOptions.map((m) => (
                        <option key={m} value={m}>
                          {formatModelOptionLabel(m)}
                        </option>
                      ))}
                    </select>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => startEditBot(bot)}
                        className="rounded-md border border-cyan-500/40 bg-cyan-950/40 p-1 text-cyan-300 hover:bg-cyan-900/50"
                        title={`Edit ${bot.slug}`}
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteBot(bot.slug)}
                        className="rounded-md border border-rose-500/40 bg-rose-950/40 p-1 text-rose-300 hover:bg-rose-900/50"
                        title={`Delete ${bot.slug}`}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                    {roleMsg[roleKey] && (
                      <span
                        className={`max-w-36 truncate text-[8px] ${
                          roleMsg[roleKey].startsWith("✓")
                            ? "text-emerald-400"
                            : "text-rose-400"
                        }`}
                      >
                        {roleMsg[roleKey]}
                      </span>
                    )}
                  </div>
                </div>
                {!isTrustedLocalModel(currentBotModel) && (
                  <div className="mt-1.5 flex items-center gap-1.5 rounded border border-amber-500/40 bg-amber-950/35 px-2 py-1 text-[9px] font-semibold text-amber-200">
                    <AlertTriangle className="h-3 w-3 shrink-0 text-amber-400" />
                    <span>
                      ⚠️ โมเดล Cloud (Non-Local): ข้อมูลงานจะถูกส่งประมวลผลนอกเครื่อง — ระบบจะบล็อกอัตโนมัติในโปรเจกต์ 🔒 Local-Only (โหมด 📐 Hybrid อนุญาตเฉพาะปรึกษาข้อความผ่าน 💬 Direct API)
                    </span>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* New / Edit bot form */}
        {showNewBot && (
          <div className="mt-2 space-y-2 rounded-md border border-cyan-500/30 bg-slate-950/70 p-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-[10px] font-bold uppercase tracking-wider text-cyan-300">
                {editingSlug ? `✏️ Edit Bot — ${editingSlug}` : "➕ New Bot"}
              </h4>
              {editingSlug && (
                <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.2 font-mono text-[9px] text-slate-400">
                  slug locked
                </span>
              )}
            </div>
            {!editingSlug && (
              <div className="flex items-center gap-2">
                <label className="text-[10px] font-semibold text-slate-400">
                  Quick Preset
                </label>
                <select
                  className={INPUT_CLS}
                  value=""
                  onChange={(e) => e.target.value && applyPreset(e.target.value)}
                >
                  <option value="">— choose preset —</option>
                  {presets.map((p) => (
                    <option key={p.slug} value={p.slug}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <input
                className={INPUT_CLS}
                placeholder="Name"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              />
              <input
                className={`${INPUT_CLS} ${editingSlug ? "opacity-60" : ""}`}
                placeholder="slug (a-z0-9_-)"
                value={form.slug}
                readOnly={editingSlug !== null}
                onChange={(e) => setForm((f) => ({ ...f, slug: e.target.value }))}
              />
              <input
                className={INPUT_CLS}
                placeholder="Working directory"
                value={form.working_dir}
                onChange={(e) =>
                  setForm((f) => ({ ...f, working_dir: e.target.value }))
                }
              />
              <div className="flex gap-1">
                <select
                  className={INPUT_CLS}
                  value={form.model}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, model: e.target.value }))
                  }
                >
                  <option value="">— model —</option>
                  {modelOptions.map((m) => (
                    <option key={m} value={m}>
                      {formatModelOptionLabel(m)}
                    </option>
                  ))}
                  <option value="__custom__">custom…</option>
                </select>
                {form.model === "__custom__" && (
                  <input
                    className={INPUT_CLS}
                    placeholder="model id"
                    value={form.customModel}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, customModel: e.target.value }))
                    }
                  />
                )}
              </div>
            </div>
            {effectiveModel && (
              <div
                className={`rounded border px-2 py-1 text-[10px] font-semibold ${
                  isTrustedLocalModel(effectiveModel)
                    ? "border-violet-500/40 bg-violet-950/35 text-violet-200"
                    : "border-amber-500/40 bg-amber-950/35 text-amber-200"
                }`}
              >
                {isTrustedLocalModel(effectiveModel)
                  ? isBuiltinLocalModel(effectiveModel)
                    ? `🔒 โมเดล Local ภายในเครื่อง (${effectiveModel}) — ทำงานในบอทและโปรเจกต์ที่ล็อก Local-Only ได้`
                    : `🔒 โมเดลนี้อนุญาตทำงาน Local ได้ (${effectiveModel}) — ใช้กับบอทและโปรเจกต์ที่ล็อก Local-Only ได้ตามสิทธิ์ที่คุณอนุมัติไว้`
                  : `☁️ โมเดล Cloud ปกติ (${effectiveModel}) — ใช้ในบอท/โปรเจกต์ที่ล็อก Local-Only ไม่ได้ (คลิกอนุญาตรายโมเดลได้ที่แท็บ 🔌 AI Models & API)`}
              </div>
            )}
            {effectiveModel && !isModelProviderConnected(effectiveModel) && (
              <div className="rounded border border-amber-500/40 bg-amber-950/40 px-2 py-1 text-[10px] text-amber-200">
                ⚠️ Provider ของโมเดล <code>{effectiveModel}</code> ยังไม่ได้ผูก API Key — สามารถตั้งค่าคีย์ได้ในแท็บ <strong>🔌 AI Models &amp; API</strong> หรือสลับไปใช้โมเดล 🟢
              </div>
            )}
            {effectiveModel && isDirectApiModel(effectiveModel) && (
              <div className="rounded border border-amber-500/40 bg-amber-950/40 px-2 py-1 text-[10px] font-semibold text-amber-200">
                {DIRECT_API_CAPABILITY_BADGE}
              </div>
            )}
            {duplicateNewSlug && (
              <div className="rounded border border-amber-500/40 bg-amber-950/40 px-2 py-1 text-[10px] text-amber-200">
                ⚠️ มีบอท <code>@{form.slug.trim()}</code> อยู่ในระบบแล้ว — กดปุ่ม ✏️ Edit บนการ์ดบอทเพื่อแก้ไข หรือตั้ง slug ใหม่เพื่อไม่ให้ทับบอทเดิม
              </div>
            )}
            <input
              className={INPUT_CLS}
              placeholder="Description (สรุปสั้น ๆ ที่แสดงบนการ์ดบอท)"
              value={form.description}
              onChange={(e) =>
                setForm((f) => ({ ...f, description: e.target.value }))
              }
            />
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="เลือกทีม/แผนกของบอท"
                className={INPUT_CLS}
                style={{ width: "auto" }}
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
                    // Blueprint departments carry a default local-only policy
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
                <option value="__custom__">🏢 Custom department…</option>
              </select>
              {form.team === "__custom__" && (
                <input
                  className={INPUT_CLS}
                  style={{ width: "auto" }}
                  placeholder="custom-dept (a-z0-9_-)"
                  value={form.customTeam}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, customTeam: e.target.value }))
                  }
                />
              )}
              <input
                className={INPUT_CLS}
                style={{ width: "auto" }}
                placeholder="Department label (optional)"
                value={form.teamLabel}
                onChange={(e) =>
                  setForm((f) => ({ ...f, teamLabel: e.target.value }))
                }
              />
              <select
                aria-label="เลือกหมวกตัวละคร 3D"
                className={INPUT_CLS}
                style={{ width: "auto" }}
                value={form.hat}
                onChange={(e) =>
                  setForm((f) => ({ ...f, hat: e.target.value as RosterHatStyle }))
                }
              >
                <option value="headset">headset</option>
                <option value="beret">beret</option>
                <option value="hardhat">hardhat</option>
                <option value="glasses">glasses</option>
                <option value="crown">crown</option>
                <option value="antenna">antenna</option>
              </select>
              {/* Phase F: color picker + hex input */}
              <span className="inline-flex items-center gap-1">
                <input
                  type="color"
                  aria-label="สีตัวละคร 3D ของบอท"
                  value={/^#[0-9a-fA-F]{6}$/.test(form.color) ? form.color : "#34d399"}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, color: e.target.value }))
                  }
                  className="h-5 w-6 cursor-pointer rounded border border-slate-700 bg-slate-950 p-0"
                />
                <input
                  className={`${INPUT_CLS} w-20 font-mono`}
                  placeholder="#34d399"
                  value={form.color}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, color: e.target.value }))
                  }
                />
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5 text-[10px] text-slate-300">
                <input
                  type="checkbox"
                  checked={form.local_only}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setForm((f) => {
                      if (!checked) return { ...f, local_only: false };
                      // Phase E: local-only bots can't keep a cloud model —
                      // fall back to the default local model (API 400 guard).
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
                  className="h-3 w-3 accent-cyan-500"
                />
                local_only
              </label>
              <select
                className={INPUT_CLS}
                style={{ width: "auto" }}
                value={form.memory_policy}
                onChange={(e) =>
                  setForm((f) => ({ ...f, memory_policy: e.target.value }))
                }
                title="Memory Policy — ความจำบทเรียนของบอท"
              >
                <option value="persistent">
                  🧠 มีความจำบทเรียน ≤ 2 KB (สายลงมือทำ)
                </option>
                <option value="capped">
                  🧠 มีความจำบทเรียน ≤ 2 KB (จำกัดขนาด)
                </option>
                <option value="zero_memory">
                  🧼 Strict Zero-Memory ไร้ความจำสะสม (ผู้ตรวจสอบ/กันอคติ)
                </option>
              </select>
            </div>
            <div>
              <span className="text-[10px] font-semibold text-slate-400">
                Skills
              </span>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {availableSkills.map((s) => {
                  const label = skillLabel(s);
                  return (
                    <label
                      key={label}
                      className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300"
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
                        className="h-3 w-3 accent-cyan-500"
                      />
                      {label}
                    </label>
                  );
                })}
                {/* Phase F: skills already assigned but not in the shared
                    catalog (bot-exclusive <slug>/skills/<skill>/SKILL.md) */}
                {form.skills
                  .filter(
                    (sk) =>
                      !availableSkills.some((s) => skillLabel(s) === sk)
                  )
                  .map((sk) => (
                    <span
                      key={sk}
                      className="inline-flex items-center gap-1 rounded border border-violet-500/40 bg-violet-950/40 px-1.5 py-0.5 text-[10px] text-violet-300"
                      title={`Bot-exclusive skill: ${sk}`}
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
                        title={`Remove ${sk}`}
                        className="font-bold text-violet-400 hover:text-rose-300"
                      >
                        ×
                      </button>
                    </span>
                  ))}
              </div>
              {/* Phase F: quick-assign a newly installed skill slug */}
              <div className="mt-1.5 flex items-center gap-1.5">
                <input
                  className={INPUT_CLS}
                  style={{ width: "auto" }}
                  placeholder="+ Add skill slug"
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
                  className={BTN_CLS}
                  disabled={!skillInput.trim()}
                  onClick={addSkillSlug}
                >
                  <Plus className="h-3 w-3" />
                  Add
                </button>
              </div>
            </div>
            <textarea
              className={`${INPUT_CLS} min-h-16 resize-y`}
              placeholder="Persona / instructions…"
              value={form.persona}
              onChange={(e) =>
                setForm((f) => ({ ...f, persona: e.target.value }))
              }
            />
            {formMsg && (
              <div
                className={`rounded border px-2 py-1 text-[10px] font-semibold ${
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
                className={BTN_CLS}
                onClick={stopEditBot}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={formBusy || !form.slug.trim() || !effectiveModel}
                onClick={() => void handleSaveBot()}
                className="inline-flex items-center gap-1 rounded-md border border-cyan-500/50 bg-cyan-950/50 px-2.5 py-1 text-[10px] font-bold text-cyan-200 hover:bg-cyan-900/50 disabled:opacity-40"
              >
                {formBusy ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Save className="h-3 w-3" />
                )}
                {editingSlug ? "Update Bot" : "Save Bot"}
              </button>
            </div>
          </div>
        )}

        {/* Import bot.md */}
        <div className="mt-2">
          <button
            type="button"
            className={BTN_CLS}
            onClick={() => setShowImport((v) => !v)}
          >
            <Upload className="h-3 w-3" />
            {showImport ? "Hide Import" : "Import bot.md"}
          </button>
          {showImport && (
            <div className="mt-1.5 space-y-1.5">
              <textarea
                className={`${INPUT_CLS} min-h-20 resize-y font-mono`}
                placeholder="Paste bot.md markdown…"
                value={importMd}
                onChange={(e) => setImportMd(e.target.value)}
              />
              {importMsg && (
                <div
                  className={`rounded border px-2 py-1 text-[10px] font-semibold ${
                    importMsg.ok
                      ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-300"
                      : "border-rose-500/40 bg-rose-950/40 text-rose-300"
                  }`}
                >
                  {importMsg.msg}
                </div>
              )}
              <button
                type="button"
                disabled={importBusy || !importMd.trim()}
                onClick={() => void handleImportMarkdown()}
                className="inline-flex items-center gap-1 rounded-md border border-cyan-500/50 bg-cyan-950/50 px-2.5 py-1 text-[10px] font-bold text-cyan-200 hover:bg-cyan-900/50 disabled:opacity-40"
              >
                {importBusy ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Upload className="h-3 w-3" />
                )}
                Import Markdown
              </button>
            </div>
          )}
        </div>
      </section>
      </>
      )}

      {/* Phase I: 3-Tier Project Policy & Local-Only Studio */}
      {showSection("projects") && <ProjectsStudioPanel />}

      {/* Department Architect — Phase E: plan a new department before building bots */}
      {showSection("architect") && (
      <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-2">
        <h3 className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-300">
          Department Architect
        </h3>
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="เลือกแผนกใหม่"
              className={INPUT_CLS}
              style={{ width: "auto" }}
              value={deptArchitect.dept}
              onChange={(e) =>
                setDeptArchitect((d) => ({ ...d, dept: e.target.value }))
              }
            >
              <option value="">— เลือกแผนก —</option>
              {DEPARTMENT_BLUEPRINTS.map((bp) => (
                <option key={bp.id} value={bp.id}>
                  {bp.badge} — {bp.thaiName}
                </option>
              ))}
              <option value="__custom__">🏢 Custom department…</option>
            </select>
            {deptArchitect.dept === "__custom__" && (
              <input
                className={INPUT_CLS}
                style={{ width: "auto" }}
                placeholder="custom-dept (a-z0-9_-)"
                value={deptArchitect.customDept}
                onChange={(e) =>
                  setDeptArchitect((d) => ({ ...d, customDept: e.target.value }))
                }
              />
            )}
          </div>
          {selectedBlueprint && (
            <div className="rounded-md border border-slate-800 bg-slate-950/60 px-2 py-1.5 text-[10px] leading-relaxed text-slate-400">
              <div className="font-bold text-slate-200">
                {selectedBlueprint.thaiName}
              </div>
              <p className="mt-0.5">{selectedBlueprint.whyImportant}</p>
              <ul className="mt-1 list-disc pl-4">
                {selectedBlueprint.keyStrengths.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
              <div className="mt-1 font-mono text-[9px] text-slate-500">
                ↪ {selectedBlueprint.handoffFlow}
              </div>
              {/* ตำแหน่ง bot.md แนะนำ — คลิกเพื่อกรอกฟอร์ม New Bot */}
              <div className="mt-1.5">
                <div className="text-[9px] font-semibold text-slate-500">
                  ตำแหน่ง <span className="font-mono">bot.md</span> แนะนำ
                  (คลิกเพื่อกรอกฟอร์ม)
                </div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {selectedBlueprint.recommendedBots.map((rb) => (
                    <button
                      key={rb.slug}
                      type="button"
                      title={`${rb.description} — slug: ${rb.slug} (คลิกเพื่อกรอกฟอร์ม New Bot)`}
                      onClick={() => handleBotChipPrefill(rb)}
                      className="rounded border border-violet-500/40 bg-violet-950/50 px-1.5 py-0.5 font-mono text-[9px] text-violet-300 hover:bg-violet-900/50"
                    >
                      {rb.name}
                    </button>
                  ))}
                </div>
              </div>
              {/* สกิล SKILL.md แนะนำ */}
              <div className="mt-1.5">
                <div className="text-[9px] font-semibold text-slate-500">
                  สกิล <span className="font-mono">SKILL.md</span> แนะนำ
                </div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {selectedBlueprint.recommendedSkills.map((sk) => (
                    <span
                      key={sk.slug}
                      title={sk.summary}
                      className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[9px] text-slate-400"
                    >
                      {sk.slug}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          )}
          <textarea
            className={`${INPUT_CLS} min-h-14 resize-y`}
            placeholder="เป้าหมายธุรกิจ (เช่น ลดเวลา 3-Way Match จาก 3 วัน เหลือ 1 วัน)…"
            value={deptArchitect.goal}
            onChange={(e) =>
              setDeptArchitect((d) => ({ ...d, goal: e.target.value }))
            }
          />
          {deptArchitectMsg && (
            <div className="rounded border border-emerald-500/40 bg-emerald-950/40 px-2 py-1 text-[10px] font-semibold text-emerald-300">
              {deptArchitectMsg}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              title="คัดลอกโจทย์ 5 ข้อของแผนกนี้ ไปวางถาม AIVA Chief (Anti Chief) ในแชตอื่นได้"
              onClick={() => void handleCopyDeptConsult()}
              className="inline-flex items-center gap-1 rounded-md border border-slate-600 bg-slate-900 px-2.5 py-1 text-[10px] font-bold text-slate-300 hover:border-cyan-500/50 hover:text-cyan-200"
            >
              {copyMsg
                ? "✓ คัดลอกโจทย์แล้ว"
                : "📋 คัดลอกโจทย์ถาม Anti Chief"}
            </button>
            <button
              type="button"
              title="ปรึกษา AIVA Chief (Monitor-Only — ไม่เป็นเป้าหมาย Dispatch โดยตรง)"
              onClick={() => handleDeptConsult("chief")}
              className="inline-flex items-center gap-1 rounded-md border border-cyan-500/50 bg-cyan-950/50 px-2.5 py-1 text-[10px] font-bold text-cyan-200 hover:bg-cyan-900/50"
            >
              ปรึกษา AIVA Chief
            </button>
            <button
              type="button"
              title="ปรึกษา AIVA Critic (2nd Opinion — @critic dispatch)"
              onClick={() => handleDeptConsult("critic")}
              className="inline-flex items-center gap-1 rounded-md border border-violet-500/50 bg-violet-950/50 px-2.5 py-1 text-[10px] font-bold text-violet-200 hover:bg-violet-900/50"
            >
              ปรึกษา AIVA Critic
            </button>
          </div>
        </div>
      </section>
      )}

      {/* Phase I: Capped memory editor (Core Role Model Switcher moved into 🤖 จัดการบอท) */}
      {showSection("memory") && (
      <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-2">
        <div className="mb-1.5 flex items-center justify-between">
          <h3 className="text-[10px] font-bold uppercase tracking-wider text-slate-300">
            Capped Memory Editor
          </h3>
          <span
            className={`font-mono text-[10px] ${
              memBytes > MEMORY_CAP_BYTES
                ? "font-bold text-rose-400"
                : memBytes > MEMORY_CAP_BYTES * 0.9
                  ? "text-amber-400"
                  : "text-slate-500"
            }`}
          >
            {memBytes} / {MEMORY_CAP_BYTES} B
            {memBytes > MEMORY_CAP_BYTES ? " — over cap!" : ""}
          </span>
        </div>
        <div className="mb-1.5 flex gap-1.5">
          <select
            className={INPUT_CLS}
            style={{ width: "auto" }}
            value={memScope}
            onChange={(e) =>
              setMemScope(e.target.value === "bot" ? "bot" : "project")
            }
          >
            <option value="project">project</option>
            <option value="bot">bot</option>
          </select>
          <input
            className={INPUT_CLS}
            placeholder={memScope === "bot" ? "bot slug" : "project name"}
            value={memSlug}
            onChange={(e) => setMemSlug(e.target.value)}
          />
          <button
            type="button"
            className={BTN_CLS}
            disabled={memBusy}
            onClick={() => void handleMemLoad()}
          >
            {memBusy ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <RefreshCw className="h-3 w-3" />
            )}
            Load
          </button>
        </div>
        {memZeroMemoryBlocked && (
          <div className="mb-1.5 rounded border border-slate-600 bg-slate-800/80 px-2 py-1 text-[10px] font-semibold text-slate-300">
            🧼 บอทนี้เป็น Strict Zero-Memory (ผู้ตรวจสอบ/กันอคติ) — ระบบจะไม่บันทึกไฟล์ความจำให้
          </div>
        )}
        <textarea
          className={`${INPUT_CLS} min-h-24 resize-y font-mono`}
          value={memContent}
          onChange={(e) => setMemContent(e.target.value)}
          placeholder="Memory content (<= 2 KB)…"
        />
        {memMsg && (
          <div
            className={`mt-1.5 rounded border px-2 py-1 text-[10px] font-semibold ${
              memMsg.ok
                ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-300"
                : "border-rose-500/40 bg-rose-950/40 text-rose-300"
            }`}
          >
            {memMsg.msg}
          </div>
        )}
        <div className="mt-1.5 flex justify-end gap-2">
          <button
            type="button"
            className={BTN_CLS}
            disabled={memBusy || memZeroMemoryBlocked}
            onClick={() => void handleMemClear()}
          >
            <Trash2 className="h-3 w-3" />
            Clear
          </button>
          <button
            type="button"
            disabled={
              memBusy || memBytes > MEMORY_CAP_BYTES || memZeroMemoryBlocked
            }
            onClick={() => void handleMemSave()}
            className="inline-flex items-center gap-1 rounded-md border border-emerald-500/50 bg-emerald-950/50 px-2.5 py-1 text-[10px] font-bold text-emerald-300 hover:bg-emerald-900/50 disabled:opacity-40"
          >
            {memBusy ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Save className="h-3 w-3" />
            )}
            Save
          </button>
        </div>
      </section>
      )}

      {/* Phase H: AI Models & API Providers Studio */}
      {showSection("providers") && (
        <ProvidersStudioPanel onProvidersChanged={() => void loadAll(true)} />
      )}

      {/* Phase F: Routines — Paused-by-Default scheduler */}
      {showSection("routines") && (
        <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-2">
          <RoutinesPanel />
        </section>
      )}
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
