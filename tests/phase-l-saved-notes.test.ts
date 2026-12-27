import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  NOTES_INDEX_FILE,
  deleteSavedNote,
  listSavedNotes,
  saveNoteToVault,
} from "../src/lib/notes-vault";

describe("Phase L — Saved Notes Vault Library (Obsidian-Ready)", () => {
  let tmpNotesDir: string;
  let prevNotesRoot: string | undefined;

  beforeEach(() => {
    tmpNotesDir = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-notes-"));
    prevNotesRoot = process.env.AGENT_HUD_NOTES_ROOT;
    process.env.AGENT_HUD_NOTES_ROOT = tmpNotesDir;
  });

  afterEach(() => {
    if (prevNotesRoot === undefined) delete process.env.AGENT_HUD_NOTES_ROOT;
    else process.env.AGENT_HUD_NOTES_ROOT = prevNotesRoot;
    try {
      fs.rmSync(tmpNotesDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  });

  it("saves Markdown notes with YAML frontmatter, rebuilds Obsidian WikiLink index, and supports search + tag filtering", () => {
    const r1 = saveNoteToVault({
      title: "GM 40% ทำไมต้องหาร 0.60",
      content: "ต้นทุน 1,075 บาท หาร 0.60 = 1,792 บาท → GM 40.0%",
      tags: ["fleet-pm", "pricing"],
      source_bot: "cost-pricing-analyst",
      project: "fleet-pm",
    });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;

    const r2 = saveNoteToVault({
      title: "แนวทางทำสไลด์ขายงาน",
      content: "เริ่มจาก Pain Point ลูกค้าแล้วค่อยโชว์ ROI",
      tags: ["marketing"],
      source_bot: "marketing-strategist",
      project: "fleet-pm",
    });
    expect(r2.ok).toBe(true);

    // Index file contains Obsidian WikiLinks
    const indexPath = path.join(tmpNotesDir, NOTES_INDEX_FILE);
    expect(fs.existsSync(indexPath)).toBe(true);
    const indexMd = fs.readFileSync(indexPath, "utf-8");
    expect(indexMd).toContain(`[[${r1.note.id}|GM 40% ทำไมต้องหาร 0.60]]`);

    // Search by keyword
    const byQuery = listSavedNotes({ query: "0.60" });
    expect(byQuery.notes).toHaveLength(1);
    expect(byQuery.notes[0].title).toBe("GM 40% ทำไมต้องหาร 0.60");

    // Filter by tag
    const byTag = listSavedNotes({ tag: "marketing" });
    expect(byTag.notes).toHaveLength(1);
    expect(byTag.notes[0].title).toBe("แนวทางทำสไลด์ขายงาน");

    // Delete & path traversal rejection
    expect(deleteSavedNote("../escape").ok).toBe(false);
    expect(deleteSavedNote(r1.note.id).ok).toBe(true);
    expect(listSavedNotes().notes).toHaveLength(1);
  });

  it("blocks saving notes containing API keys or secret tokens", () => {
    const res = saveNoteToVault({
      title: "Leaked key test",
      content: "My key is sk-proj-abcdefghijklmnopqrstuvwxyz123456",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe("secret_detected_in_note");
    }
  });
});
