import { describe, expect, it } from "vitest";
import { isPrivateTarget, loadPrivacyConfig, redactTaskPayloadForDb } from "../src/lib/privacy";

describe("privacy.ts path-boundary matcher", () => {
  it("loads shipped rules/privacy-config.json", () => {
    const cfg = loadPrivacyConfig();
    expect(cfg.privateProjects).toEqual(["office-ops"]);
    expect(cfg.privatePathKeywords).toEqual([
      "outlook-inbox.mjs",
      "run-weekly-draft.mjs",
      "aiva-edge-profile",
    ]);
    expect(cfg.redactedPlaceholder).toContain("metadata only");
  });

  it("matches private projects on full path segments (slash/case agnostic)", () => {
    for (const dir of [
      "D:\\Pro-manage\\office-ops",
      "D:/Pro-manage/office-ops/inbox",
      "D:\\PRO-MANAGE\\OFFICE-OPS",
      "office-ops",
    ]) {
      const result = isPrivateTarget(dir);
      expect(result.isPrivate, dir).toBe(true);
      expect(result.projectName, dir).toBe("office-ops");
    }
  });

  it("does not false-positive on similar segment prefixes", () => {
    for (const dir of [
      "D:\\Pro-manage\\my-office-ops-archive",
      "D:/Pro-manage/office-ops-2",
      "D:\\Pro-manage\\agent-hud",
    ]) {
      expect(isPrivateTarget(dir).isPrivate, dir).toBe(false);
    }
  });

  it("catches private paths and keywords inside command text", () => {
    expect(
      isPrivateTarget("D:\\Pro-manage\\agent-hud", "node D:/Pro-manage/office-ops/inbox/outlook-inbox.mjs --list")
        .isPrivate
    ).toBe(true);
    expect(isPrivateTarget(null, "start aiva-edge-profile serve").isPrivate).toBe(true);
    expect(isPrivateTarget(null, "touch my-office-ops-archive note").isPrivate).toBe(false);
  });
});

describe("redactTaskPayloadForDb", () => {
  it("persists only a redacted title and empty payload for private targets", () => {
    const out = redactTaskPayloadForDb(
      "D:\\Pro-manage\\office-ops",
      "Draft reply Subject: Secret Quote CONFIDENTIAL_EMAIL_BODY_12345",
      "node outlook-inbox.mjs --reply-draft CONFIDENTIAL_EMAIL_BODY_12345"
    );
    expect(out.isPrivate).toBe(true);
    expect(out.projectName).toBe("office-ops");
    expect(out.title).toBe("[office-ops] Guardrail Check");
    expect(out.commandPayload).toBe("");
    const blob = JSON.stringify(out);
    expect(blob).not.toContain("CONFIDENTIAL_EMAIL_BODY_12345");
    expect(blob).not.toContain("Secret Quote");
  });

  it("passes through non-private payloads unchanged", () => {
    const out = redactTaskPayloadForDb("D:\\Pro-manage\\agent-hud", "Run tests", "npm test");
    expect(out.isPrivate).toBe(false);
    expect(out.title).toBe("Run tests");
    expect(out.commandPayload).toBe("npm test");
  });
});
