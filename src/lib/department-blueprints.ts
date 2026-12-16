/**
 * Phase E — Dynamic Custom Departments, Department Blueprints & Command/Strategy Architect.
 * Client-safe: NO node:* imports — usable from browser components and API routes alike.
 */

import { isRedactedOrPrivateText } from "@/lib/handoff-brief";

// ── Core teams (Phase D legacy — visuals must stay byte-identical) ──────────
export const CORE_TEAM_IDS = ["command", "engineering", "office", "marketing"] as const;
export type CoreTeamId = (typeof CORE_TEAM_IDS)[number];

export function isCoreTeamId(id: string): id is CoreTeamId {
  return (CORE_TEAM_IDS as readonly string[]).includes(id);
}

export type DepartmentHat = "antenna" | "hardhat" | "glasses" | "headset" | "beret" | "crown";
export type DepartmentProp = "tablet" | "wrench" | "clipboard" | "slate" | "coffee" | "megaphone";
export type DepartmentMemoryPolicy = "persistent" | "capped" | "zero_memory";

const TEAM_ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/**
 * Normalizes a free-form department string into a safe slug:
 * trim → lowercase → whitespace runs to `-` → strip invalid chars/edges →
 * validate `^[a-z0-9][a-z0-9_-]{0,31}$` → reject the reserved `all` zone.
 * Returns `''` when invalid so callers can fall back to heuristics.
 */
export function normalizeTeamId(raw?: string | null): string {
  const slug = (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9_-]/g, "")
    .replace(/^[-_]+/, "")
    .replace(/[-_]+$/, "");
  if (!slug || slug === "all") return "";
  return TEAM_ID_RE.test(slug) ? slug : "";
}

// ── Blueprint specs ──────────────────────────────────────────────────────────
export interface RecommendedSkillSpec {
  slug: string;
  title: string;
  summary: string;
}

export interface RecommendedBotSpec {
  slug: string;
  name: string;
  description: string;
  role: string;
  scope: string;
  style: string;
  hat: DepartmentHat;
  color: string;
  localOnly: boolean;
  memoryPolicy: DepartmentMemoryPolicy;
  suggestedSkills: string[];
}

export interface DepartmentBlueprint {
  id: string;
  /** English department label (also the base for the 3D rug label). */
  label: string;
  /** Emoji badge shown in UI pills, e.g. "💛 Accounting". */
  badge: string;
  thaiName: string;
  color: string;
  hat: DepartmentHat;
  /** 3D prop this department's pods hold (legacy PropType union). */
  prop: DepartmentProp;
  /** Department-level default: whether its bots should stay local-only. */
  localOnlyDefault: boolean;
  /** Thai: why this department matters in the 3D workshop. */
  whyImportant: string;
  /** Thai: 3 key strengths. */
  keyStrengths: string[];
  /** Thai/English handoff chain example. */
  handoffFlow: string;
  recommendedBots: RecommendedBotSpec[];
  recommendedSkills: RecommendedSkillSpec[];
}

export const DEPARTMENT_BLUEPRINTS: DepartmentBlueprint[] = [
  {
    id: "accounting",
    label: "Accounting",
    badge: "💛 Accounting",
    thaiName: "แผนกบัญชีและการเงิน",
    color: "#eab308",
    hat: "glasses",
    prop: "clipboard",
    localOnlyDefault: true,
    whyImportant:
      "งานบัญชี ภาษี และต้นทุนเป็นข้อมูลการเงินที่อ่อนไหวที่สุดขององค์กร จึงต้องรันบนโมเดลในเครื่อง (Local-Only) เท่านั้น",
    keyStrengths: [
      "ตรวจ 3-Way Match (PO/GRN/Invoice) และคัดกรองข้อยกเว้นก่อนจ่าย/รับชำระ",
      "คำนวณภาษีหัก ณ ที่จ่าย และร่าง PND/e-Tax พร้อมหลักฐานตรวจสอบ",
      "วิเคราะห์กำไร ขาดทุน กระแสเงินสด และ ROI แบบบาทต่อเงิน",
    ],
    handoffFlow:
      "Office/Sales (PO & Invoice) => Accounting (3-Way Match & Tax Draft) => Command (Human Approval)",
    recommendedBots: [
      {
        slug: "ap-ar-invoice-controller",
        name: "AP/AR Invoice Controller",
        description: "Three-way match and invoice exception triage for AP/AR.",
        role: "Match PO/GRN/invoice, flag exceptions, and draft tax-compliant corrections.",
        scope: "Read-only against ledgers; drafts only — never posts entries without human approval.",
        style: "Baht-first, checklist bullets, Thai/English mixed.",
        hat: "glasses",
        color: "#eab308",
        localOnly: true,
        memoryPolicy: "persistent",
        suggestedSkills: ["ap-ar-three-way-reconciliation", "thai-tax-invoice-wht-audit"],
      },
      {
        slug: "thai-tax-wht-specialist",
        name: "Thai Tax & WHT Specialist",
        description: "Thai withholding tax, PND drafting, and e-Tax audit prep.",
        role: "Compute WHT, draft PND filings, and prepare e-Tax audit evidence checklists.",
        scope: "Advisory drafts only; final filings always require human accountant approval.",
        style: "Cites Thai tax rule IDs; zero speculation.",
        hat: "glasses",
        color: "#eab308",
        localOnly: true,
        memoryPolicy: "persistent",
        suggestedSkills: ["thai-tax-invoice-wht-audit"],
      },
      {
        slug: "project-cost-roi-analyst",
        name: "Project Cost & ROI Analyst",
        description: "Project margin, cash-flow, and Baht-first ROI analysis.",
        role: "Distills cost sheets and quotations into margin/cashflow/ROI briefs.",
        scope: "Evidence-based analysis from provided sheets only; zero hallucinated figures.",
        style: "Baht-first ROI framing with explicit assumptions.",
        hat: "glasses",
        color: "#eab308",
        localOnly: true,
        memoryPolicy: "persistent",
        suggestedSkills: ["b2b-project-margin-cashflow"],
      },
    ],
    recommendedSkills: [
      {
        slug: "thai-tax-invoice-wht-audit",
        title: "Thai Tax, Invoice & WHT Audit",
        summary: "ตรวจใบกำกับภาษี/ภาษีหัก ณ ที่จ่าย และเตรียมหลักฐาน e-Tax",
      },
      {
        slug: "ap-ar-three-way-reconciliation",
        title: "AP/AR Three-Way Reconciliation",
        summary: "จับคู่ PO/GRN/Invoice และชี้ข้อยกเว้นก่อนจ่าย/รับชำระ",
      },
      {
        slug: "b2b-project-margin-cashflow",
        title: "B2B Project Margin & Cashflow",
        summary: "วิเคราะห์กำไร กระแสเงินสด และ ROI แบบบาทต่อเงิน",
      },
    ],
  },
  {
    id: "sales",
    label: "Sales",
    badge: "🧡 Sales",
    thaiName: "แผนกขายและพัฒนาธุรกิจ B2B",
    color: "#f97316",
    hat: "headset",
    prop: "megaphone",
    localOnlyDefault: false,
    whyImportant:
      "งานขายต้องการข้อมูลตลาดและคู่แข่งแบบเรียลไทม์จากคลาวด์ได้ แต่ข้อมูลลูกค้าและราคาต้องผ่าน Human Gate เสมอ",
    keyStrengths: [
      "ขุดหาและให้คะแนน Lead B2B จากแหล่งข้อมูลสาธารณะ",
      "ร่างข้อเสนอ/ใบเสนอราคาพร้อม ROI แบบบาทต่อเงิน",
      "จัดการข้อโต้แย้งและตามปิดดีลอย่างเป็นระบบ",
    ],
    handoffFlow: "Marketing (Leads) => Sales (Proposal & Follow-up) => Accounting (Quotation & Tax)",
    recommendedBots: [
      {
        slug: "b2b-lead-prospector",
        name: "B2B Lead Prospector",
        description: "Finds and qualifies Thai B2B leads from public sources.",
        role: "Prospects Thai B2B accounts, scores fit, and drafts outreach briefs.",
        scope: "Public-source research only; never scrapes private or personal data.",
        style: "Concise lead sheets with fit score and next action.",
        hat: "headset",
        color: "#f97316",
        localOnly: false,
        memoryPolicy: "persistent",
        suggestedSkills: ["thai-b2b-account-prospecting"],
      },
      {
        slug: "solution-proposal-architect",
        name: "Solution Proposal Architect",
        description: "Turns requirements into Baht-first proposals and quotations.",
        role: "Drafts solution proposals, quotations, and ROI sections for B2B deals.",
        scope: "Works from approved briefs; pricing always confirmed by human before send.",
        style: "Thai B2B proposal tone; Baht-first, honest ROI.",
        hat: "headset",
        color: "#f97316",
        localOnly: false,
        memoryPolicy: "persistent",
        suggestedSkills: ["baht-roi-proposal-quotation-draft", "thai-b2b-account-prospecting"],
      },
      {
        slug: "deal-followup-closer",
        name: "Deal Follow-up Closer",
        description: "Tracks follow-ups, objections, and next steps until close.",
        role: "Manages follow-up cadence, objection handling, and close plans.",
        scope: "CRM-style tracking only; no commitments without human approval.",
        style: "Action-oriented next-step bullets with dates.",
        hat: "headset",
        color: "#f97316",
        localOnly: false,
        memoryPolicy: "persistent",
        suggestedSkills: ["objection-handling-battlecard"],
      },
    ],
    recommendedSkills: [
      {
        slug: "thai-b2b-account-prospecting",
        title: "Thai B2B Account Prospecting",
        summary: "ขุดหาและให้คะแนน Lead B2B จากแหล่งข้อมูลสาธารณะ",
      },
      {
        slug: "baht-roi-proposal-quotation-draft",
        title: "Baht ROI Proposal & Quotation Draft",
        summary: "ร่างข้อเสนอ/ใบเสนอราคาพร้อม ROI แบบบาทต่อเงิน",
      },
      {
        slug: "objection-handling-battlecard",
        title: "Objection Handling Battlecard",
        summary: " Responses สำหรับข้อโต้แย้งยอดฮิตก่อนปิดดีล",
      },
    ],
  },
  {
    id: "hr",
    label: "People & HR",
    badge: "💜 People & HR",
    thaiName: "แผนกบุคคลและวัฒนธรรมองค์กร (PDPA)",
    color: "#a855f7",
    hat: "headset",
    prop: "coffee",
    localOnlyDefault: true,
    whyImportant:
      "ข้อมูลพนักงานและข้อมูลส่วนบุคคลอ่อนไหวต่อ PDPA — บอทต้องรันในเครื่องและจำกัดความจำอย่างเคร่งครัด",
    keyStrengths: [
      "สร้าง JD/เกณฑ์สมรรถนะและสรุปผลคัดกรองผู้สมัครอย่างมีหลักฐาน",
      "ตอบนโยบาย HR และ Onboarding ที่ปลอดภัยต่อ PDPA",
      "สรุปวัฒนธรรมองค์กรและ Engagement แบบไม่เปิดเผยตัวตน",
    ],
    handoffFlow: "Command (Headcount Req) => HR (Screening & Policy) => Office (Onboarding Docs)",
    recommendedBots: [
      {
        slug: "talent-jd-screener",
        name: "Talent & JD Screener",
        description: "Builds JDs, competency rubrics, and screening summaries.",
        role: "Drafts JD/competency rubrics and summarizes candidate fit evidence.",
        scope: "PDPA-sensitive: local-only model; candidate data capped memory only.",
        style: "Evidence-based screening notes; no bias, no personal opinions.",
        hat: "headset",
        color: "#a855f7",
        localOnly: true,
        memoryPolicy: "capped",
        suggestedSkills: ["jd-competency-rubric-builder"],
      },
      {
        slug: "hr-policy-onboarding-guide",
        name: "HR Policy & Onboarding Guide",
        description: "Answers HR policy questions and runs PDPA-safe onboarding.",
        role: "Explains HR policies and guides onboarding checklists per PDPA.",
        scope: "Policy Q&A and checklists only; no personnel record access.",
        style: "Clear policy citations; step-by-step checklists.",
        hat: "headset",
        color: "#a855f7",
        localOnly: true,
        memoryPolicy: "persistent",
        suggestedSkills: ["pdpa-safe-onboarding-playbook"],
      },
    ],
    recommendedSkills: [
      {
        slug: "jd-competency-rubric-builder",
        title: "JD & Competency Rubric Builder",
        summary: "สร้าง JD/เกณฑ์สมรรถนะที่ผ่าน PDPA",
      },
      {
        slug: "pdpa-safe-onboarding-playbook",
        title: "PDPA-Safe Onboarding Playbook",
        summary: "Onboarding ที่ไม่เก็บข้อมูลส่วนเกินและขอความยินยอมถูกต้อง",
      },
    ],
  },
  {
    id: "procurement",
    label: "Procurement",
    badge: "💚 Procurement",
    thaiName: "แผนกจัดซื้อและซัพพลายเชน",
    color: "#14b8a6",
    hat: "hardhat",
    prop: "slate",
    localOnlyDefault: false,
    whyImportant:
      "ราคา Vendor และข้อมูล BOM เป็นความลับเชิงพาณิชย์ ควรเปรียบเทียบและวิเคราะห์ภายในองค์กรเท่านั้น",
    keyStrengths: [
      "เปรียบเทียบใบเสนอราคา Vendor แบบตารางเมทริกซ์พร้อม TCO/SLA",
      "ติดตาม Leadtime, EOL และความเสี่ยงซัพพลายของ BOM",
      "สรุปข้อเสนอก่อนส่งต่อ Human Approval เสมอ",
    ],
    handoffFlow: "Engineering (BOM Spec) => Procurement (RFQ & Comparison) => Accounting (PO & Payment)",
    recommendedBots: [
      {
        slug: "vendor-rfq-comparator",
        name: "Vendor RFQ Comparator",
        description: "Compares vendor quotations in a decision-ready matrix.",
        role: "Builds quotation comparison matrices with TCO and SLA notes.",
        scope: "Comparison drafts only; award decisions require human approval.",
        style: "Matrix tables, Baht totals, explicit assumptions.",
        hat: "hardhat",
        color: "#14b8a6",
        localOnly: false,
        memoryPolicy: "persistent",
        suggestedSkills: ["vendor-quotation-comparison-matrix"],
      },
      {
        slug: "bom-leadtime-tracker",
        name: "BOM Leadtime Tracker",
        description: "Tracks BOM components, leadtimes, and supply risks.",
        role: "Monitors BOM leadtimes, EOL alerts, and mitigation options.",
        scope: "Internal BOM data; share commercially sensitive parts via handoff brief only.",
        style: "Risk-ranked bullets with dates and owners.",
        hat: "hardhat",
        color: "#14b8a6",
        localOnly: false,
        memoryPolicy: "persistent",
        suggestedSkills: ["hardware-bom-leadtime-risk"],
      },
    ],
    recommendedSkills: [
      {
        slug: "vendor-quotation-comparison-matrix",
        title: "Vendor Quotation Comparison Matrix",
        summary: "เปรียบเทียบใบเสนอราคาแบบเมทริกซ์พร้อม TCO/SLA",
      },
      {
        slug: "hardware-bom-leadtime-risk",
        title: "Hardware BOM Leadtime Risk",
        summary: "ติดตาม Leadtime/EOL และความเสี่ยงซัพพลายของ BOM",
      },
    ],
  },
  {
    id: "legal",
    label: "Legal & PDPA",
    badge: "💙 Legal & PDPA",
    thaiName: "แผนกกฎหมาย สัญญา และ PDPA",
    color: "#6366f1",
    hat: "glasses",
    prop: "tablet",
    localOnlyDefault: true,
    whyImportant:
      "สัญญา NDA และข้อมูลส่วนบุคคลเป็นความลับสูงสุด — บอททุกตัวต้อง Zero-Memory และรันในเครื่องเท่านั้น",
    keyStrengths: [
      "รีวิวข้อสัญญา TOS/SLA/NDA และทำ Redline พร้อมข้ออ้างอิง",
      "ตรวจ PDPA Data Flow และช่องว่าง Compliance ของ DLT",
      "สรุปความเสี่ยงข้อกฎหมายแบบ Severity-first",
    ],
    handoffFlow: "Sales/Office (Draft Contract) => Legal (Clause Review & Redline) => Command (Human Approval)",
    recommendedBots: [
      {
        slug: "contract-clause-reviewer",
        name: "Contract Clause Reviewer",
        description: "Reviews TOS/SLA/NDA clauses and drafts redlines.",
        role: "Flags risky clauses, proposes redlines, and cites legal grounds.",
        scope: "Zero-memory: no contract text persisted; review only, never signs.",
        style: "Clause-by-clause risk notes with severity.",
        hat: "glasses",
        color: "#6366f1",
        localOnly: true,
        memoryPolicy: "zero_memory",
        suggestedSkills: ["b2b-tor-sla-risk-redline"],
      },
      {
        slug: "pdpa-dlt-compliance-officer",
        name: "PDPA & DLT Compliance Officer",
        description: "Audits PDPA data flows and DLT compliance posture.",
        role: "Maps personal-data flows and checks PDPA/DLT compliance gaps.",
        scope: "Zero-memory: no personal data persisted; advisory only.",
        style: "Compliance checklists with rule references.",
        hat: "glasses",
        color: "#6366f1",
        localOnly: true,
        memoryPolicy: "zero_memory",
        suggestedSkills: ["thai-pdpa-data-flow-audit"],
      },
    ],
    recommendedSkills: [
      {
        slug: "b2b-tor-sla-risk-redline",
        title: "B2B TOR/SLA Risk Redline",
        summary: "รีวิวข้อสัญญาและทำ Redline พร้อมข้ออ้างอิงกฎหมาย",
      },
      {
        slug: "thai-pdpa-data-flow-audit",
        title: "Thai PDPA Data-Flow Audit",
        summary: "แผนผังการไหลของข้อมูลส่วนบุคคลและช่องว่าง Compliance",
      },
    ],
  },
  {
    id: "support",
    label: "Support",
    badge: "🩵 Support",
    thaiName: "แผนกดูแลลูกค้าและซัพพอร์ตเทคนิค",
    color: "#06b6d4",
    hat: "headset",
    prop: "clipboard",
    localOnlyDefault: false,
    whyImportant:
      "งานซัพพอร์ตต้องการความเร็วและ SOP ที่สม่ำเสมอ ใช้โมเดลคลาวด์ได้ แต่ห้ามส่งข้อมูลลูกค้าออกนอกเครื่อง",
    keyStrengths: [
      "จัดลำดับ Incident/Ticket ตามความรุนแรงและ SLA",
      "กลั่น FAQ และ SOP จาก Runbook และ Ticket ที่ปิดแล้ว",
      "ร่างคำตอบแรกเชิงเห็นอกเห็นใจและตรวจสอบได้",
    ],
    handoffFlow: "Customer (Ticket) => Support (Triage & SOP) => Engineering (Bug Fix)",
    recommendedBots: [
      {
        slug: "tier1-ticket-triager",
        name: "Tier-1 Ticket Triager",
        description: "Triages tickets by severity and SLA, drafts first responses.",
        role: "Classifies incidents, assigns priority, and drafts first-line responses.",
        scope: "No customer PII in prompts; drafts only — human sends.",
        style: "Empathetic, concise, SLA-aware.",
        hat: "headset",
        color: "#06b6d4",
        localOnly: false,
        memoryPolicy: "persistent",
        suggestedSkills: ["incident-triage-sla-response"],
      },
      {
        slug: "sop-runbook-curator",
        name: "SOP & Runbook Curator",
        description: "Distills FAQs and runbooks into living SOPs.",
        role: "Curates SOPs from resolved tickets and keeps runbooks current.",
        scope: "Internal knowledge only; zero customer data.",
        style: "Step-by-step SOP bullets with verification steps.",
        hat: "headset",
        color: "#06b6d4",
        localOnly: false,
        memoryPolicy: "persistent",
        suggestedSkills: ["customer-faq-sop-distiller"],
      },
    ],
    recommendedSkills: [
      {
        slug: "incident-triage-sla-response",
        title: "Incident Triage & SLA Response",
        summary: "จัดลำดับ Incident ตามความรุนแรงและ SLA",
      },
      {
        slug: "customer-faq-sop-distiller",
        title: "Customer FAQ & SOP Distiller",
        summary: "กลั่น FAQ/SOP จาก Ticket ที่ปิดแล้วเป็นเอกสารเป็นระบบ",
      },
    ],
  },
];

// ── Visual themes (exact legacy values for the 4 core teams) ────────────────
export interface DepartmentVisualTheme {
  id: string;
  badge: string;
  label: string;
  rugLabel: string;
  color: string;
  hat: DepartmentHat;
  prop: DepartmentProp;
  rugFillPastel: string;
  rugFillDark: string;
  rugBorder: string;
  rugInk: string;
  pillCls: string;
}

const CORE_THEMES: Record<CoreTeamId, DepartmentVisualTheme> = {
  command: {
    id: "command",
    badge: "🩵 Command",
    label: "Command & Strategy",
    rugLabel: "COMMAND & STRATEGY",
    color: "#38bdf8",
    hat: "crown",
    prop: "tablet",
    rugFillPastel: "rgba(125, 211, 252, 0.58)",
    rugFillDark: "rgba(56,189,248,0.18)",
    rugBorder: "#0284C7",
    rugInk: "#0C4A6E",
    pillCls: "border-cyan-500/40 bg-cyan-950/50 text-cyan-300",
  },
  engineering: {
    id: "engineering",
    badge: "🧡 Engineering",
    label: "Engineering & QA",
    rugLabel: "ENGINEERING & QA",
    color: "#fb923c",
    hat: "hardhat",
    prop: "wrench",
    rugFillPastel: "rgba(253, 186, 116, 0.60)",
    rugFillDark: "rgba(251,146,60,0.18)",
    rugBorder: "#EA580C",
    rugInk: "#9A3412",
    pillCls: "border-amber-500/40 bg-amber-950/50 text-amber-300",
  },
  office: {
    id: "office",
    badge: "💚 Office",
    label: "Executive & Office",
    rugLabel: "EXECUTIVE & OFFICE",
    color: "#34d399",
    hat: "headset",
    prop: "coffee",
    rugFillPastel: "rgba(110, 231, 183, 0.58)",
    rugFillDark: "rgba(52,211,153,0.18)",
    rugBorder: "#059669",
    rugInk: "#065F46",
    pillCls: "border-emerald-500/40 bg-emerald-950/50 text-emerald-300",
  },
  marketing: {
    id: "marketing",
    badge: "🩷 Marketing",
    label: "Marketing & Creative",
    rugLabel: "MARKETING & CREATIVE",
    color: "#f472b6",
    hat: "beret",
    prop: "megaphone",
    rugFillPastel: "rgba(249, 168, 212, 0.58)",
    rugFillDark: "rgba(244,114,182,0.18)",
    rugBorder: "#DB2777",
    rugInk: "#9D174D",
    pillCls: "border-pink-500/40 bg-pink-950/50 text-pink-200",
  },
};

// Literal Tailwind classes per blueprint (JIT-safe — never built dynamically).
const BLUEPRINT_PILL_CLS: Record<string, string> = {
  accounting: "border-yellow-500/40 bg-yellow-950/50 text-yellow-300",
  sales: "border-orange-500/40 bg-orange-950/50 text-orange-300",
  hr: "border-purple-500/40 bg-purple-950/50 text-purple-300",
  procurement: "border-teal-500/40 bg-teal-950/50 text-teal-300",
  legal: "border-indigo-500/40 bg-indigo-950/50 text-indigo-300",
  support: "border-cyan-500/40 bg-cyan-950/50 text-cyan-300",
};

// Deterministic 6-pastel fallback palette for arbitrary custom departments.
const FALLBACK_PALETTES: Array<{
  color: string;
  pillCls: string;
  hat: DepartmentHat;
  prop: DepartmentProp;
}> = [
  { color: "#f9a8d4", pillCls: "border-pink-400/40 bg-pink-950/50 text-pink-200", hat: "beret", prop: "megaphone" },
  { color: "#c4b5fd", pillCls: "border-violet-400/40 bg-violet-950/50 text-violet-200", hat: "glasses", prop: "clipboard" },
  { color: "#93c5fd", pillCls: "border-blue-400/40 bg-blue-950/50 text-blue-200", hat: "headset", prop: "tablet" },
  { color: "#6ee7b7", pillCls: "border-emerald-400/40 bg-emerald-950/50 text-emerald-200", hat: "antenna", prop: "coffee" },
  { color: "#fcd34d", pillCls: "border-amber-400/40 bg-amber-950/50 text-amber-200", hat: "hardhat", prop: "wrench" },
  { color: "#fda4af", pillCls: "border-rose-400/40 bg-rose-950/50 text-rose-200", hat: "crown", prop: "slate" },
];

function hashString(input: string): number {
  let h = 5381;
  for (let i = 0; i < input.length; i += 1) {
    h = ((h << 5) + h + input.charCodeAt(i)) >>> 0;
  }
  return h;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!m) return { r: 148, g: 163, b: 184 }; // slate-400 fallback
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

function rgba(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function darken(hex: string, amount: number): string {
  const { r, g, b } = hexToRgb(hex);
  const f = (v: number): string =>
    Math.round(Math.max(0, v * (1 - amount)))
      .toString(16)
      .padStart(2, "0");
  return `#${f(r)}${f(g)}${f(b)}`;
}

function titleCase(slug: string): string {
  if (!slug) return "Custom Team";
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * Resolves the full visual theme for any department id:
 * core teams (exact legacy visuals) → blueprint teams → deterministic
 * pastel fallback for ANY arbitrary custom slug. Honors a valid 6-digit hex
 * `customColor` and a `customLabel` override when provided.
 */
export function getDepartmentTheme(
  teamId: string,
  customColor?: string,
  customLabel?: string
): DepartmentVisualTheme {
  const id = normalizeTeamId(teamId);
  const validCustomColor =
    typeof customColor === "string" && /^#[0-9a-fA-F]{6}$/.test(customColor.trim())
      ? customColor.trim()
      : null;
  const trimmedLabel = typeof customLabel === "string" ? customLabel.trim().slice(0, 40) : "";

  const core = isCoreTeamId(id) ? CORE_THEMES[id] : undefined;
  if (core) {
    return {
      ...core,
      id,
      badge: trimmedLabel || core.badge,
      label: trimmedLabel || core.label,
      rugLabel: (trimmedLabel || core.label).toUpperCase(),
      color: validCustomColor ?? core.color,
    };
  }

  const blueprint = id ? DEPARTMENT_BLUEPRINTS.find((b) => b.id === id) : undefined;
  let base: {
    badge: string;
    label: string;
    color: string;
    hat: DepartmentHat;
    prop: DepartmentProp;
    pillCls: string;
  };
  if (blueprint) {
    base = {
      badge: blueprint.badge,
      label: blueprint.label,
      color: blueprint.color,
      hat: blueprint.hat,
      prop: blueprint.prop,
      pillCls: BLUEPRINT_PILL_CLS[blueprint.id] ?? FALLBACK_PALETTES[0].pillCls,
    };
  } else {
    const palette = FALLBACK_PALETTES[hashString(id || "team") % FALLBACK_PALETTES.length];
    const titled = titleCase(id);
    base = {
      badge: `🏢 ${titled}`,
      label: titled,
      color: palette.color,
      hat: palette.hat,
      prop: palette.prop,
      pillCls: palette.pillCls,
    };
  }

  const color = validCustomColor ?? base.color;
  const label = trimmedLabel || base.label;
  return {
    id,
    badge: trimmedLabel || base.badge,
    label,
    rugLabel: label.toUpperCase(),
    color,
    hat: base.hat,
    prop: base.prop,
    rugFillPastel: rgba(color, 0.55),
    rugFillDark: rgba(color, 0.18),
    rugBorder: darken(color, 0.35),
    rugInk: darken(color, 0.55),
    pillCls: base.pillCls,
  };
}

// ── Command & Strategy Architect consult prompt ──────────────────────────────

/**
 * Builds a compact Thai 5-point Department Architect evaluation brief
 * (~850 chars, hard cap 1100). Prefixes `@critic ` when targeting the Critic
 * advisor. Sanitizes `businessGoal` / `departmentLabel` to
 * `[Metadata-Only Context]` when they carry privacy markers (office-ops).
 */
export function buildDepartmentConsultPrompt(input: {
  departmentId: string;
  departmentLabel?: string;
  businessGoal?: string;
  existingTeams?: string[];
  existingBots?: string[];
  targetAdvisor?: "critic" | "chief";
}): string {
  const id = normalizeTeamId(input.departmentId);
  const blueprint = id ? DEPARTMENT_BLUEPRINTS.find((b) => b.id === id) : undefined;
  const theme = getDepartmentTheme(id || input.departmentId);

  const sanitize = (text: string | undefined, fallback: string, max: number): string => {
    const trimmed = (text ?? "").replace(/\s+/g, " ").trim();
    if (!trimmed) return fallback;
    if (isRedactedOrPrivateText(trimmed)) return "[Metadata-Only Context]";
    return trimmed.slice(0, max);
  };

  const goal = sanitize(input.businessGoal, "—", 180);
  const label = sanitize(input.departmentLabel, theme.label, 60);
  const teams =
    (input.existingTeams ?? [])
      .map((t) => normalizeTeamId(t))
      .filter(Boolean)
      .slice(0, 6)
      .join(", ") || "—";
  const bots =
    (input.existingBots ?? [])
      .map((b) => b.trim())
      .filter(Boolean)
      .slice(0, 6)
      .join(", ") || "—";

  const botLines = blueprint
    ? blueprint.recommendedBots.map((b) => `${b.slug} (${b.name})`).join("; ")
    : "ยังไม่มีบอทสำเร็จรูป — ให้เสนอ 1-2 บอทที่เหมาะกับแผนกนี้";
  const skillSlugs = blueprint
    ? blueprint.recommendedSkills.map((s) => s.slug).join(", ")
    : "—";
  const why =
    blueprint?.whyImportant ??
    "ยังไม่มี Blueprints สำหรับแผนกนี้ — ประเมินจากชื่อแผนกและเป้าหมายธุรกิจ";
  const flow = blueprint?.handoffFlow ?? "ให้เสนอกระแสส่งต่อที่เหมาะกับทีมที่มีอยู่";

  const prompt = [
    `[Department Architect] ประเมินการเปิดแผนกใหม่: "${label}" (slug: ${id || "custom"})`,
    `1) เป้าหมายธุรกิจ: ${goal}`,
    `2) ความสำคัญ: ${why}`,
    `3) บอทที่แนะนำ: ${botLines}`,
    `4) Skill ที่แนะนำ: ${skillSlugs}`,
    `5) กระแสส่งต่อ: ${flow} | ทีมปัจจุบัน: ${teams} | บอทปัจจุบัน: ${bots}`,
    `ตอบภาษาไทยกระชับ 5 หัวข้อตามลำดับ + ความเสี่ยง 1-2 ข้อ + ลำดับการเปิดใช้งาน (Bot ก่อน → Skill หลัง)`,
    // " \n" join keeps tokens space-separated when the brief is pasted into a
    // single-line input (newlines collapse) — never "accounting)1)".
  ].join(" \n");

  return input.targetAdvisor === "critic" ? `@critic ${prompt}` : prompt;
}