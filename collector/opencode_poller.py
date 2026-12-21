"""Read-only OpenCode Desktop session poller → agent_hud.db (Monitor-Only).

Strictly read-only (`?mode=ro`, one short-lived connection per poll closed in `finally`),
touching ONLY the table allow-list sqlite_master / session_v2 / session_message / project.
Session lifecycle (busy/idle/stale) comes from `session_v2` epoch-ms timestamps; the activity
label comes from the latest tool call classified strictly IN-MEMORY via collector/privacy.py.
Poller-created tasks always carry pid = NULL so the HUD can never kill the Desktop daemon.

Poller task ids are deterministic `oc-` + UUID5(session_id|busy_ts); the `oc-` marker lets
sweep_stale_running_tasks() skip Monitor-Only tasks after a collector restart.
"""

from __future__ import annotations

import json
import re
import sqlite3
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from collector.privacy import (
    PrivacyConfig,
    classify_activity,
    extract_project_name,
    is_private_target,
    sanitize_task_fields,
    sanitize_telemetry_fields,
)

DEFAULT_OPENCODE_DB = Path.home() / ".local" / "share" / "opencode" / "opencode.db"

# Hard allow-list: never touch account / control_account / credential / blob / kv.
ALLOWED_TABLES = ("session_v2", "session_message", "project")
SESSION_COLUMNS = (
    "id", "title", "agent", "parent_id", "project_id", "directory",
    "time_busy", "time_idle", "time_updated", "time_archived", "idle_outcome",
)
ROLE_PREFIXES = (
    ("[aiva-qa]", "aiva_qa"),
    ("[aiva-critic]", "aiva_critic"),
    ("[aiva-builder]", "aiva"),
)
ROLE_DISPLAY = {
    "aiva_chief": "AIVA CHIEF",
    "aiva": "AIVA BUILDER",
    "aiva_qa": "AIVA QA",
    "aiva_critic": "AIVA CRITIC",
}
IDLE_OUTCOME_STATUS = {"succeeded": "completed", "failed": "failed", "interrupted": "completed"}
BACKOFF_SEC = 5.0
# Pulls the -WorkingDirectory argument (double/single-quoted or bare token) out of an
# Antigravity task payload so Chief sessions on OTHER projects are not deduped away
WORKING_DIR_RE = re.compile(
    r"-WorkingDirectory\s+(?:\"([^\"]*)\"|'([^']*)'|(\S+))", re.IGNORECASE
)
# opencode-cli run --title '[BOT-<slug>] <proj>' tags bot-dispatched CLI sessions
BOT_TITLE_RE = re.compile(r'^\[bot-([a-z0-9][a-z0-9_-]{0,63})\]', re.IGNORECASE)

LATEST_TOOL = Optional[Tuple[str, str, str]]


def iso_from_epoch_ms(ms: Optional[int]) -> Optional[str]:
    """epoch-ms → UTC ISO-8601 ms string (never NaN for the browser's isWithinTtl())."""
    if ms is None:
        return None
    dt = datetime.fromtimestamp(int(ms) / 1000.0, tz=timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{int(ms) % 1000:03d}Z"


class OpenCodePoller:
    def __init__(
        self,
        hud_conn: sqlite3.Connection,
        privacy_cfg: PrivacyConfig,
        opencode_db_path: Path = DEFAULT_OPENCODE_DB,
        stale_busy_sec: float = 900.0,
    ):
        self.conn = hud_conn
        self.privacy_cfg = privacy_cfg
        self.db_path = Path(opencode_db_path)
        self.stale_busy_ms = stale_busy_sec * 1000.0
        self._session_watermarks: Dict[str, Tuple[int, int]] = {}
        self._tracked: Dict[str, dict] = {}
        self._backoff_until = 0.0
        self._messages_have_time_updated: bool = False

    # -- read-only source access -------------------------------------------------------

    def _open_ro(self) -> sqlite3.Connection:
        return sqlite3.connect(f"file:{self.db_path.as_posix()}?mode=ro", uri=True, timeout=2.0)

    @staticmethod
    def _columns(src: sqlite3.Connection, table: str) -> List[str]:
        return [str(r[1]) for r in src.execute(f"PRAGMA table_info({table})").fetchall()]

    def _load_state(
        self, src: sqlite3.Connection
    ) -> Optional[Tuple[List[dict], Dict[str, str], bool]]:
        """Feature-detect the allow-listed tables; None means 'nothing readable this cycle'."""
        tables = {
            str(r[0])
            for r in src.execute("SELECT name FROM sqlite_master WHERE type = 'table'").fetchall()
        }
        if "session_v2" not in tables:
            return None
        session_cols = [c for c in SESSION_COLUMNS if c in self._columns(src, "session_v2")]
        if "id" not in session_cols:
            return None
        sessions = [
            dict(zip(session_cols, row))
            for row in src.execute(f"SELECT {', '.join(session_cols)} FROM session_v2").fetchall()
        ]

        project_dirs: Dict[str, str] = {}
        if "project" in tables:
            proj_cols = self._columns(src, "project")
            dir_col = next(
                (c for c in ("directory", "worktree") if c in proj_cols), None
            )
            if dir_col:
                project_dirs = {
                    str(r[0]): str(r[1])
                    for r in src.execute(f"SELECT id, {dir_col} FROM project").fetchall()
                    if r[0] is not None and r[1]
                }
        msg_cols = set(self._columns(src, "session_message")) if "session_message" in tables else set()
        self._messages_have_time_updated = "time_updated" in msg_cols
        messages_ok = "session_message" in tables and {"seq", "data"} <= msg_cols
        return (sessions, project_dirs, messages_ok)

    # -- session semantics -----------------------------------------------------------------

    @staticmethod
    def _role_of(session: dict) -> str:
        title = str(session.get("title") or "").casefold()
        if title.startswith("[aiva-qa]"):
            return "aiva_qa"
        if title.startswith("[aiva-critic]"):
            return "aiva_critic"
        # opencode-cli run --title '[BOT-<slug>] <proj>' ALSO sets session.agent='build',
        # so check the bot tag BEFORE the agent heuristic: bot runs belong to AIVA (not
        # Chief) and dedupe cleanly via _has_antigravity_task('aiva', project_name).
        if title.startswith("[bot-"):
            return "aiva"
        # Interactive OpenCode Desktop chats set session_v2.agent (e.g. 'build'),
        # whereas invoke-aiva.ps1 CLI runs leave agent=NULL. Even if the user
        # continues chatting inside an older [AIVA-Builder] thread in Desktop,
        # attribute it to AIVA Chief.
        if session.get("agent"):
            return "aiva_chief"
        for prefix, role in ROLE_PREFIXES:
            if title.startswith(prefix):
                return role
        return "aiva_chief"

    @staticmethod
    def _bot_id_of(session: dict) -> Optional[str]:
        """Slug from a '[BOT-<slug>]' session title, lowercased; None when untagged."""
        m = BOT_TITLE_RE.match(str(session.get("title") or "").strip())
        return m.group(1).lower() if m else None

    def _is_busy(self, session: dict, now_ms: int) -> bool:
        busy = int(session.get("time_busy") or 0)
        idle = int(session.get("time_idle") or 0)
        updated = int(session.get("time_updated") or 0)
        if busy <= idle:
            return False
        if (
            session.get("time_archived") is not None
            and self._role_of(session) not in ("aiva_qa", "aiva_critic")
            and self._bot_id_of(session) is None
        ):
            return False  # --archived QA/Critic & zero-memory bots stay visible while busy; archived chats are over
        return now_ms - max(busy, updated) < self.stale_busy_ms  # crash guard: never "working forever"

    @staticmethod
    def _root_of(by_id: Dict[str, dict], session_id: str) -> str:
        current, hops = session_id, 0
        while hops < 10:
            parent = by_id.get(current, {}).get("parent_id")
            if not parent or str(parent) not in by_id:
                return current
            current, hops = str(parent), hops + 1
        return current

    def _extract_task_project(self, title: str, command_payload: str) -> Optional[str]:
        """Best-effort project of an Antigravity task row: -WorkingDirectory arg, then
        leading [project] title bracket, then private-project token scan of both fields."""
        payload = command_payload or ""
        m = WORKING_DIR_RE.search(payload)
        if m:
            proj = extract_project_name(m.group(1) or m.group(2) or m.group(3))
            if proj:
                return proj
        bracket = re.match(r"\s*\[([^\]]+)\]", title or "")
        if bracket:
            return bracket.group(1).strip()
        return is_private_target(self.privacy_cfg, None, f"{title} {payload}")[1]

    def _has_antigravity_task(self, role: str, project_name: Optional[str] = None) -> bool:
        """True while the Antigravity TranscriptTailer already owns an active task for this executor.

        Project-aware: dedups when ANY active AG task shares the session's project — or
        carries no project info at all (conservative legacy dedup). When every active AG
        task belongs to a DIFFERENT project, the Chief session IS tracked concurrently.
        """
        rows = self.conn.execute(
            "SELECT title, command_payload FROM agent_tasks "
            "WHERE executor = ? AND status IN ('running', 'awaiting_approval') AND id NOT LIKE 'oc-%'",
            (role,),
        ).fetchall()
        if not rows:
            return False
        if not project_name:
            return True  # session project unknown — conservative dedup
        target = project_name.casefold()
        for title, payload in rows:
            ag_proj = self._extract_task_project(str(title or ""), str(payload or ""))
            if ag_proj is None or ag_proj.casefold() == target:
                return True
        return False

    def _project_name_of(self, session: dict, project_dirs: Dict[str, str]) -> Optional[str]:
        """Same private-aware project resolution as _track_session, for the dedup check."""
        directory = session.get("directory") or project_dirs.get(str(session.get("project_id") or ""))
        directory = str(directory) if directory else None
        private, project = is_private_target(self.privacy_cfg, directory, None)
        return project or extract_project_name(directory)

    def _scan_new_tools(
        self, src: sqlite3.Connection, session_id: str
    ) -> Tuple[LATEST_TOOL, Optional[bool], Tuple[int, int]]:
        """Incremental (MAX(seq), MAX(time_updated)) read: catches both new seq rows and in-place streaming updates."""
        wm_seq, wm_upd = self._session_watermarks.get(session_id, (0, 0))
        if self._messages_have_time_updated:
            rows = src.execute(
                "SELECT seq, time_updated, data FROM session_message "
                "WHERE session_id = ? AND (seq > ? OR time_updated > ?) "
                "ORDER BY seq ASC, time_updated ASC",
                (session_id, wm_seq, wm_upd),
            ).fetchall()
        else:
            rows = [
                (seq, 0, data)
                for seq, data in src.execute(
                    "SELECT seq, data FROM session_message WHERE session_id = ? AND seq > ? ORDER BY seq ASC",
                    (session_id, wm_seq),
                ).fetchall()
            ]
        max_seq, max_upd = wm_seq, wm_upd
        latest: LATEST_TOOL = None
        pending_question: Optional[bool] = None
        for seq, upd, data in rows:
            max_seq = max(max_seq, int(seq or 0))
            max_upd = max(max_upd, int(upd or 0))
            try:
                obj = json.loads(data) if isinstance(data, str) else (data or {})
            except (TypeError, ValueError):
                continue
            content = obj.get("content") if isinstance(obj, dict) else None
            if not isinstance(content, list):
                continue
            for item in content:
                if not isinstance(item, dict) or item.get("type") != "tool":
                    continue
                name = str(item.get("tool") or item.get("name") or "")
                state = item.get("state") if isinstance(item.get("state"), dict) else {}
                status = str(state.get("status") or "")
                tool_input = state.get("input") if isinstance(state.get("input"), dict) else (
                    item.get("input") if isinstance(item.get("input"), dict) else {}
                )
                primary_hint = " ".join(
                    str(tool_input[k])
                    for k in ("command", "cmd", "url", "path", "id")
                    if tool_input.get(k)
                )
                hint = (primary_hint or json.dumps(tool_input, ensure_ascii=False))[:2000]
                latest = (name, status, hint)
                if name == "question":
                    pending_question = status not in ("completed", "error")
                else:
                    pending_question = False
        return latest, pending_question, (max_seq, max_upd)

    # -- persistence ------------------------------------------------------------------------

    def _emit_completion_telemetry(self, tracked: dict, status: str) -> None:
        """Completion telemetry so the HUD Team Feed (💬 สรุปงาน & ส่งต่อ) surfaces finished
        OpenCode Desktop sessions. Metadata-Only whitelist holds: only the whitelisted
        exit_code (+ bot_id for non-private sessions) is re-added after sanitization."""
        role = tracked["role"]
        label = tracked.get("label") or "Dev Task"
        exit_code = 0 if status == "completed" else 1
        event_type = "dialogue" if status == "completed" else "error"
        raw_input = {
            "session_source": "opencode_desktop",
            "activity_label": label,
            "exit_code": exit_code,
        }
        if tracked.get("bot_id"):
            raw_input["bot_id"] = tracked["bot_id"]
        if tracked.get("project_name"):
            raw_input["project_name"] = tracked["project_name"]
        speech, raw, _priv = sanitize_telemetry_fields(
            self.privacy_cfg,
            speech_summary=f"{ROLE_DISPLAY[role]} • {label} ({'DONE' if exit_code == 0 else 'FAILED'})",
            raw_payload=raw_input,
            role_label=ROLE_DISPLAY[role],
            directory=tracked.get("directory"),
            activity_label=label,
            session_source="opencode_desktop",
            force_private=bool(tracked.get("private")),
        )
        raw["exit_code"] = exit_code
        if not raw.get("is_private") and tracked.get("bot_id"):
            raw["bot_id"] = tracked["bot_id"]
        self.conn.execute(
            "INSERT INTO agent_telemetry "
            "(task_id, source_agent, target_agent, event_type, speech_summary, raw_payload, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (
                tracked["task_id"], role, "user", event_type, speech,
                json.dumps(raw, ensure_ascii=False), utc_now_iso(),
            ),
        )

    def _close_session(self, session_id: str, session: Optional[dict], now_ms: int) -> None:
        tracked = self._tracked.pop(session_id, None)
        self._session_watermarks.pop(session_id, None)
        if not tracked:
            return
        status = IDLE_OUTCOME_STATUS.get(str((session or {}).get("idle_outcome")), "completed")
        finished_ms = (session or {}).get("time_idle") or (session or {}).get("time_updated") or now_ms
        duration_ms = max(0, int(finished_ms) - int(tracked["busy_ts"]))
        self.conn.execute(
            "UPDATE agent_tasks SET status = ?, finished_at = ?, duration_ms = ? "
            "WHERE id = ? AND status = 'running'",
            (status, iso_from_epoch_ms(finished_ms), duration_ms, tracked["task_id"]),
        )
        self._emit_completion_telemetry(tracked, status)

    def _track_session(
        self,
        src: sqlite3.Connection,
        messages_ok: bool,
        session: dict,
        session_id: str,
        child_ids: List[str],
        project_dirs: Dict[str, str],
    ) -> dict:
        directory = session.get("directory") or project_dirs.get(str(session.get("project_id") or ""))
        directory = str(directory) if directory else None
        private, project = is_private_target(self.privacy_cfg, directory, None)
        project_name = project or extract_project_name(directory)

        tracked = self._tracked.get(session_id)
        latest: LATEST_TOOL = None
        pending_question = bool(tracked.get("pending_question")) if tracked else False
        if messages_ok:
            for scan_id in [session_id, *child_ids]:  # subagent children roll up into the root
                found, pending, new_wm = self._scan_new_tools(src, scan_id)
                if pending is not None:
                    pending_question = pending
                if found:
                    latest = found
                self._session_watermarks[scan_id] = new_wm

        if latest is None and tracked:
            latest = tracked.get("latest")
        tool_name, _status, hint = latest if latest else (None, "", "")
        label, category = classify_activity(project_name, tool_name, hint or None)

        role = self._role_of(session)
        busy_ts = int(session.get("time_busy") or 0) or int(time.time() * 1000)
        san = sanitize_task_fields(
            self.privacy_cfg,
            title=f"[{project_name or 'opencode'}] {label}",
            command_payload="" if private else (hint or "")[:4000],
            directory=directory,
            tool_name=tool_name,
            activity_label=label,
        )
        task_id = f"oc-{uuid.uuid5(uuid.NAMESPACE_URL, f'{session_id}|{busy_ts}')}"
        bot_id = self._bot_id_of(session)
        if tracked and tracked.get("task_id") != task_id:
            prev_busy = int(tracked.get("busy_ts") or 0)
            prev_dur = max(0, busy_ts - prev_busy) if prev_busy else 0
            self.conn.execute(
                "UPDATE agent_tasks SET status = 'completed', finished_at = ?, duration_ms = ? "
                "WHERE id = ? AND status = 'running'",
                (iso_from_epoch_ms(busy_ts), prev_dur, tracked["task_id"]),
            )
            self._emit_completion_telemetry(tracked, "completed")
            tracked = None
        cur = self.conn.execute(
            "INSERT OR IGNORE INTO agent_tasks "
            "(id, title, executor, tool_category, command_payload, status, risk_level, matched_rules, pid, started_at, bot_id) "
            "VALUES (?, ?, ?, ?, ?, 'running', 'low', '[]', NULL, ?, ?)",
            (task_id, san["title"], role, category, san["command_payload"], iso_from_epoch_ms(busy_ts), bot_id),
        )
        if (cur.rowcount and tracked is None) or (tracked and tracked.get("label") != label):
            if tracked is not None:
                self.conn.execute("UPDATE agent_tasks SET title = ? WHERE id = ?", (san["title"], task_id))
            event_type = "solo_work" if tracked is None else "log_stream"
            speech, raw, _priv = sanitize_telemetry_fields(
                self.privacy_cfg,
                speech_summary=f"{ROLE_DISPLAY[role]} • {label}",
                raw_payload={"session_source": "opencode_desktop", "activity_label": label},
                role_label=ROLE_DISPLAY[role],
                directory=directory,
                activity_label=label,
                session_source="opencode_desktop",
                force_private=private,
            )
            self.conn.execute(
                "INSERT INTO agent_telemetry "
                "(task_id, source_agent, target_agent, event_type, speech_summary, raw_payload, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    task_id, role, role, event_type, speech,
                    json.dumps(raw, ensure_ascii=False), utc_now_iso(),
                ),
            )

        self._tracked[session_id] = {
            "task_id": task_id,
            "role": role,
            "busy_ts": busy_ts,
            "label": label,
            "latest": latest,
            "pending_question": pending_question,
            "project_name": project_name,
            "directory": directory,
            "private": private,
            "bot_id": bot_id,
        }
        return {
            "role": role,
            "task_id": task_id,
            "metrics": {
                "project_name": project_name,
                "activity_label": label,
                "is_private": bool(san["is_private"]),
                "session_id": session_id,
                "session_source": "opencode_desktop",
                "awaiting_desktop_input": bool(pending_question),
            },
        }

    def _reconcile_orphan_oc_tasks(self, now_ms: int) -> None:
        """Close any persisted `oc-` Monitor-Only task still 'running' that is no longer actively tracked."""
        active_task_ids = {t["task_id"] for t in self._tracked.values()}
        rows = self.conn.execute(
            "SELECT id FROM agent_tasks WHERE status = 'running' AND pid IS NULL AND id LIKE 'oc-%'"
        ).fetchall()
        finished_iso = iso_from_epoch_ms(now_ms)
        for (task_id,) in rows:
            if task_id not in active_task_ids:
                self.conn.execute(
                    "UPDATE agent_tasks SET status = 'completed', finished_at = ? "
                    "WHERE id = ? AND status = 'running'",
                    (finished_iso, task_id),
                )

    # -- main cycle -------------------------------------------------------------------------

    def poll(self, now_ms: Optional[int] = None) -> dict:
        """One read-only cycle; returns the aiva_chief snapshot plus any Chief-spawned roles picked up."""
        idle_state = {"chief_status": "idle", "chief_task_id": None, "chief_metrics": {}, "active_roles": []}
        if now_ms is None:
            now_ms = int(time.time() * 1000)
        if time.time() < self._backoff_until:
            return idle_state

        try:
            src = self._open_ro()
        except sqlite3.Error:
            self._backoff_until = time.time() + BACKOFF_SEC
            return idle_state

        try:
            try:
                state = self._load_state(src)
            except sqlite3.Error:
                self._backoff_until = time.time() + BACKOFF_SEC
                return idle_state
            if state is None:
                return idle_state
            sessions, project_dirs, messages_ok = state

            by_id = {str(s.get("id")): s for s in sessions if s.get("id") is not None}
            children_of: Dict[str, List[str]] = {}
            for sid, s in by_id.items():
                if s.get("parent_id") and str(s["parent_id"]) in by_id:
                    children_of.setdefault(self._root_of(by_id, sid), []).append(sid)

            active_ids = {
                self._root_of(by_id, sid) for sid, s in by_id.items() if self._is_busy(s, now_ms)
            }
            for sid in list(self._tracked):
                if sid not in active_ids:
                    self._close_session(sid, by_id.get(sid), now_ms)

            chief_state = dict(idle_state, active_roles=[])
            for sid in sorted(
                (sid for sid in active_ids if sid in by_id),
                key=lambda sid: -int(by_id[sid].get("time_busy") or 0),
            ):
                role = self._role_of(by_id[sid])
                if role != "aiva_chief" and self._has_antigravity_task(
                    role, self._project_name_of(by_id[sid], project_dirs)
                ):
                    if sid in self._tracked:
                        self._close_session(sid, by_id.get(sid), now_ms)
                    continue  # TranscriptTailer owns it — zero double-counting with invoke-aiva.ps1
                info = self._track_session(
                    src, messages_ok, by_id[sid], sid, children_of.get(sid, []), project_dirs
                )
                chief_state["active_roles"].append(info["role"])
                if info["role"] == "aiva_chief" and chief_state["chief_status"] != "working":
                    chief_state.update(
                        {"chief_status": "working", "chief_task_id": info["task_id"], "chief_metrics": info["metrics"]}
                    )
            self._reconcile_orphan_oc_tasks(now_ms)
        finally:
            src.close()

        self.conn.commit()
        return chief_state


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + "000Z"
