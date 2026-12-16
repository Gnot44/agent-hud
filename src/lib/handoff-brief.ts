/**
 * Client- & Server-Safe Cross-Team Product Handoff Brief Generator.
 * NO node:fs import — safe for both browser and server runtimes.
 */

/** True when the text carries privacy markers (office-ops / redacted / metadata-only). */
export function isRedactedOrPrivateText(text?: string | null): boolean {
  return Boolean(text && /\[office-ops\]|\[REDACTED|\bmetadata[ -]only\b|\boffice-ops\b/i.test(text));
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

/** Phase F: Clause-4 task wording tailored per target department (Marketing stays byte-identical). */
function handoffClauseForTeam(team: string): string {
  switch (team) {
    case "marketing":
      return "ช่วยแปลงเป็นจุดขายคุณค่าธุรกิจ 3 มุมมอง + ร่างข้อความเปิดตัวสั้นกระชับให้เลือก";
    case "office":
      return "ช่วยเตรียมร่างอีเมล/เอกสารแจ้งลูกค้าแบบ Draft-Only (ห้ามกด Send เองเด็ดขาด รอผู้ใช้อนุมัติขั้นสุดท้าย) โดยสรุปประเด็นสำคัญและแนบลิงก์ผลงานให้ครบถ้วน";
    case "engineering":
      return "ช่วยดำเนินการปรับปรุงโค้ด/ฟังก์ชันตามรายละเอียดด้านบน พร้อมรันตรวจความถูกต้องเบื้องต้น";
    case "qa":
      return "ช่วยตรวจสอบคุณภาพและรันชุดทดสอบแบบ Read-Only ตามรายการเปลี่ยนแปลงด้านบน";
    default:
      return "ช่วยดำเนินการต่อในส่วนรับผิดชอบของแผนกคุณตามข้อมูลจริงด้านบน และสรุปผลลัพธ์เพื่อรอผู้ใช้อนุมัติ";
  }
}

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
}): string {
  const slug = input.targetBotSlug.replace(/^@/, "").trim() || "marketing-strategist";

  // STRICT PRIVACY GUARD: never leak content from private/redacted sources.
  if (
    input.isPrivate === true ||
    isRedactedOrPrivateText(input.projectName) ||
    isRedactedOrPrivateText(input.featureTitle) ||
    isRedactedOrPrivateText(input.technicalSummary)
  ) {
    return `@${slug} [Cross-Team Handoff — ข้อมูลต้นทางเป็นโปรเจกต์ชั้นความลับ (Metadata-Only) ระบบจึงไม่ดึงเนื้อหาอัตโนมัติ กรุณาพิมพ์เฉพาะประเด็นที่อนุญาตให้เปิดเผยต่อด้านล่าง]: `;
  }

  const cleanTitle = input.featureTitle.replace(/\s+/g, " ").trim() || "(ไม่มีชื่อฟีเจอร์)";
  const cleanSummary = (input.technicalSummary ?? "").replace(/\s+/g, " ").trim() || "(ไม่มีสรุปเทคนิค)";
  const filesNote =
    typeof input.filesChanged === "number" && input.filesChanged > 0 ? ` (แก้ ${input.filesChanged} ไฟล์)` : "";
  const projectNote = input.projectName ? ` (${input.projectName})` : "";
  const targetTeam =
    (typeof input.targetTeam === "string" && input.targetTeam.trim()) ||
    inferHandoffTargetTeam(slug);

  return `@${slug} [ใบส่งมอบงานข้ามทีมจาก ${input.sourceLabel}${projectNote}] | 1) สิ่งที่เพิ่งพัฒนาเสร็จ: ${cleanTitle}${filesNote} | 2) สรุปผลการทำงาน/QA: ${cleanSummary} | 3) กฎเหล็ก Zero-Hallucination: ใช้เฉพาะข้อเท็จจริงที่ระบุ ห้ามเคลมฟีเจอร์เกินจริง | 4) โจทย์สำหรับทีมคุณ: ${handoffClauseForTeam(targetTeam)}`;
}