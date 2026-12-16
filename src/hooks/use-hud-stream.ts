"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applyDemoAction,
  createInitialDemoState,
  DEMO_STEPS,
} from "@/lib/demo-scenario";
import type { AgentName, HudSnapshot, TaskActionType } from "@/lib/types";

export type HudMode = "live" | "demo";

const EMPTY_SNAPSHOT: HudSnapshot = createInitialDemoState();

export function useHudStream() {
  const [mode, setMode] = useState<HudMode>("live");
  const [liveSnapshot, setLiveSnapshot] = useState<HudSnapshot>(EMPTY_SNAPSHOT);
  const [demoSnapshot, setDemoSnapshot] = useState<HudSnapshot>(createInitialDemoState);
  const [selectedAgent, setSelectedAgent] = useState<AgentName | null>(null);
  const [connected, setConnected] = useState(false);
  const [clearedAfterId, setClearedAfterId] = useState<number>(0);
  const [demoRunning, setDemoRunning] = useState(false);
  const demoTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  const clearDemoTimers = useCallback(() => {
    for (const t of demoTimersRef.current) clearTimeout(t);
    demoTimersRef.current = [];
    setDemoRunning(false);
  }, []);

  useEffect(() => {
    if (mode !== "live") {
      setConnected(false);
      return;
    }

    let es: EventSource | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let cancelled = false;

    const fetchOnce = async () => {
      try {
        const res = await fetch("/api/telemetry?limit=200", { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as HudSnapshot;
        setLiveSnapshot(data);
        setConnected(true);
      } catch {
        if (!cancelled) setConnected(false);
      }
    };

    try {
      es = new EventSource("/api/stream");
      es.addEventListener("snapshot", (evt) => {
        if (cancelled) return;
        try {
          const data = JSON.parse((evt as MessageEvent).data) as HudSnapshot;
          setLiveSnapshot(data);
          setConnected(true);
        } catch {
          // ignore malformed chunk
        }
      });
      es.onerror = () => {
        if (!cancelled) setConnected(false);
      };
    } catch {
      fetchOnce();
    }

    // Light fallback sync if SSE is offline
    pollTimer = setInterval(() => {
      if (!es || es.readyState !== EventSource.OPEN) {
        fetchOnce();
      }
    }, 1500);

    return () => {
      cancelled = true;
      es?.close();
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [mode]);

  useEffect(() => () => clearDemoTimers(), [clearDemoTimers]);

  const startDemo = useCallback(() => {
    clearDemoTimers();
    setMode("demo");
    setClearedAfterId(0);
    setDemoSnapshot(createInitialDemoState());
    setDemoRunning(true);

    let elapsed = 0;
    DEMO_STEPS.forEach((step, idx) => {
      elapsed += step.delayMs;
      const timer = setTimeout(() => {
        setDemoSnapshot((prev) => step.apply(prev));
        if (idx === DEMO_STEPS.length - 1) {
          setDemoRunning(false);
        }
      }, elapsed);
      demoTimersRef.current.push(timer);
    });
  }, [clearDemoTimers]);

  const activeRaw = mode === "demo" ? demoSnapshot : liveSnapshot;

  const clearView = useCallback(() => {
    // UI-only: advances display cursor without touching SQLite
    setClearedAfterId(activeRaw.maxTelemetryId);
  }, [activeRaw.maxTelemetryId]);

  const triggerAction = useCallback(
    async (taskId: string, action: TaskActionType, editedPayload?: string) => {
      if (mode === "demo") {
        // Pure in-memory update — zero DB writes, zero real process kills
        setDemoSnapshot((prev) => applyDemoAction(prev, taskId, action, editedPayload));
        return;
      }
      await fetch(`/api/tasks/${encodeURIComponent(taskId)}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, command_payload: editedPayload }),
      });
    },
    [mode]
  );

  const snapshot = useMemo<HudSnapshot>(() => {
    const filteredTelemetry = activeRaw.telemetry.filter((t) => {
      if (t.id <= clearedAfterId) return false;
      if (selectedAgent && t.source_agent !== selectedAgent && t.target_agent !== selectedAgent) {
        return false;
      }
      return true;
    });
    const filteredTasks = selectedAgent
      ? activeRaw.tasks.filter((t) => t.executor === selectedAgent)
      : activeRaw.tasks;

    return {
      ...activeRaw,
      tasks: filteredTasks,
      telemetry: filteredTelemetry.slice(-200),
    };
  }, [activeRaw, clearedAfterId, selectedAgent]);

  return {
    mode,
    setMode,
    snapshot,
    // Unfiltered view for the 3D stage / Mission Bar / alert banner — agent filtering
    // must never zero out Chief stats or strip aiva_chief telemetry from the scene
    rawSnapshot: activeRaw,
    selectedAgent,
    setSelectedAgent,
    startDemo,
    demoRunning,
    clearView,
    triggerAction,
    connected,
  };
}
