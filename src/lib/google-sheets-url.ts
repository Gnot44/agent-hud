/**
 * Client- & Server-Safe Google Sheets URL detector and parser (zero node:* imports).
 */

export interface ParsedGoogleSheetLink {
  rawUrl: string;
  sheetId: string;
  gid: string;
  csvExportUrl: string;
}

const GSHEET_URL_GLOBAL_RE =
  /https:\/\/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]{15,80})(?:\/[^\s)"'<>`]*)?/gi;

/**
 * Extracts up to `maxLinks` distinct Google Sheets URLs explicitly pasted by
 * the user, normalizing each into its official CSV export endpoint.
 */
export function extractGoogleSheetLinks(
  text?: string | null,
  maxLinks = 3
): ParsedGoogleSheetLink[] {
  if (!text || typeof text !== "string") return [];
  const out: ParsedGoogleSheetLink[] = [];
  const seen = new Set<string>();
  GSHEET_URL_GLOBAL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = GSHEET_URL_GLOBAL_RE.exec(text)) !== null) {
    const rawUrl = m[0].replace(/[.,;!?]+$/, "");
    const sheetId = m[1];
    const gidMatch = rawUrl.match(/[?&#]gid=(\d{1,15})/i);
    const gid = gidMatch ? gidMatch[1] : "0";
    const dedupKey = `${sheetId}:${gid}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    out.push({
      rawUrl,
      sheetId,
      gid,
      csvExportUrl: `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/export?format=csv&gid=${encodeURIComponent(gid)}`,
    });
    if (out.length >= maxLinks) break;
  }
  return out;
}
