"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Bookmark,
  Brain,
  Check,
  CheckCircle2,
  CloudUpload,
  Copy,
  Globe,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Smartphone,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from "lucide-react";

export interface SavedNoteRecord {
  id: string;
  title: string;
  created: string;
  source_bot: string;
  project: string;
  tags: string[];
  promoted_wiki_id?: string;
  excerpt: string;
  content: string;
  file_path: string;
}

export type WikiPrivacyTier = "local_only" | "cloud_safe";
export type WikiNoteStatus = "draft" | "verified" | "superseded";
export type WikiNoteType =
  | "fact"
  | "decision"
  | "pricing"
  | "spec"
  | "competitor"
  | "playbook";

export interface WikiNoteItem {
  id: string;
  slug: string;
  project: string;
  rel_path: string;
  title: string;
  type: WikiNoteType;
  privacy_tier: WikiPrivacyTier;
  status: WikiNoteStatus;
  updated: string;
  supersedes: string;
  promoted_from: string;
  aliases: string[];
  tags: string[];
  outgoing_links: string[];
  excerpt: string;
  content: string;
}

export interface MobileInboxItem {
  filename: string;
  title: string;
  updated: string;
  excerpt: string;
  content: string;
}

export type SkillScope = "custom" | "shared" | "bot_exclusive";

export interface VaultSkillItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  scope: SkillScope;
  category: string;
  owner_bot?: string;
  assigned_bots: string[];
  rel_path: string;
  updated: string;
  excerpt: string;
  content: string;
  extra_files_count: number;
}

export type KnowledgeSubTab = "wiki" | "skills" | "notes" | "inbox";

const DEFAULT_SKILL_CATEGORIES = [
  "1-Orchestration-QA",
  "2-Office-Mail-Canva",
  "3-Ford-IoT-RutOS",
  "4-Agent-HUD",
  "5-Marketing-Growth",
  "6-Commercial-Pricing",
];

const DEFAULT_SKILL_CATEGORY_LABELS: Record<string, string> = {
  "1-Orchestration-QA": "1 · ระบบคุมทีม AI & QA",
  "2-Office-Mail-Canva": "2 · งานออฟฟิศ อีเมล & สไลด์",
  "3-Ford-IoT-RutOS": "3 · IoT, RFID & Teltonika RutOS",
  "4-Agent-HUD": "4 · Orbit Studio & สมองที่ 2",
  "5-Marketing-Growth": "5 · การตลาด คอนเทนต์ & ครีเอทีฟ",
  "6-Commercial-Pricing": "6 · ต้นทุน ราคาแพ็กเกจ & Deal Desk",
};

const WIKI_TYPE_LABELS: Record<WikiNoteType, string> = {
  pricing: "ราคา & ต้นทุน",
  fact: "ข้อเท็จจริงสินค้า",
  decision: "มติการตัดสินใจ",
  spec: "สเปกเทคนิค",
  competitor: "ข้อมูลคู่แข่ง",
  playbook: "แนวทางปฏิบัติ",
};

interface SavedNotesPanelProps {
  initialSubTab?: KnowledgeSubTab;
  initialSelectedId?: string | null;
  initialSelectedWikiId?: string | null;
  initialSelectedSkillId?: string | null;
  knownProjects?: string[];
  onLoadInboxToComposer?: (item: MobileInboxItem) => void;
  onWikiChanged?: () => void;
  onSkillsChanged?: () => void;
  renderMarkdown: (markdown: string) => React.ReactNode;
}

export function SavedNotesPanel({
  initialSubTab,
  initialSelectedId,
  initialSelectedWikiId,
  initialSelectedSkillId,
  knownProjects = [],
  onLoadInboxToComposer,
  onWikiChanged,
  onSkillsChanged,
  renderMarkdown,
}: SavedNotesPanelProps) {
  const [subTab, setSubTab] = useState<KnowledgeSubTab>(
    initialSubTab ??
      (initialSelectedSkillId
        ? "skills"
        : initialSelectedWikiId
          ? "wiki"
          : initialSelectedId
            ? "notes"
            : "wiki")
  );

  // Saved Notes (07-Saved-Notes) state
  const [notes, setNotes] = useState<SavedNoteRecord[]>([]);
  const [noteTags, setNoteTags] = useState<string[]>([]);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(
    initialSelectedId ?? null
  );
  const [activeTag, setActiveTag] = useState("");
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editNoteForm, setEditNoteForm] = useState({
    title: "",
    tagsText: "",
    content: "",
  });

  // Second Brain Wiki (08-Knowledge-Wiki) state
  const [wikiNotes, setWikiNotes] = useState<WikiNoteItem[]>([]);
  const [wikiProjects, setWikiProjects] = useState<string[]>([]);
  const [inboxItems, setInboxItems] = useState<MobileInboxItem[]>([]);
  const [selectedWikiId, setSelectedWikiId] = useState<string | null>(
    initialSelectedWikiId ?? null
  );
  const [selectedInboxFile, setSelectedInboxFile] = useState<string | null>(null);
  const [projectFilter, setProjectFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<"" | WikiNoteStatus>("");

  // Wiki Create / Edit form state
  const [wikiFormMode, setWikiFormMode] = useState<"closed" | "create" | "edit">(
    "closed"
  );
  const [wikiForm, setWikiForm] = useState({
    id: "",
    project: "fleet-pm",
    title: "",
    type: "fact" as WikiNoteType,
    privacy_tier: "local_only" as WikiPrivacyTier,
    confirmCloudSafe: false,
    status: "verified" as WikiNoteStatus,
    supersedes: "",
    aliasesText: "",
    tagsText: "",
    content: "",
  });

  // Skills Vault (02-Custom-Skills + 03-Shared-Skills + Bot-Exclusive) state
  const [skills, setSkills] = useState<VaultSkillItem[]>([]);
  const [skillTotalCount, setSkillTotalCount] = useState<number>(0);
  const [skillCategories, setSkillCategories] = useState<string[]>(
    DEFAULT_SKILL_CATEGORIES
  );
  const [skillCategoryLabels, setSkillCategoryLabels] = useState<
    Record<string, string>
  >(DEFAULT_SKILL_CATEGORY_LABELS);
  const [skillBots, setSkillBots] = useState<
    Array<{ slug: string; name: string; team: string }>
  >([]);
  const [selectedSkillId, setSelectedSkillId] = useState<string | null>(
    initialSelectedSkillId ?? null
  );
  const [skillScopeFilter, setSkillScopeFilter] = useState<"" | SkillScope>("");
  const [skillCategoryFilter, setSkillCategoryFilter] = useState("");
  const [skillFormMode, setSkillFormMode] = useState<
    "closed" | "create" | "edit"
  >("closed");
  const [skillForm, setSkillForm] = useState({
    id: "",
    slug: "",
    scope: "custom" as SkillScope,
    category: "4-Agent-HUD",
    owner_bot: "",
    description: "",
    content: "",
  });

  // Shared toolbar state
  const [vaultConfigured, setVaultConfigured] = useState<boolean>(false);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [promotingId, setPromotingId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(
    null
  );

  useEffect(() => {
    if (initialSubTab) setSubTab(initialSubTab);
  }, [initialSubTab]);

  useEffect(() => {
    if (initialSelectedId) {
      setSubTab("notes");
      setSelectedNoteId(initialSelectedId);
    }
  }, [initialSelectedId]);

  useEffect(() => {
    if (initialSelectedWikiId) {
      setSubTab("wiki");
      setSelectedWikiId(initialSelectedWikiId);
    }
  }, [initialSelectedWikiId]);

  useEffect(() => {
    if (initialSelectedSkillId) {
      setSubTab("skills");
      setSelectedSkillId(initialSelectedSkillId);
    }
  }, [initialSelectedSkillId]);

  const loadAll = useCallback(
    async (
      q = query,
      tag = activeTag,
      proj = projectFilter,
      st = statusFilter,
      skScope = skillScopeFilter,
      skCat = skillCategoryFilter
    ) => {
      setLoading(true);
      try {
        const noteParams = new URLSearchParams();
        if (q.trim()) noteParams.set("q", q.trim());
        if (tag.trim()) noteParams.set("tag", tag.trim());

        const wikiParams = new URLSearchParams({ include_inbox: "1" });
        if (q.trim()) wikiParams.set("q", q.trim());
        if (proj.trim()) wikiParams.set("project", proj.trim());
        if (st.trim()) wikiParams.set("status", st.trim());

        const skillParams = new URLSearchParams();
        if (q.trim()) skillParams.set("q", q.trim());
        if (skScope.trim()) skillParams.set("scope", skScope.trim());
        if (skCat.trim()) skillParams.set("category", skCat.trim());

        const [notesRes, wikiRes, skillsRes] = await Promise.all([
          fetch(`/api/notes?${noteParams.toString()}`, { cache: "no-store" }),
          fetch(`/api/wiki?${wikiParams.toString()}`, { cache: "no-store" }),
          fetch(`/api/skills?${skillParams.toString()}`, { cache: "no-store" }),
        ]);

        if (notesRes.ok) {
          const nData = (await notesRes.json()) as {
            notes?: SavedNoteRecord[];
            tags?: string[];
            vault_configured?: boolean;
          };
          const nList = Array.isArray(nData.notes) ? nData.notes : [];
          setNotes(nList);
          setNoteTags(Array.isArray(nData.tags) ? nData.tags : []);
          if (typeof nData.vault_configured === "boolean") {
            setVaultConfigured(nData.vault_configured);
          }
          setSelectedNoteId((prev) => {
            if (prev && nList.some((x) => x.id === prev)) return prev;
            return nList[0]?.id ?? null;
          });
        }

        if (wikiRes.ok) {
          const wData = (await wikiRes.json()) as {
            notes?: WikiNoteItem[];
            projects?: string[];
            inbox?: MobileInboxItem[];
            vault_configured?: boolean;
          };
          const wList = Array.isArray(wData.notes) ? wData.notes : [];
          const iList = Array.isArray(wData.inbox) ? wData.inbox : [];
          setWikiNotes(wList);
          setWikiProjects(Array.isArray(wData.projects) ? wData.projects : []);
          setInboxItems(iList);
          if (typeof wData.vault_configured === "boolean") {
            setVaultConfigured(wData.vault_configured);
          }
          setSelectedWikiId((prev) => {
            if (prev && wList.some((x) => x.id === prev)) return prev;
            return wList[0]?.id ?? null;
          });
          setSelectedInboxFile((prev) => {
            if (prev && iList.some((x) => x.filename === prev)) return prev;
            return iList[0]?.filename ?? null;
          });
        }

        if (skillsRes.ok) {
          const sData = (await skillsRes.json()) as {
            skills?: VaultSkillItem[];
            total_count?: number;
            categories?: string[];
            category_labels?: Record<string, string>;
            bots?: Array<{ slug: string; name: string; team: string }>;
            vault_configured?: boolean;
          };
          const sList = Array.isArray(sData.skills) ? sData.skills : [];
          setSkills(sList);
          setSkillTotalCount(
            typeof sData.total_count === "number"
              ? sData.total_count
              : sList.length
          );
          if (Array.isArray(sData.categories) && sData.categories.length > 0) {
            setSkillCategories(sData.categories);
          }
          if (
            sData.category_labels &&
            typeof sData.category_labels === "object"
          ) {
            setSkillCategoryLabels((prev) => ({
              ...prev,
              ...sData.category_labels,
            }));
          }
          if (Array.isArray(sData.bots)) {
            setSkillBots(sData.bots);
          }
          if (typeof sData.vault_configured === "boolean") {
            setVaultConfigured(sData.vault_configured);
          }
          setSelectedSkillId((prev) => {
            if (prev && sList.some((x) => x.id === prev)) return prev;
            return sList[0]?.id ?? null;
          });
        }
      } finally {
        setLoading(false);
      }
    },
    [
      query,
      activeTag,
      projectFilter,
      statusFilter,
      skillScopeFilter,
      skillCategoryFilter,
    ]
  );

  useEffect(() => {
    const t = setTimeout(() => {
      void loadAll(
        query,
        activeTag,
        projectFilter,
        statusFilter,
        skillScopeFilter,
        skillCategoryFilter
      );
    }, 140);
    return () => clearTimeout(t);
  }, [
    query,
    activeTag,
    projectFilter,
    statusFilter,
    skillScopeFilter,
    skillCategoryFilter,
    loadAll,
  ]);

  const allProjectChoices = useMemo(() => {
    const set = new Set<string>(["shared", "fleet-pm", "agent-hud"]);
    for (const p of knownProjects) if (p.trim()) set.add(p.trim().toLowerCase());
    for (const p of wikiProjects) if (p.trim()) set.add(p.trim().toLowerCase());
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [knownProjects, wikiProjects]);

  const selectedNote =
    notes.find((n) => n.id === selectedNoteId) ?? notes[0] ?? null;
  const selectedWiki =
    wikiNotes.find((w) => w.id === selectedWikiId) ?? wikiNotes[0] ?? null;
  const selectedSkill =
    skills.find((s) => s.id === selectedSkillId) ?? skills[0] ?? null;
  const selectedInbox =
    inboxItems.find((i) => i.filename === selectedInboxFile) ??
    inboxItems[0] ??
    null;

  const handleSyncVault = async () => {
    if (syncing) return;
    setSyncing(true);
    setNotice(null);
    try {
      const res = await fetch("/api/wiki", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync_vault" }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
      };
      setNotice({
        ok: Boolean(res.ok && data.ok),
        text:
          data.message ??
          (res.ok ? "ซิงก์ขึ้น Vault สำเร็จแล้ว" : "ซิงก์ไม่สำเร็จ"),
      });
      await loadAll();
    } catch {
      setNotice({ ok: false, text: "เชื่อมต่อเซิร์ฟเวอร์เพื่อซิงก์ไม่สำเร็จ" });
    } finally {
      setSyncing(false);
    }
  };

  const handleCopyText = async (key: string, title: string, content: string) => {
    try {
      await navigator.clipboard.writeText(`# ${title}\n\n${content}`);
      setCopiedKey(key);
      setTimeout(
        () => setCopiedKey((prev) => (prev === key ? null : prev)),
        2000
      );
    } catch {
      // clipboard blocked
    }
  };

  // ── Saved Notes (07-Saved-Notes) CRUD + Promote ──────────────────────────
  const startEditSavedNote = (n: SavedNoteRecord) => {
    setEditingNoteId(n.id);
    setEditNoteForm({
      title: n.title,
      tagsText: n.tags.filter((t) => t !== "orbit-note").join(", "),
      content: n.content,
    });
    setNotice(null);
  };

  const handleSaveEditedNote = async () => {
    if (!editingNoteId || saving) return;
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch("/api/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update",
          id: editingNoteId,
          title: editNoteForm.title.trim(),
          content: editNoteForm.content,
          tags: editNoteForm.tagsText
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (res.ok && data.ok) {
        setEditingNoteId(null);
        setNotice({ ok: true, text: "บันทึกการแก้ไข Note เรียบร้อยแล้ว" });
        await loadAll();
      } else {
        setNotice({
          ok: false,
          text:
            data.error === "secret_detected_in_note"
              ? "ตรวจพบข้อมูลคล้าย API Key / Token ในข้อความ จึงบล็อกการบันทึก"
              : `แก้ไข Note ไม่สำเร็จ (${data.error || res.status})`,
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteNote = async (note: SavedNoteRecord) => {
    if (
      deletingId ||
      !window.confirm(`ต้องการลบ Note "${note.title}" ออกจากคลังใช่ไหม?`)
    ) {
      return;
    }
    setDeletingId(note.id);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/notes?id=${encodeURIComponent(note.id)}`,
        { method: "DELETE" }
      );
      if (res.ok) {
        if (editingNoteId === note.id) setEditingNoteId(null);
        setNotice({ ok: true, text: `ลบ Note "${note.title}" แล้ว` });
        await loadAll();
      } else {
        setNotice({ ok: false, text: "ลบ Note ไม่สำเร็จ" });
      }
    } finally {
      setDeletingId(null);
    }
  };

  const handlePromoteSavedNote = async (note: SavedNoteRecord) => {
    if (promotingId) return;
    setPromotingId(note.id);
    setNotice(null);
    try {
      const res = await fetch("/api/wiki", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "promote_saved_note",
          saved_note_id: note.id,
          status: "verified",
          privacy_tier: "local_only",
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        note?: WikiNoteItem;
        already_promoted?: boolean;
        error?: string;
      };
      if (res.ok && data.ok && data.note) {
        onWikiChanged?.();
        await loadAll();
        setSubTab("wiki");
        setSelectedWikiId(data.note.id);
        setNotice({
          ok: true,
          text: data.already_promoted
            ? `เปิดความรู้ Wiki ที่เชื่อมอยู่แล้ว (${data.note.id} · ล็อก Local-Only)`
            : `ยกระดับเป็นความรู้บอท (${data.note.id}) เรียบร้อยแล้ว — ตั้งเป็น Local-Only เพื่อความปลอดภัย`,
        });
      } else {
        setNotice({
          ok: false,
          text: `ยกระดับเป็น Wiki ไม่สำเร็จ (${data.error || res.status})`,
        });
      }
    } finally {
      setPromotingId(null);
    }
  };

  // ── Wiki (08-Knowledge-Wiki) CRUD & Status Actions ───────────────────────
  const openCreateWikiForm = () => {
    setSubTab("wiki");
    setWikiFormMode("create");
    setWikiForm({
      id: "",
      project: projectFilter || "fleet-pm",
      title: "",
      type: "fact",
      privacy_tier: "local_only",
      confirmCloudSafe: false,
      status: "verified",
      supersedes: "",
      aliasesText: "",
      tagsText: "",
      content: "",
    });
    setNotice(null);
  };

  const openEditWikiForm = (w: WikiNoteItem) => {
    setWikiFormMode("edit");
    setWikiForm({
      id: w.id,
      project: w.project,
      title: w.title,
      type: w.type,
      privacy_tier: w.privacy_tier,
      confirmCloudSafe: w.privacy_tier === "cloud_safe",
      status: w.status,
      supersedes: w.supersedes || "",
      aliasesText: w.aliases.join(", "),
      tagsText: w.tags
        .filter((t) => t !== "orbit-wiki" && t !== w.project && t !== w.type)
        .join(", "),
      content: w.content,
    });
    setNotice(null);
  };

  const handleSaveWikiForm = async () => {
    if (saving) return;
    if (wikiForm.privacy_tier === "cloud_safe" && !wikiForm.confirmCloudSafe) {
      setNotice({
        ok: false,
        text: "กรุณาติ๊กยืนยันว่าโน้ตนี้ไม่มีต้นทุนลับหรือข้อมูลภายในก่อนเปิดเป็น Cloud-Safe",
      });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch("/api/wiki", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save",
          ...(wikiFormMode === "edit" && wikiForm.id ? { id: wikiForm.id } : {}),
          project: wikiForm.project,
          title: wikiForm.title.trim(),
          type: wikiForm.type,
          privacy_tier: wikiForm.privacy_tier,
          status: wikiForm.status,
          supersedes: wikiForm.supersedes.trim() || undefined,
          aliases: wikiForm.aliasesText
            .split(",")
            .map((a) => a.trim())
            .filter(Boolean),
          tags: wikiForm.tagsText
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean),
          content: wikiForm.content,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        note?: WikiNoteItem;
        error?: string;
      };
      if (res.ok && data.ok && data.note) {
        setWikiFormMode("closed");
        setSelectedWikiId(data.note.id);
        onWikiChanged?.();
        setNotice({
          ok: true,
          text: `บันทึกความรู้ Wiki "${data.note.title}" (${data.note.id}) เรียบร้อยแล้ว`,
        });
        await loadAll();
      } else {
        setNotice({
          ok: false,
          text:
            data.error === "secret_detected_in_wiki"
              ? "ตรวจพบข้อมูลคล้าย API Key / Token ในข้อความ จึงบล็อกการบันทึก"
              : data.error === "unsafe_wiki_content"
                ? "ตรวจพบแพตเทิร์นคำสั่งแฝงที่ไม่ปลอดภัยในข้อความ"
                : `บันทึก Wiki ไม่สำเร็จ (${data.error || res.status})`,
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleQuickWikiStatus = async (
    w: WikiNoteItem,
    patch: { status?: WikiNoteStatus; privacy_tier?: WikiPrivacyTier }
  ) => {
    if (
      patch.privacy_tier === "cloud_safe" &&
      w.privacy_tier !== "cloud_safe" &&
      !window.confirm(
        `ยืนยันการเปิด "${w.title}" เป็น Cloud-Safe ใช่ไหม?\nบอทที่ใช้โมเดล Cloud (เช่น DeepSeek / Gemini) จะสามารถดึงโน้ตนี้ไปใช้อ้างอิงได้ — ห้ามเปิดหากมีตัวเลขต้นทุนหรือความลับภายใน`
      )
    ) {
      return;
    }
    setNotice(null);
    const res = await fetch("/api/wiki", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "set_status",
        id: w.id,
        ...patch,
      }),
    });
    if (res.ok) {
      onWikiChanged?.();
      await loadAll();
      setNotice({
        ok: true,
        text: patch.status
          ? `เปลี่ยนสถานะ "${w.title}" เป็น ${patch.status === "verified" ? "รับรองแล้ว (Verified)" : patch.status === "draft" ? "ร่าง (Draft)" : "ถูกแทนที่แล้ว"}`
          : `อัปเดตชั้นความลับของ "${w.title}" เรียบร้อยแล้ว`,
      });
    }
  };

  const handleDeleteWiki = async (w: WikiNoteItem) => {
    if (
      deletingId ||
      !window.confirm(`ต้องการลบความรู้ Wiki "${w.title}" (${w.id}) ใช่ไหม?`)
    ) {
      return;
    }
    setDeletingId(w.id);
    setNotice(null);
    try {
      const res = await fetch(`/api/wiki?id=${encodeURIComponent(w.id)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        if (wikiFormMode === "edit" && wikiForm.id === w.id) {
          setWikiFormMode("closed");
        }
        onWikiChanged?.();
        setNotice({ ok: true, text: `ลบความรู้ Wiki "${w.title}" แล้ว` });
        await loadAll();
      } else {
        setNotice({ ok: false, text: "ลบความรู้ Wiki ไม่สำเร็จ" });
      }
    } finally {
      setDeletingId(null);
    }
  };

  const handleArchiveInbox = async (item: MobileInboxItem) => {
    const res = await fetch("/api/wiki", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "archive_inbox",
        filename: item.filename,
      }),
    });
    if (res.ok) {
      onWikiChanged?.();
      setNotice({
        ok: true,
        text: `เก็บ "${item.filename}" เข้าโฟลเดอร์ processed เรียบร้อยแล้ว`,
      });
      await loadAll();
    }
  };

  // ── Skills Vault (02-Custom-Skills / 03-Shared-Skills / Bot-Exclusive) CRUD ─
  const openCreateSkillForm = () => {
    setSubTab("skills");
    setSkillFormMode("create");
    setSkillForm({
      id: "",
      slug: "",
      scope:
        skillScopeFilter === "shared" || skillScopeFilter === "bot_exclusive"
          ? skillScopeFilter
          : "custom",
      category: skillCategoryFilter || "4-Agent-HUD",
      owner_bot: skillBots[0]?.slug ?? "",
      description: "",
      content: "## ขั้นตอนการทำงาน (Step-by-Step Workflow)\n\n1. \n2. \n\n## กติกาและการตรวจสอบผล\n\n- ",
    });
    setNotice(null);
  };

  const openEditSkillForm = (sk: VaultSkillItem) => {
    setSkillFormMode("edit");
    setSkillForm({
      id: sk.id,
      slug: sk.slug,
      scope: sk.scope,
      category: sk.category,
      owner_bot: sk.owner_bot ?? "",
      description: sk.description,
      content: sk.content,
    });
    setNotice(null);
  };

  const handleSaveSkillForm = async () => {
    if (saving) return;
    setSaving(true);
    setNotice(null);
    try {
      const isCreate = skillFormMode === "create";
      const res = await fetch("/api/skills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save",
          ...(isCreate
            ? {
                create_only: true,
                slug: skillForm.slug.trim().toLowerCase(),
                scope: skillForm.scope,
                category:
                  skillForm.scope === "custom" ? skillForm.category : undefined,
                owner_bot:
                  skillForm.scope === "bot_exclusive"
                    ? skillForm.owner_bot
                    : undefined,
              }
            : { id: skillForm.id }),
          description: skillForm.description.trim(),
          content: skillForm.content,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        skill?: VaultSkillItem;
        error?: string;
      };
      if (res.ok && data.ok && data.skill) {
        setSkillFormMode("closed");
        setSelectedSkillId(data.skill.id);
        onSkillsChanged?.();
        setNotice({
          ok: true,
          text: isCreate
            ? `สร้าง Skill "${data.skill.slug}" เรียบร้อยแล้ว — ซิงก์เข้า AI ทั้ง 4 ตัวและอัปเดตหน้าสารบัญ 00-Home ให้อัตโนมัติ`
            : `บันทึกการแก้ไข Skill "${data.skill.slug}" และซิงก์เข้า AI ทั้ง 4 ตัวเรียบร้อยแล้ว`,
        });
        await loadAll();
      } else {
        setNotice({
          ok: false,
          text:
            data.error === "skill_already_exists"
              ? `มีรหัส Skill "${skillForm.slug.trim()}" อยู่ในคลังแล้ว กรุณาใช้ชื่ออื่นหรือกดแก้ไขตัวเดิม`
              : data.error === "secret_detected_in_skill"
                ? "ตรวจพบข้อมูลคล้าย API Key / Token ในเนื้อหา จึงบล็อกการบันทึก"
                : data.error === "unsafe_skill_content"
                  ? "ตรวจพบแพตเทิร์นคำสั่งแฝงที่ไม่ปลอดภัยในเนื้อหา Skill"
                  : `บันทึก Skill ไม่สำเร็จ (${data.error || res.status})`,
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteSkill = async (sk: VaultSkillItem) => {
    if (
      deletingId ||
      !window.confirm(
        `ต้องการลบ Skill "${sk.slug}" (${sk.rel_path}) ออกจากคลังและ AI ทั้ง 4 ตัวใช่ไหม?`
      )
    ) {
      return;
    }
    setDeletingId(sk.id);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/skills?id=${encodeURIComponent(sk.id)}`,
        { method: "DELETE" }
      );
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        bots?: string[];
      };
      if (res.ok && data.ok) {
        if (skillFormMode === "edit" && skillForm.id === sk.id) {
          setSkillFormMode("closed");
        }
        onSkillsChanged?.();
        setNotice({
          ok: true,
          text: `ลบ Skill "${sk.slug}" และทำความสะอาดลิงก์ใน 00-Home เรียบร้อยแล้ว`,
        });
        await loadAll();
      } else if (data.error === "skill_in_use_by_bots") {
        const botList = (data.bots ?? []).map((b) => `@${b}`).join(", ");
        setNotice({
          ok: false,
          text: `ลบ "${sk.slug}" ไม่ได้ เพราะยังมีบอทผูกใช้งานอยู่ (${botList}) — กรุณาถอด Skill นี้ออกจากบอทในหน้า "จัดการบอท" ก่อนลบ`,
        });
      } else {
        setNotice({
          ok: false,
          text: `ลบ Skill ไม่สำเร็จ (${data.error || res.status})`,
        });
      }
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col gap-2.5 overflow-hidden">
      {/* Row 1: 3-Mode Knowledge Switcher + Create Wiki + Obsidian Vault Sync */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center rounded-lg border border-slate-800 bg-slate-950/90 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => {
              setSubTab("wiki");
              setSkillScopeFilter("");
              setSkillCategoryFilter("");
              setActiveTag("");
              setEditingNoteId(null);
              setSkillFormMode("closed");
            }}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors ${
              subTab === "wiki"
                ? "bg-cyan-600 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Brain className="h-3.5 w-3.5" />
            <span>ความรู้บอท (Wiki)</span>
            <span
              className={`rounded-full px-1.5 py-0.2 text-[10px] ${
                subTab === "wiki"
                  ? "bg-white/20 text-white"
                  : "bg-slate-800 text-slate-300"
              }`}
            >
              {wikiNotes.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSubTab("skills");
              setProjectFilter("");
              setStatusFilter("");
              setActiveTag("");
              setWikiFormMode("closed");
              setEditingNoteId(null);
            }}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors ${
              subTab === "skills"
                ? "bg-cyan-600 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Wrench className="h-3.5 w-3.5" />
            <span>Skills</span>
            <span
              className={`rounded-full px-1.5 py-0.2 text-[10px] ${
                subTab === "skills"
                  ? "bg-white/20 text-white"
                  : "bg-slate-800 text-slate-300"
              }`}
            >
              {skills.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSubTab("notes");
              setProjectFilter("");
              setStatusFilter("");
              setSkillScopeFilter("");
              setSkillCategoryFilter("");
              setWikiFormMode("closed");
              setSkillFormMode("closed");
            }}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors ${
              subTab === "notes"
                ? "bg-cyan-600 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Bookmark className="h-3.5 w-3.5" />
            <span>บันทึก Note</span>
            <span
              className={`rounded-full px-1.5 py-0.2 text-[10px] ${
                subTab === "notes"
                  ? "bg-white/20 text-white"
                  : "bg-slate-800 text-slate-300"
              }`}
            >
              {notes.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSubTab("inbox");
              setProjectFilter("");
              setStatusFilter("");
              setSkillScopeFilter("");
              setSkillCategoryFilter("");
              setActiveTag("");
              setWikiFormMode("closed");
              setSkillFormMode("closed");
              setEditingNoteId(null);
            }}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors ${
              subTab === "inbox"
                ? "bg-cyan-600 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Smartphone className="h-3.5 w-3.5" />
            <span>งานจากมือถือ</span>
            {inboxItems.length > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.2 text-[10px] font-bold ${
                  subTab === "inbox"
                    ? "bg-white/25 text-white"
                    : "bg-amber-500 text-slate-950"
                }`}
              >
                {inboxItems.length}
              </span>
            )}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {subTab === "skills" ? (
            <button
              type="button"
              onClick={openCreateSkillForm}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-amber-500/50 bg-amber-950/55 px-2.5 text-xs font-semibold text-amber-200 hover:bg-amber-900/55"
            >
              <Plus className="h-3.5 w-3.5" />
              สร้าง Skill
            </button>
          ) : (
            <button
              type="button"
              onClick={openCreateWikiForm}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-cyan-500/50 bg-cyan-950/60 px-2.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-900/60"
            >
              <Plus className="h-3.5 w-3.5" />
              สร้างความรู้ Wiki
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-700/80 bg-slate-900 px-2.5 text-xs font-medium text-slate-300 hover:border-slate-600 hover:text-slate-100"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            รีเฟรช
          </button>
          <button
            type="button"
            disabled={syncing || !vaultConfigured}
            onClick={() => void handleSyncVault()}
            title={
              vaultConfigured
                ? "ซิงก์คลังความรู้ Wiki, Skills, Saved Notes และสารบัญ 00-Home ขึ้น Private Vault สำหรับ Obsidian มือถือ"
                : "ยังไม่ได้เชื่อมต่อ Knowledge Vault (เก็บใน ~/.gemini/notes และ ~/.gemini/wiki)"
            }
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-violet-600 px-3 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-40"
          >
            {syncing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <CloudUpload className="h-3.5 w-3.5" />
            )}
            ซิงก์ขึ้น Vault (Obsidian)
          </button>
        </div>
      </div>

      {/* Row 2: Sticky Search & Context Filters */}
      {subTab !== "inbox" && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              aria-label="ค้นหาความรู้และบันทึก"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                subTab === "wiki"
                  ? "ค้นหาหัวข้อ Wiki, คำพ้อง (Aliases), เนื้อหา หรือโปรเจกต์..."
                  : subTab === "skills"
                    ? "ค้นหาชื่อ Skill, เงื่อนไขเรียกใช้ (Trigger), บอทที่ผูกอยู่ หรือเนื้อหา..."
                    : "ค้นหาชื่อ Note, เนื้อหา, โปรเจกต์ หรือแท็ก..."
              }
              className="h-8 w-full rounded-lg border border-slate-700/80 bg-slate-950/80 pr-3 pl-8 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
            />
          </div>

          {subTab === "skills" && (
            <>
              <select
                aria-label="กรองตามประเภท Skill"
                value={skillScopeFilter}
                onChange={(e) => {
                  const next = e.target.value as "" | SkillScope;
                  setSkillScopeFilter(next);
                  if (next && next !== "custom") setSkillCategoryFilter("");
                }}
                className="h-8 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
              >
                <option value="">ทุกประเภท Skill</option>
                <option value="custom">Custom (เฉพาะทางองค์กร)</option>
                <option value="shared">Shared (มาตรฐานกลาง 4 AI)</option>
                <option value="bot_exclusive">Bot-Exclusive (เฉพาะตัวบอท)</option>
              </select>

              {(skillScopeFilter === "" || skillScopeFilter === "custom") && (
                <select
                  aria-label="กรองตามหมวดหมู่ Skill"
                  value={skillCategoryFilter}
                  onChange={(e) => setSkillCategoryFilter(e.target.value)}
                  className="h-8 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
                >
                  <option value="">ทุกหมวดหมู่</option>
                  {skillCategories.map((cat) => (
                    <option key={cat} value={cat}>
                      {skillCategoryLabels[cat] ?? cat}
                    </option>
                  ))}
                </select>
              )}
            </>
          )}

          {subTab === "wiki" && (
            <>
              <select
                aria-label="กรองตามโปรเจกต์"
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
                className="h-8 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
              >
                <option value="">ทุกโปรเจกต์</option>
                {allProjectChoices.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>

              <select
                aria-label="กรองตามสถานะความรู้"
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as "" | WikiNoteStatus)
                }
                className="h-8 rounded-lg border border-slate-700/80 bg-slate-950/80 px-2.5 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
              >
                <option value="">ทุกสถานะ</option>
                <option value="verified">รับรองแล้ว (บอทใช้ได้)</option>
                <option value="draft">ร่างรออนุมัติ (Draft)</option>
                <option value="superseded">ข้อมูลเก่าถูกแทนที่</option>
              </select>
            </>
          )}
        </div>
      )}

      {subTab === "notes" && noteTags.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setActiveTag("")}
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
              !activeTag
                ? "bg-cyan-600 text-white"
                : "border border-slate-800 bg-slate-900/70 text-slate-400 hover:text-slate-200"
            }`}
          >
            ทั้งหมด ({notes.length})
          </button>
          {noteTags.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setActiveTag(activeTag === t ? "" : t)}
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                activeTag === t
                  ? "bg-cyan-600 text-white"
                  : "border border-slate-800 bg-slate-900/70 text-slate-400 hover:text-slate-200"
              }`}
            >
              #{t}
            </button>
          ))}
        </div>
      )}

      {notice && (
        <div
          className={`flex shrink-0 items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium ${
            notice.ok
              ? "border-emerald-500/40 bg-emerald-950/40 text-emerald-300"
              : "border-rose-500/40 bg-rose-950/40 text-rose-300"
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="ปิดข้อความแจ้งเตือน"
            className="opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* ── VIEW 1: SECOND BRAIN WIKI (08-Knowledge-Wiki) ─────────────────── */}
      {subTab === "wiki" && (
        <>
          {wikiFormMode !== "closed" ? (
            <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto rounded-xl border border-cyan-500/40 bg-slate-950/75 p-3.5">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <span className="text-sm font-bold text-slate-100">
                  {wikiFormMode === "create"
                    ? "สร้างโน้ตความรู้ใหม่ในสมองที่ 2 (08-Knowledge-Wiki)"
                    : `แก้ไขความรู้ Wiki: ${wikiForm.id}`}
                </span>
                <button
                  type="button"
                  onClick={() => setWikiFormMode("closed")}
                  className="text-xs text-slate-400 hover:text-slate-100"
                >
                  ยกเลิก
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-[11px] font-medium text-slate-300">
                    หัวข้อความรู้
                  </label>
                  <input
                    type="text"
                    value={wikiForm.title}
                    onChange={(e) =>
                      setWikiForm((f) => ({ ...f, title: e.target.value }))
                    }
                    placeholder="เช่น โครงสร้างราคาแพ็กเกจ HaaS 36 เดือน และเกณฑ์สำรอง RMA"
                    className="h-8 w-full rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-300">
                    โฟลเดอร์โปรเจกต์
                  </label>
                  <select
                    value={wikiForm.project}
                    disabled={wikiFormMode === "edit"}
                    onChange={(e) =>
                      setWikiForm((f) => ({ ...f, project: e.target.value }))
                    }
                    className="h-8 w-full rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 text-xs text-slate-100 disabled:opacity-60"
                  >
                    {allProjectChoices.map((p) => (
                      <option key={p} value={p}>
                        {p} {p === "shared" ? "(ใช้ร่วมทุกโปรเจกต์)" : ""}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-300">
                    หมวดความรู้
                  </label>
                  <select
                    value={wikiForm.type}
                    onChange={(e) =>
                      setWikiForm((f) => ({
                        ...f,
                        type: e.target.value as WikiNoteType,
                      }))
                    }
                    className="h-8 w-full rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 text-xs text-slate-100"
                  >
                    {(
                      Object.entries(WIKI_TYPE_LABELS) as Array<
                        [WikiNoteType, string]
                      >
                    ).map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-300">
                    สถานะการรับรอง
                  </label>
                  <select
                    value={wikiForm.status}
                    onChange={(e) =>
                      setWikiForm((f) => ({
                        ...f,
                        status: e.target.value as WikiNoteStatus,
                      }))
                    }
                    className="h-8 w-full rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 text-xs text-slate-100"
                  >
                    <option value="verified">รับรองแล้ว (บอทดึงใช้ได้ทันที)</option>
                    <option value="draft">เก็บเป็นร่างก่อน (Draft)</option>
                    <option value="superseded">ข้อมูลเก่าถูกแทนที่</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-300">
                    ชั้นความลับ (Privacy Airlock)
                  </label>
                  <select
                    value={wikiForm.privacy_tier}
                    onChange={(e) =>
                      setWikiForm((f) => ({
                        ...f,
                        privacy_tier: e.target.value as WikiPrivacyTier,
                        confirmCloudSafe: false,
                      }))
                    }
                    className="h-8 w-full rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 text-xs text-slate-100"
                  >
                    <option value="local_only">
                      🔒 Local-Only (เฉพาะบอท Local เท่านั้น)
                    </option>
                    <option value="cloud_safe">
                      🌐 Cloud-Safe (บอท Cloud อ่านได้)
                    </option>
                  </select>
                </div>
              </div>

              {wikiForm.privacy_tier === "cloud_safe" && (
                <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-amber-500/45 bg-amber-950/40 px-3 py-2 text-xs text-amber-200">
                  <input
                    type="checkbox"
                    checked={wikiForm.confirmCloudSafe}
                    onChange={(e) =>
                      setWikiForm((f) => ({
                        ...f,
                        confirmCloudSafe: e.target.checked,
                      }))
                    }
                    className="mt-0.5 rounded accent-amber-500"
                  />
                  <span>
                    ยืนยันว่าโน้ตนี้เป็นข้อมูลกลาง/จุดขายสาธารณะ ไม่มีตัวเลขต้นทุนนำเข้า กำไรภายใน หรือข้อมูลลูกค้าลับ (บอทโมเดล Cloud จะค้นและอ่านโน้ตนี้ได้)
                  </span>
                </label>
              )}

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-300">
                    คำค้นเรียกอื่น (Aliases คั่นด้วย ,)
                  </label>
                  <input
                    type="text"
                    value={wikiForm.aliasesText}
                    onChange={(e) =>
                      setWikiForm((f) => ({ ...f, aliasesText: e.target.value }))
                    }
                    placeholder="เช่น HaaS 36 เดือน, RMA Reserve, สูตร GM"
                    className="h-8 w-full rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 text-xs text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-300">
                    แทนที่โน้ตเก่า (Supersedes ID — ถ้ามี)
                  </label>
                  <input
                    type="text"
                    value={wikiForm.supersedes}
                    onChange={(e) =>
                      setWikiForm((f) => ({ ...f, supersedes: e.target.value }))
                    }
                    placeholder="เช่น fleet-pm/old-rate-2025"
                    className="h-8 w-full rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 font-mono text-xs text-slate-100"
                  />
                </div>
              </div>

              <div className="flex min-h-[170px] flex-1 flex-col">
                <label className="mb-1 block text-[11px] font-medium text-slate-300">
                  เนื้อหาข้อเท็จจริง (รองรับ Markdown และลิงก์เชื่อมโยง [[ชื่อโน้ตอื่น]])
                </label>
                <textarea
                  value={wikiForm.content}
                  onChange={(e) =>
                    setWikiForm((f) => ({ ...f, content: e.target.value }))
                  }
                  placeholder="สรุปข้อเท็จจริง ตัวเลขที่ยืนยันแล้ว หรือตารางอ้างอิงที่ต้องการให้บอทจำ..."
                  className="min-h-[150px] w-full flex-1 resize-y rounded-lg border border-slate-700/80 bg-slate-900/90 p-3 text-xs leading-relaxed text-slate-100 focus:border-cyan-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setWikiFormMode("closed")}
                  className="h-8 rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs font-medium text-slate-300 hover:text-slate-100"
                >
                  ยกเลิก
                </button>
                <button
                  type="button"
                  disabled={
                    saving ||
                    !wikiForm.title.trim() ||
                    !wikiForm.content.trim()
                  }
                  onClick={() => void handleSaveWikiForm()}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-40"
                >
                  {saving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  บันทึกเข้าสมองที่ 2
                </button>
              </div>
            </div>
          ) : loading && wikiNotes.length === 0 ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
              กำลังโหลดคลังความรู้ Wiki...
            </div>
          ) : wikiNotes.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-800 bg-slate-950/40 px-4 py-10 text-center">
              <Brain className="h-7 w-7 text-cyan-400/80" />
              <p className="text-sm font-semibold text-slate-200">
                {query || projectFilter || statusFilter
                  ? "ไม่พบโน้ตความรู้ Wiki ที่ตรงกับตัวกรอง"
                  : "ยังไม่มีโน้ตความรู้ในสมองที่ 2 (08-Knowledge-Wiki)"}
              </p>
              <p className="max-w-md text-xs leading-relaxed text-slate-400">
                กดปุ่ม “สร้างความรู้ Wiki” ด้านบน หรือเปิดแท็บ “บันทึก Note” เพื่อยกระดับโน้ตที่คุณเก็บไว้ให้กลายเป็นความรู้ที่บอทดึงไปใช้อ้างอิงอัตโนมัติได้ทันที
              </p>
            </div>
          ) : (
            <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-hidden md:grid-cols-12">
              {/* Left scrollable Wiki list */}
              <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto pr-1 md:col-span-4">
                {wikiNotes.map((w) => {
                  const active = selectedWiki?.id === w.id;
                  return (
                    <button
                      key={w.id}
                      type="button"
                      onClick={() => setSelectedWikiId(w.id)}
                      className={`rounded-lg border p-2.5 text-left transition-colors ${
                        active
                          ? "border-cyan-500/70 bg-cyan-950/35"
                          : "border-slate-800/80 bg-slate-950/50 hover:border-slate-700 hover:bg-slate-900/60"
                      }`}
                    >
                      <div className="line-clamp-2 text-xs font-bold leading-snug text-slate-100">
                        {w.title}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px]">
                        <span className="rounded bg-slate-800/90 px-1.5 py-0.2 font-mono text-slate-300">
                          {w.project}
                        </span>
                        <span
                          className={`inline-flex items-center gap-0.5 rounded border px-1.5 py-0.2 font-semibold ${
                            w.privacy_tier === "local_only"
                              ? "border-violet-500/40 bg-violet-950/50 text-violet-200"
                              : "border-sky-500/40 bg-sky-950/50 text-sky-200"
                          }`}
                        >
                          {w.privacy_tier === "local_only" ? (
                            <>
                              <Lock className="h-2.5 w-2.5" />
                              Local
                            </>
                          ) : (
                            <>
                              <Globe className="h-2.5 w-2.5" />
                              Cloud
                            </>
                          )}
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.2 font-medium ${
                            w.status === "verified"
                              ? "border-emerald-500/40 bg-emerald-950/50 text-emerald-300"
                              : w.status === "draft"
                                ? "border-amber-500/40 bg-amber-950/50 text-amber-300"
                                : "border-slate-700 bg-slate-900 text-slate-400"
                          }`}
                        >
                          {w.status === "verified"
                            ? "รับรองแล้ว"
                            : w.status === "draft"
                              ? "Draft"
                              : "เก่า"}
                        </span>
                      </div>
                      {w.excerpt && (
                        <p className="mt-1 line-clamp-2 text-[11px] text-slate-400">
                          {w.excerpt}
                        </p>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Right independent scrollable Wiki reader */}
              <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-950/55 md:col-span-8">
                {selectedWiki && (
                  <>
                    <div className="flex shrink-0 flex-wrap items-start justify-between gap-2 border-b border-slate-800/80 bg-slate-900/50 px-3.5 py-2.5">
                      <div className="min-w-0 flex-1">
                        <h4 className="text-sm font-bold text-slate-100">
                          {selectedWiki.title}
                        </h4>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                          <span className="rounded bg-slate-800 px-1.5 py-0.2 font-mono text-[10.5px] text-slate-200">
                            {selectedWiki.id}
                          </span>
                          <span className="rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.2 text-[10.5px] text-slate-300">
                            {WIKI_TYPE_LABELS[selectedWiki.type] ??
                              selectedWiki.type}
                          </span>
                          {selectedWiki.aliases.map((a) => (
                            <span
                              key={a}
                              className="rounded-full bg-cyan-950/50 px-2 py-0.2 text-[10px] text-cyan-300"
                            >
                              คำค้น: {a}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {selectedWiki.status !== "verified" && (
                          <button
                            type="button"
                            onClick={() =>
                              void handleQuickWikiStatus(selectedWiki, {
                                status: "verified",
                              })
                            }
                            className="inline-flex h-7 items-center gap-1 rounded-md bg-emerald-600 px-2.5 text-[11px] font-semibold text-white hover:bg-emerald-500"
                          >
                            <CheckCircle2 className="h-3 w-3" />
                            รับรองความรู้
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            void handleQuickWikiStatus(selectedWiki, {
                              privacy_tier:
                                selectedWiki.privacy_tier === "local_only"
                                  ? "cloud_safe"
                                  : "local_only",
                            })
                          }
                          className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-semibold ${
                            selectedWiki.privacy_tier === "local_only"
                              ? "border-violet-500/50 bg-violet-950/55 text-violet-200 hover:bg-violet-900/55"
                              : "border-sky-500/50 bg-sky-950/55 text-sky-200 hover:bg-sky-900/55"
                          }`}
                          title="สลับสิทธิ์การเข้าถึงระหว่างบอท Local-Only กับบอท Cloud"
                        >
                          {selectedWiki.privacy_tier === "local_only" ? (
                            <>
                              <Lock className="h-3 w-3" />
                              ล็อก Local-Only
                            </>
                          ) : (
                            <>
                              <Globe className="h-3 w-3" />
                              Cloud-Safe
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditWikiForm(selectedWiki)}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 text-[11px] font-medium text-slate-200 hover:border-cyan-500/60"
                        >
                          <Pencil className="h-3 w-3" />
                          แก้ไข
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopyText(
                              selectedWiki.id,
                              selectedWiki.title,
                              selectedWiki.content
                            )
                          }
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 text-[11px] font-medium text-slate-200 hover:border-cyan-500/60"
                        >
                          {copiedKey === selectedWiki.id ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-400" />
                              คัดลอกแล้ว
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              คัดลอก
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={deletingId === selectedWiki.id}
                          onClick={() => void handleDeleteWiki(selectedWiki)}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 text-[11px] font-medium text-slate-300 hover:border-rose-500/60 hover:text-rose-300 disabled:opacity-40"
                          title="ลบความรู้ Wiki นี้"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
                      {renderMarkdown(selectedWiki.content)}
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* ── VIEW 1B: SKILLS STUDIO (02-Custom-Skills + 03-Shared-Skills + Bot-Exclusive) */}
      {subTab === "skills" && (
        <>
          {skillFormMode !== "closed" ? (
            <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto rounded-xl border border-amber-500/40 bg-slate-950/75 p-3.5">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <span className="text-sm font-bold text-slate-100">
                  {skillFormMode === "create"
                    ? "สร้าง Skill วิธีทำ/ขั้นตอนใช้ซ้ำใหม่ (ซิงก์เข้า AI ทั้ง 4 ตัวอัตโนมัติ)"
                    : `แก้ไข Skill: ${skillForm.slug}`}
                </span>
                <button
                  type="button"
                  onClick={() => setSkillFormMode("closed")}
                  className="text-xs text-slate-400 hover:text-slate-100"
                >
                  ยกเลิก
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-300">
                    รหัสชื่อ Skill (slug ภาษาอังกฤษตัวเล็ก)
                  </label>
                  <input
                    type="text"
                    disabled={skillFormMode === "edit"}
                    value={skillForm.slug}
                    onChange={(e) =>
                      setSkillForm((f) => ({
                        ...f,
                        slug: e.target.value
                          .toLowerCase()
                          .replace(/[^a-z0-9_-]+/g, "-"),
                      }))
                    }
                    placeholder="เช่น rutos-vlan-failover-check"
                    className="h-8 w-full rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 font-mono text-xs text-slate-100 focus:border-amber-500 focus:outline-none disabled:opacity-60"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-300">
                    ประเภทการจัดเก็บ
                  </label>
                  <select
                    disabled={skillFormMode === "edit"}
                    value={skillForm.scope}
                    onChange={(e) =>
                      setSkillForm((f) => ({
                        ...f,
                        scope: e.target.value as SkillScope,
                      }))
                    }
                    className="h-8 w-full rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 text-xs text-slate-100 disabled:opacity-60"
                  >
                    <option value="custom">
                      Custom Skill (02-Custom-Skills · ใช้ได้ทุก AI)
                    </option>
                    <option value="shared">
                      Shared Skill (03-Shared-Skills · มาตรฐานกลาง)
                    </option>
                    {skillBots.length > 0 && (
                      <option value="bot_exclusive">
                        Bot-Exclusive (เฉพาะตัวบอท 1 ตัว)
                      </option>
                    )}
                  </select>
                </div>

                <div>
                  {skillForm.scope === "bot_exclusive" ? (
                    <>
                      <label className="mb-1 block text-[11px] font-medium text-slate-300">
                        ผูกเฉพาะตัวบอท
                      </label>
                      <select
                        disabled={skillFormMode === "edit"}
                        value={skillForm.owner_bot}
                        onChange={(e) =>
                          setSkillForm((f) => ({
                            ...f,
                            owner_bot: e.target.value,
                          }))
                        }
                        className="h-8 w-full rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 text-xs text-slate-100 disabled:opacity-60"
                      >
                        {skillBots.map((b) => (
                          <option key={b.slug} value={b.slug}>
                            @{b.slug} ({b.name})
                          </option>
                        ))}
                      </select>
                    </>
                  ) : (
                    <>
                      <label className="mb-1 block text-[11px] font-medium text-slate-300">
                        หมวดหมู่ในคลัง (Category)
                      </label>
                      <select
                        disabled={
                          skillFormMode === "edit" ||
                          skillForm.scope !== "custom"
                        }
                        value={
                          skillForm.scope === "custom"
                            ? skillForm.category
                            : "Shared"
                        }
                        onChange={(e) =>
                          setSkillForm((f) => ({
                            ...f,
                            category: e.target.value,
                          }))
                        }
                        className="h-8 w-full rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 text-xs text-slate-100 disabled:opacity-60"
                      >
                        {skillForm.scope !== "custom" ? (
                          <option value="Shared">
                            03-Shared-Skills (ใช้ร่วมกันทุกโปรเจกต์)
                          </option>
                        ) : (
                          skillCategories.map((cat) => (
                            <option key={cat} value={cat}>
                              {skillCategoryLabels[cat] ?? cat}
                            </option>
                          ))
                        )}
                      </select>
                    </>
                  )}
                </div>
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-300">
                  เงื่อนไขการเรียกใช้ (Trigger Description — บอก AI ว่าต้องหยิบ Skill นี้ขึ้นมาใช้เมื่อผู้ใช้สั่งเรื่องอะไร)
                </label>
                <input
                  type="text"
                  value={skillForm.description}
                  onChange={(e) =>
                    setSkillForm((f) => ({ ...f, description: e.target.value }))
                  }
                  placeholder="เช่น ขั้นตอนตั้งค่าและตรวจสอบ VLAN สำรองบนเราเตอร์ RutOS ใช้เมื่อผู้ใช้ต้องการสลับลิงก์สำรองหรือเช็กหน้างาน"
                  className="h-8 w-full rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 text-xs text-slate-100 focus:border-amber-500 focus:outline-none"
                />
              </div>

              <div className="flex min-h-[190px] flex-1 flex-col">
                <label className="mb-1 block text-[11px] font-medium text-slate-300">
                  คู่มือขั้นตอนและโค้ดแม่แบบ (Markdown Body ของ SKILL.md — ห้ามใส่รหัสผ่านหรือข้อมูลลับเฉพาะลูกค้า)
                </label>
                <textarea
                  value={skillForm.content}
                  onChange={(e) =>
                    setSkillForm((f) => ({ ...f, content: e.target.value }))
                  }
                  placeholder="เขียนขั้นตอนทีละข้อ สูตรคำนวณ หรือโครงสร้างคำสั่งแม่แบบที่นำไปใช้ซ้ำข้ามงานได้..."
                  className="min-h-[175px] w-full flex-1 resize-y rounded-lg border border-slate-700/80 bg-slate-900/90 p-3 font-mono text-xs leading-relaxed text-slate-100 focus:border-amber-500 focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-[11px] text-slate-400">
                  ระบบจะตรวจความปลอดภัย สแกนคีย์ลับ อัปเดตลิงก์ใน 00-Home และกระจายไฟล์เข้า Antigravity, OpenCode, Claude, Codex ให้อัตโนมัติ
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSkillFormMode("closed")}
                    className="h-8 rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs font-medium text-slate-300 hover:text-slate-100"
                  >
                    ยกเลิก
                  </button>
                  <button
                    type="button"
                    disabled={
                      saving ||
                      (skillFormMode === "create" && !skillForm.slug.trim()) ||
                      !skillForm.description.trim() ||
                      !skillForm.content.trim()
                    }
                    onClick={() => void handleSaveSkillForm()}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-40"
                  >
                    {saving ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Save className="h-3.5 w-3.5" />
                    )}
                    บันทึกเข้าคลัง Skills
                  </button>
                </div>
              </div>
            </div>
          ) : loading && skills.length === 0 ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-amber-400" />
              กำลังโหลดคลัง Skills...
            </div>
          ) : skills.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-800 bg-slate-950/40 px-4 py-10 text-center">
              <Wrench className="h-7 w-7 text-amber-400/80" />
              <p className="text-sm font-semibold text-slate-200">
                {query || skillScopeFilter || skillCategoryFilter
                  ? "ไม่พบ Skill ที่ตรงกับตัวกรอง"
                  : "ยังไม่มี Skill ในคลัง"}
              </p>
              <p className="max-w-md text-xs leading-relaxed text-slate-400">
                กดปุ่ม “สร้าง Skill” ด้านบนเพื่อบันทึกวิธีทำ ขั้นตอนมาตรฐาน หรือโค้ดแม่แบบที่ใช้ซ้ำข้ามหลายงาน
              </p>
            </div>
          ) : (
            <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-hidden md:grid-cols-12">
              {/* Left scrollable Skills list */}
              <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto pr-1 md:col-span-4">
                {skills.map((sk) => {
                  const active = selectedSkill?.id === sk.id;
                  const catLabel =
                    sk.scope === "custom"
                      ? skillCategoryLabels[sk.category] ?? sk.category
                      : sk.scope === "shared"
                        ? "Shared · 4 AI"
                        : `เฉพาะ @${sk.owner_bot}`;
                  return (
                    <button
                      key={sk.id}
                      type="button"
                      onClick={() => setSelectedSkillId(sk.id)}
                      className={`rounded-lg border p-2.5 text-left transition-colors ${
                        active
                          ? "border-cyan-500/70 bg-cyan-950/35"
                          : "border-slate-800/80 bg-slate-950/50 hover:border-slate-700 hover:bg-slate-900/60"
                      }`}
                    >
                      <div className="truncate font-mono text-xs font-bold text-slate-100">
                        {sk.slug}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px]">
                        <span
                          className={`rounded border px-1.5 py-0.2 font-medium ${
                            sk.scope === "custom"
                              ? "border-amber-500/40 bg-amber-950/45 text-amber-200"
                              : sk.scope === "shared"
                                ? "border-sky-500/40 bg-sky-950/45 text-sky-200"
                                : "border-emerald-500/40 bg-emerald-950/45 text-emerald-200"
                          }`}
                        >
                          {catLabel}
                        </span>
                        {sk.assigned_bots.length > 0 && (
                          <span className="rounded bg-slate-800/90 px-1.5 py-0.2 text-cyan-300">
                            {sk.assigned_bots.length === 1
                              ? `@${sk.assigned_bots[0]}`
                              : `${sk.assigned_bots.length} บอท`}
                          </span>
                        )}
                        {sk.extra_files_count > 0 && (
                          <span className="rounded bg-slate-800/80 px-1.5 py-0.2 text-slate-300">
                            +{sk.extra_files_count} ไฟล์
                          </span>
                        )}
                      </div>
                      {sk.description && (
                        <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-slate-400">
                          {sk.description}
                        </p>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Right independent scrollable Skill specification reader */}
              <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-950/55 md:col-span-8">
                {selectedSkill && (
                  <>
                    <div className="flex shrink-0 flex-wrap items-start justify-between gap-2 border-b border-slate-800/80 bg-slate-900/50 px-3.5 py-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="font-mono text-sm font-bold text-slate-100">
                            {selectedSkill.slug}
                          </h4>
                          <span
                            className={`rounded border px-1.5 py-0.2 text-[10.5px] font-semibold ${
                              selectedSkill.scope === "custom"
                                ? "border-amber-500/40 bg-amber-950/50 text-amber-200"
                                : selectedSkill.scope === "shared"
                                  ? "border-sky-500/40 bg-sky-950/50 text-sky-200"
                                  : "border-emerald-500/40 bg-emerald-950/50 text-emerald-200"
                            }`}
                          >
                            {selectedSkill.scope === "custom"
                              ? skillCategoryLabels[selectedSkill.category] ??
                                selectedSkill.category
                              : selectedSkill.scope === "shared"
                                ? "Shared Skill (4 AI)"
                                : `Bot-Exclusive (@${selectedSkill.owner_bot})`}
                          </span>
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                          <span className="rounded bg-slate-800 px-1.5 py-0.2 font-mono text-[10.5px] text-slate-300">
                            {selectedSkill.rel_path}
                          </span>
                          {selectedSkill.extra_files_count > 0 && (
                            <span className="rounded border border-slate-700/80 bg-slate-900 px-1.5 py-0.2 text-[10.5px] text-slate-300">
                              มีไฟล์สคริปต์/อ้างอิงประกอบ{" "}
                              {selectedSkill.extra_files_count} ไฟล์
                            </span>
                          )}
                          {selectedSkill.assigned_bots.map((botSlug) => (
                            <span
                              key={botSlug}
                              className="rounded-full bg-cyan-950/55 px-2 py-0.2 text-[10.5px] font-medium text-cyan-300"
                            >
                              @{botSlug}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditSkillForm(selectedSkill)}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 text-[11px] font-medium text-slate-200 hover:border-amber-500/60"
                        >
                          <Pencil className="h-3 w-3" />
                          แก้ไข
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleCopyText(
                              selectedSkill.id,
                              selectedSkill.slug,
                              `> เงื่อนไขเรียกใช้: ${selectedSkill.description}\n\n${selectedSkill.content}`
                            )
                          }
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 text-[11px] font-medium text-slate-200 hover:border-cyan-500/60"
                        >
                          {copiedKey === selectedSkill.id ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-400" />
                              คัดลอกแล้ว
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              คัดลอก
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={deletingId === selectedSkill.id}
                          onClick={() => void handleDeleteSkill(selectedSkill)}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 text-[11px] font-medium text-slate-300 hover:border-rose-500/60 hover:text-rose-300 disabled:opacity-40"
                          title="ลบ Skill นี้ออกจากคลัง"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    {selectedSkill.description && (
                      <div className="shrink-0 border-b border-slate-800/70 bg-amber-950/15 px-4 py-2 text-xs leading-relaxed text-slate-200">
                        <span className="font-semibold text-amber-300">
                          เงื่อนไขที่ AI เรียกใช้:{" "}
                        </span>
                        <span>{selectedSkill.description}</span>
                      </div>
                    )}

                    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
                      {renderMarkdown(selectedSkill.content)}
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* ── VIEW 2: SAVED NOTES (07-Saved-Notes — Display-Only + Edit + Promote) */}
      {subTab === "notes" && (
        <>
          {loading && notes.length === 0 ? (
            <div className="flex flex-1 items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-cyan-400" />
              กำลังโหลดคลัง Note...
            </div>
          ) : notes.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-800 bg-slate-950/40 px-4 py-10 text-center">
              <Bookmark className="h-7 w-7 text-slate-500" />
              <p className="text-sm font-semibold text-slate-200">
                {query || activeTag
                  ? "ไม่พบ Note ที่ตรงกับคำค้นหา"
                  : "ยังไม่มี Note ที่บันทึกไว้"}
              </p>
              <p className="max-w-md text-xs text-slate-400">
                เวลาอ่านคำตอบไหนที่ชอบในแท็บ “รายงานผลลัพธ์” กดปุ่ม “บันทึกความรู้ / Note” มุมขวาบนเพื่อเก็บลงคลังและซิงก์ไปอ่านบน Obsidian มือถือได้ทันที
              </p>
            </div>
          ) : (
            <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-hidden md:grid-cols-12">
              {/* Left scrollable note list */}
              <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto pr-1 md:col-span-4">
                {notes.map((n) => {
                  const active = selectedNote?.id === n.id;
                  return (
                    <button
                      key={n.id}
                      type="button"
                      onClick={() => {
                        setSelectedNoteId(n.id);
                        setEditingNoteId(null);
                      }}
                      className={`rounded-lg border p-2.5 text-left transition-colors ${
                        active
                          ? "border-cyan-500/70 bg-cyan-950/35"
                          : "border-slate-800/80 bg-slate-950/50 hover:border-slate-700 hover:bg-slate-900/60"
                      }`}
                    >
                      <div className="line-clamp-2 text-xs font-bold leading-snug text-slate-100">
                        {n.title}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px] text-slate-400">
                        <span className="font-mono">{n.created.slice(0, 10)}</span>
                        {n.project && (
                          <span className="rounded bg-slate-800/90 px-1.5 py-0.2 font-mono text-[10px]">
                            {n.project}
                          </span>
                        )}
                        {n.source_bot && (
                          <span className="text-cyan-300">@{n.source_bot}</span>
                        )}
                        {n.promoted_wiki_id && (
                          <span className="rounded border border-emerald-500/40 bg-emerald-950/50 px-1.5 py-0.2 text-[10px] font-semibold text-emerald-300">
                            เป็น Wiki แล้ว
                          </span>
                        )}
                      </div>
                      {n.excerpt && (
                        <p className="mt-1 line-clamp-2 text-[11px] text-slate-400">
                          {n.excerpt}
                        </p>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Right independent scrollable note reader / inline editor */}
              <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-950/55 md:col-span-8">
                {selectedNote && (
                  <>
                    <div className="flex shrink-0 flex-wrap items-start justify-between gap-2 border-b border-slate-800/80 bg-slate-900/50 px-3.5 py-2.5">
                      <div className="min-w-0 flex-1">
                        <h4 className="text-sm font-bold text-slate-100">
                          {selectedNote.title}
                        </h4>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                          <span className="font-mono">
                            {selectedNote.created.slice(0, 16).replace("T", " ")}
                          </span>
                          {selectedNote.project && (
                            <span className="rounded bg-slate-800 px-1.5 py-0.2 font-mono text-[10.5px]">
                              {selectedNote.project}
                            </span>
                          )}
                          {selectedNote.source_bot && (
                            <span className="text-cyan-300">
                              @{selectedNote.source_bot}
                            </span>
                          )}
                          {selectedNote.tags.map((t) => (
                            <span
                              key={t}
                              className="rounded-full bg-slate-800/80 px-2 py-0.2 text-[10px] text-slate-300"
                            >
                              #{t}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={promotingId === selectedNote.id}
                          onClick={() => void handlePromoteSavedNote(selectedNote)}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-cyan-500/50 bg-cyan-950/60 px-2.5 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-900/60 disabled:opacity-40"
                          title="สกัดหรือเปิดโน้ตนี้ในคลังสมองที่ 2 (08-Knowledge-Wiki) เพื่อให้บอทดึงไปใช้อ้างอิงได้"
                        >
                          {promotingId === selectedNote.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Sparkles className="h-3 w-3" />
                          )}
                          {selectedNote.promoted_wiki_id
                            ? "เปิดใน Wiki"
                            : "ยกระดับเป็น Wiki"}
                        </button>

                        {editingNoteId === selectedNote.id ? (
                          <button
                            type="button"
                            onClick={() => setEditingNoteId(null)}
                            className="inline-flex h-7 items-center rounded-md border border-slate-700 bg-slate-900 px-2 text-[11px] font-medium text-slate-300 hover:text-slate-100"
                          >
                            ยกเลิกแก้ไข
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => startEditSavedNote(selectedNote)}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 text-[11px] font-medium text-slate-200 hover:border-cyan-500/60"
                          >
                            <Pencil className="h-3 w-3" />
                            แก้ไข
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() =>
                            void handleCopyText(
                              selectedNote.id,
                              selectedNote.title,
                              selectedNote.content
                            )
                          }
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 text-[11px] font-medium text-slate-200 hover:border-cyan-500/60"
                        >
                          {copiedKey === selectedNote.id ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-400" />
                              คัดลอกแล้ว
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" />
                              คัดลอก
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={deletingId === selectedNote.id}
                          onClick={() => void handleDeleteNote(selectedNote)}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 text-[11px] font-medium text-slate-300 hover:border-rose-500/60 hover:text-rose-300 disabled:opacity-40"
                          title="ลบ Note นี้"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>

                    {editingNoteId === selectedNote.id ? (
                      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3.5">
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <div>
                            <label className="mb-1 block text-[11px] font-medium text-slate-300">
                              หัวข้อ Note
                            </label>
                            <input
                              type="text"
                              value={editNoteForm.title}
                              onChange={(e) =>
                                setEditNoteForm((f) => ({
                                  ...f,
                                  title: e.target.value,
                                }))
                              }
                              className="h-8 w-full rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 text-xs text-slate-100"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-medium text-slate-300">
                              แท็ก (คั่นด้วย ,)
                            </label>
                            <input
                              type="text"
                              value={editNoteForm.tagsText}
                              onChange={(e) =>
                                setEditNoteForm((f) => ({
                                  ...f,
                                  tagsText: e.target.value,
                                }))
                              }
                              className="h-8 w-full rounded-lg border border-slate-700/80 bg-slate-900/90 px-2.5 text-xs text-slate-100"
                            />
                          </div>
                        </div>

                        <textarea
                          value={editNoteForm.content}
                          onChange={(e) =>
                            setEditNoteForm((f) => ({
                              ...f,
                              content: e.target.value,
                            }))
                          }
                          className="min-h-[200px] w-full flex-1 resize-y rounded-lg border border-slate-700/80 bg-slate-900/90 p-3 text-xs leading-relaxed text-slate-100 focus:border-cyan-500 focus:outline-none"
                        />

                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingNoteId(null)}
                            className="h-8 rounded-lg border border-slate-700 bg-slate-900 px-3 text-xs font-medium text-slate-300"
                          >
                            ยกเลิก
                          </button>
                          <button
                            type="button"
                            disabled={
                              saving ||
                              !editNoteForm.title.trim() ||
                              !editNoteForm.content.trim()
                            }
                            onClick={() => void handleSaveEditedNote()}
                            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-40"
                          >
                            {saving ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Save className="h-3.5 w-3.5" />
                            )}
                            บันทึกการแก้ไข
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
                        {renderMarkdown(selectedNote.content)}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* ── VIEW 3: MOBILE INBOX QUEUE (05-Mobile-Inbox) ─────────────────── */}
      {subTab === "inbox" && (
        <>
          {inboxItems.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-800 bg-slate-950/40 px-4 py-10 text-center">
              <Smartphone className="h-7 w-7 text-slate-500" />
              <p className="text-sm font-semibold text-slate-200">
                ไม่มีงานค้างในกล่องสั่งงานจากมือถือ (05-Mobile-Inbox)
              </p>
              <p className="max-w-md text-xs leading-relaxed text-slate-400">
                เวลาจดไอเดียหรือสั่งงานด่วนในแอป Obsidian บน iPhone ลงโฟลเดอร์ 05-Mobile-Inbox แล้วซิงก์กลับมา โน้ตจะปรากฏที่นี่เพื่อให้ดึงเข้าช่องสั่งงาน @bot ได้ในคลิกเดียว
              </p>
            </div>
          ) : (
            <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-hidden md:grid-cols-12">
              <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto pr-1 md:col-span-4">
                {inboxItems.map((item) => {
                  const active = selectedInbox?.filename === item.filename;
                  return (
                    <button
                      key={item.filename}
                      type="button"
                      onClick={() => setSelectedInboxFile(item.filename)}
                      className={`rounded-lg border p-2.5 text-left transition-colors ${
                        active
                          ? "border-cyan-500/70 bg-cyan-950/35"
                          : "border-slate-800/80 bg-slate-950/50 hover:border-slate-700 hover:bg-slate-900/60"
                      }`}
                    >
                      <div className="line-clamp-2 text-xs font-bold leading-snug text-slate-100">
                        {item.title}
                      </div>
                      <div className="mt-1 font-mono text-[10px] text-slate-400">
                        {item.filename}
                      </div>
                      {item.excerpt && (
                        <p className="mt-1 line-clamp-2 text-[11px] text-slate-400">
                          {item.excerpt}
                        </p>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-slate-800 bg-slate-950/55 md:col-span-8">
                {selectedInbox && (
                  <>
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-900/50 px-3.5 py-2.5">
                      <div>
                        <h4 className="text-sm font-bold text-slate-100">
                          {selectedInbox.title}
                        </h4>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                          {selectedInbox.filename}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {onLoadInboxToComposer && (
                          <button
                            type="button"
                            onClick={() => onLoadInboxToComposer(selectedInbox)}
                            className="inline-flex h-7 items-center gap-1 rounded-md bg-cyan-600 px-2.5 text-[11px] font-semibold text-white hover:bg-cyan-500"
                          >
                            ดึงเข้าช่องสั่งงาน
                            <ArrowUpRight className="h-3 w-3" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleArchiveInbox(selectedInbox)}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 text-[11px] font-medium text-slate-300 hover:border-emerald-500/50 hover:text-emerald-300"
                        >
                          <Check className="h-3 w-3" />
                          เก็บเข้า Processed
                        </button>
                      </div>
                    </div>
                    <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
                      {renderMarkdown(selectedInbox.content)}
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
