/**
 * Client- & Server-Safe Cross-Team Product Handoff Brief Generator.
 * NO node:fs import — safe for both browser and server runtimes.
 */

/** True when the text carries privacy markers (office-ops / redacted / metadata-only). */
export function isRedactedOrPrivateText(text?: string | null): boolean {
  return Boolean(text && /\[office-ops\]|\[REDACTED|\bmetadata[ -]only\b|\boffice-ops\b/i.test(text));
}

/**
 * Builds a concise Thai Product Handoff Brief (single multi-segment prompt
 * <= 900 chars, Quick Dispatch ready) — or a strict Metadata-Only block when
 * the source is a private/confidential project.
 */
export function buildCrossTeamHandoffBrief(input: {
  sourceLabel: string;
  targetBotSlug: string;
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

  return `@${slug} [ใบส่งมอบงานข้ามทีมจาก ${input.sourceLabel}${projectNote}] | 1) สิ่งที่เพิ่งพัฒนาเสร็จ: ${cleanTitle}${filesNote} | 2) สรุปผลการทำงาน/QA: ${cleanSummary} | 3) กฎเหล็ก Zero-Hallucination: ใช้เฉพาะข้อเท็จจริงที่ระบุ ห้ามเคลมฟีเจอร์เกินจริง | 4) โจทย์สำหรับทีมคุณ: ช่วยแปลงเป็นจุดขายคุณค่าธุรกิจ 3 มุมมอง + ร่างข้อความเปิดตัวสั้นกระชับให้เลือก`;
}