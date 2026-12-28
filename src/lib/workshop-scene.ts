import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { AgentName } from "./types";
import {
  deriveCoreRigActivity,
  type RosterBotVisual,
  type RosterHatStyle,
  type RosterTeamId,
  type TeamZoneId,
  type WorkshopSceneState,
} from "./workshop-state";
import {
  getDepartmentTheme,
  isCoreTeamId,
  type DepartmentVisualTheme,
} from "./department-blueprints";

// ─────────────────────────────────────────────────────────────────────────────
// Phase D.2b-1 + Phase E — 4-Pod Pastel Modern Office Multi-Team Campus
// 100% procedural Three.js geometry + CanvasTexture (zero external assets).
// 5 core chibi bots (~0.60x) + dynamic rosterBots pool (up to 24 visible),
// dynamic South-Annex pods for custom departments, cross-pod handoff envelope,
// team camera zoom, dual theme (pastel/dark).
// ─────────────────────────────────────────────────────────────────────────────

export type HudThemeMode = "pastel" | "dark";

export interface WorkshopSceneController {
  updateState: (
    state: WorkshopSceneState,
    selectedAgent: AgentName | null,
    ecoMode?: boolean
  ) => void;
  resetCamera: () => void;
  setTeamFocus?: (zone: TeamZoneId) => void;
  setThemeMode?: (theme: HudThemeMode) => void;
  resize: () => void;
  dispose: () => void;
}

type BotExpression =
  | "calm"
  | "blink"
  | "working"
  | "happy"
  | "alert"
  | "error"
  | "offline";

type PropType = "tablet" | "wrench" | "clipboard" | "slate" | "coffee" | "megaphone";

type PillKind = "offline" | "error" | "none";

interface ChibiRig {
  root: THREE.Group;
  body: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  coatMat: THREE.MeshStandardMaterial;
  baseCoatColor: THREE.Color;
  faceTex: THREE.CanvasTexture;
  faceCtx: CanvasRenderingContext2D;
  faceExpr: BotExpression;
  baseExpr: BotExpression;
  blinkCooldown: number;
  blinkUntil: number;
  nameplate: THREE.Sprite;
  selectionRing: THREE.Mesh;
  statusHalo: THREE.Mesh;
  statusHaloMat: THREE.MeshBasicMaterial;
  statusPill?: THREE.Sprite;
  statusPillCtx?: CanvasRenderingContext2D;
  statusPillTex?: THREE.CanvasTexture;
  lastPillKind: PillKind;
  targetPos: THREE.Vector3;
  targetYaw: number;
  working: boolean;
  walkPhase: number;
  idlePhase: number;
}

interface DynamicRosterRig {
  rig: ChibiRig;
  signature: string;
  slotIdx: number;
  team: RosterTeamId;
}

// ── Camera & focus presets ──────────────────────────────────────────────────
const DEFAULT_CAM_POS = new THREE.Vector3(0.2, 8.3, 16.4);
const DEFAULT_CAM_TARGET = new THREE.Vector3(0, 0.9, 0.2);

const TEAM_FOCUS: Record<TeamZoneId, { pos: THREE.Vector3; target: THREE.Vector3 }> = {
  all: { pos: new THREE.Vector3(0.2, 8.3, 16.4), target: new THREE.Vector3(0, 0.9, 0.2) },
  command: { pos: new THREE.Vector3(0.0, 5.2, 9.5), target: new THREE.Vector3(0, 1.0, 0.1) },
  engineering: { pos: new THREE.Vector3(7.2, 5.2, 9.2), target: new THREE.Vector3(7.1, 0.9, 0.4) },
  office: { pos: new THREE.Vector3(-7.4, 4.9, 10.2), target: new THREE.Vector3(-7.4, 0.85, 2.5) },
  marketing: { pos: new THREE.Vector3(-7.4, 5.4, 5.6), target: new THREE.Vector3(-7.4, 0.9, -2.4) },
};

const POD_CENTERS: Record<RosterTeamId, THREE.Vector3> = {
  command: new THREE.Vector3(0, 0, 0.15),
  engineering: new THREE.Vector3(7.0, 0, -0.35),
  office: new THREE.Vector3(-7.4, 0, 2.15),
  marketing: new THREE.Vector3(-7.2, 0, -2.45),
};

// ── Pod rugs painted into the floor CanvasTexture (world coords) ────────────
interface RugDef {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  fill: string;
  fillDark: string;
  border: string;
  ink: string;
  label: string;
}

const RUG_DEFS: RugDef[] = [
  {
    x0: -3.2, x1: 3.2, z0: -2.3, z1: 2.5,
    fill: "rgba(125, 211, 252, 0.58)", fillDark: "rgba(56,189,248,0.18)", border: "#0284C7", ink: "#0C4A6E",
    label: "COMMAND & STRATEGY",
  },
  {
    x0: 4.0, x1: 10.8, z0: -3.8, z1: 3.8,
    fill: "rgba(253, 186, 116, 0.60)", fillDark: "rgba(251,146,60,0.18)", border: "#EA580C", ink: "#9A3412",
    label: "ENGINEERING & QA",
  },
  {
    x0: -10.8, x1: -4.0, z0: 0.5, z1: 4.9,
    fill: "rgba(110, 231, 183, 0.58)", fillDark: "rgba(52,211,153,0.18)", border: "#059669", ink: "#065F46",
    label: "EXECUTIVE & OFFICE",
  },
  {
    x0: -10.8, x1: -4.0, z0: -4.8, z1: -0.4,
    fill: "rgba(249, 168, 212, 0.58)", fillDark: "rgba(244,114,182,0.18)", border: "#DB2777", ink: "#9D174D",
    label: "MARKETING & CREATIVE",
  },
];

// ── Deterministic non-overlapping roster slots & facing yaw per team ─────────
interface TeamSlotLayout {
  standby: Array<[number, number]>;
  standbyYaw: number;
  working: (slotIdx: number) => [number, number, number];
}

const TEAM_SLOTS: Record<RosterTeamId, TeamSlotLayout> = {
  office: {
    standby: [[-7.4, 3.15], [-5.7, 3.25], [-9.1, 3.25], [-6.5, 4.15], [-8.4, 4.15]],
    standbyYaw: 0.08,
    // Front-left by laptop/whiteboard or front-right by organizer/espresso (clear of desk z=0.92..1.98)
    working: (i) =>
      i % 2 === 0 ? [-8.42, 2.36, 0.46] : [-6.38, 2.36, -0.46],
  },
  marketing: {
    standby: [[-7.1, -1.45], [-5.45, -1.35], [-8.75, -1.25], [-6.25, -0.95], [-9.8, -2.1]],
    standbyYaw: 0.1,
    // Around the round Creative Table (-7.1, -3.25, r=0.78) facing 3/4 forward or straight +Z over table
    working: (i) => {
      const m = i % 3;
      if (m === 0) return [-8.28, -2.85, 0.5];
      if (m === 1) return [-5.92, -3.15, -0.5];
      return [-7.1, -4.32, 0.0];
    },
  },
  engineering: {
    standby: [[5.15, 2.55], [7.35, 2.65], [9.35, 2.45], [9.95, 1.15], [4.95, 0.65]],
    standbyYaw: -0.1,
    // Behind dual-monitor dev desk (7.4, -1.35) facing +Z over monitors toward camera
    working: (i) => [7.0 + (i % 2) * 0.8, -2.4, 0.0],
  },
  command: {
    standby: [[-2.45, 1.85], [2.45, 1.85], [0.0, 1.95], [-2.55, 0.85], [2.55, 0.85]],
    standbyYaw: 0.0,
    // Behind Strategy Table facing +Z over the Holo-Core toward camera
    working: (i) => [i % 2 === 0 ? -0.75 : 0.75, -1.15, 0.0],
  },
};

const ROSTER_MAX_VISIBLE = 24;

// ── Phase E: dynamic South-Annex layout for custom departments ───────────────
// Base campus occupies z ∈ [-5.9, 6.3] (depth 12.2). Each extra department row
// adds 5.2 units of depth in front (+z), holding up to 3 pods side by side.
const ANNEX_ROW_DEPTH = 5.2;
const ANNEX_Z0_BASE = 5.6; // first annex row rug start (z)
const ANNEX_Z1_BASE = 10.0; // first annex row rug end (z)
const ANNEX_CZ_BASE = 7.8; // first annex row pod center (z)
const ANNEX_FLOOR_Z_MAX_BASE = 6.3; // base floor front edge (z)

interface DynamicPodLayout {
  team: string;
  theme: DepartmentVisualTheme;
  cx: number;
  cz: number;
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

interface FloorLayout {
  zMin: number;
  zMax: number;
  totalDepth: number;
  rugs: RugDef[];
}

// ── 5 core bots ──────────────────────────────────────────────────────────────
interface CoreBotDef {
  agent: AgentName;
  name: string;
  subtitle: string;
  color: string;
  hat: RosterHatStyle;
  prop: PropType;
  standby: [number, number];
  standbyYaw: number;
  working: [number, number];
  workingYaw: number;
  extra?: [number, number];
  extraYaw?: number;
  hasPill: boolean;
}

const CORE_BOT_DEFS: CoreBotDef[] = [
  {
    agent: "antigravity", name: "ANTIGRAVITY", subtitle: "PM CHIEF",
    color: "#38bdf8", hat: "crown", prop: "tablet",
    standby: [-1.45, 1.75], standbyYaw: 0.16,
    working: [-1.82, 0.2], workingYaw: 0.55,
    extra: [-1.68, -0.42], extraYaw: 0.45,
    hasPill: false,
  },
  {
    agent: "aiva_chief", name: "AIVA CHIEF", subtitle: "OPENCODE PM",
    color: "#0ea5e9", hat: "crown", prop: "tablet",
    standby: [1.45, 1.75], standbyYaw: -0.16,
    working: [1.82, 0.2], workingYaw: -0.55,
    extra: [1.68, -0.42], extraYaw: -0.45,
    hasPill: true,
  },
  {
    agent: "aiva_critic", name: "AIVA CRITIC", subtitle: "2ND OPINION",
    color: "#a78bfa", hat: "glasses", prop: "slate",
    standby: [-2.45, -1.15], standbyYaw: 0.22,
    working: [-2.2, 0.85], workingYaw: 0.45,
    extra: [0.0, -1.15], extraYaw: 0.0,
    hasPill: true,
  },
  {
    agent: "aiva", name: "AIVA BUILDER", subtitle: "BUILDER",
    color: "#fb923c", hat: "hardhat", prop: "wrench",
    standby: [6.25, 1.85], standbyYaw: -0.12,
    working: [5.65, -0.65], workingYaw: 0.48,
    hasPill: true,
  },
  {
    agent: "aiva_qa", name: "AIVA QA", subtitle: "QA AUDITOR",
    color: "#10b981", hat: "glasses", prop: "clipboard",
    standby: [8.55, 1.85], standbyYaw: -0.18,
    working: [8.15, 0.35], workingYaw: -0.4,
    hasPill: true,
  },
];

// ── Wallboard text maps ──────────────────────────────────────────────────────
const MODE_TITLES: Record<string, string> = {
  idle: "CAMPUS IDLE",
  antigravity_solo: "ANTIGRAVITY SOLO",
  handoff: "HANDOFF IN PROGRESS",
  aiva_working: "BUILDER WORKING",
  aiva_qa_auditing: "QA AUDITING",
  aiva_chief_active: "AIVA CHIEF ACTIVE",
  brainstorming: "BRAINSTORMING",
  both_working: "DUAL BUILD ACTIVE",
  alert: "GUARDRAIL ALERT",
};

const MODE_ACCENTS: Record<string, string> = {
  idle: "#67e8f9",
  antigravity_solo: "#7dd3fc",
  handoff: "#fbbf24",
  aiva_working: "#fbbf24",
  aiva_qa_auditing: "#4ade80",
  aiva_chief_active: "#38bdf8",
  brainstorming: "#c084fc",
  both_working: "#fb923c",
  alert: "#f87171",
};

const MODE_CORE_COLORS: Record<string, number> = {
  idle: 0x67e8f9,
  antigravity_solo: 0x7dd3fc,
  handoff: 0xfbbf24,
  aiva_working: 0xfb923c,
  aiva_qa_auditing: 0x34d399,
  aiva_chief_active: 0x38bdf8,
  brainstorming: 0xc084fc,
  both_working: 0xfb923c,
  alert: 0xf87171,
};

// ── Theme color constants (pre-allocated → zero runtime allocation on swap) ──
const BG_PASTEL = new THREE.Color(0xede6da);
const BG_DARK = new THREE.Color(0x0f172a);
const C_WALL_UPPER_PASTEL = new THREE.Color(0xdfd5c3);
const C_WALL_UPPER_DARK = new THREE.Color(0x1e293b);
const C_WALL_LOWER_PASTEL = new THREE.Color(0xc4a984);
const C_WALL_LOWER_DARK = new THREE.Color(0x0f172a);
const C_WALL_TRIM_PASTEL = new THREE.Color(0xc8a97e);
const C_WALL_TRIM_DARK = new THREE.Color(0x334155);
const C_SKY_PASTEL = new THREE.Color(0x7dd3fc);
const C_SKY_DARK = new THREE.Color(0x1e3a8a);
const C_SKY_EM_PASTEL = new THREE.Color(0x38bdf8);
const C_SKY_EM_DARK = new THREE.Color(0x1d4ed8);

// ── Small helpers ───────────────────────────────────────────────────────────
function roundedPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function worldToCanvas(
  x: number,
  z: number,
  zMin: number,
  zMax: number,
  canvasHeight: number
): [number, number] {
  return [((x + 12) / 24) * 1280, ((z - zMin) / (zMax - zMin)) * canvasHeight];
}

function lerpAngle(a: number, b: number, t: number) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

function hashSlug(slug: string) {
  let h = 0;
  for (let i = 0; i < slug.length; i++) h = (h * 31 + slug.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function disposeObject3D(root: THREE.Object3D) {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Sprite) {
      if (obj instanceof THREE.Mesh) obj.geometry.dispose();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if ("map" in m && m.map instanceof THREE.Texture) m.map.dispose();
        if ("emissiveMap" in m && m.emissiveMap instanceof THREE.Texture) m.emissiveMap.dispose();
        m.dispose();
      }
    }
  });
}

// ── Floor texture (pre-generated per theme; base 1280x640, grows with annex rows) ──
function createCampusFloorTexture(
  theme: HudThemeMode,
  layout: FloorLayout
): THREE.CanvasTexture {
  const pastel = theme === "pastel";
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = Math.round((640 * layout.totalDepth) / 12.2);
  const ctx = canvas.getContext("2d")!;

  // Wood plank base — warm honey-birch (deep enough to avoid white clipping under ACES)
  ctx.fillStyle = pastel ? "#D6C3A5" : "#1e293b";
  ctx.fillRect(0, 0, 1280, canvas.height);
  ctx.strokeStyle = pastel ? "#BEA682" : "#334155";
  ctx.lineWidth = 2;
  for (let py = 24; py < canvas.height; py += 34) {
    ctx.beginPath();
    ctx.moveTo(0, py);
    ctx.lineTo(1280, py);
    ctx.stroke();
  }
  // Staggered plank seams
  ctx.globalAlpha = 0.55;
  for (let row = 0; row < canvas.height; row += 34) {
    const offset = (row / 34) % 2 === 0 ? 0 : 128;
    for (let px = offset; px < 1280; px += 256) {
      ctx.beginPath();
      ctx.moveTo(px, row);
      ctx.lineTo(px, Math.min(row + 34, canvas.height));
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;

  // Pod rugs with crisp border + clean corner label
  for (const rug of layout.rugs) {
    const [x0, y0] = worldToCanvas(
      rug.x0,
      rug.z0,
      layout.zMin,
      layout.zMax,
      canvas.height
    );
    const [x1, y1] = worldToCanvas(
      rug.x1,
      rug.z1,
      layout.zMin,
      layout.zMax,
      canvas.height
    );
    roundedPath(ctx, x0, y0, x1 - x0, y1 - y0, 26);
    ctx.fillStyle = pastel ? rug.fill : rug.fillDark;
    ctx.fill();
    ctx.strokeStyle = rug.border;
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.fillStyle = pastel ? rug.ink : rug.border;
    ctx.font = "bold 24px 'Segoe UI', system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(rug.label, x0 + 18, y0 + 36);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// ── Expressive LED face (128x64, cached — high-contrast status colors + glow) ─
// Status color semantics:
//   calm / blink → Sky Cyan (#38bdf8)       — Standby / Ready
//   working      → Amber Gold (#facc15)     — Actively working at workstation
//   happy        → Emerald Green (#4ade80)  — Completed / Brainstorming
//   alert        → Urgent Orange-Red (#fb923c / #f87171) — Awaiting Approval / Input
//   error        → Crimson Rose (#f43f5e)   — Task Failed / Connection Error
//   offline      → Muted Slate (#64748b)    — Offline / Sleeping
function drawFace(
  ctx: CanvasRenderingContext2D,
  tex: THREE.CanvasTexture,
  expr: BotExpression
) {
  ctx.save();
  ctx.clearRect(0, 0, 128, 64);
  const eyeY = 25;
  const lx = 40;
  const rx = 88;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = 6.2;

  switch (expr) {
    case "calm": {
      ctx.shadowColor = "#38bdf8";
      ctx.shadowBlur = 7;
      ctx.fillStyle = "#38bdf8";
      ctx.beginPath();
      ctx.arc(lx, eyeY, 8.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(rx, eyeY, 8.2, 0, Math.PI * 2);
      ctx.fill();
      // White specular catchlight so eyes look alive from far away
      ctx.shadowBlur = 0;
      ctx.fillStyle = "#e0f2fe";
      ctx.beginPath();
      ctx.arc(lx + 2.5, eyeY - 2.5, 2.3, 0, Math.PI * 2);
      ctx.arc(rx + 2.5, eyeY - 2.5, 2.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowColor = "#38bdf8";
      ctx.shadowBlur = 5;
      ctx.strokeStyle = "#7dd3fc";
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(64, 39, 8.5, Math.PI * 0.15, Math.PI * 0.85);
      ctx.stroke();
      break;
    }
    case "blink": {
      ctx.shadowColor = "#38bdf8";
      ctx.shadowBlur = 5;
      ctx.strokeStyle = "#38bdf8";
      ctx.beginPath();
      ctx.moveTo(lx - 9, eyeY);
      ctx.lineTo(lx + 9, eyeY);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(rx - 9, eyeY);
      ctx.lineTo(rx + 9, eyeY);
      ctx.stroke();
      ctx.lineWidth = 4.8;
      ctx.strokeStyle = "#7dd3fc";
      ctx.beginPath();
      ctx.arc(64, 39, 8.5, Math.PI * 0.15, Math.PI * 0.85);
      ctx.stroke();
      break;
    }
    case "working": {
      ctx.shadowColor = "#f59e0b";
      ctx.shadowBlur = 8;
      ctx.strokeStyle = "#facc15";
      ctx.beginPath();
      ctx.moveTo(lx - 8, eyeY - 8.5);
      ctx.lineTo(lx + 6.5, eyeY);
      ctx.lineTo(lx - 8, eyeY + 8.5);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(rx + 8, eyeY - 8.5);
      ctx.lineTo(rx - 6.5, eyeY);
      ctx.lineTo(rx + 8, eyeY + 8.5);
      ctx.stroke();
      ctx.fillStyle = "#fef08a";
      ctx.beginPath();
      ctx.arc(19, 13, 2.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(109, 13, 2.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(54, 46);
      ctx.lineTo(74, 46);
      ctx.stroke();
      break;
    }
    case "happy": {
      ctx.shadowColor = "#22c55e";
      ctx.shadowBlur = 8;
      ctx.strokeStyle = "#4ade80";
      ctx.beginPath();
      ctx.moveTo(lx - 9, eyeY + 4);
      ctx.quadraticCurveTo(lx, eyeY - 10, lx + 9, eyeY + 4);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(rx - 9, eyeY + 4);
      ctx.quadraticCurveTo(rx, eyeY - 10, rx + 9, eyeY + 4);
      ctx.stroke();
      ctx.lineWidth = 5.2;
      ctx.beginPath();
      ctx.arc(64, 38, 10, Math.PI * 0.12, Math.PI * 0.88);
      ctx.stroke();
      break;
    }
    case "alert": {
      ctx.shadowColor = "#f97316";
      ctx.shadowBlur = 9;
      ctx.fillStyle = "#fb923c";
      for (const ex of [lx, rx]) {
        roundedPath(ctx, ex - 3.6, eyeY - 12, 7.2, 14, 3.5);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(ex, eyeY + 9, 3.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.strokeStyle = "#fdba74";
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(64, 51, 7, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
      break;
    }
    case "error": {
      ctx.shadowColor = "#e11d48";
      ctx.shadowBlur = 9;
      ctx.strokeStyle = "#fb7185";
      for (const ex of [lx, rx]) {
        ctx.beginPath();
        ctx.moveTo(ex - 8, eyeY - 8);
        ctx.lineTo(ex + 8, eyeY + 8);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(ex + 8, eyeY - 8);
        ctx.lineTo(ex - 8, eyeY + 8);
        ctx.stroke();
      }
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(64, 51, 7.5, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
      break;
    }
    case "offline": {
      ctx.shadowBlur = 0;
      ctx.strokeStyle = "#64748b";
      ctx.lineWidth = 5.2;
      ctx.beginPath();
      ctx.moveTo(lx - 9, eyeY + 1);
      ctx.lineTo(lx + 9, eyeY + 1);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(rx - 9, eyeY + 1);
      ctx.lineTo(rx + 9, eyeY + 1);
      ctx.stroke();
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(57, 46);
      ctx.lineTo(71, 46);
      ctx.stroke();
      break;
    }
  }
  ctx.restore();
  tex.needsUpdate = true;
}

// ── Compact pill nameplate (256x72) ──────────────────────────────────────────
function drawNameplate(
  ctx: CanvasRenderingContext2D,
  tex: THREE.CanvasTexture,
  name: string,
  subtitle: string,
  color: string
) {
  ctx.clearRect(0, 0, 256, 72);
  roundedPath(ctx, 3, 3, 250, 66, 30);
  ctx.fillStyle = "rgba(15,23,42,0.88)";
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.stroke();
  const shown = name.length > 16 ? name.slice(0, 15) + "…" : name;
  ctx.textAlign = "center";
  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 24px 'Segoe UI', system-ui, sans-serif";
  ctx.fillText(shown, 128, 32);
  ctx.fillStyle = color;
  ctx.font = "600 16px 'Segoe UI', system-ui, sans-serif";
  ctx.fillText(subtitle.toUpperCase(), 128, 56);
  tex.needsUpdate = true;
}

// ── Floating status pill (256x64) for OFFLINE / CONN ERROR ──────────────────
function drawStatusPill(
  ctx: CanvasRenderingContext2D,
  tex: THREE.CanvasTexture,
  kind: PillKind
) {
  ctx.clearRect(0, 0, 256, 64);
  if (kind !== "none") {
    roundedPath(ctx, 6, 8, 244, 48, 24);
    ctx.fillStyle = "rgba(15,23,42,0.9)";
    ctx.fill();
    ctx.strokeStyle = kind === "error" ? "#fb7185" : "#94a3b8";
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.textAlign = "center";
    ctx.font = "bold 26px 'Segoe UI', system-ui, sans-serif";
    ctx.fillStyle = kind === "error" ? "#fb7185" : "#94a3b8";
    ctx.fillText(kind === "error" ? "CONN ERROR" : "OFFLINE", 128, 42);
  }
  tex.needsUpdate = true;
}

// ── Live Campus Wallboard (640x216) ─────────────────────────────────────────
function drawWallboard(
  ctx: CanvasRenderingContext2D,
  tex: THREE.CanvasTexture,
  st: WorkshopSceneState
) {
  ctx.clearRect(0, 0, 640, 216);
  roundedPath(ctx, 4, 4, 632, 208, 16);
  ctx.fillStyle = "#0B1324";
  ctx.fill();
  ctx.strokeStyle = "rgba(148,163,184,0.4)";
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.textAlign = "left";
  ctx.fillStyle = MODE_ACCENTS[st.mode] ?? "#67e8f9";
  ctx.font = "bold 30px 'Segoe UI', system-ui, sans-serif";
  ctx.fillText(MODE_TITLES[st.mode] ?? "WORKSHOP", 24, 46);

  let pm = "ANTIGRAVITY";
  if (st.dualPmActive) pm = "DUAL PM";
  else if (st.aivaChiefActive) pm = "AIVA CHIEF";
  if (st.activeProjectPrivate) pm = "🔒 METADATA-ONLY";
  ctx.fillStyle = "#e2e8f0";
  ctx.font = "600 21px 'Segoe UI', system-ui, sans-serif";
  ctx.fillText("PM · " + pm, 24, 84);

  const ram =
    st.hostRamPct != null ? "  ·  RAM " + Math.round(st.hostRamPct) + "%" : "";
  ctx.fillText(
    "AIVA BUILDER · " + (st.aivaBuilderConnState ?? "online").toUpperCase() + ram,
    24,
    118
  );
  ctx.fillText("ROSTER BOTS · " + st.rosterBots.length, 24, 152);

  if (st.mode === "alert") {
    ctx.fillStyle = "#f87171";
    ctx.fillText("🚨 " + (st.alertRuleLabel ?? "GUARDRAIL ALERT"), 24, 190);
  } else if (st.handoffActive) {
    ctx.fillStyle = "#fbbf24";
    ctx.fillText("↪ HANDOFF IN PROGRESS", 24, 190);
  }
  tex.needsUpdate = true;
}

// ── Fake code screen texture for dev monitors ───────────────────────────────
function createCodeScreenTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 160;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#0b1324";
  ctx.fillRect(0, 0, 256, 160);
  const colors = ["#38bdf8", "#fbbf24", "#4ade80", "#94a3b8", "#c084fc"];
  let seed = 7;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let row = 0; row < 13; row++) {
    const y = 14 + row * 11;
    let x = 12 + (row % 3) * 10;
    while (x < 230) {
      const w = 10 + rand() * 34;
      ctx.fillStyle = colors[Math.floor(rand() * colors.length)];
      ctx.globalAlpha = 0.55 + rand() * 0.45;
      ctx.fillRect(x, y, w, 4);
      x += w + 6;
    }
  }
  ctx.globalAlpha = 1;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ── Parcel label sprite texture ("↪ BRIEF") ─────────────────────────────────
function createParcelLabelTexture(): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 160;
  canvas.height = 52;
  const ctx = canvas.getContext("2d")!;
  roundedPath(ctx, 3, 3, 154, 46, 22);
  ctx.fillStyle = "rgba(15,23,42,0.88)";
  ctx.fill();
  ctx.strokeStyle = "#fbbf24";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.textAlign = "center";
  ctx.fillStyle = "#fde68a";
  ctx.font = "bold 26px 'Segoe UI', system-ui, sans-serif";
  ctx.fillText("↪ BRIEF", 80, 36);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ── 6 cute hats (positions in bot-root space; head top ≈ y 1.51) ────────────
function buildHat(style: RosterHatStyle, color: string): THREE.Group {
  const g = new THREE.Group();
  switch (style) {
    case "crown": {
      const gold = new THREE.MeshStandardMaterial({
        color: 0xfbbf24, roughness: 0.3, metalness: 0.75,
        emissive: 0x92400e, emissiveIntensity: 0.25,
      });
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.13, 0.05, 12), gold);
      base.position.y = 1.50;
      g.add(base);
      for (let i = 0; i < 3; i++) {
        const spike = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.10, 8), gold);
        const a = (i / 3) * Math.PI * 2;
        spike.position.set(Math.cos(a) * 0.075, 1.565, Math.sin(a) * 0.075);
        g.add(spike);
      }
      const gem = new THREE.Mesh(
        new THREE.SphereGeometry(0.03, 10, 8),
        new THREE.MeshStandardMaterial({ color: 0x22d3ee, emissive: 0x22d3ee, emissiveIntensity: 0.9, roughness: 0.2 })
      );
      gem.position.set(0, 1.51, 0.115);
      g.add(gem);
      break;
    }
    case "hardhat": {
      const capMat = new THREE.MeshStandardMaterial({ color: 0xfbbf24, roughness: 0.4, metalness: 0.15 });
      const dome = new THREE.Mesh(
        new THREE.SphereGeometry(0.185, 14, 10, 0, Math.PI * 2, 0, Math.PI / 2),
        capMat
      );
      dome.position.y = 1.46;
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.235, 0.235, 0.025, 16), capMat);
      brim.position.y = 1.465;
      const ridge = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.06, 0.26), capMat);
      ridge.position.y = 1.60;
      g.add(dome, brim, ridge);
      break;
    }
    case "glasses": {
      // Sleek titanium-slate frames so LED eye status colors (cyan/gold/emerald/orange/rose)
      // shine straight through the lenses without blue color interference.
      const frameMat = new THREE.MeshStandardMaterial({
        color: 0xcbd5e1, roughness: 0.28, metalness: 0.72,
      });
      const lensGeo = new THREE.TorusGeometry(0.088, 0.013, 8, 22);
      const lensL = new THREE.Mesh(lensGeo, frameMat);
      lensL.position.set(-0.112, 1.205, 0.352);
      const lensR = new THREE.Mesh(lensGeo, frameMat);
      lensR.position.set(0.112, 1.205, 0.352);
      const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.014, 0.014), frameMat);
      bridge.position.set(0, 1.218, 0.356);
      const antennaStem = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.12, 6), frameMat);
      antennaStem.position.set(0.08, 1.56, 0);
      const tipColor = new THREE.Color(color);
      const antennaTip = new THREE.Mesh(
        new THREE.SphereGeometry(0.025, 8, 8),
        new THREE.MeshStandardMaterial({ color: tipColor, emissive: tipColor, emissiveIntensity: 0.9, roughness: 0.3 })
      );
      antennaTip.position.set(0.08, 1.63, 0);
      g.add(lensL, lensR, bridge, antennaStem, antennaTip);
      break;
    }
    case "headset": {
      const bandMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45, metalness: 0.3 });
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.33, 0.022, 8, 24, Math.PI), bandMat);
      band.position.y = 1.18;
      const cupGeo = new THREE.CylinderGeometry(0.055, 0.055, 0.05, 12);
      const cupL = new THREE.Mesh(cupGeo, bandMat);
      cupL.rotation.z = Math.PI / 2;
      cupL.position.set(-0.345, 1.18, 0);
      const cupR = new THREE.Mesh(cupGeo, bandMat);
      cupR.rotation.z = Math.PI / 2;
      cupR.position.set(0.345, 1.18, 0);
      const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.20, 6), bandMat);
      boom.position.set(0.28, 1.10, 0.12);
      boom.rotation.x = -0.9;
      boom.rotation.z = 0.5;
      const micTip = new THREE.Mesh(
        new THREE.SphereGeometry(0.025, 8, 8),
        new THREE.MeshStandardMaterial({ color: 0xf472b6, emissive: 0xf472b6, emissiveIntensity: 0.8, roughness: 0.4 })
      );
      micTip.position.set(0.20, 1.04, 0.22);
      g.add(band, cupL, cupR, boom, micTip);
      break;
    }
    case "beret": {
      const beretMat = new THREE.MeshStandardMaterial({ color: 0xf472b6, roughness: 0.8, metalness: 0.02 });
      const beret = new THREE.Mesh(new THREE.SphereGeometry(0.20, 14, 10), beretMat);
      beret.scale.set(1.15, 0.42, 1.15);
      beret.position.set(0.05, 1.49, 0);
      beret.rotation.z = -0.28;
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.05, 6), beretMat);
      stem.position.set(0.10, 1.58, 0);
      stem.rotation.z = -0.28;
      const band = new THREE.Mesh(
        new THREE.TorusGeometry(0.155, 0.02, 8, 20),
        new THREE.MeshStandardMaterial({ color: 0x831843, roughness: 0.6 })
      );
      band.rotation.x = -Math.PI / 2;
      band.position.y = 1.455;
      g.add(beret, stem, band);
      break;
    }
    case "antenna": {
      const stemMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.4, metalness: 0.6 });
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.16, 6), stemMat);
      stem.position.y = 1.56;
      const orbColor = new THREE.Color(color);
      const orb = new THREE.Mesh(
        new THREE.SphereGeometry(0.05, 12, 10),
        new THREE.MeshStandardMaterial({ color: orbColor, emissive: orbColor, emissiveIntensity: 1.3, roughness: 0.3 })
      );
      orb.position.y = 1.67;
      g.add(stem, orb);
      break;
    }
  }
  return g;
}

// ── Cute miniature prop held in the right hand ──────────────────────────────
function buildProp(prop: PropType): THREE.Group {
  const g = new THREE.Group();
  switch (prop) {
    case "tablet": {
      const frame = new THREE.Mesh(
        new THREE.BoxGeometry(0.21, 0.28, 0.016),
        new THREE.MeshStandardMaterial({ color: 0x0b1324, emissive: 0x67e8f9, emissiveIntensity: 0.75, roughness: 0.3 })
      );
      frame.position.set(0.06, -0.36, 0.12);
      frame.rotation.x = -0.5;
      g.add(frame);
      break;
    }
    case "wrench": {
      const steel = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.25, metalness: 0.85 });
      const handle = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.24, 0.035), steel);
      handle.position.set(0.06, -0.38, 0.08);
      handle.rotation.x = -0.4;
      const head = new THREE.Mesh(new THREE.TorusGeometry(0.05, 0.018, 6, 12, Math.PI * 1.5), steel);
      head.position.set(0.06, -0.26, 0.13);
      head.rotation.x = -0.4;
      g.add(handle, head);
      break;
    }
    case "clipboard": {
      const board = new THREE.Mesh(
        new THREE.BoxGeometry(0.19, 0.25, 0.016),
        new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.7 })
      );
      board.position.set(0.06, -0.37, 0.10);
      board.rotation.x = -0.35;
      const clip = new THREE.Mesh(
        new THREE.BoxGeometry(0.06, 0.03, 0.022),
        new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.4, metalness: 0.6 })
      );
      clip.position.set(0.06, -0.26, 0.075);
      g.add(board, clip);
      break;
    }
    case "slate": {
      const slate = new THREE.Mesh(
        new THREE.BoxGeometry(0.24, 0.17, 0.016),
        new THREE.MeshStandardMaterial({ color: 0x1e1b4b, emissive: 0xc084fc, emissiveIntensity: 0.85, roughness: 0.3 })
      );
      slate.position.set(0.06, -0.38, 0.12);
      slate.rotation.x = -1.0;
      g.add(slate);
      break;
    }
    case "coffee": {
      const mug = new THREE.Mesh(
        new THREE.CylinderGeometry(0.045, 0.038, 0.07, 10),
        new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.5 })
      );
      mug.position.set(0.07, -0.36, 0.08);
      const band = new THREE.Mesh(
        new THREE.CylinderGeometry(0.046, 0.046, 0.02, 10),
        new THREE.MeshStandardMaterial({ color: 0x6ee7b7, roughness: 0.6 })
      );
      band.position.set(0.07, -0.35, 0.08);
      const handle = new THREE.Mesh(
        new THREE.TorusGeometry(0.026, 0.008, 6, 12),
        new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.5 })
      );
      handle.position.set(0.12, -0.36, 0.08);
      g.add(mug, band, handle);
      break;
    }
    case "megaphone": {
      const cone = new THREE.Mesh(
        new THREE.CylinderGeometry(0.075, 0.028, 0.17, 12),
        new THREE.MeshStandardMaterial({ color: 0xf9a8d4, roughness: 0.5 })
      );
      cone.rotation.x = Math.PI / 2;
      cone.position.set(0.07, -0.34, 0.12);
      const grip = new THREE.Mesh(
        new THREE.BoxGeometry(0.03, 0.06, 0.03),
        new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5 })
      );
      grip.position.set(0.07, -0.38, 0.06);
      g.add(cone, grip);
      break;
    }
  }
  return g;
}

// ── Chibi bot rig factory (~0.60x cute scale: height ≈1.62, radius ≈0.42) ───
interface ChibiBotSpec {
  name: string;
  subtitle: string;
  color: string;
  hat: RosterHatStyle;
  prop: PropType;
  withPill: boolean;
}

function buildChibiBot(spec: ChibiBotSpec): ChibiRig {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);

  const baseCoatColor = new THREE.Color(spec.color);
  const coatMat = new THREE.MeshStandardMaterial({ color: baseCoatColor.clone(), roughness: 0.62, metalness: 0.08 });
  const skinMat = new THREE.MeshStandardMaterial({ color: 0xfffdf9, roughness: 0.55, metalness: 0.02 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4, metalness: 0.25 });

  // Stubby legs (waddle pivots at hips)
  const legGeo = new THREE.CapsuleGeometry(0.085, 0.14, 3, 8);
  const footGeo = new THREE.SphereGeometry(0.095, 10, 8);
  const leftLeg = new THREE.Group();
  leftLeg.position.set(-0.12, 0.34, 0);
  const leftLegMesh = new THREE.Mesh(legGeo, darkMat);
  leftLegMesh.position.y = -0.12;
  const leftFoot = new THREE.Mesh(footGeo, darkMat);
  leftFoot.scale.set(1, 0.7, 1.25);
  leftFoot.position.set(0, -0.26, 0.03);
  leftLeg.add(leftLegMesh, leftFoot);
  const rightLeg = leftLeg.clone();
  rightLeg.position.set(0.12, 0.34, 0);
  root.add(leftLeg, rightLeg);

  // Chubby capsule coat torso + white collar ring
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.32, 0.52, 14), coatMat);
  torso.position.y = 0.64;
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.235, 0.045, 8, 20), skinMat);
  collar.rotation.x = -Math.PI / 2;
  collar.position.y = 0.885;
  body.add(torso, collar);

  // Stubby arms + prop in right hand
  const armGeo = new THREE.CapsuleGeometry(0.07, 0.22, 3, 8);
  const handGeo = new THREE.SphereGeometry(0.075, 10, 8);
  const leftArm = new THREE.Group();
  leftArm.position.set(-0.36, 0.80, 0);
  const leftArmMesh = new THREE.Mesh(armGeo, coatMat);
  leftArmMesh.position.y = -0.15;
  const leftHand = new THREE.Mesh(handGeo, skinMat);
  leftHand.position.set(0, -0.31, 0.02);
  leftArm.add(leftArmMesh, leftHand);
  const rightArm = new THREE.Group();
  rightArm.position.set(0.36, 0.80, 0);
  const rightArmMesh = new THREE.Mesh(armGeo, coatMat);
  rightArmMesh.position.y = -0.15;
  const rightHand = new THREE.Mesh(handGeo, skinMat);
  rightHand.position.set(0, -0.31, 0.02);
  rightArm.add(rightArmMesh, rightHand, buildProp(spec.prop));
  body.add(leftArm, rightArm);

  // Big adorable chibi head + rosy cheeks
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.35, 16, 14), skinMat);
  head.scale.set(1.08, 0.94, 0.98);
  head.position.y = 1.18;
  const cheekGeo = new THREE.SphereGeometry(0.042, 8, 6);
  const cheekMat = new THREE.MeshStandardMaterial({ color: 0xfda4af, roughness: 1 });
  const cheekL = new THREE.Mesh(cheekGeo, cheekMat);
  cheekL.position.set(-0.20, 1.10, 0.27);
  const cheekR = new THREE.Mesh(cheekGeo, cheekMat);
  cheekR.position.set(0.20, 1.10, 0.27);
  root.add(head, cheekL, cheekR);

  // Dark rounded visor + expressive LED face
  const visor = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.095, 0.30, 4, 12),
    new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.25, metalness: 0.4 })
  );
  visor.rotation.z = Math.PI / 2;
  visor.scale.set(1, 1, 0.5);
  visor.position.set(0, 1.19, 0.30);
  root.add(visor);

  const faceCanvas = document.createElement("canvas");
  faceCanvas.width = 128;
  faceCanvas.height = 64;
  const faceCtx = faceCanvas.getContext("2d")!;
  const faceTex = new THREE.CanvasTexture(faceCanvas);
  faceTex.colorSpace = THREE.SRGBColorSpace;
  const facePlane = new THREE.Mesh(
    new THREE.PlaneGeometry(0.40, 0.20),
    new THREE.MeshBasicMaterial({ map: faceTex, transparent: true, depthWrite: false, toneMapped: false })
  );
  facePlane.position.set(0, 1.19, 0.365);
  root.add(facePlane);

  root.add(buildHat(spec.hat, spec.color));

  // Compact pill nameplate
  const nameCanvas = document.createElement("canvas");
  nameCanvas.width = 256;
  nameCanvas.height = 72;
  const nameCtx = nameCanvas.getContext("2d")!;
  const nameTex = new THREE.CanvasTexture(nameCanvas);
  nameTex.colorSpace = THREE.SRGBColorSpace;
  drawNameplate(nameCtx, nameTex, spec.name, spec.subtitle, spec.color);
  const nameplate = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: nameTex, transparent: true, depthWrite: false, toneMapped: false })
  );
  nameplate.scale.set(1.18, 0.34, 1);
  nameplate.position.set(0, 1.82, 0);
  root.add(nameplate);

  // Floor selection ring + active status halo
  const selectionRing = new THREE.Mesh(
    new THREE.RingGeometry(0.46, 0.60, 24),
    new THREE.MeshBasicMaterial({
      color: 0x22d3ee, transparent: true, opacity: 0.9,
      side: THREE.DoubleSide, depthWrite: false, toneMapped: false,
    })
  );
  selectionRing.rotation.x = -Math.PI / 2;
  selectionRing.position.y = 0.02;
  selectionRing.visible = false;
  root.add(selectionRing);

  const statusHaloMat = new THREE.MeshBasicMaterial({
    color: spec.color, transparent: true, opacity: 0,
    side: THREE.DoubleSide, depthWrite: false, toneMapped: false,
  });
  const statusHalo = new THREE.Mesh(new THREE.RingGeometry(0.62, 0.74, 24), statusHaloMat);
  statusHalo.rotation.x = -Math.PI / 2;
  statusHalo.position.y = 0.015;
  statusHalo.visible = false;
  root.add(statusHalo);

  // Floating OFFLINE / CONN ERROR pill (core bots only)
  let statusPill: THREE.Sprite | undefined;
  let statusPillCtx: CanvasRenderingContext2D | undefined;
  let statusPillTex: THREE.CanvasTexture | undefined;
  if (spec.withPill) {
    const pillCanvas = document.createElement("canvas");
    pillCanvas.width = 256;
    pillCanvas.height = 64;
    statusPillCtx = pillCanvas.getContext("2d")!;
    statusPillTex = new THREE.CanvasTexture(pillCanvas);
    statusPillTex.colorSpace = THREE.SRGBColorSpace;
    statusPill = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: statusPillTex, transparent: true, depthWrite: false, toneMapped: false })
    );
    statusPill.scale.set(1.15, 0.30, 1);
    statusPill.position.set(0, 2.18, 0);
    statusPill.visible = false;
    root.add(statusPill);
  }

  return {
    root,
    body,
    leftLeg,
    rightLeg,
    leftArm,
    rightArm,
    coatMat,
    baseCoatColor,
    faceTex,
    faceCtx,
    faceExpr: "calm",
    baseExpr: "calm",
    blinkCooldown: 1 + (hashSlug(spec.name) % 250) / 100,
    blinkUntil: 0,
    nameplate,
    selectionRing,
    statusHalo,
    statusHaloMat,
    statusPill,
    statusPillCtx,
    statusPillTex,
    lastPillKind: "none",
    targetPos: new THREE.Vector3(),
    targetYaw: 0,
    working: false,
    walkPhase: 0,
    idlePhase: (hashSlug(spec.name + spec.subtitle) % 628) / 100,
  };
}

function setFace(rig: ChibiRig, expr: BotExpression) {
  if (rig.faceExpr === expr) return;
  rig.faceExpr = expr;
  drawFace(rig.faceCtx, rig.faceTex, expr);
}

// ─────────────────────────────────────────────────────────────────────────────
// Scene controller factory
// ─────────────────────────────────────────────────────────────────────────────
export function createWorkshopScene(
  container: HTMLDivElement,
  onSelectAgent: (agent: AgentName) => void
): WorkshopSceneController {
  const width = Math.max(container.clientWidth, 320);
  const height = Math.max(container.clientHeight, 320);

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "low-power" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
  renderer.setSize(width, height);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.9;
  renderer.domElement.style.display = "block";
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = BG_PASTEL;

  const camera = new THREE.PerspectiveCamera(34, width / height, 0.5, 95);
  camera.position.copy(DEFAULT_CAM_POS);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new RoomEnvironment();
  const envTarget = pmrem.fromScene(envScene, 0.04);
  scene.environment = envTarget.texture;
  envScene.dispose();
  pmrem.dispose();

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(DEFAULT_CAM_TARGET);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 5.5;
  controls.maxDistance = 24.0;
  controls.maxPolarAngle = 1.45;
  controls.minPolarAngle = 0.12;
  controls.update();

  // Lights (pastel-tuned; applyTheme restores brighter values in dark mode)
  const hemiLight = new THREE.HemisphereLight(0xfff6e8, 0xcfc4b2, 0.78);
  scene.add(hemiLight);
  const keyLight = new THREE.DirectionalLight(0xffffff, 1.25);
  keyLight.position.set(7, 11, 6);
  scene.add(keyLight);
  const fillLight = new THREE.DirectionalLight(0xbfdbfe, 0.4);
  fillLight.position.set(-6, 7, -5);
  scene.add(fillLight);
  const coreGlow = new THREE.PointLight(0x7dd3fc, 0.7, 7);
  coreGlow.position.set(0, 2.3, 0.15);
  scene.add(coreGlow);

  // Shared materials
  const frameWhiteMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6 });
  const frameDarkMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5, metalness: 0.3 });
  const oakMat = new THREE.MeshStandardMaterial({ color: 0xc8a97e, roughness: 0.65 });
  const deskOakMat = new THREE.MeshStandardMaterial({ color: 0xd4a373, roughness: 0.6 });
  const whiteOakMat = new THREE.MeshStandardMaterial({ color: 0xefe5d3, roughness: 0.7 });
  const steelMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.5, metalness: 0.55 });
  const boardWhiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.75 });
  const mintMat = new THREE.MeshStandardMaterial({ color: 0x6ee7b7, roughness: 0.5 });
  const laptopMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.45, metalness: 0.4 });
  const lineGreyMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.7 });

  // Floor — 24.0 x 12.2 isometric campus (dual pre-baked CanvasTextures),
  // grows south (+z) when custom-department annex rows appear.
  const baseFloorLayout: FloorLayout = {
    zMin: -5.9,
    zMax: 6.3,
    totalDepth: 12.2,
    rugs: RUG_DEFS,
  };
  let floorTexPastel = createCampusFloorTexture("pastel", baseFloorLayout);
  let floorTexDark = createCampusFloorTexture("dark", baseFloorLayout);
  let currentTheme: HudThemeMode = "pastel";
  const floorTopMat = new THREE.MeshStandardMaterial({ map: floorTexPastel, roughness: 0.92, metalness: 0.02 });
  const floorMesh = new THREE.Mesh(new THREE.PlaneGeometry(24.0, 12.2), floorTopMat);
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.position.set(0, 0, 0.2);
  scene.add(floorMesh);

  // Front floor Emergency LED bar (shifts south with dynamic floor zMax)
  const ledMat = new THREE.MeshStandardMaterial({
    color: 0x450a0a, emissive: 0xef4444, emissiveIntensity: 0.12, roughness: 0.4,
  });
  const ledBar = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.07, 0.14), ledMat);
  ledBar.position.set(0, 0.045, 6.0);
  const ledBase = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.05, 0.2), frameDarkMat);
  ledBase.position.set(0, 0.02, 6.0);
  scene.add(ledBar, ledBase);

  let activeZoneFocus: TeamZoneId = "all";
  let userAdjustedCamera = false;

  // ── Phase E: dynamic South-Annex pods for custom departments ──
  const dynamicPodsGroup = new THREE.Group();
  scene.add(dynamicPodsGroup);
  const dynamicPodCenters = new Map<string, THREE.Vector3>();
  const dynamicTeamFocus = new Map<string, { pos: THREE.Vector3; target: THREE.Vector3 }>();
  const dynamicTeamSlots = new Map<string, TeamSlotLayout>();
  const dynamicProps = new Map<string, PropType>();
  let extraLayoutSignature = "";
  const dynamicAllCam = {
    pos: DEFAULT_CAM_POS.clone(),
    target: DEFAULT_CAM_TARGET.clone(),
  };

  // Per-pod cloned materials — disposeObject3D disposes every material on
  // traverse, so shared materials would be destroyed for sibling pods.
  const buildDynamicPod = (pod: DynamicPodLayout) => {
    const { cx, cz, x1, z0, theme } = pod;
    const g = new THREE.Group();

    const deskMat = new THREE.MeshStandardMaterial({ color: 0xd4a373, roughness: 0.6 });
    const legMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.5, metalness: 0.55 });
    const laptopMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.45, metalness: 0.4 });
    const screenMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      emissive: new THREE.Color(theme.color),
      emissiveIntensity: 0.35,
      roughness: 0.4,
    });
    const trayMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(theme.color),
      emissive: new THREE.Color(theme.color),
      emissiveIntensity: 0.25,
      roughness: 0.4,
    });
    const potMat = new THREE.MeshStandardMaterial({ color: 0xb45309, roughness: 0.8 });
    const leafMat = new THREE.MeshStandardMaterial({ color: 0x34d399, roughness: 0.6 });

    // Waist-high executive desk (y=0.76) centered at cz - 0.28 so working bots
    // stand behind the desk (cz - 1.08) facing +Z over the laptop toward the camera!
    const deskZ = cz - 0.28;
    const deskTop = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.07, 0.92), deskMat);
    deskTop.position.set(cx, 0.76, deskZ);
    g.add(deskTop);
    const legGeo = new THREE.BoxGeometry(0.06, 0.74, 0.06);
    for (const [lx, lz] of [
      [cx - 1.1, deskZ - 0.38],
      [cx + 1.1, deskZ - 0.38],
      [cx - 1.1, deskZ + 0.38],
      [cx + 1.1, deskZ + 0.38],
    ] as const) {
      const leg = new THREE.Mesh(legGeo, legMat);
      leg.position.set(lx, 0.37, lz);
      g.add(leg);
    }

    // Laptop facing the executive side behind the desk (-Z) so the working bot
    // faces +Z (toward laptop AND user camera) with LED eyes 100% visible
    const laptopBase = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.025, 0.32), laptopMat);
    laptopBase.position.set(cx - 0.58, 0.81, deskZ);
    const laptopScreen = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.3, 0.02), screenMat);
    laptopScreen.position.set(cx - 0.58, 0.95, deskZ + 0.15);
    laptopScreen.rotation.x = 0.2;
    g.add(laptopBase, laptopScreen);

    // Department-color document tray on right side of desk
    const tray = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.05, 0.3), trayMat);
    tray.position.set(cx + 0.58, 0.82, deskZ);
    g.add(tray);

    // Mini plant in the back-right corner of the pod
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 0.16, 10), potMat);
    pot.position.set(x1 - 0.55, 0.08, z0 + 0.55);
    g.add(pot);
    const leafGeo = new THREE.ConeGeometry(0.09, 0.26, 6);
    for (let i = 0; i < 3; i++) {
      const leaf = new THREE.Mesh(leafGeo, leafMat);
      leaf.position.set(x1 - 0.55, 0.28 + i * 0.05, z0 + 0.55);
      leaf.rotation.z = (i - 1) * 0.35;
      g.add(leaf);
    }

    dynamicPodsGroup.add(g);
  };

  // Re-derive the South-Annex layout from the current roster (only when the
  // set of custom department ids, colors, OR display labels changes — zero
  // allocation otherwise).
  const rebuildDynamicLayout = (
    st: WorkshopSceneState,
    onAllCamChanged?: () => void
  ) => {
    const list = st.rosterBots.slice(0, ROSTER_MAX_VISIBLE);
    const extraTeams: string[] = [];
    const teamLabels = new Map<string, string>();
    const teamColors = new Map<string, string>();
    const seenTeam = new Set<string>();
    for (const bot of list) {
      if (!isCoreTeamId(bot.team)) {
        if (!seenTeam.has(bot.team)) {
          seenTeam.add(bot.team);
          extraTeams.push(bot.team);
        }
        const label =
          typeof bot.teamLabel === "string" ? bot.teamLabel.trim() : "";
        if (label && !teamLabels.has(bot.team)) teamLabels.set(bot.team, label);
        const color =
          typeof bot.color === "string" && /^#[0-9a-fA-F]{6}$/.test(bot.color.trim())
            ? bot.color.trim()
            : "";
        if (color && !teamColors.has(bot.team)) teamColors.set(bot.team, color);
      }
    }
    const signature = extraTeams
      .map(
        (t) => `${t}:${teamColors.get(t) ?? ""}:${teamLabels.get(t) ?? ""}`
      )
      .join(",");
    if (signature === extraLayoutSignature) return;
    extraLayoutSignature = signature;

    // Clear previous annex pods
    for (const child of [...dynamicPodsGroup.children]) {
      dynamicPodsGroup.remove(child);
      disposeObject3D(child);
    }
    dynamicPodCenters.clear();
    dynamicTeamFocus.clear();
    dynamicTeamSlots.clear();
    dynamicProps.clear();

    const rows = Math.ceil(extraTeams.length / 3);
    // X bounds per row count: 1 → centered; 2 → left/right; 3 → thirds.
    const X_BOUNDS: Array<Array<[number, number]>> = [
      [[-3.2, 3.2]],
      [[-7.4, -1.0], [1.0, 7.4]],
      [[-10.8, -4.4], [-3.2, 3.2], [4.4, 10.8]],
    ];

    const rugs: RugDef[] = [...RUG_DEFS];
    for (let r = 0; r < rows; r++) {
      const rowTeams = extraTeams.slice(r * 3, r * 3 + 3);
      const bounds = X_BOUNDS[rowTeams.length - 1];
      const z0 = ANNEX_Z0_BASE + r * ANNEX_ROW_DEPTH;
      const z1 = ANNEX_Z1_BASE + r * ANNEX_ROW_DEPTH;
      const cz = ANNEX_CZ_BASE + r * ANNEX_ROW_DEPTH;
      for (let k = 0; k < rowTeams.length; k++) {
        const team = rowTeams[k];
        const [x0, x1] = bounds[k];
        const cx = (x0 + x1) / 2;
        const theme = getDepartmentTheme(
          team,
          teamColors.get(team),
          teamLabels.get(team)
        );
        rugs.push({
          x0, x1, z0, z1,
          fill: theme.rugFillPastel,
          fillDark: theme.rugFillDark,
          border: theme.rugBorder,
          ink: theme.rugInk,
          label: theme.rugLabel,
        });
        dynamicPodCenters.set(team, new THREE.Vector3(cx, 0, cz));
        dynamicTeamFocus.set(team, {
          pos: new THREE.Vector3(cx, 5.1, cz + 7.6),
          target: new THREE.Vector3(cx, 0.85, cz),
        });
        dynamicTeamSlots.set(team, {
          standby: [
            [cx - 1.25, cz + 0.95],
            [cx + 1.25, cz + 0.95],
            [cx, cz + 1.15],
            [cx - 2.25, cz + 0.65],
            [cx + 2.25, cz + 0.65],
          ],
          standbyYaw: 0.0,
          // Walks behind the executive desk (staggered X from standby bots) and
          // faces +Z (0.0 rad) straight over the laptop/tray toward the camera!
          working: (i) => [
            cx + (i % 2 === 0 ? -0.58 : 0.58),
            cz - 1.08,
            0.0,
          ],
        });
        dynamicProps.set(team, theme.prop);
        buildDynamicPod({ team, theme, cx, cz, x0, x1, z0, z1 });
      }
    }

    // Re-bake floor textures for the new depth (annex rows extend +z).
    const zMin = -5.9;
    const zMax = ANNEX_FLOOR_Z_MAX_BASE + rows * ANNEX_ROW_DEPTH;
    const totalDepth = zMax - zMin;
    const layout: FloorLayout = { zMin, zMax, totalDepth, rugs };
    const oldPastel = floorTexPastel;
    const oldDark = floorTexDark;
    floorTexPastel = createCampusFloorTexture("pastel", layout);
    floorTexDark = createCampusFloorTexture("dark", layout);
    floorTopMat.map = currentTheme === "pastel" ? floorTexPastel : floorTexDark;
    floorTopMat.needsUpdate = true;
    oldPastel.dispose();
    oldDark.dispose();

    floorMesh.geometry.dispose();
    floorMesh.geometry = new THREE.PlaneGeometry(24.0, totalDepth);
    floorMesh.position.set(0, 0, (zMin + zMax) / 2);

    ledBar.position.z = zMax - 0.3;
    ledBase.position.z = zMax - 0.3;

    controls.maxDistance = 24.0 + rows * 6.0;

    // Dynamic "All Campus" camera preset (glides out as the annex grows).
    dynamicAllCam.pos.set(0.2, 8.3 + rows * 1.9, 16.4 + rows * 5.0);
    dynamicAllCam.target.set(0, 0.9, 0.2 + rows * 2.1);
    onAllCamChanged?.();
  };

  // Cutaway back wall (z = -5.7): warm sand-cream upper + oak wainscoting + oak trim
  const wallUpperMat = new THREE.MeshStandardMaterial({ color: 0xdfd5c3, roughness: 0.95 });
  const wallLowerMat = new THREE.MeshStandardMaterial({ color: 0xc4a984, roughness: 0.85 });
  const wallTrimMat = new THREE.MeshStandardMaterial({ color: 0xc8a97e, roughness: 0.7 });
  const wallUpper = new THREE.Mesh(new THREE.BoxGeometry(24.0, 3.5, 0.12), wallUpperMat);
  wallUpper.position.set(0, 3.54, -5.7);
  const wallLower = new THREE.Mesh(new THREE.BoxGeometry(24.0, 1.7, 0.12), wallLowerMat);
  wallLower.position.set(0, 0.85, -5.7);
  const wallTrim = new THREE.Mesh(new THREE.BoxGeometry(24.0, 0.09, 0.18), wallTrimMat);
  wallTrim.position.set(0, 1.74, -5.68);
  scene.add(wallUpper, wallLower, wallTrim);

  // 2 bright pastel sky windows with oak mullions
  const windowSkyMat = new THREE.MeshStandardMaterial({
    color: 0x7dd3fc, emissive: 0x38bdf8, emissiveIntensity: 0.18, roughness: 0.4,
  });
  const addWindow = (x: number) => {
    const g = new THREE.Group();
    g.position.set(x, 3.5, -5.48);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(1.75, 1.55, 0.06), frameWhiteMat);
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(1.55, 1.35), windowSkyMat);
    pane.position.z = 0.035;
    const mullionV = new THREE.Mesh(new THREE.BoxGeometry(0.05, 1.35, 0.02), oakMat);
    mullionV.position.z = 0.05;
    const mullionH = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.05, 0.02), oakMat);
    mullionH.position.z = 0.05;
    g.add(frame, pane, mullionV, mullionH);
    scene.add(g);
  };
  addWindow(-6.9);
  addWindow(6.9);

  // Live Campus Wallboard (dark #0B1324, 6.2 x 2.1)
  const wallboardCanvas = document.createElement("canvas");
  wallboardCanvas.width = 640;
  wallboardCanvas.height = 216;
  const wallboardCtx = wallboardCanvas.getContext("2d")!;
  const wallboardTex = new THREE.CanvasTexture(wallboardCanvas);
  wallboardTex.colorSpace = THREE.SRGBColorSpace;
  const wallboard = new THREE.Mesh(
    new THREE.PlaneGeometry(6.2, 2.1),
    new THREE.MeshBasicMaterial({ map: wallboardTex, toneMapped: false })
  );
  wallboard.position.set(0, 3.55, -5.42);
  const wallboardFrame = new THREE.Mesh(new THREE.BoxGeometry(6.36, 2.26, 0.05), frameDarkMat);
  wallboardFrame.position.set(0, 3.55, -5.45);
  scene.add(wallboard, wallboardFrame);

  // Dual wall-mounted safety siren beacons
  const sirenMat = new THREE.MeshStandardMaterial({
    color: 0x7f1d1d, emissive: 0xef4444, emissiveIntensity: 0.15, roughness: 0.3,
  });
  const addSiren = (x: number) => {
    const g = new THREE.Group();
    g.position.set(x, 4.1, -5.3);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.12, 0.08, 12), frameDarkMat);
    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 10), sirenMat);
    dome.position.y = 0.09;
    g.add(base, dome);
    scene.add(g);
  };
  addSiren(-3.85);
  addSiren(3.85);

  // ── Pod 1 Center — COMMAND & STRATEGY: Strategy Hub Table + Holo-Core ──
  const tableRim = new THREE.Mesh(new THREE.BoxGeometry(2.7, 0.06, 1.6), oakMat);
  tableRim.position.set(0, 0.70, 0.15);
  const tableTop = new THREE.Mesh(
    new THREE.BoxGeometry(2.6, 0.07, 1.5),
    new THREE.MeshStandardMaterial({
      color: 0xf1f5f9, roughness: 0.28, metalness: 0.05, transparent: true, opacity: 0.82,
    })
  );
  tableTop.position.set(0, 0.755, 0.15);
  const tableLegGeo = new THREE.BoxGeometry(0.09, 0.68, 1.3);
  const tableLegL = new THREE.Mesh(tableLegGeo, oakMat);
  tableLegL.position.set(-1.18, 0.35, 0.15);
  const tableLegR = new THREE.Mesh(tableLegGeo, oakMat);
  tableLegR.position.set(1.18, 0.35, 0.15);
  scene.add(tableRim, tableTop, tableLegL, tableLegR);

  const coreMat = new THREE.MeshStandardMaterial({
    color: 0x67e8f9, emissive: 0x67e8f9, emissiveIntensity: 1.1, roughness: 0.2, metalness: 0.1,
  });
  const machineCore = new THREE.Mesh(new THREE.OctahedronGeometry(0.17), coreMat);
  machineCore.position.set(0, 1.28, 0.15);
  const holoMat = new THREE.MeshBasicMaterial({
    color: 0x67e8f9, transparent: true, opacity: 0.85, toneMapped: false, side: THREE.DoubleSide,
  });
  const holoScanRing = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.014, 8, 40), holoMat);
  holoScanRing.position.set(0, 1.05, 0.15);
  holoScanRing.rotation.x = -Math.PI / 2;
  const radarMat = new THREE.MeshBasicMaterial({
    color: 0x67e8f9, transparent: true, opacity: 0.4, side: THREE.DoubleSide,
    depthWrite: false, toneMapped: false,
  });
  const radarRing = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.36, 32), radarMat);
  radarRing.position.set(0, 0.80, 0.15);
  radarRing.rotation.x = -Math.PI / 2;
  scene.add(machineCore, holoScanRing, radarRing);

  // ── Pod 2 Right — ENGINEERING & QA ──
  const deskTop = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.07, 1.05), deskOakMat);
  deskTop.position.set(7.4, 1.06, -1.35);
  scene.add(deskTop);
  const deskLegGeo = new THREE.BoxGeometry(0.07, 1.02, 0.07);
  for (const [lx, lz] of [[6.3, -1.78], [8.5, -1.78], [6.3, -0.92], [8.5, -0.92]] as const) {
    const leg = new THREE.Mesh(deskLegGeo, steelMat);
    leg.position.set(lx, 0.51, lz);
    scene.add(leg);
  }
  // Dual glowing code monitors
  const codeTex = createCodeScreenTexture();
  const cncScreenMat = new THREE.MeshStandardMaterial({
    color: 0x0b1324, emissive: 0xffffff, emissiveMap: codeTex, emissiveIntensity: 1.05, roughness: 0.35,
  });
  const addMonitor = (x: number) => {
    const g = new THREE.Group();
    g.position.set(x, 1.10, -1.62);
    const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.05, 0.22, 8), steelMat);
    stand.position.y = 0.11;
    const screen = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.4, 0.03), cncScreenMat);
    screen.position.y = 0.42;
    screen.rotation.x = -0.07;
    g.add(stand, screen);
    scene.add(g);
  };
  addMonitor(7.0);
  addMonitor(7.8);
  const keyboard = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.025, 0.2), laptopMat);
  keyboard.position.set(7.4, 1.11, -1.15);
  scene.add(keyboard);

  // Cute compact pastel-coral Desktop Mini Cobot Arm
  const cobotMat = new THREE.MeshStandardMaterial({ color: 0xff8f6e, roughness: 0.45, metalness: 0.15 });
  const cobotBase = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.21, 0.09, 14), cobotMat);
  cobotBase.position.set(5.3, 0.045, -1.0);
  const cobotShoulder = new THREE.Group();
  cobotShoulder.position.set(5.3, 0.09, -1.0);
  const cobotUpper = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.44, 0.075), cobotMat);
  cobotUpper.position.y = 0.22;
  const cobotElbow = new THREE.Group();
  cobotElbow.position.y = 0.44;
  const cobotFore = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.36, 0.06), cobotMat);
  cobotFore.position.y = 0.18;
  const gripperGeo = new THREE.BoxGeometry(0.02, 0.09, 0.03);
  const gripperL = new THREE.Mesh(gripperGeo, steelMat);
  gripperL.position.set(-0.035, 0.38, 0);
  const gripperR = new THREE.Mesh(gripperGeo, steelMat);
  gripperR.position.set(0.035, 0.38, 0);
  cobotElbow.add(cobotFore, gripperL, gripperR);
  cobotShoulder.add(cobotUpper, cobotElbow);
  scene.add(cobotBase, cobotShoulder);

  // QA Checklist Stand
  const qaPole = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 1.15, 8), steelMat);
  qaPole.position.set(8.9, 0.575, 0.4);
  const qaBoard = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.7, 0.035), boardWhiteMat);
  qaBoard.position.set(8.9, 1.32, 0.4);
  qaBoard.rotation.x = -0.1;
  scene.add(qaPole, qaBoard);
  const checkMat = new THREE.MeshStandardMaterial({
    color: 0x4ade80, emissive: 0x22c55e, emissiveIntensity: 0.35, roughness: 0.5,
  });
  for (let i = 0; i < 4; i++) {
    const check = new THREE.Mesh(
      new THREE.BoxGeometry(0.3, 0.035, 0.012),
      i % 2 === 0 ? checkMat : lineGreyMat
    );
    check.position.set(8.9, 1.52 - i * 0.14, 0.43);
    scene.add(check);
  }

  // ── Pod 3 Front-Left — EXECUTIVE & OFFICE ──
  const officeDeskTop = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.07, 1.05), whiteOakMat);
  officeDeskTop.position.set(-7.4, 0.74, 1.45);
  scene.add(officeDeskTop);
  const officeLegGeo = new THREE.BoxGeometry(0.07, 0.72, 0.07);
  for (const [lx, lz] of [[-8.4, 1.02], [-6.4, 1.02], [-8.4, 1.88], [-6.4, 1.88]] as const) {
    const leg = new THREE.Mesh(officeLegGeo, steelMat);
    leg.position.set(lx, 0.36, lz);
    scene.add(leg);
  }
  // Sleek laptop
  const laptopBase = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.025, 0.3), laptopMat);
  laptopBase.position.set(-7.55, 0.79, 1.42);
  const laptopScreen = new THREE.Mesh(
    new THREE.BoxGeometry(0.44, 0.29, 0.018),
    new THREE.MeshStandardMaterial({ color: 0x1e293b, emissive: 0x93c5fd, emissiveIntensity: 0.35, roughness: 0.4 })
  );
  laptopScreen.position.set(-7.55, 0.93, 1.30);
  laptopScreen.rotation.x = -0.25;
  scene.add(laptopBase, laptopScreen);
  // Mint organizer tray
  const tray = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.06, 0.26), mintMat);
  tray.position.set(-6.65, 0.80, 1.55);
  const trayInner = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.03, 0.20), whiteOakMat);
  trayInner.position.set(-6.65, 0.825, 1.55);
  scene.add(tray, trayInner);

  // Schedule Whiteboard stand
  const wbLegGeo = new THREE.CylinderGeometry(0.025, 0.025, 1.15, 8);
  const wbLegL = new THREE.Mesh(wbLegGeo, steelMat);
  wbLegL.position.set(-9.5, 0.55, 1.42);
  wbLegL.rotation.z = 0.16;
  const wbLegR = new THREE.Mesh(wbLegGeo, steelMat);
  wbLegR.position.set(-9.1, 0.55, 1.42);
  wbLegR.rotation.z = -0.16;
  const scheduleBoard = new THREE.Mesh(new THREE.BoxGeometry(0.74, 0.94, 0.04), boardWhiteMat);
  scheduleBoard.position.set(-9.3, 1.28, 1.38);
  scheduleBoard.rotation.x = -0.12;
  scene.add(wbLegL, wbLegR, scheduleBoard);
  for (let i = 0; i < 4; i++) {
    const line = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.045, 0.012), lineGreyMat);
    line.position.set(-9.3, 1.52 - i * 0.16, 1.41);
    scene.add(line);
  }
  const noteYellowMat = new THREE.MeshStandardMaterial({ color: 0xfde68a, roughness: 0.7 });
  const notePinkMat = new THREE.MeshStandardMaterial({ color: 0xf9a8d4, roughness: 0.7 });
  const note1 = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.012), noteYellowMat);
  note1.position.set(-9.52, 1.02, 1.41);
  const note2 = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.012), notePinkMat);
  note2.position.set(-9.12, 1.0, 1.41);
  scene.add(note1, note2);

  // Mint Espresso Machine + 2 tiny ceramic cups on side bar
  const barCabinet = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.62, 0.55), whiteOakMat);
  barCabinet.position.set(-5.4, 0.31, 1.35);
  const barTop = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.05, 0.62), oakMat);
  barTop.position.set(-5.4, 0.645, 1.35);
  const espresso = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.42, 0.32), mintMat);
  espresso.position.set(-5.58, 0.88, 1.35);
  const espressoTop = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.05, 0.34), steelMat);
  espressoTop.position.set(-5.58, 1.11, 1.35);
  const spout = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.08, 8), steelMat);
  spout.position.set(-5.58, 0.72, 1.44);
  const cupGeo = new THREE.CylinderGeometry(0.035, 0.028, 0.055, 10);
  const cupWhiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.45 });
  const cup1 = new THREE.Mesh(cupGeo, cupWhiteMat);
  cup1.position.set(-5.22, 0.695, 1.28);
  const cup2 = new THREE.Mesh(cupGeo, cupWhiteMat);
  cup2.position.set(-5.14, 0.695, 1.47);
  scene.add(barCabinet, barTop, espresso, espressoTop, spout, cup1, cup2);

  // ── Pod 4 Back-Left — MARKETING & CREATIVE ──
  // Wooden A-frame Moodboard Easel with colorful pastel campaign cards
  const easelLegGeo = new THREE.CylinderGeometry(0.026, 0.026, 1.55, 8);
  const eLeg1 = new THREE.Mesh(easelLegGeo, deskOakMat);
  eLeg1.position.set(-9.52, 0.75, -3.28);
  eLeg1.rotation.z = 0.15;
  eLeg1.rotation.x = -0.1;
  const eLeg2 = new THREE.Mesh(easelLegGeo, deskOakMat);
  eLeg2.position.set(-9.08, 0.75, -3.28);
  eLeg2.rotation.z = -0.15;
  eLeg2.rotation.x = -0.1;
  const eLeg3 = new THREE.Mesh(easelLegGeo, deskOakMat);
  eLeg3.position.set(-9.3, 0.75, -3.58);
  eLeg3.rotation.x = 0.22;
  const easelBoard = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.72, 0.03), deskOakMat);
  easelBoard.position.set(-9.3, 1.08, -3.26);
  easelBoard.rotation.x = -0.14;
  scene.add(eLeg1, eLeg2, eLeg3, easelBoard);
  const cardColors = [0xbae6fd, 0xfed7aa, 0xfbcfe8, 0xddd6fe, 0xa7f3d0, 0xfde68a];
  for (let i = 0; i < 6; i++) {
    const card = new THREE.Mesh(
      new THREE.BoxGeometry(0.22, 0.17, 0.012),
      new THREE.MeshStandardMaterial({ color: cardColors[i], roughness: 0.7 })
    );
    const col = i % 3;
    const row = Math.floor(i / 3);
    card.position.set(-9.58 + col * 0.28, 1.24 - row * 0.24, -3.22);
    card.rotation.x = -0.14;
    scene.add(card);
  }
  // Sleek white Creative Table + tablet + color swatches
  const creativeTop = new THREE.Mesh(new THREE.CylinderGeometry(0.78, 0.78, 0.05, 24), boardWhiteMat);
  creativeTop.position.set(-7.1, 0.73, -3.25);
  const creativePedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.68, 10), steelMat);
  creativePedestal.position.set(-7.1, 0.36, -3.25);
  const creativeBase = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.34, 0.045, 16), steelMat);
  creativeBase.position.set(-7.1, 0.025, -3.25);
  const creativeTablet = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.02, 0.24), laptopMat);
  creativeTablet.position.set(-7.28, 0.77, -3.32);
  creativeTablet.rotation.y = 0.4;
  scene.add(creativeTop, creativePedestal, creativeBase, creativeTablet);
  const swatchColors = [0xf472b6, 0x38bdf8, 0x4ade80, 0xfbbf24];
  for (let i = 0; i < 4; i++) {
    const sw = new THREE.Mesh(
      new THREE.BoxGeometry(0.07, 0.015, 0.07),
      new THREE.MeshStandardMaterial({ color: swatchColors[i], roughness: 0.6 })
    );
    sw.position.set(-6.9 + (i % 2) * 0.1, 0.765, -3.1 + Math.floor(i / 2) * 0.1);
    scene.add(sw);
  }
  // 2 cute round pastel pouf stools
  const poufGeo = new THREE.SphereGeometry(0.34, 14, 12);
  const pouf1 = new THREE.Mesh(poufGeo, new THREE.MeshStandardMaterial({ color: 0xf9a8d4, roughness: 0.85 }));
  pouf1.scale.set(1, 0.72, 1);
  pouf1.position.set(-5.5, 0.2, -2.6);
  const pouf2 = new THREE.Mesh(poufGeo, new THREE.MeshStandardMaterial({ color: 0xc4b5fd, roughness: 0.85 }));
  pouf2.scale.set(1, 0.72, 1);
  pouf2.position.set(-8.7, 0.2, -1.9);
  scene.add(pouf1, pouf2);

  // ── 3 Potted Monstera Office Plants ──
  const terracottaMat = new THREE.MeshStandardMaterial({ color: 0xc96f4a, roughness: 0.8 });
  const soilMat = new THREE.MeshStandardMaterial({ color: 0x3f2a1d, roughness: 1 });
  const leafMatA = new THREE.MeshStandardMaterial({ color: 0x22c55e, roughness: 0.7 });
  const leafMatB = new THREE.MeshStandardMaterial({ color: 0x4ade80, roughness: 0.7 });
  const potGeo = new THREE.CylinderGeometry(0.24, 0.18, 0.34, 12);
  const soilGeo = new THREE.CylinderGeometry(0.21, 0.21, 0.03, 12);
  const leafGeo = new THREE.SphereGeometry(0.16, 10, 8);
  const addPlant = (x: number, z: number) => {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    const pot = new THREE.Mesh(potGeo, terracottaMat);
    pot.position.y = 0.17;
    const soil = new THREE.Mesh(soilGeo, soilMat);
    soil.position.y = 0.335;
    g.add(pot, soil);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.4;
      const leaf = new THREE.Mesh(leafGeo, i % 2 === 0 ? leafMatA : leafMatB);
      leaf.scale.set(1, 0.32, 1.7);
      leaf.position.set(Math.cos(a) * 0.16, 0.52 + (i % 3) * 0.16, Math.sin(a) * 0.16);
      leaf.rotation.y = -a;
      leaf.rotation.z = 0.25;
      g.add(leaf);
    }
    scene.add(g);
  };
  addPlant(-11.0, -4.8);
  addPlant(11.0, -4.8);
  addPlant(10.8, 4.6);

  // ── Cross-Pod Handoff Brief Parcel (glowing envelope + "↪ BRIEF" sprite) ──
  const parcelGroup = new THREE.Group();
  const parcelBody = new THREE.Mesh(
    new THREE.BoxGeometry(0.34, 0.22, 0.05),
    new THREE.MeshStandardMaterial({
      color: 0xfde68a, emissive: 0xf59e0b, emissiveIntensity: 0.5, roughness: 0.5,
    })
  );
  const parcelFlap = new THREE.Mesh(
    new THREE.BoxGeometry(0.34, 0.13, 0.012),
    new THREE.MeshStandardMaterial({
      color: 0xfbbf24, emissive: 0xd97706, emissiveIntensity: 0.4, roughness: 0.5,
    })
  );
  parcelFlap.position.set(0, 0.11, -0.03);
  parcelFlap.rotation.x = 0.65;
  const parcelSeal = new THREE.Mesh(
    new THREE.SphereGeometry(0.03, 10, 8),
    new THREE.MeshStandardMaterial({
      color: 0xf472b6, emissive: 0xec4899, emissiveIntensity: 0.7, roughness: 0.3,
    })
  );
  parcelSeal.position.set(0, 0, 0.03);
  const parcelLabelTex = createParcelLabelTexture();
  const parcelLabel = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: parcelLabelTex, transparent: true, depthWrite: false, toneMapped: false })
  );
  parcelLabel.scale.set(0.8, 0.26, 1);
  parcelLabel.position.set(0, 0.34, 0);
  parcelGroup.add(parcelBody, parcelFlap, parcelSeal, parcelLabel);
  parcelGroup.visible = false;
  scene.add(parcelGroup);

  // ── 5 Core Chibi Bots (raycaster-clickable → onSelectAgent) ──
  const coreRigs = new Map<AgentName, ChibiRig>();
  const clickTargets: THREE.Object3D[] = [];
  for (const def of CORE_BOT_DEFS) {
    const rig = buildChibiBot({
      name: def.name,
      subtitle: def.subtitle,
      color: def.color,
      hat: def.hat,
      prop: def.prop,
      withPill: def.hasPill,
    });
    rig.root.position.set(def.standby[0], 0, def.standby[1]);
    rig.targetPos.set(def.standby[0], 0, def.standby[1]);
    rig.targetYaw = def.standbyYaw;
    rig.root.rotation.y = def.standbyYaw;
    rig.root.userData.agentName = def.agent;
    scene.add(rig.root);
    coreRigs.set(def.agent, rig);
    clickTargets.push(rig.root);
  }

  // ── Dynamic rosterBots pool (up to 24 custom bots on team rugs) ──
  const rosterRigs = new Map<string, DynamicRosterRig>();

  // ── State-driven update logic ──
  let currentState: WorkshopSceneState | null = null;
  let ecoPaused = false;

  const setPill = (rig: ChibiRig, kind: PillKind) => {
    if (!rig.statusPill || !rig.statusPillCtx || !rig.statusPillTex) return;
    if (rig.lastPillKind === kind) return;
    rig.lastPillKind = kind;
    rig.statusPill.visible = kind !== "none";
    drawStatusPill(rig.statusPillCtx, rig.statusPillTex, kind);
  };

  const updateCoreBots = (st: WorkshopSceneState, selected: AgentName | null) => {
    const {
      agWorking,
      agBrain,
      chiefWorking,
      chiefDual,
      chiefBrain,
      criticWorking,
      criticCoop,
      builderWorking,
      qaWorking,
    } = deriveCoreRigActivity(st);
    const anyBrain = st.mode === "brainstorming";

    // ANTIGRAVITY — IDE PM (left side of Holo-Core Strategy Table when active)
    const ag = coreRigs.get("antigravity")!;
    const agAlert = Boolean(st.antigravityAwaiting);
    ag.targetPos.set(
      agBrain ? -1.68 : agWorking ? -1.82 : -1.45,
      0,
      agBrain ? -0.42 : agWorking ? 0.2 : 1.75
    );
    ag.targetYaw = agAlert ? 0.0 : agBrain ? 0.45 : agWorking ? 0.55 : 0.16;
    ag.baseExpr =
      st.antigravityStatus === "offline" ? "offline"
      : st.antigravityStatus === "error" ? "error"
      : agAlert ? "alert"
      : agBrain || st.antigravityCompleted ? "happy"
      : agWorking ? "working"
      : "calm";
    ag.working = agWorking && !agAlert;

    // AIVA CHIEF — OpenCode Desktop PM (right side of Holo-Core Strategy Table)
    const chief = coreRigs.get("aiva_chief")!;
    const chiefConn = st.aivaChiefConnState;
    const chiefAlert = st.aivaChiefAwaitingInput;
    setPill(chief, chiefConn === "offline" ? "offline" : chiefConn === "error" ? "error" : "none");
    chief.targetPos.set(
      chiefBrain ? 1.68 : chiefDual || chiefWorking ? 1.82 : 1.45,
      0,
      chiefBrain ? -0.42 : chiefDual || chiefWorking ? 0.2 : 1.75
    );
    chief.targetYaw = chiefAlert
      ? 0.0
      : chiefBrain
        ? -0.45
        : chiefDual || chiefWorking
          ? -0.55
          : -0.16;
    chief.baseExpr =
      chiefConn === "offline" ? "offline"
      : chiefConn === "error" ? "error"
      : chiefAlert ? "alert"
      : chiefBrain || st.aivaChiefCompleted ? "happy"
      : chiefWorking ? "working"
      : "calm";
    chief.working = chiefWorking && !chiefAlert;

    // AIVA CRITIC — 2nd opinion (behind Holo-Core facing +Z during brainstorming)
    const critic = coreRigs.get("aiva_critic")!;
    const criticConn = st.aivaCriticConnState;
    const criticAlert = Boolean(st.aivaCriticAwaiting);
    setPill(critic, criticConn === "offline" ? "offline" : criticConn === "error" ? "error" : "none");
    critic.targetPos.set(
      anyBrain ? 0.0 : criticCoop || criticWorking ? -2.2 : -2.45,
      0,
      anyBrain ? -1.15 : criticCoop || criticWorking ? 0.85 : -1.15
    );
    critic.targetYaw = criticAlert
      ? 0.0
      : anyBrain
        ? 0.0
        : criticCoop || criticWorking
          ? 0.45
          : 0.22;
    critic.baseExpr =
      criticConn === "offline" ? "offline"
      : criticConn === "error" ? "error"
      : criticAlert ? "alert"
      : st.aivaCriticCompleted ? "happy"
      : criticWorking ? "working"
      : "calm";
    critic.working = criticWorking && !criticAlert;

    // AIVA BUILDER — heavy fab (between Cobot Arm & Dev Desk facing 3/4 front-right)
    const builder = coreRigs.get("aiva")!;
    const builderConn = st.aivaBuilderConnState;
    const builderAlert = Boolean(st.aivaAwaiting);
    setPill(builder, builderConn === "offline" ? "offline" : builderConn === "error" ? "error" : "none");
    builder.targetPos.set(builderWorking ? 5.65 : 6.25, 0, builderWorking ? -0.65 : 1.85);
    builder.targetYaw = builderAlert ? 0.0 : builderWorking ? 0.48 : -0.12;
    builder.baseExpr =
      builderConn === "offline" ? "offline"
      : builderConn === "error" ? "error"
      : builderAlert ? "alert"
      : st.aivaCompleted ? "happy"
      : builderWorking ? "working"
      : "calm";
    builder.working = builderWorking && !builderAlert;

    // AIVA QA — auditor (walks right beside QA Checklist Stand & right monitor)
    const qa = coreRigs.get("aiva_qa")!;
    const qaConn = st.aivaQaConnState;
    const qaAlert = Boolean(st.aivaQaAwaiting);
    setPill(qa, qaConn === "offline" ? "offline" : qaConn === "error" ? "error" : "none");
    qa.targetPos.set(qaWorking ? 8.15 : 8.55, 0, qaWorking ? 0.35 : 1.85);
    qa.targetYaw = qaAlert ? 0.0 : qaWorking ? -0.4 : -0.18;
    qa.baseExpr =
      qaConn === "offline" ? "offline"
      : qaConn === "error" ? "error"
      : qaAlert ? "alert"
      : st.aivaQaCompleted ? "happy"
      : qaWorking ? "working"
      : "calm";
    qa.working = qaWorking && !qaAlert;

    for (const [agent, rig] of coreRigs) {
      rig.selectionRing.visible = selected === agent;
    }
  };

  const slotsFor = (team: RosterTeamId) =>
    isCoreTeamId(team) ? TEAM_SLOTS[team] : dynamicTeamSlots.get(team);
  const propsFor = (team: RosterTeamId): PropType => {
    if (isCoreTeamId(team)) {
      return team === "office" ? "coffee"
        : team === "marketing" ? "megaphone"
        : team === "command" ? "tablet"
        : "wrench";
    }
    return dynamicProps.get(team) ?? "wrench";
  };

  const reconcileRoster = (st: WorkshopSceneState) => {
    const seen = new Set<string>();
    const counters = new Map<string, number>();
    const list = st.rosterBots.slice(0, ROSTER_MAX_VISIBLE);
    for (const bot of list) {
      const sig = `${bot.slug}|${bot.name}|${bot.team}|${bot.color}|${bot.hat}`;
      let entry = rosterRigs.get(bot.slug);
      if (entry && entry.signature !== sig) {
        scene.remove(entry.rig.root);
        disposeObject3D(entry.rig.root);
        rosterRigs.delete(bot.slug);
        entry = undefined;
      }
      const slots = slotsFor(bot.team) ?? TEAM_SLOTS.command;
      if (!entry) {
        const slotIdx = counters.get(bot.team) ?? 0;
        counters.set(bot.team, slotIdx + 1);
        const [sx, sz] = slots.standby[slotIdx % slots.standby.length];
        const rig = buildChibiBot({
          name: bot.name,
          subtitle: bot.team,
          color: bot.color,
          hat: bot.hat,
          prop: propsFor(bot.team),
          withPill: true,
        });
        rig.root.position.set(sx, 0, sz);
        rig.targetPos.set(sx, 0, sz);
        rig.targetYaw = slots.standbyYaw;
        rig.root.rotation.y = slots.standbyYaw;
        scene.add(rig.root);
        entry = { rig, signature: sig, slotIdx, team: bot.team };
        rosterRigs.set(bot.slug, entry);
      }
      seen.add(bot.slug);
      setPill(
        entry.rig,
        bot.status === "offline"
          ? "offline"
          : bot.status === "error"
            ? "error"
            : "none"
      );
      const [sx, sz] = slots.standby[entry.slotIdx % slots.standby.length];
      if (bot.status === "working" || bot.status === "awaiting_approval") {
        const [wx, wz, wyaw] = slots.working(entry.slotIdx);
        entry.rig.targetPos.set(wx, 0, wz);
        entry.rig.targetYaw = bot.status === "awaiting_approval" ? 0.0 : wyaw;
        entry.rig.baseExpr =
          bot.status === "awaiting_approval" ? "alert" : "working";
        entry.rig.working = bot.status === "working";
      } else {
        entry.rig.targetPos.set(sx, 0, sz);
        entry.rig.targetYaw = slots.standbyYaw;
        entry.rig.baseExpr =
          bot.status === "offline"
            ? "offline"
            : bot.status === "completed"
              ? "happy"
              : bot.status === "error"
                ? "error"
                : "calm";
        entry.rig.working = false;
      }
    }
    for (const [slug, entry] of [...rosterRigs]) {
      if (!seen.has(slug)) {
        scene.remove(entry.rig.root);
        disposeObject3D(entry.rig.root);
        rosterRigs.delete(slug);
      }
    }
  };

  const parcelFrom = new THREE.Vector3();
  const parcelTo = new THREE.Vector3();
  let parcelActive = false;

  const podCenterFor = (team: RosterTeamId): THREE.Vector3 =>
    isCoreTeamId(team)
      ? POD_CENTERS[team]
      : dynamicPodCenters.get(team) ?? POD_CENTERS.command;

  const updateParcel = (st: WorkshopSceneState) => {
    const del = st.crossTeamDelivery;
    if (del && del.active) {
      parcelActive = true;
      parcelFrom.copy(podCenterFor(del.fromTeam));
      parcelTo.copy(podCenterFor(del.toTeam));
    } else if (st.handoffActive) {
      parcelActive = true;
      parcelFrom.set(0, 0, 0.15);
      parcelTo.set(6.8, 0, -0.35);
    } else {
      parcelActive = false;
    }
    parcelGroup.visible = parcelActive;
  };

  // ── Theme toggle (zero runtime allocation — pre-baked textures + color swap) ──
  const applyTheme = (theme: HudThemeMode) => {
    const pastel = theme === "pastel";
    currentTheme = theme;
    renderer.toneMappingExposure = pastel ? 0.9 : 1.18;
    hemiLight.intensity = pastel ? 0.78 : 0.9;
    keyLight.intensity = pastel ? 1.25 : 1.4;
    floorTopMat.map = pastel ? floorTexPastel : floorTexDark;
    floorTopMat.needsUpdate = true;
    scene.background = pastel ? BG_PASTEL : BG_DARK;
    wallUpperMat.color.copy(pastel ? C_WALL_UPPER_PASTEL : C_WALL_UPPER_DARK);
    wallLowerMat.color.copy(pastel ? C_WALL_LOWER_PASTEL : C_WALL_LOWER_DARK);
    wallTrimMat.color.copy(pastel ? C_WALL_TRIM_PASTEL : C_WALL_TRIM_DARK);
    windowSkyMat.color.copy(pastel ? C_SKY_PASTEL : C_SKY_DARK);
    windowSkyMat.emissive.copy(pastel ? C_SKY_EM_PASTEL : C_SKY_EM_DARK);
    windowSkyMat.emissiveIntensity = pastel ? 0.18 : 0.75;
  };

  // ── Team camera zoom (smooth glide, never locks user orbit/zoom) ──
  const desiredCamPos = new THREE.Vector3();
  const desiredCamTarget = new THREE.Vector3();
  let camGlideActive = false;

  const glideTo = (pos: THREE.Vector3, target: THREE.Vector3) => {
    if (ecoPaused || document.hidden) {
      camera.position.copy(pos);
      controls.target.copy(target);
      controls.update();
      camGlideActive = false;
      renderer.render(scene, camera);
      return;
    }
    desiredCamPos.copy(pos);
    desiredCamTarget.copy(target);
    camGlideActive = true;
  };

  // ── Pointer interaction (raycast click on core bots) ──
  let downX = 0;
  let downY = 0;
  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();

  const onPointerDown = (e: PointerEvent) => {
    downX = e.clientX;
    downY = e.clientY;
    camGlideActive = false;
    userAdjustedCamera = true;
  };
  const onWheel = () => {
    camGlideActive = false;
    userAdjustedCamera = true;
  };
  const onPointerUp = (e: PointerEvent) => {
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return;
    const rect = renderer.domElement.getBoundingClientRect();
    pointerNdc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    raycaster.setFromCamera(pointerNdc, camera);
    const hits = raycaster.intersectObjects(clickTargets, true);
    for (const hit of hits) {
      let obj: THREE.Object3D | null = hit.object;
      while (obj) {
        const agent = obj.userData.agentName as AgentName | undefined;
        if (agent) {
          onSelectAgent(agent);
          return;
        }
        obj = obj.parent;
      }
    }
  };

  renderer.domElement.addEventListener("pointerdown", onPointerDown);
  renderer.domElement.addEventListener("pointerup", onPointerUp);
  renderer.domElement.addEventListener("wheel", onWheel, { passive: true });

  // ── Animation loop (30 FPS cap; paused in Eco / hidden) ──
  const MIN_FRAME_MS = 1000 / 30;
  let lastFrameMs = performance.now();
  let rafId = 0;

  const OFFLINE_COAT_TINT = new THREE.Color(0x64748b);

  const tickRig = (rig: ChibiRig, dt: number, t: number) => {
    const dx = rig.targetPos.x - rig.root.position.x;
    const dz = rig.targetPos.z - rig.root.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 0.035) {
      // Cute waddle walk cycle toward destination
      const k = Math.min(1, dt * 3.4);
      rig.root.position.x += dx * k;
      rig.root.position.z += dz * k;
      rig.root.rotation.y = lerpAngle(rig.root.rotation.y, Math.atan2(dx, dz), Math.min(1, dt * 7));
      rig.walkPhase += dt * 9.5;
      const swing = Math.sin(rig.walkPhase) * 0.55;
      rig.leftLeg.rotation.x = swing;
      rig.rightLeg.rotation.x = -swing;
      rig.leftArm.rotation.x = -swing * 0.6;
      rig.rightArm.rotation.x = swing * 0.6;
      rig.body.position.y = Math.abs(Math.sin(rig.walkPhase)) * 0.05;
    } else {
      // Smoothly turn to face targetYaw (desk laptop / 3/4 camera angle / forward standby)
      // so the bot's LED status eyes are ALWAYS visible after walking!
      rig.root.rotation.y = lerpAngle(
        rig.root.rotation.y,
        rig.targetYaw,
        Math.min(1, dt * 6.5)
      );
      rig.leftLeg.rotation.x *= 0.8;
      rig.rightLeg.rotation.x *= 0.8;
      rig.leftArm.rotation.x *= 0.8;
      rig.rightArm.rotation.x *= 0.8;
      rig.body.position.y = Math.sin(t * 2.1 + rig.idlePhase) * 0.018;
      if (rig.working) {
        rig.rightArm.rotation.z = -0.7 + Math.sin(t * 7.5 + rig.idlePhase) * 0.3;
        rig.leftArm.rotation.z = 0.15;
      } else if (rig.baseExpr === "alert") {
        // Gentle attention wave while awaiting user approval / input
        rig.rightArm.rotation.z = -1.15 + Math.sin(t * 6.0) * 0.22;
        rig.leftArm.rotation.z *= 0.85;
      } else {
        rig.rightArm.rotation.z *= 0.85;
        rig.leftArm.rotation.z *= 0.85;
      }
    }

    // Desaturate coat slightly when offline; restore true team color when online
    const desiredCoat =
      rig.baseExpr === "offline" ? OFFLINE_COAT_TINT : rig.baseCoatColor;
    rig.coatMat.color.lerp(desiredCoat, Math.min(1, dt * 6));

    // Expressive LED face (cached — never redraws unless expression changes)
    if (rig.baseExpr !== "calm") {
      setFace(rig, rig.baseExpr);
      rig.blinkUntil = 0;
    } else if (rig.blinkUntil > 0) {
      if (t >= rig.blinkUntil) {
        setFace(rig, "calm");
        rig.blinkUntil = 0;
        rig.blinkCooldown = 3.0 + Math.random() * 1.8;
      } else {
        setFace(rig, "blink");
      }
    } else {
      rig.blinkCooldown -= dt;
      if (rig.blinkCooldown <= 0) {
        setFace(rig, "blink");
        rig.blinkUntil = t + 0.13;
      }
    }

    // Status-colored floor halo ring matching LED eye state:
    //   working → Gold (#f59e0b), alert → Red-Orange (#ef4444),
    //   error → Rose-Red (#f43f5e), happy → Emerald (#22c55e), calm/offline → hidden
    if (rig.baseExpr === "working") {
      rig.statusHalo.visible = true;
      rig.statusHaloMat.color.setHex(0xf59e0b);
      rig.statusHaloMat.opacity = 0.36 + Math.sin(t * 5.2 + rig.idlePhase) * 0.18;
    } else if (rig.baseExpr === "alert") {
      rig.statusHalo.visible = true;
      rig.statusHaloMat.color.setHex(0xef4444);
      rig.statusHaloMat.opacity = 0.5 + Math.sin(t * 8.5) * 0.25;
    } else if (rig.baseExpr === "error") {
      rig.statusHalo.visible = true;
      rig.statusHaloMat.color.setHex(0xf43f5e);
      rig.statusHaloMat.opacity = 0.42 + Math.sin(t * 4.0) * 0.18;
    } else if (rig.baseExpr === "happy") {
      rig.statusHalo.visible = true;
      rig.statusHaloMat.color.setHex(0x22c55e);
      rig.statusHaloMat.opacity = 0.28 + Math.sin(t * 3.2 + rig.idlePhase) * 0.12;
    } else {
      rig.statusHalo.visible = false;
      rig.statusHaloMat.opacity = 0;
    }
  };

  const animate = () => {
    rafId = requestAnimationFrame(animate);
    const now = performance.now();
    const elapsed = now - lastFrameMs;
    if (elapsed < MIN_FRAME_MS) return;
    lastFrameMs = now;
    if (ecoPaused || document.hidden) return;
    const dt = Math.min(0.05, elapsed / 1000);
    const t = now / 1000;
    const st = currentState;

    // Camera glide (team focus)
    if (camGlideActive) {
      const k = Math.min(1, dt * 4.6);
      camera.position.lerp(desiredCamPos, k);
      controls.target.lerp(desiredCamTarget, k);
      if (camera.position.distanceTo(desiredCamPos) < 0.08) {
        camera.position.copy(desiredCamPos);
        controls.target.copy(desiredCamTarget);
        camGlideActive = false;
      }
      controls.update();
    }

    // Holo-Core crystal + scan/radar rings
    machineCore.rotation.y += dt * 1.2;
    machineCore.position.y = 1.28 + Math.sin(t * 1.6) * 0.05;
    holoScanRing.rotation.z += dt * 1.8;
    const radarProgress = (t % 1.6) / 1.6;
    const radarScale = 0.6 + radarProgress * 0.9;
    radarRing.scale.set(radarScale, radarScale, 1);
    radarMat.opacity = 0.45 * (1 - radarProgress);
    if (st) {
      const coreColor = MODE_CORE_COLORS[st.mode] ?? 0x67e8f9;
      coreMat.color.setHex(coreColor);
      coreMat.emissive.setHex(coreColor);
      holoMat.color.setHex(coreColor);
      radarMat.color.setHex(coreColor);
      coreGlow.color.setHex(coreColor);
      // Dual sirens + front LED bar pulse crimson during alerts
      sirenMat.emissiveIntensity = st.mode === "alert" ? 1.2 + Math.sin(t * 10) * 1.0 : 0.15;
      ledMat.emissiveIntensity = st.mode === "alert" ? 0.9 + Math.sin(t * 10) * 0.7 : 0.12;
    }

    // Mini cobot arm animates gently when builder is active
    if (st && st.aivaActive) {
      cobotShoulder.rotation.y = Math.sin(t * 1.4) * 0.6;
      cobotElbow.rotation.x = -0.5 + Math.sin(t * 2.1) * 0.25;
    } else {
      cobotShoulder.rotation.y *= 0.92;
      cobotElbow.rotation.x *= 0.92;
    }

    // Cross-pod handoff parcel — parabolic arc between pod centers
    if (parcelActive) {
      const p = (t * 0.55) % 1;
      parcelGroup.position.lerpVectors(parcelFrom, parcelTo, p);
      parcelGroup.position.y = 1.05 + Math.sin(p * Math.PI) * 1.35;
      parcelGroup.rotation.y = t * 2.2;
    }

    for (const rig of coreRigs.values()) tickRig(rig, dt, t);
    for (const entry of rosterRigs.values()) tickRig(entry.rig, dt, t);

    renderer.render(scene, camera);
  };
  lastFrameMs = performance.now();
  rafId = requestAnimationFrame(animate);

  return {
    updateState: (state, selectedAgent, ecoMode = false) => {
      currentState = state;
      ecoPaused = ecoMode;
      drawWallboard(wallboardCtx, wallboardTex, state);
      rebuildDynamicLayout(state, () => {
        if (activeZoneFocus === "all" && !userAdjustedCamera) {
          glideTo(dynamicAllCam.pos, dynamicAllCam.target);
        }
      });
      updateCoreBots(state, selectedAgent);
      reconcileRoster(state);
      updateParcel(state);
      if (ecoPaused) {
        renderer.render(scene, camera);
      }
    },
    resetCamera: () => {
      camGlideActive = false;
      activeZoneFocus = "all";
      userAdjustedCamera = false;
      camera.position.copy(dynamicAllCam.pos);
      controls.target.copy(dynamicAllCam.target);
      controls.update();
    },
    setTeamFocus: (zone: TeamZoneId) => {
      activeZoneFocus = zone;
      if (zone === "all") {
        userAdjustedCamera = false;
        glideTo(dynamicAllCam.pos, dynamicAllCam.target);
        return;
      }
      const preset = isCoreTeamId(zone)
        ? TEAM_FOCUS[zone]
        : dynamicTeamFocus.get(zone) ?? dynamicAllCam;
      glideTo(preset.pos, preset.target);
    },
    setThemeMode: (theme: HudThemeMode) => {
      applyTheme(theme);
      if (ecoPaused || document.hidden) {
        renderer.render(scene, camera);
      }
    },
    resize: () => {
      const w = Math.max(container.clientWidth, 320);
      const h = Math.max(container.clientHeight, 320);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    },
    dispose: () => {
      cancelAnimationFrame(rafId);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      renderer.domElement.removeEventListener("wheel", onWheel);
      controls.dispose();
      for (const entry of rosterRigs.values()) {
        scene.remove(entry.rig.root);
        disposeObject3D(entry.rig.root);
      }
      rosterRigs.clear();
      coreRigs.clear();
      for (const child of [...dynamicPodsGroup.children]) {
        dynamicPodsGroup.remove(child);
        disposeObject3D(child);
      }
      envTarget.dispose();
      floorTexPastel.dispose();
      floorTexDark.dispose();
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Sprite) {
          if (obj instanceof THREE.Mesh) obj.geometry.dispose();
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if ("map" in m && m.map instanceof THREE.Texture) m.map.dispose();
            if ("emissiveMap" in m && m.emissiveMap instanceof THREE.Texture) m.emissiveMap.dispose();
            m.dispose();
          }
        }
      });
      renderer.dispose();
      if (renderer.domElement.parentElement === container) {
        container.removeChild(renderer.domElement);
      }
    },
  };
}