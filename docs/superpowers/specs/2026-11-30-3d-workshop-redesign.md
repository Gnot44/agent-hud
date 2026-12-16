# Agent HUD 3D Engineering Workshop Redesign — Design Spec

**Date:** 2026-11-30  
**Target Repo:** `D:\agent-hud`  
**Selected Approach:** Approach A — Vanilla `three` (`three` + `@types/three`) + `OrbitControls` in a dedicated React Client Component.

---

## 1. Goal & Scope
Upgrade the Agent HUD frontend from a flat 2D box stage (`anime-stage.tsx`) into an interactive **Isometric Low-Poly 3D Engineering Workshop** where **Antigravity** (Chief Engineer) and **AIVA** (Field Technician) visibly collaborate on building a central industrial machine — while **explicitly supporting Antigravity solo work** (when tasks are not delegated to AIVA).

- **In Scope:**
  - Replace `AnimeStage` with `Workshop3DStage` (`src/components/workshop-3d-stage.tsx`) backed by pure state derivation (`src/lib/workshop-state.ts`) and modular Three.js scene builder (`src/lib/workshop-scene.ts`).
  - Upgrade Demo Simulator (`src/lib/demo-scenario.ts`) to showcase **Antigravity Solo Build → Conveyor Handoff → AIVA Heavy Fabrication → Global Rule Red Siren → Approval & Build Complete**.
  - Refresh the top header and bottom Control Deck (`page.tsx`, `waterfall-timeline.tsx`, `guardrail-gate.tsx`, `split-terminal.tsx`) into a cohesive **Industrial Dark-Steel** theme with the 3D Workshop as the ~48% hero centerpiece.
- **Out of Scope (Preserved As-Is):**
  - Backend SQLite WAL (`data/agent_hud.db`), SSE `/api/stream`, `/api/telemetry`, `/api/tasks/[id]/action`, `collector/aiva_monitor.py`, and the 15 Base64 Global Rules (`rules/global-rules.json`).

---

## 2. Performance & Low-RAM Architecture (Host RAM ~85% Constraint)
- **Zero external 3D assets / `.glb` / textures:** 100% procedural low-poly `THREE.MeshStandardMaterial` + `flatShading: true` geometry (fast load, ~35–50 MB GPU/RAM footprint).
- **Strict 30 FPS cap:** `requestAnimationFrame` delta accumulator skips frames faster than `33.3ms`.
- **Auto-pause when hidden:** `document.visibilitychange` pauses the animation loop immediately when the browser tab is backgrounded.
- **DPR clamp:** `renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5))`.
- **Clean lifecycle:** Full `geometry.dispose()`, `material.dispose()`, `controls.dispose()`, and `renderer.dispose()` on component unmount.
- **React 19 Safe:** Uses vanilla `three` directly via `useRef<HTMLDivElement>` — zero React reconciler overhead or peer-dependency conflicts.

---

## 3. 3-Zone 3D Engineering Bay & Choreography

```text
  [LEFT: ANTIGRAVITY BAY]      [CENTER: SHARED MACHINE BAY]      [RIGHT: AIVA BAY]
  Blueprint Holo-Table   ════►  Industrial Mecha/Core Rig  ◄════  6-Axis Robotic Arm
  Chief Engineer (Cyan)  Belt   + Safety Beacon Siren Tower       Field Tech (Amber)
```

### Pure State Machine (`src/lib/workshop-state.ts`)
Derives `WorkshopSceneState` deterministically from `HudSnapshot`:

| Mode | Trigger Condition | 3D Visual Behavior |
|---|---|---|
| `alert` | Any task `awaiting_approval` OR latest rule alert / heartbeat `awaiting_approval` | Center **Safety Beacon Tower** spins bright red + floor hazard strips pulse red + active agent pauses with warning halo. |
| `handoff` | Latest telemetry `event_type === "handoff"` (within recent events) | Glowing **Task Crate** glides along the conveyor belt from Antigravity's desk to AIVA's bay; Antigravity gestures toward conveyor. |
| `antigravity_solo` | Antigravity `working` AND AIVA `idle`/`offline` (or latest running task `executor === "antigravity"`) | **Antigravity walks to the Center Machine Bay** and directly works on the machine: cyan hologram ring (`plan`/`file`), cyan welding sparks & spinning gears (`script`/`powershell`/`deploy`), or radar pulse (`network`/`sql`/`api`). AIVA stays calmly in standby. |
| `aiva_working` | AIVA `working` (or latest running task `executor === "aiva"`) | **AIVA + Robotic Arm** animate actively at the right/center machine with amber sparks & pulsing CNC screen; Antigravity monitors from the Blueprint Desk. |
| `both_working` | Both Antigravity & AIVA `working` simultaneously | Antigravity operates the left flank of the Center Machine while AIVA + Robotic Arm weld the right flank; machine core spins at high energy. |
| `idle` | Both agents `idle`/`offline` and no active alert | Gentle ambient workshop breathing (slow core glow, subtle character idle sway). |

### Interactive Controls & HUD Overlay
- **Camera:** Isometric perspective with `OrbitControls` (drag to orbit, scroll to zoom, clamped polar angle `25°–75°` and distance `9–22` so camera never clips under the floor) + `Reset View` button.
- **Click-to-Filter (`Raycaster`):** Clicking Antigravity's 3D rig or AIVA's 3D rig toggles `selectedAgent` (highlighting that bay with a selection ring and filtering Waterfall & Terminal).
- **Crisp HTML Overlay (on top of WebGL canvas):**
  - Top-left: Workshop Mode pill (`ANTIGRAVITY SOLO`, `HANDOFF`, `AIVA BUILDING`, `CO-OP BUILD`, `SAFETY ALERT`, `STANDBY`) + Reset Camera button.
  - Bottom-left & Bottom-right: Compact Agent Telemetry Cards (Role, Active Tool badge, latest `speech_summary`, Host RAM bar, PID) so text stays razor-sharp regardless of camera zoom.

---

## 4. Verification Plan
1. **Unit Tests (`vitest`):** Add `src/lib/__tests__/workshop-state.test.ts` verifying all 6 scene modes (`idle`, `antigravity_solo`, `handoff`, `aiva_working`, `both_working`, `alert`) plus tool-category mapping.
2. **Existing Tests:** Confirm all existing Vitest (`npm test`) and Python collector tests (`npm run test:py`) remain 100% PASS.
3. **Production Build:** `npm run build` passes with zero TypeScript or Next.js warnings/errors.
4. **Live Daemon Restart & Visual Verification:** Stop old daemon (`task-4295`), start fresh `npm run hud`, and verify `http://localhost:3000` renders the 3D Workshop cleanly in both `LIVE` and `DEMO` modes.
