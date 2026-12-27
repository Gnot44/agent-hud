import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { extractGoogleSheetLinks } from "../src/lib/google-sheets-url";
import {
  extractXlsxPreview,
  resolveVerifiedAttachmentPath,
  saveUploadedAttachment,
} from "../src/lib/attachments";
import {
  clearDispatchDedupCache,
  executeDispatch,
} from "../src/lib/dispatch-runner";
import {
  setMissionTurnExecutorForTest,
  waitForMission,
  type MissionTurnInput,
} from "../src/lib/mission-runner";
import { POST as postAttachments } from "../src/app/api/attachments/route";
import { POST as postDispatch } from "../src/app/api/dispatch/route";
import { POST as postBot } from "../src/app/api/bots/route";

const GATEWAY_SECRET = "c3d4e5f60718293a4b5c6d7e8f90a1b2".repeat(2);

/** Minimal valid ZIP writer (deflate method 8) for testing pure-Node .xlsx extraction. */
function buildMiniZip(entries: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf-8");
    const rawBuf = Buffer.from(entry.content, "utf-8");
    const compBuf = zlib.deflateRawSync(rawBuf);

    const localHdr = Buffer.alloc(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(0, 6);
    localHdr.writeUInt16LE(8, 8); // deflate
    localHdr.writeUInt32LE(0, 10);
    localHdr.writeUInt32LE(0, 14);
    localHdr.writeUInt32LE(compBuf.length, 18);
    localHdr.writeUInt32LE(rawBuf.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);

    const cdHdr = Buffer.alloc(46);
    cdHdr.writeUInt32LE(0x02014b50, 0);
    cdHdr.writeUInt16LE(20, 4);
    cdHdr.writeUInt16LE(20, 6);
    cdHdr.writeUInt16LE(0, 8);
    cdHdr.writeUInt16LE(8, 10);
    cdHdr.writeUInt32LE(0, 12);
    cdHdr.writeUInt32LE(0, 16);
    cdHdr.writeUInt32LE(compBuf.length, 20);
    cdHdr.writeUInt32LE(rawBuf.length, 24);
    cdHdr.writeUInt16LE(nameBuf.length, 28);
    cdHdr.writeUInt16LE(0, 30);
    cdHdr.writeUInt16LE(0, 32);
    cdHdr.writeUInt16LE(0, 34);
    cdHdr.writeUInt16LE(0, 36);
    cdHdr.writeUInt32LE(0, 38);
    cdHdr.writeUInt32LE(offset, 42);

    localParts.push(localHdr, nameBuf, compBuf);
    cdParts.push(cdHdr, nameBuf);
    offset += localHdr.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

describe("Round 12 — File/Screenshot Attachments, Pure-Node .xlsx Reader & Google Sheets URL Support", () => {
  let tmpRoot: string;
  let wsDir: string;
  let prevEnv: Record<string, string | undefined>;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "orbit-attach-"));
    wsDir = path.join(
      process.cwd(),
      "data",
      `.test-ws-attach-${process.pid}-${Date.now()}`
    );
    const keys = [
      "AGENT_HUD_DB",
      "AGENT_HUD_BOTS_ROOT",
      "AI_KNOWLEDGE_VAULT",
      "AGENT_HUD_MEMORY_ROOT",
      "AGENT_HUD_PROVIDERS_FILE",
      "AGENT_HUD_PROJECTS_FILE",
      "HUD_LAN_MODE",
      "HUD_LAN_GATEWAY_SECRET",
    ];
    prevEnv = {};
    for (const k of keys) prevEnv[k] = process.env[k];

    fs.mkdirSync(path.join(tmpRoot, "bots"), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, "vault"), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, "memory"), { recursive: true });
    fs.mkdirSync(wsDir, { recursive: true });

    process.env.AGENT_HUD_DB = path.join(tmpRoot, "attach.db");
    process.env.AGENT_HUD_BOTS_ROOT = path.join(tmpRoot, "bots");
    process.env.AI_KNOWLEDGE_VAULT = path.join(tmpRoot, "vault");
    process.env.AGENT_HUD_MEMORY_ROOT = path.join(tmpRoot, "memory");
    process.env.AGENT_HUD_PROVIDERS_FILE = path.join(tmpRoot, "providers.json");
    process.env.AGENT_HUD_PROJECTS_FILE = path.join(tmpRoot, "projects.json");
    process.env.HUD_LAN_MODE = "1";
    process.env.HUD_LAN_GATEWAY_SECRET = GATEWAY_SECRET;
    clearDispatchDedupCache();
  });

  afterEach(() => {
    setMissionTurnExecutorForTest(null);
    clearDispatchDedupCache();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      fs.rmSync(wsDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("extracts Google Sheets URLs with gid and normalizes to official CSV export URLs", () => {
    const text =
      "ช่วยสำรวจตารางต้นทุนใน https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz123456/edit?gid=849201#gid=849201 และเทียบกับ https://docs.google.com/spreadsheets/d/9ZyXwVuTsRqPoNmLkJiHgFeDcBa654321/edit.";
    const links = extractGoogleSheetLinks(text);
    expect(links).toHaveLength(2);
    expect(links[0]).toEqual({
      rawUrl:
        "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz123456/edit?gid=849201#gid=849201",
      sheetId: "1AbCdEfGhIjKlMnOpQrStUvWxYz123456",
      gid: "849201",
      csvExportUrl:
        "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz123456/export?format=csv&gid=849201",
    });
    expect(links[1].gid).toBe("0");
  });

  it("extracts Thai & numeric cell rows from a real deflated .xlsx buffer without external deps", () => {
    const sst = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<sst>",
      "<si><t>รายการอุปกรณ์</t></si>",
      "<si><t>FOB (บาท)</t></si>",
      "<si><t>กล่อง AI Dashcam 4G</t></si>",
      "</sst>",
    ].join("");
    const sheet1 = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<worksheet><sheetData>",
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>',
      '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>2600</v></c></row>',
      "</sheetData></worksheet>",
    ].join("");
    const xlsxBuf = buildMiniZip([
      { name: "xl/sharedStrings.xml", content: sst },
      { name: "xl/worksheets/sheet1.xml", content: sheet1 },
    ]);

    const preview = extractXlsxPreview(xlsxBuf);
    expect(preview).toContain("| รายการอุปกรณ์ | FOB (บาท) |");
    expect(preview).toContain("| กล่อง AI Dashcam 4G | 2600 |");
  });

  it("enforces Desktop-only 403 on LAN, blocks executable extensions, writes pure-ASCII gitignored files, and rejects path traversal", async () => {
    const lanUpload = await postAttachments(
      new NextRequest("http://localhost:3000/api/attachments", {
        method: "POST",
        headers: { "x-hud-lan-gateway": GATEWAY_SECRET },
      })
    );
    expect(lanUpload.status).toBe(403);

    // Multipart POST without custom X-Orbit-Upload header must still be blocked (CSRF protection)
    const csrfFd = new FormData();
    csrfFd.set("working_dir", wsDir);
    csrfFd.append(
      "files",
      new File([Buffer.from("hello")], "note.txt", { type: "text/plain" })
    );
    const csrfBlocked = await postAttachments(
      new NextRequest("http://localhost:3000/api/attachments", {
        method: "POST",
        body: csrfFd,
      })
    );
    expect(csrfBlocked.status).toBe(403);

    // Multipart POST with X-Orbit-Upload: 1 on Desktop loopback succeeds with 200
    const okFd = new FormData();
    okFd.set("working_dir", wsDir);
    okFd.append(
      "files",
      new File([Buffer.from("hello")], "สกรีนช็อต.txt", { type: "text/plain" })
    );
    const okUpload = await postAttachments(
      new NextRequest("http://localhost:3000/api/attachments", {
        method: "POST",
        headers: { "x-orbit-upload": "1" },
        body: okFd,
      })
    );
    expect(okUpload.status).toBe(200);
    const okJson = (await okUpload.json()) as {
      ok?: boolean;
      attachments?: Array<{ id: string; original_name: string }>;
    };
    expect(okJson.ok).toBe(true);
    expect(okJson.attachments?.[0]?.original_name).toBe("สกรีนช็อต.txt");

    const lanDispatchAttach = await postDispatch(
      new NextRequest("http://localhost:3000/api/dispatch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-hud-lan-gateway": GATEWAY_SECRET,
        },
        body: JSON.stringify({
          target: "builder",
          prompt: "test",
          attachments: [{ id: "20261222-120000-abcdef-file.png" }],
        }),
      })
    );
    // Either 401 (unpaired LAN session) or 403 (attachments_desktop_only) blocks LAN
    expect([401, 403]).toContain(lanDispatchAttach.status);

    expect(() =>
      saveUploadedAttachment({
        originalName: "malware.exe",
        bytes: Buffer.from("MZ"),
        workingDir: wsDir,
      })
    ).toThrow("unsupported_file_type");

    expect(() =>
      saveUploadedAttachment({
        originalName: "runner.ps1",
        bytes: Buffer.from("Write-Host hi"),
        workingDir: wsDir,
      })
    ).toThrow("unsupported_file_type");

    const saved = saveUploadedAttachment({
      originalName: "ใบเสนอราคา-กล้องAI.csv",
      mimeType: "text/csv",
      bytes: Buffer.from("item,price\nDashcam,2600\n", "utf-8"),
      workingDir: wsDir,
    });
    // Disk ID is 100% pure ASCII while original_name keeps Thai characters
    expect(/^[\x20-\x7E]+$/.test(saved.id)).toBe(true);
    expect(saved.original_name).toBe("ใบเสนอราคา-กล้องAI.csv");
    expect(
      fs.existsSync(path.join(wsDir, ".orbit-attachments", ".gitignore"))
    ).toBe(true);

    // LFI / path traversal attempt returns null
    expect(
      resolveVerifiedAttachmentPath(
        { id: "../../package.json", working_dir: wsDir },
        wsDir
      )
    ).toBeNull();
  });

  it("wires image (--file + vision base64) and CSV spreadsheet data end-to-end into autonomous missions", async () => {
    await postBot(
      new NextRequest("http://localhost:3000/api/bots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: "cost-pricing-analyst",
          name: "นักวิเคราะห์ต้นทุน & Deal Desk",
          team: "commercial-pricing",
          local_only: true,
          model: "aiva/qwen3.8-flash-next",
        }),
      })
    );

    // 1x1 PNG header + CSV file
    const pngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64"
    );
    const imgSaved = saveUploadedAttachment({
      originalName: "screenshot-132500.png",
      mimeType: "image/png",
      bytes: pngBytes,
      workingDir: wsDir,
    });
    const csvSaved = saveUploadedAttachment({
      originalName: "supplier-quote.csv",
      mimeType: "text/csv",
      bytes: Buffer.from("SKU,FOB_THB,SIM_P90\nAI-CAM-01,2600,115\n", "utf-8"),
      workingDir: wsDir,
    });

    let capturedTurn: MissionTurnInput | null = null;
    setMissionTurnExecutorForTest(async (turn) => {
      capturedTurn = turn;
      return {
        ok: true,
        exitCode: 0,
        replyText: "วิเคราะห์จากไฟล์แนบ AI-CAM-01 FOB 2,600 บาท เรียบร้อย",
      };
    });

    const dispatched = executeDispatch({
      target: "cost-pricing-analyst",
      prompt: "", // Empty prompt allowed when attachments are provided!
      working_dir: wsDir,
      auto_consult: true,
      attachments: [
        {
          id: imgSaved.id,
          original_name: imgSaved.original_name,
          working_dir: wsDir,
        },
        {
          id: csvSaved.id,
          original_name: csvSaved.original_name,
          working_dir: wsDir,
        },
      ],
    });

    expect(dispatched.status).toBe(202);
    await waitForMission(String(dispatched.payload.mission_id));

    expect(capturedTurn).not.toBeNull();
    expect(capturedTurn!.prompt).toContain("AI-CAM-01,2600,115");
    expect(capturedTurn!.prompt).toContain("screenshot-132500.png");
    expect(capturedTurn!.openCodeFilePaths?.length).toBe(1);
    expect(capturedTurn!.openCodeFilePaths?.[0]).toContain(imgSaved.id);
    expect(capturedTurn!.directApiImages?.length).toBe(1);
    expect(capturedTurn!.directApiImages?.[0].mimeType).toBe("image/png");
  });
});
