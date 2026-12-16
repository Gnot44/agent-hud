"use client";

/**
 * Task 1.4 — single client-side cache for `GET /api/bots`.
 *
 * Workshop3DStage, BotsStudioCore and SplitTerminal all poll the roster. This
 * helper coalesces concurrent fetches and caches the last successful response
 * for `maxAgeMs`, so mounting several panels together fires at most ONE
 * `GET /api/bots` HTTP request per tick. `invalidateBotsCache()` is wired to
 * the `agent-hud:bots-updated` event so roster CRUD forces a fresh load.
 */

export interface CachedBotsResponse {
  bots?: unknown;
  presets?: unknown;
  availableSkills?: unknown;
  departmentBlueprints?: unknown;
  botsRoot?: unknown;
  vaultHome?: unknown;
  mode?: unknown;
  [key: string]: unknown;
}

let cached: { at: number; data: CachedBotsResponse } | null = null;
let inFlight: Promise<CachedBotsResponse> | null = null;

export async function fetchBotsCached(maxAgeMs = 3000): Promise<CachedBotsResponse> {
  const now = Date.now();
  if (cached && now - cached.at < maxAgeMs) return cached.data;
  if (inFlight) return inFlight;

  inFlight = (async () => {
    try {
      const res = await fetch("/api/bots", { cache: "no-store" });
      if (!res.ok) throw new Error(`GET /api/bots failed: ${res.status}`);
      const data = (await res.json()) as CachedBotsResponse;
      cached = { at: Date.now(), data };
      return data;
    } finally {
      inFlight = null;
    }
  })();

  return inFlight;
}

export function invalidateBotsCache(): void {
  cached = null;
}

if (typeof window !== "undefined") {
  window.addEventListener("agent-hud:bots-updated", () => invalidateBotsCache());
}