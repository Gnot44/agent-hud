/**
 * Client- & Server-Safe Cross-Team Product Handoff Brief Generator.
 * NO node:fs import — safe for both browser and server runtimes.
 */

/** True when the text carries privacy markers (office-ops / redacted / metadata-only). */
export function isRedactedOrPrivateText(text?: string | null): boolean {
  return Boolean(text && /\[office-ops\]|\[REDACTED|\bmetadata[ -]only\b|\boffice-ops\b/i.test(text));
}

/** Pulls -WorkingDirectory (double/single-quoted or bare token) out of a task payload. */
const WORKING_DIR_RE = /-WorkingDirectory\s+(?:"([^"]+)"|'([^']+)'|(\S+))/i;

/**
 * Strips OpenCode CLI banners, collector noise, and tool-echo lines from a
 * bot's stdout so cross-team handoffs carry the substantive answer/conclusions
 * (favoring the tail up to `maxChars`, default 520 chars so full briefs stay <= 900 chars).
 */
export function extractCleanReplySummary(
  rawText?: string | null,
  maxChars = 520
): string {
  if (!rawText || typeof rawText !== "string") return "";
  const lines = rawText
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter(
      (ln) =>
        ln.length > 0 &&
        !/^[-=_*#~:\s]{5,}$/.test(ln) &&
        !/^Delegating Task to AIVA/i.test(ln) &&
        !/^\[AGENT HUD\]/i.test(ln) &&
        !/^\[agent-hud\] Watching transcript:/i.test(ln) &&
        !ln.includes("DEP0190") &&
        !ln.includes("trace-deprecation") &&
        !/^>\s+\S+\s+·/.test(ln) &&
        !/^(?:→|✱|⚙|\$|←)\s/.test(ln)
    );
  const collapsed = lines.join(" ").replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  if (collapsed.length <= maxChars) return collapsed;
  return `...${collapsed.slice(-(maxChars - 3)).trim()}`;
}

/**
 * 1-Click Cross-Team Handoff: parses a Work Order row into handoff context.
 * `[project] feature` titles split cleanly; untagged CLI tasks derive the project
 * from the -WorkingDirectory argument. When `replyOutput` (from completion
 * telemetry) is supplied, it wins over the input `command_payload` so reverse
 * handoffs (`Marketing -> @qa -> @content-copywriter`) pass the actual answer.
 * Private/redacted sources never leak content.
 */
export function parseTaskHandoffContext(
  task: {
    title: string;
    executor: string;
    command_payload?: string | null;
    bot_id?: string | null;
  },
  replyOutput?: string | null
): {
  projectName: string | null;
  featureTitle: string;
  technicalSummary: string;
  workingDirHint: string | null;
  isPrivate: boolean;
} {
  const isPrivate =
    isRedactedOrPrivateText(task.title) ||
    isRedactedOrPrivateText(task.command_payload) ||
    isRedactedOrPrivateText(replyOutput);

  let projectName: string | null = null;
  let featureTitle: string;

  const tagged = task.title.match(/^\s*\[([^\]]+)\]\s*([\s\S]*)$/);
  if (tagged) {
    projectName = tagged[1].trim().toLowerCase() === "opencode" ? null : tagged[1].trim();
    featureTitle = tagged[2].trim() || task.title.trim();
  } else {
    featureTitle = task.title.trim() || "(ไม่มีชื่อฟีเจอร์)";
  }

  // Working-dir hint is extracted even for tagged titles (gated on privacy only).
  let workingDirHint: string | null = null;
  const payload = task.command_payload ?? "";
  if (!isPrivate && payload.trim()) {
    const m = payload.match(WORKING_DIR_RE);
    const rawDir = m ? (m[1] || m[2] || m[3] || "").trim() : "";
    if (rawDir) {
      workingDirHint = rawDir;
      if (!tagged) {
        projectName = rawDir.split(/[\\/]+/).filter(Boolean).pop() ?? null;
      }
    }
  }

  const cleanedReply = !isPrivate ? extractCleanReplySummary(replyOutput, 520) : "";

  let technicalSummary: string;
  if (isPrivate) {
    technicalSummary = "";
  } else if (cleanedReply) {
    technicalSummary = cleanedReply;
  } else if (payload.trim()) {
    technicalSummary = payload.replace(/\s+/g, " ").trim().slice(0, 180);
  } else if (task.executor === "aiva_chief") {
    technicalSummary =
      "งานวางแผน/เอกสารจาก AIVA CHIEF เสร็จสมบูรณ์ (ตรวจสอบไฟล์ล่าสุดในโฟลเดอร์โปรเจกต์)";
  } else {
    technicalSummary = featureTitle;
  }

  return { projectName, featureTitle, technicalSummary, workingDirHint, isPrivate };
}

/** Phase F: infers the target department from the bot slug when not given explicitly. */
export function inferHandoffTargetTeam(slug: string): string {
  const s = slug.toLowerCase();
  if (/secretary|office|inbox|calendar/.test(s)) return "office";
  if (/market|content|copy|slide|visual|creative/.test(s)) return "marketing";
  if (/acct|invoice|tax|cost/.test(s)) return "accounting";
  if (/qa|audit/.test(s)) return "qa";
  if (/critic/.test(s)) return "critic";
  if (/builder|aiva|eng/.test(s)) return "engineering";
  return "other";
}

/** True when a handoff to @qa originates from a business/marketing/office team or asks product/spec questions. */
function isInquiryOrNonEngHandoff(ctx?: {
  sourceLabel?: string | null;
  summary?: string | null;
}): boolean {
  const src = (ctx?.sourceLabel ?? "").toLowerCase();
  if (
    /market|content|copy|slide|visual|creative|secretary|office|inbox|calendar|sales|acct|invoice|tax|cost|hr|legal|support/.test(
      src
    )
  ) {
    return true;
  }
  const text = ctx?.summary ?? "";
  return /\?|คำถาม|ขอข้อมูล|ค้นหาข้อมูล|สเปก|ฟีเจอร์ที่มีจริง|สำรวจตลาด/.test(text);
}

/** Phase F + Round 11: Clause-4 task wording tailored per target department (Marketing stays byte-identical). */
function handoffClauseForTeam(
  team: string,
  ctx?: { sourceLabel?: string | null; summary?: string | null }
): string {
  switch (team) {
    case "marketing":
      return "ช่วยแปลงเป็นจุดขายคุณค่าธุรกิจ 3 มุมมอง + ร่างข้อความเปิดตัวสั้นกระชับให้เลือก";
    case "office":
      return "ช่วยเตรียมร่างอีเมล/เอกสารแจ้งลูกค้าแบบ Draft-Only (ห้ามกด Send เองเด็ดขาด รอผู้ใช้อนุมัติขั้นสุดท้าย) โดยสรุปประเด็นสำคัญและแนบลิงก์ผลงานให้ครบถ้วน";
    case "engineering":
      return "ช่วยดำเนินการปรับปรุงโค้ด/ฟังก์ชันตามรายละเอียดด้านบน พร้อมรันตรวจความถูกต้องเบื้องต้น";
    case "qa":
      return isInquiryOrNonEngHandoff(ctx)
        ? "ช่วยค้นเอกสาร (README/AGENTS/สเปก) และโค้ดในโฟลเดอร์โปรเจกต์แบบ Read-Only (ห้ามแก้ไฟล์และไม่ต้องรันเทสต์โค้ด) เพื่อดึงข้อเท็จจริงมาตอบคำถามด้านบนให้ครบถ้วน"
        : "ช่วยตรวจแบบ Read-Only (ห้ามแก้ไฟล์): หากต้นทางถามข้อมูลสินค้า/สเปกให้ค้นเอกสารและโค้ดในโปรเจกต์มาตอบตามจริง หากเป็นงานแก้โค้ดให้ตรวจคุณภาพและรันชุดทดสอบตามรายการด้านบน";
    default:
      return "ช่วยดำเนินการต่อในส่วนรับผิดชอบของแผนกคุณตามข้อมูลจริงด้านบน และสรุปผลลัพธ์เพื่อรอผู้ใช้อนุมัติ";
  }
}

const MAX_HANDOFF_BRIEF_CHARS = 900;

/**
 * Builds a concise Thai Product Handoff Brief (single multi-segment prompt
 * <= 900 chars, Quick Dispatch ready) — or a strict Metadata-Only block when
 * the source is a private/confidential project.
 */
export function buildCrossTeamHandoffBrief(input: {
  sourceLabel: string;
  targetBotSlug: string;
  targetTeam?: string | null;
  projectName?: string | null;
  featureTitle: string;
  technicalSummary?: string | null;
  filesChanged?: number | null;
  isPrivate?: boolean;
  isLocalTainted?: boolean;
  targetModelIsLocal?: boolean;
}): string {
  const slug = input.targetBotSlug.replace(/^@/, "").trim() || "marketing-strategist";

  // 4-PATH TAINT SEAL (Path C): never leak content tainted by a LOCAL-ONLY Wiki note to a Cloud bot!
  if (input.isLocalTainted === true && input.targetModelIsLocal === false) {
    return `@${slug} [Cross-Team Handoff — ภารกิจต้นทางมีการอ้างอิงความรู้ชั้นความลับ (🔒 Local-Only Wiki) ระบบจึงบล็อกการส่งเนื้อหาอัตโนมัติไปยังบอทที่ใช้โมเดล Cloud กรุณาเลือกบอท Local หรือพิมพ์เฉพาะข้อมูลสาธารณะด้วยตนเองด้านล่าง]: `;
  }

  // STRICT PRIVACY GUARD: never leak content from private/redacted sources.
  if (
    input.isPrivate === true ||
    isRedactedOrPrivateText(input.projectName) ||
    isRedactedOrPrivateText(input.featureTitle) ||
    isRedactedOrPrivateText(input.technicalSummary)
  ) {
    return `@${slug} [Cross-Team Handoff — ข้อมูลต้นทางเป็นโปรเจกต์ชั้นความลับ (Metadata-Only) ระบบจึงไม่ดึงเนื้อหาอัตโนมัติ กรุณาพิมพ์เฉพาะประเด็นที่อนุญาตให้เปิดเผยต่อด้านล่าง]: `;
  }

  const cleanTitle = (input.featureTitle.replace(/\s+/g, " ").trim() || "(ไม่มีชื่อฟีเจอร์)").slice(
    0,
    140
  );
  let cleanSummary =
    (input.technicalSummary ?? "").replace(/\s+/g, " ").trim() || "(ไม่มีสรุปเทคนิค)";
  const filesNote =
    typeof input.filesChanged === "number" && input.filesChanged > 0 ? ` (แก้ ${input.filesChanged} ไฟล์)` : "";
  const projectNote = input.projectName ? ` (${input.projectName})` : "";
  const targetTeam =
    (typeof input.targetTeam === "string" && input.targetTeam.trim()) ||
    inferHandoffTargetTeam(slug);
  const clause4 = handoffClauseForTeam(targetTeam, {
    sourceLabel: input.sourceLabel,
    summary: `${cleanTitle} ${cleanSummary}`,
  });

  const prefix = `@${slug} [ใบส่งมอบงานข้ามทีมจาก ${input.sourceLabel}${projectNote}] | 1) สิ่งที่เพิ่งพัฒนาเสร็จ: ${cleanTitle}${filesNote} | 2) สรุปผลการทำงาน/QA: `;
  const suffix = ` | 3) กฎเหล็ก Zero-Hallucination: ใช้เฉพาะข้อเท็จจริงที่ระบุ ห้ามเคลมฟีเจอร์เกินจริง | 4) โจทย์สำหรับทีมคุณ: ${clause4}`;
  const budget = MAX_HANDOFF_BRIEF_CHARS - prefix.length - suffix.length;
  if (budget > 12 && cleanSummary.length > budget) {
    cleanSummary = `...${cleanSummary.slice(-(budget - 3)).trim()}`;
  }

  return `${prefix}${cleanSummary}${suffix}`;
}

const CLAUSE_2_MARKER = "| 2) สรุปผลการทำงาน/QA: ";
const CLAUSE_3_MARKER = " | 3) กฎเหล็ก Zero-Hallucination:";
const CLAUSE_4_MARKER = "| 4) โจทย์สำหรับทีมคุณ: ";

/**
 * Rewrites BOTH the leading `@<slug>` mention AND Clause 4 (`4) โจทย์สำหรับทีมคุณ: ...`)
 * when the operator clicks a different `@bot` chip after prefilling a Cross-Team Handoff Brief.
 */
export function rewriteHandoffTarget(
  promptText: string,
  newTargetSlug: string,
  targetTeam?: string | null
): string {
  const slug = newTargetSlug.replace(/^@/, "").trim();
  if (!slug || !promptText) return promptText;
  const m = promptText.match(/^@([\w-]+)([\s\S]*)$/);
  if (!m) return promptText;
  let rest = m[2];
  if (rest.includes("[ใบส่งมอบงานข้ามทีมจาก") && rest.includes(CLAUSE_4_MARKER)) {
    const idx = rest.lastIndexOf(CLAUSE_4_MARKER);
    if (idx >= 0) {
      let head = rest.slice(0, idx);
      const srcMatch = head.match(/\[ใบส่งมอบงานข้ามทีมจาก\s+([^\]]+)\]/);
      const resolvedTeam =
        (typeof targetTeam === "string" && targetTeam.trim()) ||
        inferHandoffTargetTeam(slug);
      const clause4 = handoffClauseForTeam(resolvedTeam, {
        sourceLabel: srcMatch ? srcMatch[1] : null,
        summary: head,
      });
      const candidateLen = 1 + slug.length + head.length + CLAUSE_4_MARKER.length + clause4.length;
      if (candidateLen > MAX_HANDOFF_BRIEF_CHARS) {
        const c2 = head.indexOf(CLAUSE_2_MARKER);
        const c3 = head.indexOf(CLAUSE_3_MARKER, c2 >= 0 ? c2 : 0);
        if (c2 >= 0 && c3 > c2 + CLAUSE_2_MARKER.length) {
          const summaryStart = c2 + CLAUSE_2_MARKER.length;
          const curSummary = head.slice(summaryStart, c3);
          const overflow = candidateLen - MAX_HANDOFF_BRIEF_CHARS;
          const budget = curSummary.length - overflow;
          if (budget > 12) {
            const trimmed = `...${curSummary.slice(-(budget - 3)).trim()}`;
            head = `${head.slice(0, summaryStart)}${trimmed}${head.slice(c3)}`;
          }
        }
      }
      rest = `${head}${CLAUSE_4_MARKER}${clause4}`;
    }
  }
  return `@${slug}${rest}`;
}