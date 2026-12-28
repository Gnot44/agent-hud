import type {
  AgentName,
  AgentTask,
  AgentTelemetry,
  HeartbeatStatus,
  HudSnapshot,
  MissionStep,
  ToolCategory,
} from "./types";
import { getDepartmentTheme, normalizeTeamId } from "./department-blueprints";
import { isConfidentialTask } from "./voice-tts";
import { isRedactedOrPrivateText } from "./handoff-brief";

export type WorkshopMode =
  | "idle"
  | "antigravity_solo"
  | "handoff"
  | "aiva_working"
  | "aiva_qa_auditing"
  | "aiva_chief_active"
  | "brainstorming"
  | "both_working"
  | "alert";

export type ToolActionKind = "blueprint" | "weld" | "radar" | "idle";

// ── Multi-Team Roster (Phase D.2a) — pure types, client-safe (no node imports) ──
// Phase E: widened to ANY normalized custom department slug (plus the reserved "all" zone).
export type TeamZoneId = "all" | string;
export type RosterTeamId = string;
export type RosterHatStyle =
  | "antenna"
  | "hardhat"
  | "glasses"
  | "headset"
  | "beret"
  | "crown";

export interface RosterBotInput {
  slug: string;
  name?: string;
  team?: string;
  team_label?: string;
  teamLabel?: string;
  color?: string;
  hat?: string;
  model?: string;
  local_only?: boolean;
  localOnly?: boolean;
  skills?: string[];
}

export interface RosterBotVisual {
  slug: string;
  name: string;
  team: RosterTeamId;
  teamLabel?: string;
  color: string;
  hat: RosterHatStyle;
  localOnly: boolean;
  status:
    | "idle"
    | "working"
    | "awaiting_approval"
    | "completed"
    | "error"
    | "offline";
  speech: string | null;
}

export interface CrossTeamDeliveryState {
  active: boolean;
  fromTeam: RosterTeamId;
  toTeam: RosterTeamId;
  targetSlug: string;
  label: string;
  color: string;
}

const ROSTER_HAT_STYLES: readonly string[] = [
  "antenna",
  "hardhat",
  "glasses",
  "headset",
  "beret",
  "crown",
];

export function resolveRosterTeamMeta(bot: RosterBotInput): {
  team: RosterTeamId;
  color: string;
  hat: RosterHatStyle;
  teamLabel: string;
} {
  // Phase E: an explicit valid team slug is preserved as-is (custom departments
  // like `accounting` survive); keyword heuristic only when no usable team.
  const explicit = normalizeTeamId(bot.team);
  let team: RosterTeamId;
  if (explicit) {
    team = explicit;
  } else {
    const haystack = [bot.team ?? "", bot.slug ?? "", ...(bot.skills ?? [])]
      .join(" ")
      .toLowerCase();
    if (/market|campaign|content|copy|social|brand|seo|ads|slide|canva/.test(haystack))
      team = "marketing";
    else if (/secretary|outlook|inbox|calendar|weekly|office|mail|admin|hr/.test(haystack))
      team = "office";
    else if (/ux-strategist|critic|pm|chief|strategy|command/.test(haystack))
      team = "command";
    else team = "engineering";
  }
  const theme = getDepartmentTheme(team);
  const color =
    typeof bot.color === "string" && /^#[0-9a-fA-F]{3,8}$/.test(bot.color)
      ? bot.color
      : theme.color;
  const hat =
    typeof bot.hat === "string" && ROSTER_HAT_STYLES.includes(bot.hat)
      ? (bot.hat as RosterHatStyle)
      : theme.hat;
  const teamLabel =
    (typeof bot.team_label === "string" && bot.team_label.trim()) ||
    (typeof bot.teamLabel === "string" && bot.teamLabel.trim()) ||
    theme.label;
  return { team, color, hat, teamLabel };
}

export interface WorkshopSceneState {
  mode: WorkshopMode;
  antigravityAtCenter: boolean;
  antigravityAction: ToolActionKind;
  antigravityTool: ToolCategory | null;
  antigravitySpeech: string;
  antigravityStatus: HeartbeatStatus;
  aivaActive: boolean;
  aivaAction: ToolActionKind;
  aivaTool: ToolCategory | null;
  aivaSpeech: string;
  aivaStatus: HeartbeatStatus;
  aivaConnState: "online" | "offline" | "error";
  aivaBuilderConnState: "online" | "offline" | "error";
  aivaQaConnState: "online" | "offline" | "error";
  aivaCriticConnState: "online" | "offline" | "error";
  aivaErrorReason: string | null;
  aivaFallbackSolo: boolean;
  aivaServerUrl: string | null;
  aivaQaActive: boolean;
  aivaQaTool: ToolCategory | null;
  aivaQaSpeech: string;
  aivaQaStatus: HeartbeatStatus;
  aivaCriticActive: boolean;
  aivaCriticTool: ToolCategory | null;
  aivaCriticSpeech: string;
  aivaCriticStatus: HeartbeatStatus;
  aivaChiefActive: boolean;
  aivaChiefStatus: HeartbeatStatus;
  aivaChiefConnState: "online" | "offline" | "error";
  aivaChiefProject: string | null;
  aivaChiefActivity: string | null;
  aivaChiefPrivate: boolean;
  aivaChiefAwaitingInput: boolean;
  aivaChiefSpeech: string;
  chiefAvatarRole: "antigravity" | "aiva_chief";
  dualPmActive: boolean;
  activeProject: string | null;
  activeProjectPrivate: boolean;
  activeActivityLabel: string | null;
  handoffActive: boolean;
  alertSeverity: "none" | "medium" | "high";
  alertRuleLabel: string | null;
  machineEnergy: number;
  hostRamPct: number | null;
  aivaPid: number | null;
  activeCustomBot?: { slug: string; active: boolean; color: string } | null;
  rosterBots: RosterBotVisual[];
  crossTeamDelivery: CrossTeamDeliveryState | null;
  antigravityAwaiting?: boolean;
  aivaAwaiting?: boolean;
  aivaQaAwaiting?: boolean;
  aivaCriticAwaiting?: boolean;
  antigravityCompleted?: boolean;
  aivaCompleted?: boolean;
  aivaQaCompleted?: boolean;
  aivaCriticCompleted?: boolean;
  aivaChiefCompleted?: boolean;
}

export function mapToolToAction(tool: ToolCategory | null | undefined): ToolActionKind {
  if (!tool) return "idle";
  if (tool === "plan" || tool === "file") return "blueprint";
  if (tool === "script" || tool === "powershell" || tool === "deploy") return "weld";
  if (tool === "network" || tool === "sql" || tool === "api") return "radar";
  return "idle";
}

const NOISE_SPEECH = new Set([
  "update_steps",
  "update_focus",
  "manage_task",
  "send_message",
]);

// Old rule_alert rows must never latch the red alert forever (e.g. after the user already approved)
const RULE_ALERT_TTL_MS = 15_000;
// Specialist Guest Bot (2.4a): a bot_id task keeps the guest rig on stage for 5 minutes after it started
const CUSTOM_BOT_RECENT_TTL_MS = 5 * 60_000;
// Decorative banner junk like '==========' from invoke-aiva scripts is never real speech
const DECORATIVE_SPEECH_RE = /^[-=_*#~:\s]{5,}$/;

function isWithinTtl(createdAt: string, serverTime: string, ttlMs: number): boolean {
  const created = Date.parse(createdAt);
  const now = Date.parse(serverTime);
  if (Number.isNaN(created) || Number.isNaN(now)) return true; // unparseable timestamps fail open
  return Math.abs(now - created) <= ttlMs;
}

function latestSpeechFor(
  telemetry: AgentTelemetry[],
  agent: AgentName,
  fallback: string
): string {
  for (let i = telemetry.length - 1; i >= 0; i -= 1) {
    const item = telemetry[i];
    const summary = (item.speech_summary || "").trim();
    if (
      (item.source_agent === agent || item.target_agent === agent) &&
      summary &&
      !NOISE_SPEECH.has(summary.toLowerCase()) &&
      !DECORATIVE_SPEECH_RE.test(summary) &&
      !summary.startsWith("[agent-hud] Watching transcript:")
    ) {
      return summary;
    }
  }
  return fallback;
}

function latestActiveTool(
  tasks: AgentTask[],
  agent: AgentName,
  metricTool: ToolCategory | null | undefined
): ToolCategory | null {
  if (metricTool) return metricTool;
  const running = tasks.find(
    (t) =>
      t.executor === agent &&
      (t.status === "running" || t.status === "awaiting_approval")
  );
  return running ? running.tool_category : null;
}

// Phase F: team keyword map (Thai + English) used to resolve the source team of
// a `[ใบส่งมอบงานข้ามทีมจาก <source>]` handoff title when the source is not a
// known roster bot — enables accurate multi-hop parcel flights (Eng ↪ Mkt ↪ Office).
const HANDOFF_SOURCE_TEAM_KEYWORDS: Array<{ re: RegExp; team: RosterTeamId }> = [
  { re: /market|การตลาด|คอนเทนต์|แคมเปญ|ครีเอทีฟ/i, team: "marketing" },
  { re: /office|เลขานุการ|สำนักงาน|อีเมล|ปฏิทิน|Secretary/i, team: "office" },
  { re: /accounting|บัญชี|ภาษี|ใบแจ้งหนี้|ต้นทุน|การเงิน|Finance/i, team: "accounting" },
  { re: /sales|การขาย|ลูกค้าเป้าหมาย/i, team: "sales" },
  { re: /engineering|วิศวกร|พัฒนา|โค้ด|Builder|QA|Test/i, team: "engineering" },
  { re: /command|บัญชาการ|Strategy|Strategy|Chief|PM/i, team: "command" },
];

function resolveHandoffSourceTeam(
  title: string,
  rosterBots: RosterBotVisual[],
  aivaWorking: boolean,
  qaWorking: boolean
): RosterTeamId {
  const sourceMatch = title.match(/\[ใบส่งมอบงานข้ามทีมจาก ([^\]]+)\]/);
  if (sourceMatch) {
    const source = sourceMatch[1].trim().toLowerCase();
    // 1) Roster bot name/slug match wins (exact department of the source bot)
    for (const bot of rosterBots) {
      const name = (bot.name ?? "").trim().toLowerCase();
      if (name && (source.includes(name) || name.includes(source))) return bot.team;
      if (source.includes(bot.slug.toLowerCase())) return bot.team;
    }
    // 2) Team keyword map (Thai + English)
    for (const { re, team } of HANDOFF_SOURCE_TEAM_KEYWORDS) {
      if (re.test(source)) return team;
    }
  }
  // 3) Legacy D.2a heuristic fallback
  return /builder|qa|พัฒนาเสร็จ|engineering/i.test(title) || aivaWorking || qaWorking
    ? "engineering"
    : "command";
}

export function deriveWorkshopState(
  snapshot: HudSnapshot,
  customBotsInput: RosterBotInput[] = []
): WorkshopSceneState {
  const agHb = snapshot.heartbeats.antigravity;
  const aivaHb = snapshot.heartbeats.aiva;
  const qaHb = snapshot.heartbeats.aiva_qa ?? {
    agent_name: "aiva_qa" as const,
    status: "idle" as const,
    current_task_id: null,
    metrics: {},
    last_seen_at: aivaHb.last_seen_at,
  };
  const criticHb = snapshot.heartbeats.aiva_critic ?? {
    agent_name: "aiva_critic" as const,
    status: "idle" as const,
    current_task_id: null,
    metrics: {},
    last_seen_at: aivaHb.last_seen_at,
  };
  // Legacy 4-heartbeat snapshots (pre-chief collectors/tests) must keep working
  const chiefHb = snapshot.heartbeats.aiva_chief ?? {
    agent_name: "aiva_chief" as const,
    status: "idle" as const,
    current_task_id: null,
    metrics: {},
    last_seen_at: aivaHb.last_seen_at,
  };

  // Monitor-Only: AIVA Chief (OpenCode Desktop) awaiting input is a soft amber signal,
  // it must NEVER trigger the red EDR safety alert — only Builder/QA/Critic/Antigravity can.
  const awaitingTask = snapshot.tasks.find(
    (t) => t.status === "awaiting_approval" && t.executor !== "aiva_chief"
  );
  const latestTel =
    snapshot.telemetry.length > 0
      ? snapshot.telemetry[snapshot.telemetry.length - 1]
      : null;

  // rule_alert only counts while fresh; awaiting approvals alert forever until resolved
  const ruleAlertActive =
    latestTel?.event_type === "rule_alert" &&
    isWithinTtl(latestTel.created_at, snapshot.serverTime, RULE_ALERT_TTL_MS);

  const hasAlert =
    Boolean(awaitingTask) ||
    agHb.status === "awaiting_approval" ||
    aivaHb.status === "awaiting_approval" ||
    qaHb.status === "awaiting_approval" ||
    criticHb.status === "awaiting_approval" ||
    ruleAlertActive;

  let alertSeverity: "none" | "medium" | "high" = "none";
  let alertRuleLabel: string | null = null;
  if (hasAlert) {
    if (awaitingTask) {
      alertSeverity = awaitingTask.risk_level === "high" ? "high" : "medium";
      alertRuleLabel =
        awaitingTask.matched_rules.length > 0
          ? awaitingTask.matched_rules.map((r) => r.id).join(", ")
          : awaitingTask.title;
    } else if (ruleAlertActive) {
      alertSeverity =
        latestTel.raw_payload.risk_level === "high" ? "high" : "medium";
      alertRuleLabel = latestTel.raw_payload.rule_id ?? "GLOBAL RULE";
    } else {
      alertSeverity = "medium";
      alertRuleLabel = "APPROVAL REQUIRED";
    }
  }

  const hasRunningBotOn = (role: AgentName) =>
    snapshot.tasks.some(
      (t) => t.executor === role && Boolean(t.bot_id) && t.status === "running"
    );
  const hasRunningCoreTask = (role: AgentName) =>
    snapshot.tasks.some(
      (t) => t.executor === role && !t.bot_id && t.status === "running"
    );
  // Named custom bots (bot_id set) run on their own department Chibi avatar —
  // never wake up core AIVA Builder/QA/Critic unless a non-bot core task is running.
  const agWorking =
    agHb.status === "working" ||
    snapshot.tasks.some((t) => t.executor === "antigravity" && t.status === "running");
  const aivaWorking =
    hasRunningCoreTask("aiva") ||
    (aivaHb.status === "working" && !hasRunningBotOn("aiva"));
  const qaWorking =
    hasRunningCoreTask("aiva_qa") ||
    (qaHb.status === "working" && !hasRunningBotOn("aiva_qa"));
  const criticWorking =
    hasRunningCoreTask("aiva_critic") ||
    (criticHb.status === "working" && !hasRunningBotOn("aiva_critic"));
  const chiefWorking =
    chiefHb.status === "working" ||
    snapshot.tasks.some((t) => t.executor === "aiva_chief" && t.status === "running");
  const chiefAwaitingTask = snapshot.tasks.some(
    (t) => t.executor === "aiva_chief" && t.status === "awaiting_approval"
  );
  // Soft "INPUT NEEDED (DESKTOP)" indicator — deliberately NOT part of hasAlert (Monitor-Only)
  const aivaChiefAwaitingInput =
    chiefHb.status === "awaiting_approval" ||
    chiefHb.metrics.awaiting_desktop_input === true ||
    chiefAwaitingTask;
  const aivaChiefActive = chiefWorking || aivaChiefAwaitingInput;

  const latestHandoffTask =
    latestTel?.event_type === "handoff" && latestTel.task_id
      ? snapshot.tasks.find((t) => t.id === latestTel.task_id) ?? null
      : null;
  const latestHandoffIsCustomBot =
    latestTel?.event_type === "handoff" &&
    Boolean(latestTel.raw_payload?.bot_id || latestHandoffTask?.bot_id);

  const handoffActive =
    !hasAlert &&
    latestTel?.event_type === "handoff" &&
    !latestHandoffIsCustomBot &&
    (aivaWorking || qaWorking || criticWorking);

  // Critic only huddles with Antigravity at the Blueprint Table when no other AIVA unit is busy
  const brainstormingActive = criticWorking && !aivaWorking && !qaWorking;

  let mode: WorkshopMode = "idle";
  const activeWorkersCount =
    (agWorking ? 1 : 0) +
    (aivaWorking ? 1 : 0) +
    (qaWorking ? 1 : 0) +
    (criticWorking ? 1 : 0) +
    (aivaChiefActive ? 1 : 0);
  if (hasAlert) {
    mode = "alert";
  } else if (handoffActive) {
    mode = "handoff";
  } else if (brainstormingActive) {
    mode = "brainstorming";
  } else if (activeWorkersCount >= 2) {
    mode = "both_working";
  } else if (qaWorking) {
    mode = "aiva_qa_auditing";
  } else if (aivaChiefActive) {
    mode = "aiva_chief_active";
  } else if (agWorking) {
    mode = "antigravity_solo";
  } else if (aivaWorking) {
    mode = "aiva_working";
  }

  const agTool = latestActiveTool(
    snapshot.tasks,
    "antigravity",
    agHb.metrics.active_tool
  );
  const aivaTool = latestActiveTool(
    snapshot.tasks,
    "aiva",
    aivaHb.metrics.active_tool
  );
  const qaTool = latestActiveTool(
    snapshot.tasks,
    "aiva_qa",
    qaHb.metrics.active_tool
  );
  const criticTool = latestActiveTool(
    snapshot.tasks,
    "aiva_critic",
    criticHb.metrics.active_tool
  );

  // Role-first 4-slot 3D choreography: Slot #1 (Zone A Chief/PM) morphs Antigravity ⇄ AIVA Chief,
  // keeping Slot #4 (Zone B Builder) 100% independent so Chief + Builder never collide!
  const chiefAvatarRole: "antigravity" | "aiva_chief" =
    aivaChiefActive && !agWorking ? "aiva_chief" : "antigravity";
  // Dual-PM: Antigravity (Slot #1) AND AIVA Chief work at the same time — the 5th
  // dedicated Chief avatar joins while Slot #1 stays ANTIGRAVITY at the Center Machine
  const dualPmActive = agWorking && aivaChiefActive;
  const antigravityAtCenter =
    mode === "antigravity_solo" ||
    mode === "aiva_chief_active" ||
    (mode === "both_working" && (agWorking || chiefAvatarRole === "aiva_chief"));
  const aivaActive =
    aivaWorking || (mode === "handoff" && latestTel?.target_agent === "aiva");
  const aivaQaActive =
    qaWorking || (mode === "handoff" && latestTel?.target_agent === "aiva_qa");
  const aivaCriticActive =
    criticWorking || (mode === "handoff" && latestTel?.target_agent === "aiva_critic");

  const aivaChiefStatus = chiefHb.status;
  const aivaChiefProject = aivaChiefActive
    ? chiefHb.metrics.project_name ??
      snapshot.tasks.find(
        (t) =>
          t.executor === "aiva_chief" &&
          (t.status === "running" || t.status === "awaiting_approval")
      )?.title.match(/^\[([^\]]+)\]/)?.[1] ??
      null
    : null;
  const aivaChiefActivity = aivaChiefActive ? chiefHb.metrics.activity_label ?? null : null;
  const aivaChiefPrivate = aivaChiefActive && chiefHb.metrics.is_private === true;
  const activeProject = aivaChiefProject;
  const activeProjectPrivate = aivaChiefPrivate;
  const activeActivityLabel = aivaChiefActivity;

  const machineEnergy =
    mode === "both_working"
      ? 1.0
      : mode === "antigravity_solo" ||
          mode === "aiva_working" ||
          mode === "aiva_qa_auditing" ||
          mode === "aiva_chief_active" ||
          mode === "brainstorming" ||
          mode === "handoff"
        ? 0.72
        : mode === "alert"
          ? 0.35
          : 0.16;

  const connStateOf = (
    status: HeartbeatStatus
  ): "online" | "offline" | "error" =>
    status === "error" ? "error" : status === "offline" ? "offline" : "online";
  const aivaBuilderConnState = connStateOf(aivaHb.status);
  const aivaQaConnState = connStateOf(qaHb.status);
  const aivaCriticConnState = connStateOf(criticHb.status);
  // Chief rides on OpenCode Desktop, not the AIVA server — kept out of the banner aggregation
  const aivaChiefConnState = connStateOf(chiefHb.status);
  // Active Chief speech: telemetry first, then project-qualified fallback so a working
  // Chief is NEVER shown idle standby text just because its telemetry row is missing
  const aivaChiefSpeech =
    aivaChiefConnState === "error"
      ? chiefHb.metrics.last_error ?? "OpenCode Desktop connection failed"
      : aivaChiefConnState === "offline"
        ? "AIVA Chief ออฟไลน์ (OpenCode Desktop)"
        : aivaChiefAwaitingInput
          ? latestSpeechFor(
              snapshot.telemetry,
              "aiva_chief",
              "ต้องการการป้อนข้อมูลจากผู้ใช้บน OpenCode Desktop"
            )
          : aivaChiefActive
            ? latestSpeechFor(snapshot.telemetry, "aiva_chief", "") ||
              (aivaChiefProject && aivaChiefActivity
                ? `[${aivaChiefProject}] AIVA CHIEF • ${aivaChiefActivity}`
                : aivaChiefActivity
                  ? `AIVA CHIEF • ${aivaChiefActivity}`
                  : "กำลังทำงานบน OpenCode Desktop")
            : latestSpeechFor(
                snapshot.telemetry,
                "aiva_chief",
                "พร้อมสั่งงานจาก OpenCode Desktop"
              );
  // Banner: red if ANY role errored; grey ONLY when all 3 are offline (a working sibling proves the server is reachable)
  const aivaConnState: "online" | "offline" | "error" =
    aivaBuilderConnState === "error" ||
    aivaQaConnState === "error" ||
    aivaCriticConnState === "error"
      ? "error"
      : aivaBuilderConnState === "offline" &&
          aivaQaConnState === "offline" &&
          aivaCriticConnState === "offline"
        ? "offline"
        : "online";
  const erroredHb =
    aivaHb.status === "error"
      ? aivaHb
      : qaHb.status === "error"
        ? qaHb
        : criticHb.status === "error"
          ? criticHb
          : null;
  const aivaErrorReason =
    aivaConnState === "error"
      ? erroredHb?.metrics.last_error ??
        "AIVA connection failed (ECONNRESET / Timeout)"
      : aivaConnState === "offline"
        ? aivaHb.metrics.last_error ??
          "AIVA ออฟไลน์ — ไม่สามารถติดต่อเซิร์ฟเวอร์ได้"
        : null;
  const aivaFallbackSolo = aivaHb.metrics.fallback_mode === "antigravity_solo";
  const aivaServerUrl = aivaHb.metrics.server_url ?? null;

  // ── Specialist Guest Bot (2.4a): newest running bot_id task → active guest;
  //    else newest bot_id task started within 5 minutes → idle guest on standby ──
  const botTasks = snapshot.tasks.filter(
    (t) => typeof t.bot_id === "string" && t.bot_id.length > 0
  );
  const byStartedDesc = (a: AgentTask, b: AgentTask) =>
    (Date.parse(b.started_at) || 0) - (Date.parse(a.started_at) || 0);
  const runningBotTask =
    botTasks.filter((t) => t.status === "running").sort(byStartedDesc)[0] ?? null;
  const recentBotTask =
    runningBotTask ??
    botTasks
      .filter((t) => isWithinTtl(t.started_at, snapshot.serverTime, CUSTOM_BOT_RECENT_TTL_MS))
      .sort(byStartedDesc)[0] ??
    null;
  const activeCustomBot = recentBotTask
    ? {
        slug: recentBotTask.bot_id as string,
        active: Boolean(runningBotTask),
        color: "#10b981",
      }
    : null;

  // ── Multi-Team Roster (D.2a): merged custom bots + active/recent dispatched bot_id tasks ──
  const mergedBotInputs: RosterBotInput[] = [];
  const seenRosterSlugs = new Set<string>();
  for (const b of customBotsInput) {
    if (
      typeof b?.slug === "string" &&
      b.slug.trim().length > 0 &&
      !seenRosterSlugs.has(b.slug)
    ) {
      seenRosterSlugs.add(b.slug);
      mergedBotInputs.push(b);
    }
  }
  for (const t of botTasks) {
    const slug = t.bot_id as string;
    if (seenRosterSlugs.has(slug)) continue;
    if (
      t.status === "running" ||
      t.status === "awaiting_approval" ||
      isWithinTtl(t.started_at, snapshot.serverTime, CUSTOM_BOT_RECENT_TTL_MS)
    ) {
      seenRosterSlugs.add(slug);
      mergedBotInputs.push({ slug });
    }
  }
  const missions = snapshot.missions ?? [];
  const rosterBots: RosterBotVisual[] = mergedBotInputs.slice(0, 24).map((b) => {
    const meta = resolveRosterTeamMeta(b);
    const slug = b.slug;
    const tasksForBot = botTasks.filter((t) => t.bot_id === slug).sort(byStartedDesc);
    const missionsForBot = missions.filter((m) => m.lead_bot_id === slug);
    let status: RosterBotVisual["status"] = "idle";
    let speechSource: AgentTask | null = null;
    const awaitingForBot = tasksForBot.find((t) => t.status === "awaiting_approval");
    const runningForBot = tasksForBot.find((t) => t.status === "running");
    const activeMission = missionsForBot.find(
      (m) => m.status === "running" || m.status === "awaiting_approval"
    );
    if (awaitingForBot || activeMission?.status === "awaiting_approval") {
      status = "awaiting_approval";
      speechSource = awaitingForBot ?? runningForBot ?? tasksForBot[0] ?? null;
    } else if (runningForBot || activeMission?.status === "running") {
      status = "working";
      speechSource = runningForBot ?? tasksForBot[0] ?? null;
    } else {
      const newest = tasksForBot[0] ?? null;
      const newestEnd = newest ? (newest.finished_at ?? newest.started_at) : null;
      if (
        newest &&
        newestEnd &&
        (newest.status === "failed" || newest.status === "rejected") &&
        isWithinTtl(newestEnd, snapshot.serverTime, 60_000)
      ) {
        status = "error";
        speechSource = newest;
      } else if (
        newest &&
        newestEnd &&
        newest.status === "completed" &&
        isWithinTtl(newestEnd, snapshot.serverTime, 30_000)
      ) {
        status = "completed";
        speechSource = newest;
      }
    }
    const effectiveBotModel = (
      snapshot.roleConfigs?.[`bot:${slug}`] ??
      b.model ??
      "aiva/qwen3.8-flash-next"
    )
      .trim()
      .toLowerCase();
    if (
      status === "idle" &&
      !aivaFallbackSolo &&
      aivaConnState === "offline" &&
      effectiveBotModel.startsWith("aiva/")
    ) {
      status = "offline";
    }
    return {
      slug,
      name: (b.name ?? "").trim() || slug,
      team: meta.team,
      teamLabel: meta.teamLabel,
      color: meta.color,
      hat: meta.hat,
      localOnly: Boolean(b.local_only ?? b.localOnly),
      status,
      speech:
        status === "offline"
          ? "AIVA ออฟไลน์ — หยุดรับงานชั่วคราว"
          : status !== "idle" && speechSource
            ? speechSource.title.slice(0, 72)
            : status !== "idle" && activeMission
              ? activeMission.step_label.slice(0, 72)
              : null,
    };
  });

  const hasCoreAwaiting = (role: AgentName, hbStatus: HeartbeatStatus) =>
    hbStatus === "awaiting_approval" ||
    snapshot.tasks.some(
      (t) => t.executor === role && !t.bot_id && t.status === "awaiting_approval"
    );
  const hasCoreRecentCompleted = (role: AgentName, isBusy: boolean) => {
    if (isBusy) return false;
    const recent = snapshot.tasks
      .filter((t) => t.executor === role && !t.bot_id && t.status === "completed")
      .sort(byStartedDesc)[0];
    const endIso = recent ? (recent.finished_at ?? recent.started_at) : null;
    return Boolean(endIso && isWithinTtl(endIso, snapshot.serverTime, 25_000));
  };
  const antigravityAwaiting = hasCoreAwaiting("antigravity", agHb.status);
  const aivaAwaiting = hasCoreAwaiting("aiva", aivaHb.status);
  const aivaQaAwaiting = hasCoreAwaiting("aiva_qa", qaHb.status);
  const aivaCriticAwaiting = hasCoreAwaiting("aiva_critic", criticHb.status);
  const antigravityCompleted = hasCoreRecentCompleted(
    "antigravity",
    agWorking || antigravityAwaiting
  );
  const aivaCompleted = hasCoreRecentCompleted("aiva", aivaWorking || aivaAwaiting);
  const aivaQaCompleted = hasCoreRecentCompleted("aiva_qa", qaWorking || aivaQaAwaiting);
  const aivaCriticCompleted = hasCoreRecentCompleted(
    "aiva_critic",
    criticWorking || aivaCriticAwaiting
  );
  const aivaChiefCompleted = hasCoreRecentCompleted("aiva_chief", aivaChiefActive);

  if (activeCustomBot) {
    const match = rosterBots.find((r) => r.slug === activeCustomBot.slug);
    activeCustomBot.color = match?.color ?? "#10b981";
  }

  // ── Cross-Team Delivery (D.2a + Phase F + Round 11): any-department bot (including
  //    custom South-Annex departments) or core Read-Only specialist (@qa/@critic)
  //    receiving a handoff/consultation flies the glowing ↪ BRIEF parcel across pods.
  let crossTeamDelivery: CrossTeamDeliveryState | null = null;
  const deliveryTask =
    snapshot.tasks
      .filter(
        (t) =>
          (Boolean(t.bot_id) ||
            /ใบส่งมอบงานข้ามทีม|Cross-Team Handoff/i.test(t.title)) &&
          (t.status === "running" ||
            isWithinTtl(t.started_at, snapshot.serverTime, 20_000))
      )
      .sort(byStartedDesc)[0] ?? null;
  if (deliveryTask) {
    if (deliveryTask.bot_id) {
      const deliverySlug = deliveryTask.bot_id;
      const target =
        rosterBots.find((r) => r.slug === deliverySlug) ??
        resolveRosterTeamMeta({ slug: deliverySlug });
      const isNonCoreOrDept =
        target.team !== "command" && target.team !== "engineering";
      if (
        isNonCoreOrDept ||
        /ใบส่งมอบงานข้ามทีม|Cross-Team Handoff/i.test(deliveryTask.title)
      ) {
        const fromTeam: RosterTeamId = resolveHandoffSourceTeam(
          deliveryTask.title,
          rosterBots,
          aivaWorking,
          qaWorking
        );
        if (fromTeam !== target.team) {
          crossTeamDelivery = {
            active: true,
            fromTeam,
            toTeam: target.team,
            targetSlug: deliverySlug,
            label: "Handoff => @" + deliverySlug,
            color: target.color,
          };
        }
      }
    } else {
      // Core specialist consultation (e.g. @marketing-strategist -> @qa / @critic)
      const toTeam: RosterTeamId =
        deliveryTask.executor === "aiva_qa" || deliveryTask.executor === "aiva"
          ? "engineering"
          : "command";
      const fromTeam: RosterTeamId = resolveHandoffSourceTeam(
        deliveryTask.title,
        rosterBots,
        aivaWorking,
        qaWorking
      );
      if (fromTeam !== toTeam) {
        const slugLabel =
          deliveryTask.executor === "aiva_qa"
            ? "qa"
            : deliveryTask.executor === "aiva_critic"
              ? "critic"
              : deliveryTask.executor;
        crossTeamDelivery = {
          active: true,
          fromTeam,
          toTeam,
          targetSlug: slugLabel,
          label: "Consult => @" + slugLabel,
          color: getDepartmentTheme(toTeam).color,
        };
      }
    }
  }

  return {
    mode,
    antigravityAtCenter,
    antigravityAction:
      agWorking ||
      chiefAvatarRole === "aiva_chief" ||
      mode === "antigravity_solo" ||
      mode === "aiva_chief_active" ||
      (mode === "both_working" && antigravityAtCenter)
        ? mapToolToAction(agTool ?? "plan")
        : "idle",
    antigravityTool: agTool,
    antigravitySpeech: latestSpeechFor(
      snapshot.telemetry,
      "antigravity",
      "พร้อมวางแผนหรือลงมือสร้างเองที่แท่นกลาง"
    ),
    antigravityStatus: agHb.status,
    aivaActive,
    aivaAction: aivaActive ? mapToolToAction(aivaTool ?? "script") : "idle",
    aivaTool: aivaTool,
    aivaSpeech:
      aivaFallbackSolo
        ? "⚡ Antigravity Solo Mode เปิดใช้งานอยู่ (AIVA ออฟไลน์)"
        : aivaBuilderConnState === "error"
          ? aivaHb.metrics.last_error ??
            "AIVA connection failed (ECONNRESET / Timeout)"
          : aivaBuilderConnState === "offline"
            ? aivaHb.metrics.last_error ??
              "AIVA ออฟไลน์ — ไม่สามารถติดต่อเซิร์ฟเวอร์ได้"
            : latestSpeechFor(
                snapshot.telemetry,
                "aiva",
                "Standby — พร้อมรับงานประกอบหนักจากสายพาน"
              ),
    aivaStatus: aivaHb.status,
    aivaConnState,
    aivaBuilderConnState,
    aivaQaConnState,
    aivaCriticConnState,
    aivaErrorReason,
    aivaFallbackSolo,
    aivaServerUrl,
    aivaQaActive,
    aivaQaTool: qaTool,
    aivaQaSpeech:
      aivaQaConnState === "error"
        ? qaHb.metrics.last_error ??
          "AIVA QA connection failed (ECONNRESET / Timeout)"
        : aivaQaConnState === "offline"
          ? "AIVA QA ออฟไลน์ (ใช้เซิร์ฟเวอร์เดียวกับ AIVA)"
          : latestSpeechFor(
              snapshot.telemetry,
              "aiva_qa",
              "Standby — พร้อมตรวจรับ & รัน Test (Read-Only)"
            ),
    aivaQaStatus: qaHb.status,
    aivaCriticActive,
    aivaCriticTool: criticTool,
    aivaCriticSpeech:
      aivaCriticConnState === "error"
        ? criticHb.metrics.last_error ??
          "AIVA Critic connection failed (ECONNRESET / Timeout)"
        : aivaCriticConnState === "offline"
          ? "AIVA Critic ออฟไลน์ (ใช้เซิร์ฟเวอร์เดียวกับ AIVA)"
          : latestSpeechFor(
              snapshot.telemetry,
              "aiva_critic",
              "Standby — พร้อมให้มุมมองที่สอง (2nd Opinion) ที่โซน A"
            ),
    aivaCriticStatus: criticHb.status,
    aivaChiefActive,
    aivaChiefStatus,
    aivaChiefConnState,
    aivaChiefProject,
    aivaChiefActivity,
    aivaChiefPrivate,
    aivaChiefAwaitingInput,
    aivaChiefSpeech,
    chiefAvatarRole,
    dualPmActive,
    activeProject,
    activeProjectPrivate,
    activeActivityLabel,
    handoffActive,
    alertSeverity,
    alertRuleLabel,
    machineEnergy,
    hostRamPct: aivaHb.metrics.ram_used_pct ?? agHb.metrics.ram_used_pct ?? null,
    aivaPid: aivaHb.metrics.active_pid ?? null,
    activeCustomBot,
    rosterBots,
    crossTeamDelivery,
    antigravityAwaiting,
    aivaAwaiting,
    aivaQaAwaiting,
    aivaCriticAwaiting,
    antigravityCompleted,
    aivaCompleted,
    aivaQaCompleted,
    aivaCriticCompleted,
    aivaChiefCompleted,
  };
}

// ── Phase F: Active Workers Bar derivation (pure, client-safe) ──

export interface ActiveWorkerItem {
  id: string; // e.g. "bot:growth-campaign-strategist" or "role:antigravity"
  kind: "core" | "bot";
  role: AgentName; // underlying executor/agent for click-to-filter
  slug: string | null; // custom bot slug when kind === "bot"
  displayName: string; // e.g. "Marketing Strategist" or "ANTIGRAVITY"
  subtitle: string; // e.g. "@growth-campaign-strategist" or "IDE PM"
  team: RosterTeamId;
  teamBadge: string; // e.g. "🩷 Marketing"
  accentColor: string;
  status: "working" | "awaiting_approval" | "awaiting_input" | "error";
  processTag: string; // e.g. "BUILD", "PLAN", "QA AUDIT", "APPROVAL", "INPUT", "ERROR"
  activityText: string; // plain human-readable explanation of current work
  projectName: string | null;
  isPrivate: boolean;
  startedAt: string | null; // ISO timestamp for live elapsed timer
  pid: number | null;
  killTaskId: string | null; // set when a running local AIVA task has a killable PID
  canRetryAiva: boolean; // true when an AIVA core role is in connState === "error"
}

// Raw stdout / bookkeeping patterns that must NEVER surface as worker activity.
const RAW_STDOUT_RE = /^[A-Z0-9_]{4,}:\s*\S+/;
const TASK_EXIT_RE = /^Task exited with code \d+/i;
const MAX_ACTIVITY_LEN = 110;

const PRIVATE_ACTIVITY = "🔒 Metadata-Only • กำลังประมวลผลคำสั่งในโปรเจกต์ลับ";
const PRIVATE_CHIEF_ACTIVITY = "🔒 Metadata-Only • กำลังทำงานในโปรเจกต์ลับ";

const AG_TOOL_THAI: Partial<Record<ToolCategory, string>> = {
  plan: "กำลังวางแผนและวิเคราะห์โครงสร้าง",
  file: "กำลังอ่านและแก้ไขไฟล์ในโปรเจกต์",
  powershell: "กำลังรันคำสั่งตรวจสอบระบบ",
  script: "กำลังรันคำสั่งตรวจสอบระบบ",
};

const ROLE_THAI_ACTIVITY: Record<AgentName, string> = {
  antigravity: "กำลังประสานงานที่แท่นกลาง",
  aiva: "กำลังเขียนโค้ดและประกอบฟีเจอร์",
  aiva_chief: "กำลังทำงานบน OpenCode Desktop",
  aiva_qa: "กำลังรันชุดทดสอบและตรวจรับคุณภาพ (Read-Only)",
  aiva_critic: "กำลังวิเคราะห์สถาปัตยกรรมและให้มุมมองที่สอง",
};

const ROLE_SUBTITLES: Record<AgentName, string> = {
  antigravity: "IDE PM",
  aiva: "BUILDER",
  aiva_chief: "OpenCode PM",
  aiva_qa: "QA / AUDITOR",
  aiva_critic: "CRITIC",
};

// Core roles map onto the 4 campus departments: PM/Chief/Critic -> Command,
// Builder/QA -> Engineering (matches the 5-avatar choreography color scheme).
const ROLE_TEAM: Record<AgentName, RosterTeamId> = {
  antigravity: "command",
  aiva_chief: "command",
  aiva_critic: "command",
  aiva: "engineering",
  aiva_qa: "engineering",
};

/**
 * Phase F: strips internal prefixes and rejects raw stdout dumps, bookkeeping
 * noise, and decorative separators so worker cards only show human-readable text.
 */
export function humanizeWorkerActivity(
  text: string | null | undefined
): string | null {
  if (typeof text !== "string") return null;
  let t = text.trim();
  if (!t) return null;
  if (DECORATIVE_SPEECH_RE.test(t)) return null;
  t = t.replace(/^@[\w-]+\s*/, "");
  t = t.replace(/^\[BOT-[\w-]+\]\s*/i, "");
  t = t.trim();
  if (!t) return null;
  if (NOISE_SPEECH.has(t.toLowerCase())) return null;
  if (TASK_EXIT_RE.test(t)) return null;
  if (RAW_STDOUT_RE.test(t)) return null;
  t = t.replace(/\s+/g, " ").trim();
  return t || null;
}

function freshSpeechFor(
  telemetry: AgentTelemetry[],
  agent: AgentName,
  serverTime: string,
  eventTypes: ReadonlyArray<AgentTelemetry["event_type"]> | null
): string | null {
  for (let i = telemetry.length - 1; i >= 0; i -= 1) {
    const item = telemetry[i];
    if (
      (item.source_agent === agent || item.target_agent === agent) &&
      isWithinTtl(item.created_at, serverTime, 20_000) &&
      (!eventTypes || eventTypes.includes(item.event_type))
    ) {
      const summary = (item.speech_summary || "").trim();
      if (summary) return summary;
    }
  }
  return null;
}

function projectNameFromTask(
  task: AgentTask,
  telemetry: AgentTelemetry[]
): string | null {
  for (let i = telemetry.length - 1; i >= 0; i -= 1) {
    const item = telemetry[i];
    if (item.task_id === task.id) {
      const pn = item.raw_payload?.project_name;
      if (typeof pn === "string" && pn.trim()) return pn.trim();
    }
  }
  const m = task.title.match(/^\[([^\]]+)\]/);
  if (m && !/^\[BOT-/i.test(task.title) && !/^\[REDACTED/i.test(task.title)) {
    return m[1];
  }
  return null;
}

/**
 * Phase F: derives the Active Workers Bar cards from a HUD snapshot.
 * Pure function — no DOM, no timers. Returns [] when everything is idle
 * (stale stdout telemetry from completed tasks never spawns a card).
 */
export function deriveActiveWorkers(
  snapshot: HudSnapshot,
  sceneState?: WorkshopSceneState
): ActiveWorkerItem[] {
  const scene = sceneState ?? deriveWorkshopState(snapshot);
  const workers: ActiveWorkerItem[] = [];
  const byStartedDesc = (a: AgentTask, b: AgentTask) =>
    (Date.parse(b.started_at) || 0) - (Date.parse(a.started_at) || 0);

  // ── 1) Custom roster bots first (one card per unique bot_id) ──
  const botTasks = snapshot.tasks.filter(
    (t) => typeof t.bot_id === "string" && t.bot_id.length > 0
  );
  const seenBotSlugs = new Set<string>();
  for (const t of [...botTasks].sort(byStartedDesc)) {
    const slug = t.bot_id as string;
    if (seenBotSlugs.has(slug)) continue;
    seenBotSlugs.add(slug);
    const tasksForBot = botTasks
      .filter((b) => b.bot_id === slug)
      .sort(byStartedDesc);
    const activeTask =
      tasksForBot.find(
        (b) => b.status === "running" || b.status === "awaiting_approval"
      ) ?? null;
    const newest = tasksForBot[0] ?? null;
    const recentlyEnded =
      newest !== null &&
      (newest.status === "failed" || newest.status === "rejected") &&
      isWithinTtl(
        newest.finished_at ?? newest.started_at,
        snapshot.serverTime,
        30_000
      );
    const sourceTask = activeTask ?? (recentlyEnded ? newest : null);
    if (!sourceTask) continue;

    const rosterMatch = scene.rosterBots.find((r) => r.slug === slug);
    const meta = rosterMatch
      ? {
          team: rosterMatch.team,
          color: rosterMatch.color,
          teamLabel: rosterMatch.teamLabel,
        }
      : resolveRosterTeamMeta({ slug });
    const status: ActiveWorkerItem["status"] = activeTask
      ? activeTask.status === "awaiting_approval"
        ? "awaiting_approval"
        : "working"
      : "error";
    const isPrivate =
      isConfidentialTask(sourceTask, snapshot) ||
      isRedactedOrPrivateText(sourceTask.title);
    const activityText = isPrivate
      ? PRIVATE_ACTIVITY
      : humanizeWorkerActivity(sourceTask.title) ??
        `กำลังประมวลผลงานของบอท @${slug}`;
    workers.push({
      id: `bot:${slug}`,
      kind: "bot",
      role: sourceTask.executor,
      slug,
      displayName: rosterMatch?.name || slug,
      subtitle: `@${slug}`,
      team: meta.team,
      teamBadge: getDepartmentTheme(meta.team).badge,
      accentColor: meta.color,
      status,
      processTag:
        status === "error"
          ? "ERROR"
          : status === "awaiting_approval"
            ? "APPROVAL"
            : sourceTask.executor === "aiva_qa"
              ? "QA AUDIT"
              : sourceTask.executor === "aiva_critic"
                ? "CRITIC"
                : sourceTask.executor === "aiva_chief"
                  ? "CHIEF"
                  : "BUILD",
      activityText,
      projectName: isPrivate ? null : projectNameFromTask(sourceTask, snapshot.telemetry),
      isPrivate,
      startedAt: sourceTask.started_at,
      pid: sourceTask.pid,
      killTaskId:
        activeTask !== null &&
        sourceTask.pid !== null &&
        sourceTask.executor !== "aiva_chief"
          ? sourceTask.id
          : null,
      canRetryAiva: false,
    });
  }

  // ── 2) Core roles — exact 3-Clause Inclusion Rule ──
  const CORE_ROLES: AgentName[] = [
    "antigravity",
    "aiva_chief",
    "aiva_critic",
    "aiva_qa",
    "aiva",
  ];
  for (const role of CORE_ROLES) {
    const hasBotActiveOnRole = snapshot.tasks.some(
      (t) =>
        t.executor === role &&
        Boolean(t.bot_id) &&
        (t.status === "running" || t.status === "awaiting_approval")
    );
    const uncoveredActive = snapshot.tasks
      .filter(
        (t) =>
          t.executor === role &&
          !t.bot_id &&
          (t.status === "running" || t.status === "awaiting_approval")
      )
      .sort(byStartedDesc);
    const hasUncoveredCoreTask = uncoveredActive.length > 0;
    const newestUncovered = uncoveredActive[0] ?? null;
    const hb = snapshot.heartbeats[role];
    const roleHeartbeatActive =
      role === "antigravity"
        ? hb.status === "working" || hb.status === "awaiting_approval"
        : role === "aiva_chief"
          ? scene.aivaChiefActive
          : role === "aiva_critic"
            ? scene.aivaCriticActive || hb.status === "awaiting_approval"
            : role === "aiva_qa"
              ? scene.aivaQaActive || hb.status === "awaiting_approval"
              : scene.aivaActive || hb.status === "awaiting_approval";
    const roleConnError =
      role === "antigravity"
        ? false
        : role === "aiva_chief"
          ? scene.aivaChiefConnState === "error"
          : role === "aiva_critic"
            ? scene.aivaCriticConnState === "error"
            : role === "aiva_qa"
              ? scene.aivaQaConnState === "error"
              : scene.aivaBuilderConnState === "error";
    if (
      !(
        roleConnError ||
        hasUncoveredCoreTask ||
        (roleHeartbeatActive && !hasBotActiveOnRole)
      )
    ) {
      continue;
    }

    const status: ActiveWorkerItem["status"] = roleConnError
      ? "error"
      : newestUncovered?.status === "awaiting_approval"
        ? "awaiting_approval"
        : role === "aiva_chief" && scene.aivaChiefAwaitingInput
          ? "awaiting_input"
          : "working";

    const isPrivate =
      newestUncovered !== null &&
      (isConfidentialTask(newestUncovered, snapshot) ||
        isRedactedOrPrivateText(newestUncovered.title));
    const roleTool = latestActiveTool(snapshot.tasks, role, hb.metrics.active_tool);

    let activityText: string;
    if (role === "aiva_chief") {
      if (scene.aivaChiefPrivate) {
        activityText = scene.aivaChiefActivity
          ? `🔒 Metadata-Only • ${scene.aivaChiefActivity}`
          : PRIVATE_CHIEF_ACTIVITY;
      } else if (scene.aivaChiefAwaitingInput) {
        activityText = "รอการตอบกลับจากผู้ใช้บน OpenCode Desktop";
      } else if (scene.aivaChiefActivity) {
        activityText =
          humanizeWorkerActivity(scene.aivaChiefActivity) ??
          ROLE_THAI_ACTIVITY.aiva_chief;
      } else if (newestUncovered) {
        activityText =
          humanizeWorkerActivity(newestUncovered.title)?.slice(0, MAX_ACTIVITY_LEN) ??
          ROLE_THAI_ACTIVITY.aiva_chief;
      } else {
        activityText = ROLE_THAI_ACTIVITY.aiva_chief;
      }
    } else if (role === "antigravity") {
      if (isPrivate) {
        activityText = PRIVATE_ACTIVITY;
      } else {
        let text: string | null = null;
        if (newestUncovered?.status === "awaiting_approval") {
          text = humanizeWorkerActivity(newestUncovered.title);
        }
        if (!text) {
          const inProgress = hb.metrics.mission_steps?.find(
            (s) => s.status === "in_progress"
          );
          if (inProgress) text = humanizeWorkerActivity(inProgress.title);
        }
        if (!text && hb.metrics.mission_focus) {
          text = humanizeWorkerActivity(hb.metrics.mission_focus);
        }
        if (!text && newestUncovered) {
          text = humanizeWorkerActivity(newestUncovered.title);
        }
        if (!text) {
          text = humanizeWorkerActivity(
            freshSpeechFor(snapshot.telemetry, "antigravity", snapshot.serverTime, [
              "dialogue",
              "solo_work",
            ])
          );
        }
        if (!text) {
          text = (roleTool && AG_TOOL_THAI[roleTool]) || ROLE_THAI_ACTIVITY.antigravity;
        }
        activityText = text;
      }
    } else {
      if (roleConnError) {
        activityText =
          hb.metrics.last_error ?? "AIVA connection failed (ECONNRESET / Timeout)";
      } else if (isPrivate) {
        activityText = PRIVATE_ACTIVITY;
      } else if (newestUncovered) {
        activityText =
          humanizeWorkerActivity(newestUncovered.title)?.slice(0, MAX_ACTIVITY_LEN) ??
          ROLE_THAI_ACTIVITY[role];
      } else {
        activityText =
          humanizeWorkerActivity(
            freshSpeechFor(snapshot.telemetry, role, snapshot.serverTime, null)
          ) ?? ROLE_THAI_ACTIVITY[role];
      }
    }

    const processTag =
      roleConnError
        ? "ERROR"
        : status === "awaiting_approval"
          ? "APPROVAL"
          : status === "awaiting_input"
            ? "INPUT"
            : role === "antigravity"
              ? roleTool === "plan" || roleTool === "file"
                ? "PLAN"
                : "BUILD"
              : role === "aiva_qa"
                ? "QA AUDIT"
                : role === "aiva_critic"
                  ? "CRITIC"
                  : role === "aiva_chief"
                    ? "CHIEF"
                    : "BUILD";

    workers.push({
      id: `role:${role}`,
      kind: "core",
      role,
      slug: null,
      displayName: ROLE_LABELS[role],
      subtitle: ROLE_SUBTITLES[role],
      team: ROLE_TEAM[role],
      teamBadge: getDepartmentTheme(ROLE_TEAM[role]).badge,
      accentColor: getDepartmentTheme(ROLE_TEAM[role]).color,
      status,
      processTag,
      activityText,
      projectName: isPrivate ? null : newestUncovered
        ? projectNameFromTask(newestUncovered, snapshot.telemetry)
        : null,
      isPrivate,
      startedAt: newestUncovered?.started_at ?? null,
      pid: newestUncovered?.pid ?? null,
      killTaskId:
        newestUncovered !== null &&
        newestUncovered.pid !== null &&
        role !== "aiva_chief"
          ? newestUncovered.id
          : null,
      canRetryAiva: roleConnError && role !== "antigravity" && role !== "aiva_chief",
    });
  }

  return workers;
}

// ── Mission summary (shared by MissionStatusBar, Waterfall, Gate & Console) ──

export type MissionOverallStatus =
  | "awaiting_approval"
  | "in_progress"
  | "failed"
  | "completed"
  | "idle";

export interface MissionSummaryActor {
  agent: AgentName;
  label: string;
  processTag: string;
  summary: string;
  projectName?: string | null;
  isPrivate?: boolean;
}

export interface MissionSummary {
  overallStatus: MissionOverallStatus;
  overallLabel: string;
  currentProcessLabel: string;
  activeActors: MissionSummaryActor[];
  steps: MissionStep[];
  stepsDone: number;
  stepsTotal: number;
  activeStepTitle: string | null;
  missionFocus: string | null;
  activeProject: string | null;
  activeProjectPrivate: boolean;
  activeActivityLabel: string | null;
}

export const ROLE_LABELS: Record<AgentName, string> = {
  antigravity: "ANTIGRAVITY",
  aiva: "AIVA BUILDER",
  aiva_chief: "AIVA CHIEF",
  aiva_qa: "AIVA QA",
  aiva_critic: "AIVA CRITIC",
};

export const ROLE_BADGE_CLASS: Record<AgentName, string> = {
  antigravity: "border-sky-500/40 bg-sky-950/60 text-sky-300",
  aiva: "border-violet-500/40 bg-violet-950/60 text-violet-300",
  aiva_chief: "border-cyan-500/40 bg-cyan-950/60 text-amber-200",
  aiva_qa: "border-emerald-500/40 bg-emerald-950/60 text-emerald-300",
  aiva_critic: "border-fuchsia-500/40 bg-fuchsia-950/60 text-fuchsia-300",
};

export const PROCESS_TAG_CLASS: Record<string, string> = {
  APPROVAL: "border-rose-500/50 bg-rose-950/60 text-rose-300",
  BRAINSTORM: "border-fuchsia-500/40 bg-fuchsia-950/60 text-fuchsia-300",
  "QA AUDIT": "border-emerald-500/40 bg-emerald-950/60 text-emerald-300",
  BUILD: "border-violet-500/40 bg-violet-950/60 text-violet-300",
  PLAN: "border-sky-500/40 bg-sky-950/60 text-sky-300",
  DEPLOY: "border-amber-500/40 bg-amber-950/60 text-amber-300",
  COMMAND: "border-cyan-500/40 bg-cyan-950/60 text-cyan-300",
  FILE: "border-slate-500/40 bg-slate-800/60 text-slate-300",
  NETWORK: "border-teal-500/40 bg-teal-950/60 text-teal-300",
  "HANDOFF =>": "border-amber-500/50 bg-amber-950/60 text-amber-300",
  DONE: "border-emerald-500/40 bg-emerald-950/60 text-emerald-300",
  LOG: "border-slate-500/40 bg-slate-800/60 text-slate-400",
  ERROR: "border-rose-500/50 bg-rose-950/60 text-rose-300",
  INBOX: "border-cyan-500/40 bg-cyan-950/60 text-cyan-300",
  THREAD: "border-sky-500/40 bg-sky-950/60 text-sky-300",
  DRAFT: "border-amber-500/40 bg-amber-950/60 text-amber-300",
  REPORT: "border-emerald-500/40 bg-emerald-950/60 text-emerald-300",
  CHIEF: "border-cyan-400/50 bg-cyan-950/60 text-amber-200",
  INPUT: "border-amber-500/60 bg-amber-950/70 text-amber-200",
  OFFICE: "border-slate-400/40 bg-slate-800/60 text-slate-200",
  DEV: "border-violet-500/40 bg-violet-950/60 text-violet-300",
};

export function processTagClass(tag: string): string {
  return PROCESS_TAG_CLASS[tag] ?? PROCESS_TAG_CLASS.LOG;
}

// 24-hour local time for waterfall/terminal timestamps (raw UTC slices showed wrong local times)
export function formatLocalTime(iso?: string | null): string {
  if (!iso) return "--:--:--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--:--:--";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// AIVA Chief (OpenCode Desktop) office-ops activities map to crisp metadata tags (whitelist-safe)
const CHIEF_ACTIVITY_TAG_RULES: Array<[needle: string, tag: string]> = [
  ["scanning inbox", "INBOX"],
  ["reading thread", "THREAD"],
  ["draft", "DRAFT"],
  ["report", "REPORT"],
  ["awaiting", "INPUT"],
  ["browser", "NETWORK"],
  ["test", "DEV"],
  ["edit", "DEV"],
  ["command", "DEV"],
  ["build", "DEV"],
  ["office", "OFFICE"],
];

export function chiefProcessTagForActivity(
  activity: string | null | undefined
): string {
  const label = (activity ?? "").toLowerCase();
  for (const [needle, tag] of CHIEF_ACTIVITY_TAG_RULES) {
    if (label.includes(needle)) return tag;
  }
  return "CHIEF";
}

export function getProcessTagForTask(task: AgentTask): string {
  if (task.status === "awaiting_approval") return "APPROVAL";
  if (task.executor === "aiva_chief") return "CHIEF";
  if (task.executor === "aiva_critic") return "BRAINSTORM";
  if (task.executor === "aiva_qa") return "QA AUDIT";
  switch (task.tool_category) {
    case "script":
    case "powershell":
      return task.executor === "antigravity" ? "COMMAND" : "BUILD";
    case "sql":
    case "api":
      return "COMMAND";
    case "plan":
      return "PLAN";
    case "deploy":
      return "DEPLOY";
    case "network":
      return "NETWORK";
    case "file":
      return "FILE";
    default:
      return "BUILD";
  }
}

const MISSION_OVERALL_LABEL: Record<MissionOverallStatus, string> = {
  awaiting_approval: "รออนุมัติ • APPROVAL",
  in_progress: "กำลังทำงาน • IN PROGRESS",
  completed: "เสร็จสมบูรณ์ • COMPLETED",
  failed: "พบข้อผิดพลาด • FAILED",
  idle: "พร้อมรับงาน • STANDBY",
};

const MISSION_FALLBACK_TAG: Record<AgentName, string> = {
  antigravity: "PLAN",
  aiva: "BUILD",
  aiva_chief: "CHIEF",
  aiva_qa: "QA AUDIT",
  aiva_critic: "BRAINSTORM",
};

// "เสร็จสมบูรณ์" badge fades out 60s after the last task finished when no plan steps exist
const MISSION_COMPLETED_TTL_MS = 60_000;

export function deriveMissionSummary(
  snapshot: HudSnapshot,
  sceneState: WorkshopSceneState = deriveWorkshopState(snapshot)
): MissionSummary {
  const agMetrics = snapshot.heartbeats.antigravity?.metrics ?? {};
  const steps = agMetrics.mission_steps ?? [];
  const missionFocus = agMetrics.mission_focus ?? null;
  const activeStepTitle =
    steps.find((s) => s.status === "in_progress")?.title ?? null;
  const stepsDone = steps.filter((s) => s.status === "done").length;
  const stepsTotal = steps.length;

  const anyActorWorking =
    sceneState.aivaActive ||
    sceneState.aivaChiefActive ||
    sceneState.aivaQaActive ||
    sceneState.aivaCriticActive ||
    sceneState.antigravityAtCenter ||
    sceneState.antigravityStatus === "working" ||
    snapshot.tasks.some((t) => t.status === "running");

  // Monitor-Only: a Chief awaiting desktop input never flips the mission into APPROVAL status
  const hasAwaiting =
    sceneState.mode === "alert" ||
    snapshot.tasks.some(
      (t) => t.status === "awaiting_approval" && t.executor !== "aiva_chief"
    );

  const lastCompleted = snapshot.tasks.reduce<AgentTask | null>(
    (acc, t) =>
      t.status === "completed" &&
      t.finished_at &&
      (!acc || Date.parse(t.finished_at) > Date.parse(acc.finished_at ?? ""))
        ? t
        : acc,
    null
  );

  let overallStatus: MissionOverallStatus;
  if (hasAwaiting) {
    overallStatus = "awaiting_approval";
  } else if (
    anyActorWorking ||
    steps.some((s) => s.status === "in_progress")
  ) {
    overallStatus = "in_progress";
  } else if (steps.some((s) => s.status === "failed")) {
    overallStatus = "failed";
  } else if (
    stepsTotal > 0 &&
    steps.every((s) => s.status === "done" || s.status === "skipped")
  ) {
    overallStatus = "completed";
  } else if (
    stepsTotal === 0 &&
    lastCompleted?.finished_at &&
    isWithinTtl(lastCompleted.finished_at, snapshot.serverTime, MISSION_COMPLETED_TTL_MS)
  ) {
    overallStatus = "completed";
  } else {
    overallStatus = "idle";
  }

  const activeTaskOf = (agent: AgentName) =>
    snapshot.tasks.find(
      (t) =>
        t.executor === agent &&
        (t.status === "running" || t.status === "awaiting_approval")
    ) ?? null;
  const makeActor = (agent: AgentName, speech: string): MissionSummaryActor => {
    const active = activeTaskOf(agent);
    return {
      agent,
      label: ROLE_LABELS[agent],
      processTag: active ? getProcessTagForTask(active) : MISSION_FALLBACK_TAG[agent],
      summary: speech,
    };
  };
  const activeActors: MissionSummaryActor[] = [];
  if (sceneState.aivaChiefActive) {
    activeActors.push({
      agent: "aiva_chief",
      label: ROLE_LABELS.aiva_chief,
      processTag: chiefProcessTagForActivity(sceneState.aivaChiefActivity),
      summary: sceneState.aivaChiefSpeech,
      projectName: sceneState.aivaChiefProject,
      isPrivate: sceneState.aivaChiefPrivate,
    });
  }
  if (sceneState.aivaActive) activeActors.push(makeActor("aiva", sceneState.aivaSpeech));
  if (sceneState.aivaQaActive)
    activeActors.push(makeActor("aiva_qa", sceneState.aivaQaSpeech));
  if (sceneState.aivaCriticActive)
    activeActors.push(makeActor("aiva_critic", sceneState.aivaCriticSpeech));
  if (
    (sceneState.antigravityAtCenter && sceneState.chiefAvatarRole === "antigravity") ||
    sceneState.antigravityStatus === "working"
  )
    activeActors.push(makeActor("antigravity", sceneState.antigravitySpeech));

  // Chief telemetry speech is already fully qualified ("[office-ops] AIVA CHIEF • …") — no label prefix.
  // With 2+ concurrent actors and no step/focus, join the top-2 summaries so Dual-PM
  // work is never hidden behind a single actor's line.
  // Stale-focus guard: when ONLY the Chief is working, Antigravity's mission_focus /
  // step titles are leftovers from a previous run — never let them override the
  // Chief's own "[project] AIVA CHIEF • …" summary.
  const soloChiefOnly =
    sceneState.aivaChiefActive &&
    !sceneState.dualPmActive &&
    !sceneState.aivaActive &&
    !sceneState.aivaQaActive &&
    !sceneState.aivaCriticActive &&
    sceneState.antigravityStatus !== "working";
  const formatActor = (a: MissionSummaryActor) =>
    a.agent === "aiva_chief" ? a.summary : `${a.label} • ${a.summary}`;
  const currentProcessLabel =
    (!soloChiefOnly ? (activeStepTitle ?? missionFocus) : null) ??
    (activeActors.length >= 2
      ? activeActors.slice(0, 2).map(formatActor).join(" | ")
      : activeActors.length === 1
        ? formatActor(activeActors[0])
        : MISSION_OVERALL_LABEL[overallStatus]);

  return {
    overallStatus,
    overallLabel: MISSION_OVERALL_LABEL[overallStatus],
    currentProcessLabel,
    activeActors,
    steps,
    stepsDone,
    stepsTotal,
    activeStepTitle,
    missionFocus,
    activeProject: sceneState.activeProject,
    activeProjectPrivate: sceneState.activeProjectPrivate,
    activeActivityLabel: sceneState.activeActivityLabel,
  };
}

export interface CoreRigActivity {
  agWorking: boolean;
  agBrain: boolean;
  chiefWorking: boolean;
  chiefDual: boolean;
  chiefBrain: boolean;
  criticWorking: boolean;
  criticCoop: boolean;
  builderWorking: boolean;
  qaWorking: boolean;
}

/**
 * Pure per-avatar 3D movement flags for the 5 separate permanent Chibi rigs.
 * Disambiguates legacy `antigravityAtCenter` via `chiefAvatarRole === "antigravity"`
 * so typing in OpenCode Desktop (`aiva_chief` solo or `aiva_chief + aiva/critic`)
 * never pulls an idle Antigravity (or idle Critic) avatar to the Command desk.
 */
export function deriveCoreRigActivity(st: WorkshopSceneState): CoreRigActivity {
  const agRealWorking =
    st.antigravityStatus === "working" ||
    st.antigravityStatus === "awaiting_approval" ||
    st.mode === "antigravity_solo" ||
    (st.antigravityAtCenter && st.chiefAvatarRole === "antigravity") ||
    st.dualPmActive;

  const chiefOnlineWorking = st.aivaChiefActive && st.aivaChiefConnState === "online";
  const chiefBrain = st.mode === "brainstorming" && chiefOnlineWorking && !agRealWorking;
  const agBrain = st.mode === "brainstorming" && agRealWorking;

  const criticOnlineWorking = st.aivaCriticActive && st.aivaCriticConnState === "online";
  const criticCoop =
    criticOnlineWorking && (st.mode === "both_working" || st.aivaActive);

  return {
    agWorking: agRealWorking || agBrain,
    agBrain,
    chiefWorking: chiefOnlineWorking || chiefBrain,
    chiefDual: st.dualPmActive,
    chiefBrain,
    criticWorking: criticOnlineWorking || st.mode === "brainstorming",
    criticCoop,
    builderWorking: st.aivaActive && st.aivaBuilderConnState === "online",
    qaWorking:
      (st.mode === "aiva_qa_auditing" || st.aivaQaActive) &&
      st.aivaQaConnState === "online",
  };
}
