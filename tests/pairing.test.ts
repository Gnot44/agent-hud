import { describe, it, expect } from "vitest";
import { getDb } from "../src/lib/db";
import {
  createPairingToken,
  claimPairingToken,
  verifyMobileSession,
  listActiveMobileSessions,
  revokeAllMobileSessions,
} from "../src/lib/db";

describe("mobile pairing helpers", () => {
  const db = getDb(":memory:");

  it("create -> claim -> verify -> revoke lifecycle", () => {
    const { token, shortCode, expiresAt } = createPairingToken(db, 300);
    expect(token).toMatch(/^[0-9a-f]{24}$/);
    expect(shortCode).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());

    const bad = claimPairingToken(db, { token: "f".repeat(24), clientIp: "1.2.3.4" });
    expect(bad).toEqual({ ok: false, reason: "invalid_or_expired" });

    const claim = claimPairingToken(db, {
      token,
      clientIp: "10.0.0.7",
      deviceLabel: "Pixel 9",
    });
    expect(claim.ok).toBe(true);
    if (!claim.ok) return;
    expect(claim.sessionToken).toMatch(/^[0-9a-f]{64}$/);

    // Replay of the same token must fail (atomic consume guard)
    const replay = claimPairingToken(db, { token, clientIp: "10.0.0.7" });
    expect(replay).toEqual({ ok: false, reason: "invalid_or_expired" });

    // Short-code path (fresh token — tokens are single-use) mints an independent session
    const second = createPairingToken(db, 300);
    const sc = claimPairingToken(db, { shortCode: second.shortCode, clientIp: "10.0.0.8" });
    expect(sc.ok).toBe(true);

    expect(verifyMobileSession(db, claim.sessionToken)).toBe(true);
    expect(verifyMobileSession(db, "a".repeat(64))).toBe(false);

    const active = listActiveMobileSessions(db);
    expect(active.length).toBe(2);
    expect(active[0].idPrefix).toMatch(/^[0-9a-f]{8}$/);
    expect(active.some((s) => s.device_label === "Pixel 9")).toBe(true);

    expect(revokeAllMobileSessions(db)).toBe(2);
    expect(verifyMobileSession(db, claim.sessionToken)).toBe(false);
    expect(listActiveMobileSessions(db).length).toBe(0);
  });

  it("rate-limits after 5 failed attempts in 10 minutes", () => {
    for (let i = 0; i < 5; i++) {
      const r = claimPairingToken(db, { token: "e".repeat(24), clientIp: "9.9.9.9" });
      expect(r.ok).toBe(false);
    }
    const limited = claimPairingToken(db, { token: "e".repeat(24), clientIp: "9.9.9.9" });
    expect(limited).toEqual({ ok: false, reason: "rate_limited" });
    // A different IP is unaffected
    const other = claimPairingToken(db, { token: "e".repeat(24), clientIp: "8.8.8.8" });
    expect(other).toEqual({ ok: false, reason: "invalid_or_expired" });
  });
});