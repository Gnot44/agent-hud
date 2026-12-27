"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Bot,
  FolderKanban,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
} from "lucide-react";
import { getDepartmentTheme } from "@/lib/department-blueprints";

export interface MemoryBotSummary {
  slug: string;
  name: string;
  team?: string;
  color?: string;
  memory_policy?: string;
  local_only?: boolean;
  description?: string;
}

interface WorkspaceOption {
  name: string;
  path: string;
  is_private?: boolean;
}

interface MemoryStudioPanelProps {
  bots: MemoryBotSummary[];
}

const MEMORY_CAP_BYTES = 2048;
const MEMORY_CAP_LINES = 15;

function countContentLines(content: string): number {
  return content
    .split(/\r?\n/)
    .filter((line) => {
      const t = line.trim();
      return t !== "" && !t.startsWith("#");
    }).length;
}

async function readJsonSafe(res: Response): Promise<Record<string, unknown>> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function MemoryStudioPanel({ bots }: MemoryStudioPanelProps) {
  const [scope, setScope] = useState<"bot" | "project">("bot");
  const [selectedSlug, setSelectedSlug] = useState<string>("");
  const [search, setSearch] = useState("");
  const [customSlugOpen, setCustomSlugOpen] = useState(false);
  const [customSlugInput, setCustomSlugInput] = useState("");
  const [customBotSlugs, setCustomBotSlugs] = useState<string[]>([]);
  const [customProjectSlugs, setCustomProjectSlugs] = useState<string[]>([]);

  const [savedBotSlugs, setSavedBotSlugs] = useState<string[]>([]);
  const [savedProjectSlugs, setSavedProjectSlugs] = useState<string[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceOption[]>([]);

  const [content, setContent] = useState("");
  const [loadedContent, setLoadedContent] = useState("");
  const [fileExists, setFileExists] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadingTarget, setLoadingTarget] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(
    null
  );

  const loadSeqRef = useRef(0);

  // Fetch read-only lists of existing memory slugs and known project workspaces
  const refreshIndex = useCallback(async () => {
    try {
      const [botIdxRes, projIdxRes, wsRes] = await Promise.all([
        fetch("/api/memory?scope=bot", { cache: "no-store" }),
        fetch("/api/memory?scope=project", { cache: "no-store" }),
        fetch("/api/workspaces", { cache: "no-store" }).catch(() => null),
      ]);
      const [botIdx, projIdx, wsData] = await Promise.all([
        readJsonSafe(botIdxRes),
        readJsonSafe(projIdxRes),
        wsRes ? readJsonSafe(wsRes) : Promise.resolve({} as Record<string, unknown>),
      ]);
      if (Array.isArray(botIdx.slugs)) {
        setSavedBotSlugs(
          botIdx.slugs.filter((s): s is string => typeof s === "string")
        );
      }
      if (Array.isArray(projIdx.slugs)) {
        setSavedProjectSlugs(
          projIdx.slugs.filter((s): s is string => typeof s === "string")
        );
      }
      if (Array.isArray(wsData.workspaces)) {
        setWorkspaces(
          (wsData.workspaces as WorkspaceOption[]).filter(
            (w) => w && typeof w.name === "string" && w.name.trim().length > 0
          )
        );
      }
    } catch {
      // Non-fatal: user can still pick from loaded bots or enter a custom name
    }
  }, []);

  useEffect(() => {
    void refreshIndex();
  }, [refreshIndex]);

  const savedBotSet = useMemo(() => new Set(savedBotSlugs), [savedBotSlugs]);
  const savedProjectSet = useMemo(
    () => new Set(savedProjectSlugs),
    [savedProjectSlugs]
  );

  // Build unified list of bots (roster + any extra memory folders)
  const botItems = useMemo(() => {
    const map = new Map<
      string,
      {
        slug: string;
        title: string;
        subtitle: string;
        color: string;
        zeroMemory: boolean;
        hasFile: boolean;
      }
    >();
    for (const b of bots) {
      const teamTheme = getDepartmentTheme(b.team || "office");
      map.set(b.slug, {
        slug: b.slug,
        title: b.name || b.slug,
        subtitle: teamTheme.label,
        color: b.color || "#34d399",
        zeroMemory: b.memory_policy === "zero_memory",
        hasFile: savedBotSet.has(b.slug),
      });
    }
    for (const slug of savedBotSlugs) {
      if (!map.has(slug)) {
        map.set(slug, {
          slug,
          title: slug,
          subtitle: "บอทเพิ่มเติม",
          color: "#64748b",
          zeroMemory: false,
          hasFile: true,
        });
      }
    }
    for (const slug of customBotSlugs) {
      if (!map.has(slug)) {
        map.set(slug, {
          slug,
          title: slug,
          subtitle: "เปิดระบุชื่อบอทเอง",
          color: "#38bdf8",
          zeroMemory: false,
          hasFile: savedBotSet.has(slug),
        });
      }
    }
    return [...map.values()];
  }, [bots, savedBotSet, savedBotSlugs, customBotSlugs]);

  // Build unified list of projects (workspaces + any saved project memory folders)
  const projectItems = useMemo(() => {
    const map = new Map<
      string,
      {
        slug: string;
        title: string;
        subtitle: string;
        isPrivate: boolean;
        hasFile: boolean;
      }
    >();
    for (const w of workspaces) {
      map.set(w.name, {
        slug: w.name,
        title: w.name,
        subtitle: w.path,
        isPrivate: w.is_private === true,
        hasFile: savedProjectSet.has(w.name),
      });
    }
    for (const slug of savedProjectSlugs) {
      if (!map.has(slug)) {
        map.set(slug, {
          slug,
          title: slug,
          subtitle: "โปรเจกต์ที่เคยบันทึกบทเรียนไว้",
          isPrivate: false,
          hasFile: true,
        });
      }
    }
    for (const slug of customProjectSlugs) {
      if (!map.has(slug)) {
        map.set(slug, {
          slug,
          title: slug,
          subtitle: "เปิดระบุชื่อโปรเจกต์เอง",
          isPrivate: false,
          hasFile: savedProjectSet.has(slug),
        });
      }
    }
    return [...map.values()];
  }, [workspaces, savedProjectSet, savedProjectSlugs, customProjectSlugs]);

  const filteredBots = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return botItems;
    return botItems.filter(
      (b) =>
        b.title.toLowerCase().includes(q) ||
        b.slug.toLowerCase().includes(q) ||
        b.subtitle.toLowerCase().includes(q)
    );
  }, [botItems, search]);

  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return projectItems;
    return projectItems.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        p.subtitle.toLowerCase().includes(q)
    );
  }, [projectItems, search]);

  const loadMemory = useCallback(
    async (targetScope: "bot" | "project", targetSlug: string) => {
      const clean = targetSlug.trim();
      if (!clean) return;
      const seq = ++loadSeqRef.current;
      setLoadingTarget(true);
      setStatusMsg(null);
      try {
        const params = new URLSearchParams({ scope: targetScope, slug: clean });
        const res = await fetch(`/api/memory?${params.toString()}`, {
          cache: "no-store",
        });
        const data = await readJsonSafe(res);
        if (seq !== loadSeqRef.current) return;
        if (res.ok) {
          const text = typeof data.content === "string" ? data.content : "";
          setContent(text);
          setLoadedContent(text);
          setFileExists(data.exists === true && text.trim().length > 0);
        } else {
          setContent("");
          setLoadedContent("");
          setFileExists(false);
          setStatusMsg({
            ok: false,
            text:
              typeof data.error === "string"
                ? `โหลดไม่สำเร็จ: ${data.error}`
                : `โหลดไม่สำเร็จ (${res.status})`,
          });
        }
      } catch (e) {
        if (seq !== loadSeqRef.current) return;
        setStatusMsg({
          ok: false,
          text: e instanceof Error ? e.message : "เชื่อมต่อไม่ได้",
        });
      } finally {
        if (seq === loadSeqRef.current) setLoadingTarget(false);
      }
    },
    []
  );

  // Auto-select the first available item when switching scope or on initial mount
  useEffect(() => {
    if (scope === "bot") {
      if (botItems.length === 0) return;
      const stillValid = botItems.some((b) => b.slug === selectedSlug);
      if (!stillValid) {
        const preferred =
          botItems.find((b) => b.hasFile && !b.zeroMemory) ??
          botItems.find((b) => !b.zeroMemory) ??
          botItems[0];
        setSelectedSlug(preferred.slug);
        void loadMemory("bot", preferred.slug);
      }
    } else {
      if (projectItems.length === 0) return;
      const stillValid = projectItems.some((p) => p.slug === selectedSlug);
      if (!stillValid) {
        const preferred =
          projectItems.find((p) => p.hasFile) ?? projectItems[0];
        setSelectedSlug(preferred.slug);
        void loadMemory("project", preferred.slug);
      }
    }
  }, [scope, botItems, projectItems, selectedSlug, loadMemory]);

  const activeBot = useMemo(
    () =>
      scope === "bot"
        ? botItems.find((b) => b.slug === selectedSlug) ?? null
        : null,
    [scope, botItems, selectedSlug]
  );

  const activeProject = useMemo(
    () =>
      scope === "project"
        ? projectItems.find((p) => p.slug === selectedSlug) ?? null
        : null,
    [scope, projectItems, selectedSlug]
  );

  const isZeroMemory = activeBot?.zeroMemory === true;
  const bytes = useMemo(
    () => new TextEncoder().encode(content).length,
    [content]
  );
  const lines = useMemo(() => countContentLines(content), [content]);
  const overBytes = bytes > MEMORY_CAP_BYTES;
  const overLines = lines > MEMORY_CAP_LINES;
  const isDirty = content !== loadedContent;
  const bytePct = Math.min(100, Math.round((bytes / MEMORY_CAP_BYTES) * 100));

  function handleSelectItem(nextScope: "bot" | "project", slug: string) {
    setScope(nextScope);
    setSelectedSlug(slug);
    setCustomSlugOpen(false);
    void loadMemory(nextScope, slug);
  }

  function handleOpenCustomSlug() {
    const clean = customSlugInput.trim();
    if (!clean) return;
    if (scope === "bot") {
      setCustomBotSlugs((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
    } else {
      setCustomProjectSlugs((prev) =>
        prev.includes(clean) ? prev : [...prev, clean]
      );
    }
    setSelectedSlug(clean);
    setCustomSlugInput("");
    setCustomSlugOpen(false);
    void loadMemory(scope, clean);
  }

  async function handleSave() {
    if (!selectedSlug.trim() || isZeroMemory || overBytes || overLines) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scope,
          slug: selectedSlug.trim(),
          content,
        }),
      });
      const data = await readJsonSafe(res);
      if (res.ok) {
        setLoadedContent(content);
        setFileExists(content.trim().length > 0);
        setStatusMsg({
          ok: true,
          text: `บันทึกความจำเรียบร้อยแล้ว (${bytes.toLocaleString()} B · ${lines}/${MEMORY_CAP_LINES} บรรทัด)`,
        });
        void refreshIndex();
      } else {
        setStatusMsg({
          ok: false,
          text:
            typeof data.error === "string"
              ? `บันทึกไม่สำเร็จ: ${data.error}`
              : `บันทึกไม่สำเร็จ (${res.status})`,
        });
      }
    } catch (e) {
      setStatusMsg({
        ok: false,
        text: e instanceof Error ? e.message : "เชื่อมต่อไม่ได้",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleClear() {
    if (!selectedSlug.trim() || isZeroMemory) return;
    const label =
      scope === "bot"
        ? activeBot?.title ?? selectedSlug
        : activeProject?.title ?? selectedSlug;
    if (
      !window.confirm(
        `ต้องการล้างความจำทั้งหมดของ "${label}" ใช่ไหม? (ไม่สามารถย้อนกลับได้)`
      )
    ) {
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const params = new URLSearchParams({ scope, slug: selectedSlug.trim() });
      const res = await fetch(`/api/memory?${params.toString()}`, {
        method: "DELETE",
      });
      const data = await readJsonSafe(res);
      if (res.ok) {
        setContent("");
        setLoadedContent("");
        setFileExists(false);
        const clearedSlug = selectedSlug.trim();
        if (scope === "bot") {
          setCustomBotSlugs((prev) => prev.filter((s) => s !== clearedSlug));
        } else {
          setCustomProjectSlugs((prev) => prev.filter((s) => s !== clearedSlug));
        }
        setStatusMsg({ ok: true, text: "ล้างความจำเรียบร้อยแล้ว" });
        void refreshIndex();
      } else {
        setStatusMsg({
          ok: false,
          text:
            typeof data.error === "string"
              ? `ล้างความจำไม่สำเร็จ: ${data.error}`
              : `ล้างความจำไม่สำเร็จ (${res.status})`,
        });
      }
    } catch (e) {
      setStatusMsg({
        ok: false,
        text: e instanceof Error ? e.message : "เชื่อมต่อไม่ได้",
      });
    } finally {
      setBusy(false);
    }
  }

  function appendStarterBullet() {
    if (isZeroMemory) return;
    const sample =
      scope === "bot"
        ? "- ตอบกระชับเป็นข้อๆ พร้อมสรุปขั้นตอนถัดไปท้ายข้อความ"
        : "- ตรวจสอบผลเทสและ build ก่อนส่งงานทุกครั้ง";
    setContent((prev) => (prev.trim() ? `${prev.trimEnd()}\n${sample}` : sample));
  }

  const gaugeTone =
    overBytes || overLines
      ? "bg-rose-500"
      : bytePct >= 80 || lines >= 13
        ? "bg-amber-400"
        : "bg-emerald-500";

  return (
    <section
      aria-label="สมุดความจำบอทและโปรเจกต์"
      className="flex min-h-[460px] flex-col overflow-hidden rounded-xl border border-slate-800 bg-[#0F1624]"
    >
      {/* Top bar: Scope switcher + concise Thai explanation */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/60 px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="inline-flex rounded-lg border border-slate-700/80 bg-slate-900/90 p-0.5">
            <button
              type="button"
              onClick={() => {
                setScope("bot");
                setSearch("");
                setStatusMsg(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                scope === "bot"
                  ? "bg-cyan-950/80 text-cyan-200 shadow-xs"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Bot className="h-3.5 w-3.5" />
              ความจำรายบอท
              <span className="rounded-full bg-slate-800/90 px-1.5 py-0.2 text-[10px] font-medium text-slate-300">
                {botItems.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setScope("project");
                setSearch("");
                setStatusMsg(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                scope === "project"
                  ? "bg-cyan-950/80 text-cyan-200 shadow-xs"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <FolderKanban className="h-3.5 w-3.5" />
              ความจำรายโปรเจกต์
              <span className="rounded-full bg-slate-800/90 px-1.5 py-0.2 text-[10px] font-medium text-slate-300">
                {projectItems.length}
              </span>
            </button>
          </div>

          <p className="hidden text-xs text-slate-400 lg:block">
            สมุดจดข้อควรระวังระยะยาว (≤ 2 KB / 15 บรรทัด) — แนบอัตโนมัติในรอบแรกของห้องแชตใหม่
          </p>
        </div>

        <button
          type="button"
          disabled={loadingTarget || !selectedSlug}
          onClick={() => {
            void refreshIndex();
            if (selectedSlug) void loadMemory(scope, selectedSlug);
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-600 hover:text-slate-100 disabled:opacity-40"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loadingTarget ? "animate-spin" : ""}`}
          />
          โหลดล่าสุด
        </button>
      </div>

      {/* Main 2-column split: Left picker rail + Right notebook editor */}
      <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-12">
        {/* Left rail: Clickable list of bots or projects */}
        <aside className="flex flex-col border-b border-slate-800 bg-slate-950/40 md:col-span-4 md:border-r md:border-b-0">
          <div className="border-b border-slate-800/80 p-3">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={
                  scope === "bot" ? "ค้นหาชื่อบอท..." : "ค้นหาชื่อโปรเจกต์..."
                }
                className="w-full rounded-lg border border-slate-700/80 bg-slate-900/90 py-1.5 pr-3 pl-8 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="max-h-[340px] flex-1 space-y-1 overflow-y-auto p-2 md:max-h-[420px]">
            {scope === "bot" ? (
              filteredBots.length === 0 ? (
                <div className="px-3 py-6 text-center text-xs text-slate-500">
                  ไม่พบบอทที่ตรงกับคำค้นหา
                </div>
              ) : (
                filteredBots.map((b) => {
                  const active = selectedSlug === b.slug;
                  return (
                    <button
                      key={b.slug}
                      type="button"
                      onClick={() => handleSelectItem("bot", b.slug)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                        active
                          ? "border-cyan-500/60 bg-cyan-950/60 text-cyan-100"
                          : "border-transparent bg-transparent text-slate-200 hover:border-slate-700/70 hover:bg-slate-900/60"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: b.color }}
                        />
                        <div className="min-w-0">
                          <div className="truncate text-[13px] font-semibold leading-tight">
                            {b.title}
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-slate-400">
                            {b.subtitle}
                          </div>
                        </div>
                      </div>
                      <div className="shrink-0">
                        {b.zeroMemory ? (
                          <span className="inline-flex items-center rounded-full border border-slate-600 bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                            ห้ามจำ
                          </span>
                        ) : b.hasFile ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-950/60 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                            มีบันทึก
                          </span>
                        ) : (
                          <span className="text-[10px] text-slate-500">ว่าง</span>
                        )}
                      </div>
                    </button>
                  );
                })
              )
            ) : filteredProjects.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-slate-500">
                ไม่พบโปรเจกต์ที่ตรงกับคำค้นหา
              </div>
            ) : (
              filteredProjects.map((p) => {
                const active = selectedSlug === p.slug;
                return (
                  <button
                    key={p.slug}
                    type="button"
                    onClick={() => handleSelectItem("project", p.slug)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                      active
                        ? "border-cyan-500/60 bg-cyan-950/60 text-cyan-100"
                        : "border-transparent bg-transparent text-slate-200 hover:border-slate-700/70 hover:bg-slate-900/60"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 truncate text-[13px] font-semibold leading-tight">
                        <span className="truncate">{p.title}</span>
                        {p.isPrivate && (
                          <span className="shrink-0 rounded border border-amber-500/40 bg-amber-950/60 px-1.5 py-0.2 text-[10px] font-medium text-amber-300">
                            ความลับ
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-slate-400">
                        {p.subtitle}
                      </div>
                    </div>
                    <div className="shrink-0">
                      {p.hasFile ? (
                        <span className="inline-flex items-center rounded-full border border-emerald-500/40 bg-emerald-950/60 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                          มีบันทึก
                        </span>
                      ) : (
                        <span className="text-[10px] text-slate-500">ว่าง</span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Subtle footer to open a custom slug if not listed */}
          <div className="border-t border-slate-800/80 p-2.5">
            {customSlugOpen ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={customSlugInput}
                  onChange={(e) => setCustomSlugInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleOpenCustomSlug();
                  }}
                  placeholder={
                    scope === "bot" ? "พิมพ์ slug บอท..." : "พิมพ์ชื่อโปรเจกต์..."
                  }
                  className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleOpenCustomSlug}
                  className="rounded-md border border-cyan-500/50 bg-cyan-950/60 px-2.5 py-1 text-xs font-semibold text-cyan-200 hover:bg-cyan-900/60"
                >
                  เปิด
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setCustomSlugOpen(true)}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-slate-700/80 py-1.5 text-xs font-medium text-slate-400 hover:border-slate-600 hover:text-slate-200"
              >
                <Plus className="h-3.5 w-3.5" />
                เปิดดู{scope === "bot" ? "บอท" : "โปรเจกต์"}ชื่ออื่นเอง
              </button>
            )}
          </div>
        </aside>

        {/* Right pane: Notebook header, capacity bar, editor, and actions */}
        <div className="flex min-h-0 flex-col p-4 md:col-span-8">
          {!selectedSlug ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 py-12 text-center text-slate-400">
              <BookOpen className="h-8 w-8 text-slate-500" />
              <p className="text-sm font-medium text-slate-200">
                เลือก{scope === "bot" ? "บอท" : "โปรเจกต์"}จากรายการด้านซ้ายเพื่อเปิดดูหรือจดความจำ
              </p>
              <p className="max-w-md text-xs text-slate-400">
                ข้อความที่บันทึกไว้จะถูกแนบให้บอทอ่านอัตโนมัติในรอบแรกของห้องแชตใหม่ โดยไม่กินหน่วยความจำเครื่อง
              </p>
            </div>
          ) : (
            <>
              {/* Active target header */}
              <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-bold text-slate-100">
                      {scope === "bot"
                        ? activeBot?.title ?? selectedSlug
                        : activeProject?.title ?? selectedSlug}
                    </h3>
                    <span className="rounded-md bg-slate-800/90 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                      {scope === "bot"
                        ? `@${selectedSlug}`
                        : `projects/${selectedSlug}`}
                    </span>
                    {isDirty && (
                      <span className="rounded-full border border-amber-500/40 bg-amber-950/60 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                        ยังไม่ได้บันทึก
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-slate-400">
                    {scope === "bot"
                      ? "ไฟล์ความจำประจำตัวบอท (MEMORY.md) — ใช้จดสไตล์การตอบ คำศัพท์เฉพาะ หรือกฎที่อยากให้บอทจำถาวร"
                      : "ไฟล์บทเรียนประจำโปรเจกต์ (builder-lessons.md) — ระบบจดอัตโนมัติเมื่อคะแนนต่ำกว่า 100 และแก้ไขเพิ่มเองได้"}
                  </p>
                </div>

                {/* Live byte & line quota */}
                <div className="min-w-[170px] text-right">
                  <div className="flex items-center justify-end gap-2 font-mono text-xs">
                    <span
                      className={
                        overBytes
                          ? "font-bold text-rose-400"
                          : "text-slate-300"
                      }
                    >
                      {bytes.toLocaleString()} / {MEMORY_CAP_BYTES.toLocaleString()} B
                    </span>
                    <span className="text-slate-600">|</span>
                    <span
                      className={
                        overLines
                          ? "font-bold text-rose-400"
                          : "text-slate-300"
                      }
                    >
                      {lines} / {MEMORY_CAP_LINES} บรรทัด
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className={`h-full rounded-full transition-all ${gaugeTone}`}
                      style={{ width: `${bytePct}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* Zero-Memory Guard Banner */}
              {isZeroMemory && (
                <div className="mb-3 flex items-start gap-2.5 rounded-lg border border-slate-600/80 bg-slate-800/70 px-3.5 py-2.5 text-xs text-slate-200">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-slate-300" />
                  <div>
                    <div className="font-semibold">
                      บอทนี้ตั้งค่าเป็นโหมดไม่เก็บความจำสะสม (Strict Zero-Memory)
                    </div>
                    <p className="mt-0.5 text-slate-400">
                      เพื่อป้องกันอคติจากงานเก่าในบทบาทสายตรวจสอบหรือสืบราคา ระบบจึงล็อกไม่ให้บันทึกไฟล์ความจำของบอทตัวนี้
                    </p>
                  </div>
                </div>
              )}

              {/* Over-limit Warning */}
              {(overBytes || overLines) && !isZeroMemory && (
                <div className="mb-3 flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs font-medium text-rose-300">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  {overBytes
                    ? `เนื้อหาเกินขนาดสูงสุด ${MEMORY_CAP_BYTES.toLocaleString()} ไบต์ — กรุณาย่อข้อความก่อนบันทึก`
                    : `เกินจำนวนสูงสุด ${MEMORY_CAP_LINES} บรรทัด (ไม่นับบรรทัดว่างและหัวข้อ #) — กรุณารวมข้อให้กระชับก่อนบันทึก`}
                </div>
              )}

              {/* Notebook Editor */}
              <div className="relative flex min-h-0 flex-1 flex-col">
                <textarea
                  value={content}
                  disabled={isZeroMemory || loadingTarget}
                  onChange={(e) => {
                    setContent(e.target.value);
                    if (statusMsg) setStatusMsg(null);
                  }}
                  placeholder={
                    isZeroMemory
                      ? "บอทนี้ปิดการบันทึกความจำระยะยาว"
                      : scope === "bot"
                        ? "ยังไม่มีความจำที่บันทึกไว้ — พิมพ์เป็นข้อๆ เช่น:\n- สรุปตัวเลขเป็นเงินบาทก่อนเสมอ\n- แยกตารางต้นทุนภายในออกจากราคาขายลูกค้า"
                        : "ยังไม่มีบทเรียนของโปรเจกต์นี้ — พิมพ์ข้อควรระวังสั้นๆ เช่น:\n- ห้ามแก้ไฟล์ config หลักโดยไม่สำรองก่อน\n- รันชุดเทสทุกครั้งหลังแก้ API"
                  }
                  className="min-h-[230px] w-full flex-1 resize-y rounded-lg border border-slate-700/80 bg-slate-950/80 p-3.5 text-[13px] leading-6 text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
                />
                {loadingTarget && (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-lg bg-slate-950/50">
                    <div className="inline-flex items-center gap-2 rounded-full border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-400" />
                      กำลังโหลดความจำ...
                    </div>
                  </div>
                )}
              </div>

              {/* Status feedback */}
              {statusMsg && (
                <div
                  className={`mt-2.5 rounded-lg border px-3 py-2 text-xs font-medium ${
                    statusMsg.ok
                      ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-300"
                      : "border-rose-500/40 bg-rose-950/40 text-rose-300"
                  }`}
                >
                  {statusMsg.text}
                </div>
              )}

              {/* Bottom action bar */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
                <div className="flex items-center gap-2">
                  {!isZeroMemory && (
                    <button
                      type="button"
                      disabled={busy || loadingTarget}
                      onClick={appendStarterBullet}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900/80 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-600 hover:text-slate-100 disabled:opacity-40"
                    >
                      <Sparkles className="h-3.5 w-3.5 text-cyan-400" />
                      เพิ่มตัวอย่างข้อควรจำ
                    </button>
                  )}
                  <span className="hidden text-[11px] text-slate-500 sm:inline">
                    {fileExists
                      ? "มีไฟล์ความจำอยู่ในเครื่องแล้ว"
                      : "ยังไม่มีไฟล์ — จะสร้างเมื่อกดบันทึก"}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={
                      busy ||
                      loadingTarget ||
                      isZeroMemory ||
                      (!fileExists && content.trim().length === 0)
                    }
                    onClick={() => void handleClear()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-rose-500/50 hover:text-rose-300 disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    ล้างความจำ
                  </button>
                  <button
                    type="button"
                    disabled={
                      busy ||
                      loadingTarget ||
                      isZeroMemory ||
                      overBytes ||
                      overLines
                    }
                    onClick={() => void handleSave()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/60 bg-emerald-950/70 px-4 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-900/70 disabled:opacity-40"
                  >
                    {busy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5" />
                    )}
                    บันทึกความจำ
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
