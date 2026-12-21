import json
import sqlite3
import tempfile
import unittest
import uuid
from pathlib import Path

from collector.aiva_monitor import init_db
from collector.opencode_poller import DEFAULT_OPENCODE_DB, OpenCodePoller
from collector.privacy import load_privacy_config

SECRET_TITLE = "CONFIDENTIAL_EMAIL_BODY_12345 urgent inbox triage"
SECRET_BODY = "Subject: Secret Quote CONFIDENTIAL_EMAIL_BODY_12345"
NOW_MS = 1_764_700_000_000  # fixed epoch-ms clock for deterministic staleness checks


def create_mock_opencode_db(path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(str(path))
    conn.executescript(
        """
        CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT, directory TEXT);
        CREATE TABLE session_v2 (
          id TEXT PRIMARY KEY,
          project_id TEXT,
          parent_id TEXT,
          title TEXT,
          agent TEXT,
          directory TEXT,
          time_created INTEGER,
          time_updated INTEGER,
          time_busy INTEGER,
          time_idle INTEGER,
          time_archived INTEGER,
          idle_outcome TEXT,
          permission TEXT
        );
        CREATE TABLE session_message (
          session_id TEXT,
          seq INTEGER,
          type TEXT,
          time_updated INTEGER,
          data TEXT,
          PRIMARY KEY (session_id, seq)
        );
        """
    )
    return conn


def add_session(conn, session_id, title="Desktop chat", directory=None, busy=NOW_MS - 5000,
                idle=None, updated=NOW_MS - 5000, archived=None, outcome=None, parent=None, agent=None):
    conn.execute(
        "INSERT INTO session_v2 (id, project_id, parent_id, title, agent, directory, time_created,"
        " time_updated, time_busy, time_idle, time_archived, idle_outcome, permission)"
        " VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
        (session_id, parent, title, agent, directory, NOW_MS - 60000, updated, busy, idle, archived, outcome),
    )
    conn.commit()


def add_tool_message(conn, session_id, seq, tool="shell", command="", status="completed"):
    data = json.dumps(
        {
            "role": "assistant",
            "content": [
                {"type": "text", "text": SECRET_BODY},
                {"type": "tool", "tool": tool, "state": {"status": status, "input": {"command": command}}},
            ],
        }
    )
    conn.execute(
        "INSERT INTO session_message (session_id, seq, type, time_updated, data) VALUES (?, ?, 'assistant', ?, ?)",
        (session_id, seq, NOW_MS - 4000, data),
    )
    conn.commit()


class OpenCodePollerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.hud_conn = init_db(Path(self.tmp.name) / "hud.db")
        self.privacy_cfg = load_privacy_config()
        self.oc_path = Path(self.tmp.name) / "opencode.db"
        self.oc = create_mock_opencode_db(self.oc_path)
        self.poller = OpenCodePoller(self.hud_conn, self.privacy_cfg, self.oc_path)

    def tearDown(self):
        self.oc.close()
        self.hud_conn.close()
        self.tmp.cleanup()

    def assert_zero_secret_bytes(self):
        blob = ""
        for table in ("agent_tasks", "agent_telemetry", "agent_heartbeats"):
            blob += json.dumps(
                [list(r) for r in self.hud_conn.execute(f"SELECT * FROM {table}").fetchall()]
            )
        self.assertNotIn("CONFIDENTIAL_EMAIL_BODY_12345", blob)
        self.assertNotIn("Subject: Secret Quote", blob)

    def _task(self, task_id):
        return self.hud_conn.execute(
            "SELECT title, executor, pid, command_payload, tool_category, status FROM agent_tasks WHERE id = ?",
            (task_id,),
        ).fetchone()

    # 1 — Direct Chief session in private project
    def test_direct_chief_office_ops_is_metadata_only(self):
        add_session(self.oc, "ses-chief", title=SECRET_TITLE, directory="D:/Pro-manage/office-ops")
        add_tool_message(
            self.oc, "ses-chief", 1,
            command="node D:/Pro-manage/office-ops/inbox/outlook-inbox.mjs --list  # " + SECRET_BODY,
        )
        snap = self.poller.poll(now_ms=NOW_MS)

        self.assertEqual(snap["chief_status"], "working")
        self.assertIn("aiva_chief", snap["active_roles"])
        task = self._task(snap["chief_task_id"])
        self.assertEqual(task[0], "[office-ops] Scanning Inbox")
        self.assertEqual(task[1], "aiva_chief")
        self.assertIsNone(task[2], "poller tasks must be Monitor-Only (pid NULL)")
        self.assertEqual(task[3], "")

        metrics = snap["chief_metrics"]
        self.assertEqual(metrics["project_name"], "office-ops")
        self.assertEqual(metrics["activity_label"], "Scanning Inbox")
        self.assertEqual(metrics["session_source"], "opencode_desktop")
        self.assertTrue(metrics["is_private"])

        tel = self.hud_conn.execute(
            "SELECT speech_summary, raw_payload FROM agent_telemetry WHERE task_id = ?",
            (snap["chief_task_id"],),
        ).fetchone()
        self.assertEqual(tel[0], "[office-ops] AIVA CHIEF • Scanning Inbox")
        self.assertTrue(json.loads(tel[1])["is_private"])
        self.assert_zero_secret_bytes()

    # 2 — Activity transitions + idle completion
    def test_chief_activity_transitions_and_idle_completion(self):
        add_session(self.oc, "ses-chief", title="triage", directory="D:/Pro-manage/office-ops")
        add_tool_message(self.oc, "ses-chief", 1, command="node outlook-inbox.mjs --list")
        snap = self.poller.poll(now_ms=NOW_MS)
        task_id = snap["chief_task_id"]
        self.assertEqual(self._task(task_id)[0], "[office-ops] Scanning Inbox")

        for seq, command, label in (
            (2, "node outlook-inbox.mjs --read 42", "Reading Thread"),
            (3, "node outlook-inbox.mjs --reply-draft", "Creating Reply Draft"),
            (4, "node D:/Pro-manage/office-ops/weekly-reports/run-weekly-draft.mjs", "Weekly Report"),
        ):
            add_tool_message(self.oc, "ses-chief", seq, command=command)
            self.poller.poll(now_ms=NOW_MS + seq * 1000)
            self.assertEqual(self._task(task_id)[0], f"[office-ops] {label}")

        self.oc.execute(
            "UPDATE session_v2 SET time_idle = ?, idle_outcome = 'succeeded' WHERE id = 'ses-chief'",
            (NOW_MS + 5000,),
        )
        self.oc.commit()
        snap = self.poller.poll(now_ms=NOW_MS + 6000)
        self.assertEqual(self._task(task_id)[5], "completed")
        self.assertEqual(snap["chief_status"], "idle")
        self.assert_zero_secret_bytes()

    # 2b — Completion telemetry surfaces finished OpenCode Desktop sessions
    def test_chief_session_close_emits_completion_telemetry(self):
        add_session(self.oc, "ses-done", title="triage", directory="D:/Pro-manage/office-ops")
        add_tool_message(self.oc, "ses-done", 1, command="node outlook-inbox.mjs --list")
        snap = self.poller.poll(now_ms=NOW_MS)
        task_id = snap["chief_task_id"]

        self.oc.execute(
            "UPDATE session_v2 SET time_idle = ?, idle_outcome = 'succeeded' WHERE id = 'ses-done'",
            (NOW_MS + 5000,),
        )
        self.oc.commit()
        self.poller.poll(now_ms=NOW_MS + 6000)

        self.assertEqual(self._task(task_id)[5], "completed")
        rows = self.hud_conn.execute(
            "SELECT event_type, speech_summary, raw_payload FROM agent_telemetry "
            "WHERE task_id = ? ORDER BY id",
            (task_id,),
        ).fetchall()
        completions = [r for r in rows if r[0] == "dialogue"]
        self.assertEqual(len(completions), 1, "exactly one completion telemetry row")
        raw = json.loads(completions[0][2])
        self.assertEqual(raw["exit_code"], 0)
        self.assertTrue(raw["is_private"], "office-ops completion stays Metadata-Only")
        self.assertEqual(raw["session_source"], "opencode_desktop")
        self.assert_zero_secret_bytes()

    # 3 — Non-private dev project
    def test_dev_project_tracks_activity_without_redaction(self):
        add_session(self.oc, "ses-dev", title=None, directory="D:/Pro-manage/fleet-pm")
        add_tool_message(self.oc, "ses-dev", 1, command="py -3 -m pytest -q")
        snap = self.poller.poll(now_ms=NOW_MS)
        self.assertEqual(snap["chief_status"], "working")
        self.assertEqual(snap["chief_metrics"]["project_name"], "fleet-pm")
        self.assertEqual(snap["chief_metrics"]["activity_label"], "Running Tests")
        self.assertFalse(snap["chief_metrics"]["is_private"])
        self.assertEqual(snap["chief_metrics"]["session_id"], "ses-dev")
        self.assertIsNone(self._task(snap["chief_task_id"])[2])

    # 4 — Dedup vs Antigravity-tracked QA + Chief-spawned QA pickup
    def test_qa_session_dedup_and_chief_spawned_pickup(self):
        add_session(
            self.oc, "ses-qa", title="[AIVA-QA] fleet-pm audit",
            directory="D:/Pro-manage/fleet-pm", archived=NOW_MS - 1000,
        )
        add_tool_message(self.oc, "ses-qa", 1, command="npm run check")
        # Antigravity TranscriptTailer already owns a running aiva_qa task (pid bound)
        self.hud_conn.execute(
            "INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level, pid)"
            " VALUES ('ag-qa-1', 'QA audit', 'aiva_qa', 'script', 'npm run check', 'running', 'low', 4242)"
        )
        self.hud_conn.commit()

        snap = self.poller.poll(now_ms=NOW_MS)
        self.assertNotIn("aiva_qa", snap["active_roles"])
        qa_tasks = self.hud_conn.execute("SELECT id FROM agent_tasks WHERE executor = 'aiva_qa'").fetchall()
        self.assertEqual([r[0] for r in qa_tasks], ["ag-qa-1"], "must not double-count Antigravity QA")

        # Antigravity finishes -> Chief-spawned [AIVA-QA] must now be picked up (Monitor-Only)
        self.hud_conn.execute("UPDATE agent_tasks SET status = 'completed' WHERE id = 'ag-qa-1'")
        self.hud_conn.commit()
        snap = self.poller.poll(now_ms=NOW_MS + 1000)
        self.assertIn("aiva_qa", snap["active_roles"])
        row = self.hud_conn.execute(
            "SELECT id, pid, status FROM agent_tasks WHERE executor = 'aiva_qa' AND id != 'ag-qa-1'"
        ).fetchone()
        self.assertIsNotNone(row)
        self.assertTrue(row[0].startswith("oc-"))
        self.assertIsNone(row[1])
        self.assertEqual(row[2], "running")

    # 4b — Project-aware dedup: same role + SAME project is still deduped
    def test_project_aware_dedup_same_project_skipped(self):
        add_session(
            self.oc, "ses-qa", title="[AIVA-QA] fleet-pm audit",
            directory="D:/Pro-manage/fleet-pm", archived=NOW_MS - 1000,
        )
        add_tool_message(self.oc, "ses-qa", 1, command="npm run check")
        # Antigravity task already running in the SAME project (fleet-pm)
        self.hud_conn.execute(
            "INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level, pid)"
            " VALUES ('ag-qa-1', 'QA audit', 'aiva_qa', 'script',"
            r" 'npm run check -WorkingDirectory D:\Pro-manage\fleet-pm', 'running', 'low', 4242)"
        )
        self.hud_conn.commit()

        snap = self.poller.poll(now_ms=NOW_MS)
        self.assertNotIn("aiva_qa", snap["active_roles"])
        qa_tasks = self.hud_conn.execute(
            "SELECT id FROM agent_tasks WHERE executor = 'aiva_qa'"
        ).fetchall()
        self.assertEqual([r[0] for r in qa_tasks], ["ag-qa-1"], "same project must dedup")

    # 4c — Project-aware dedup: DIFFERENT project tracked concurrently (Dual-PM)
    def test_project_aware_dedup_different_project_tracked(self):
        add_session(
            self.oc, "ses-qa", title="[AIVA-QA] office-ops scan",
            directory="D:/Pro-manage/office-ops", archived=NOW_MS - 1000,
        )
        add_tool_message(self.oc, "ses-qa", 1, command="npm run check")
        # Antigravity owns a QA task in a DIFFERENT project (fleet-pm)
        self.hud_conn.execute(
            "INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level, pid)"
            " VALUES ('ag-qa-1', 'QA audit', 'aiva_qa', 'script',"
            r" 'npm run check -WorkingDirectory D:\Pro-manage\fleet-pm', 'running', 'low', 4242)"
        )
        self.hud_conn.commit()

        snap = self.poller.poll(now_ms=NOW_MS)
        self.assertIn("aiva_qa", snap["active_roles"])
        oc_rows = self.hud_conn.execute(
            "SELECT id, pid, command_payload FROM agent_tasks"
            " WHERE executor = 'aiva_qa' AND id LIKE 'oc-%'"
        ).fetchall()
        self.assertEqual(len(oc_rows), 1, "must track alongside the fleet-pm AG task")
        self.assertTrue(oc_rows[0][0].startswith("oc-"))
        self.assertIsNone(oc_rows[0][1], "Monitor-Only: pid stays NULL")
        self.assertEqual(oc_rows[0][2], "", "Metadata-Only: office-ops payload sanitized")

    # 5 — Stale busy cap
    def test_stale_busy_session_is_not_stuck_working(self):
        add_session(self.oc, "ses-crash", title="dev", directory="D:/Pro-manage/fleet-pm",
                    busy=NOW_MS - 1000, updated=NOW_MS - 1000)
        snap = self.poller.poll(now_ms=NOW_MS)
        self.assertEqual(snap["chief_status"], "working")

        # No heartbeat for > 15 min -> treated as idle (crash guard), task closed, not phantom working
        snap = self.poller.poll(now_ms=NOW_MS + 901_000)
        self.assertEqual(snap["chief_status"], "idle")
        status = self.hud_conn.execute("SELECT status FROM agent_tasks WHERE executor = 'aiva_chief'").fetchone()[0]
        self.assertEqual(status, "completed")

    # 6 — Non-contiguous seq watermark
    def test_seq_gap_advances_max_seq_watermark(self):
        add_session(self.oc, "ses-gap", title="ops", directory="D:/Pro-manage/office-ops")
        add_tool_message(self.oc, "ses-gap", 10, command="node outlook-inbox.mjs --list")
        snap = self.poller.poll(now_ms=NOW_MS)
        self.assertEqual(self.poller._session_watermarks["ses-gap"][0], 10)

        add_tool_message(self.oc, "ses-gap", 2065, command="node outlook-inbox.mjs --read 7")
        self.poller.poll(now_ms=NOW_MS + 1000)
        self.assertEqual(self.poller._session_watermarks["ses-gap"][0], 2065)
        self.assertEqual(self._task(snap["chief_task_id"])[0], "[office-ops] Reading Thread")

    # 7 — Pending question tool => awaiting desktop input
    def test_pending_question_sets_awaiting_desktop_input(self):
        add_session(self.oc, "ses-q", title="pick branch", directory="D:/Pro-manage/fleet-pm")
        add_tool_message(self.oc, "ses-q", 1, tool="question", command="Which branch?", status="running")
        snap = self.poller.poll(now_ms=NOW_MS)
        self.assertTrue(snap["chief_metrics"]["awaiting_desktop_input"])
        self.assertEqual(snap["chief_metrics"]["activity_label"], "Awaiting User Input")
        self.assertEqual(self._task(snap["chief_task_id"])[0], "[fleet-pm] Awaiting User Input")
        self.assertEqual(self._task(snap["chief_task_id"])[4], "plan")

    # 8 — Missing / unreadable opencode.db degrades gracefully
    def test_missing_db_returns_idle_without_raising(self):
        missing = OpenCodePoller(self.hud_conn, self.privacy_cfg, Path(self.tmp.name) / "absent.db")
        snap = missing.poll(now_ms=NOW_MS)
        self.assertEqual(snap["chief_status"], "idle")
        self.assertIsNone(snap["chief_task_id"])
        self.assertEqual(snap["active_roles"], [])

        corrupt_path = Path(self.tmp.name) / "corrupt.db"
        corrupt_path.write_bytes(b"definitely not sqlite")
        corrupt = OpenCodePoller(self.hud_conn, self.privacy_cfg, corrupt_path)
        self.assertEqual(corrupt.poll(now_ms=NOW_MS)["chief_status"], "idle")

    # 9 — Subagent children roll up into the parent session
    def test_subagent_child_rolls_up_without_phantom_task(self):
        add_session(self.oc, "ses-root", title="orchestrate", directory="D:/Pro-manage/fleet-pm")
        add_session(self.oc, "ses-child", title="child of task tool", directory="D:/Pro-manage/fleet-pm", parent="ses-root")
        add_tool_message(self.oc, "ses-child", 1, command="git status --short")
        snap = self.poller.poll(now_ms=NOW_MS)
        self.assertEqual(snap["chief_status"], "working")
        tasks = self.hud_conn.execute("SELECT title FROM agent_tasks").fetchall()
        self.assertEqual([r[0] for r in tasks], ["[fleet-pm] Git Operation"], "child must not spawn its own task")

    # 10 — Role mapping: [AIVA-Builder] maps to plain aiva builder executor
    def test_builder_tag_maps_to_aiva_executor(self):
        add_session(self.oc, "ses-builder", title="[AIVA-Builder] rut956 job",
                    directory="D:/Pro-manage/rut956")
        add_tool_message(self.oc, "ses-builder", 1, command="git push origin main")
        snap = self.poller.poll(now_ms=NOW_MS)
        self.assertIn("aiva", snap["active_roles"])
        executor = self.hud_conn.execute(
            "SELECT executor FROM agent_tasks WHERE executor = 'aiva'"
        ).fetchone()[0]
        self.assertEqual(executor, "aiva")
        self.assertEqual(snap["chief_status"], "idle")

    def test_bot_tag_cli_session_maps_to_aiva_with_bot_id(self):
        # opencode-cli run --title '[BOT-<slug>] fleet-pm' sets agent='build' too —
        # the [BOT- tag must win so the run is NOT misattributed to aiva_chief.
        add_session(self.oc, "ses-bot", title="[BOT-marketing-strategist] fleet-pm",
                    directory="D:/Pro-manage/fleet-pm", agent="build")
        add_tool_message(self.oc, "ses-bot", 1, command="npm run check")
        # Antigravity TranscriptTailer already owns a running aiva task in fleet-pm
        self.hud_conn.execute(
            "INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level, pid)"
            " VALUES ('ag-bot-1', 'Bot dispatch', 'aiva', 'script',"
            r" 'invoke-aiva.ps1 -WorkingDirectory D:\Pro-manage\fleet-pm', 'running', 'low', 4242)"
        )
        self.hud_conn.commit()

        snap = self.poller.poll(now_ms=NOW_MS)
        self.assertNotIn("aiva", snap["active_roles"], "must dedupe against active aiva task")
        self.assertNotIn("aiva_chief", snap["active_roles"])
        aiva_tasks = self.hud_conn.execute(
            "SELECT id FROM agent_tasks WHERE executor = 'aiva'"
        ).fetchall()
        self.assertEqual([r[0] for r in aiva_tasks], ["ag-bot-1"], "no double-counted bot task")

        # Antigravity finishes -> the [BOT-] session is tracked as aiva with bot_id
        self.hud_conn.execute("UPDATE agent_tasks SET status = 'completed' WHERE id = 'ag-bot-1'")
        self.hud_conn.commit()
        snap = self.poller.poll(now_ms=NOW_MS + 1000)
        self.assertIn("aiva", snap["active_roles"])
        row = self.hud_conn.execute(
            "SELECT executor, bot_id FROM agent_tasks WHERE id LIKE 'oc-%'"
        ).fetchone()
        self.assertIsNotNone(row)
        self.assertEqual(row[0], "aiva")
        self.assertEqual(row[1], "marketing-strategist")

    def test_default_db_path_points_at_opencode_desktop(self):
        self.assertEqual(
            DEFAULT_OPENCODE_DB, Path.home() / ".local" / "share" / "opencode" / "opencode.db"
        )

    def test_task_ids_are_deterministic_uuid5(self):
        add_session(self.oc, "ses-det", title="det", directory="D:/Pro-manage/fleet-pm")
        snap = self.poller.poll(now_ms=NOW_MS)
        task_id = snap["chief_task_id"]
        self.assertTrue(task_id.startswith("oc-"))
        uuid.UUID(task_id.removeprefix("oc-"))  # must be a valid UUID
        # Poll again with the same busy timestamp -> no duplicate task row
        self.poller.poll(now_ms=NOW_MS)
        self.assertEqual(
            1, self.hud_conn.execute("SELECT COUNT(*) FROM agent_tasks").fetchone()[0]
        )

    def test_interactive_desktop_chat_in_legacy_builder_thread_maps_to_chief(self):
        add_session(
            self.oc, "ses-desktop-reused", title="[AIVA-Builder] office-ops",
            directory="D:/Pro-manage/office-ops", agent="build",
        )
        add_tool_message(self.oc, "ses-desktop-reused", 1, command="node weekly-reports/run-weekly-draft.mjs")
        snap = self.poller.poll(now_ms=NOW_MS)
        self.assertEqual(snap["chief_status"], "working")
        self.assertIn("aiva_chief", snap["active_roles"])
        self.assertNotIn("aiva", snap["active_roles"])
        self.assertEqual(self._task(snap["chief_task_id"])[0], "[office-ops] Weekly Report")
        self.assertEqual(self._task(snap["chief_task_id"])[1], "aiva_chief")

    def test_in_place_message_update_transitions_activity_and_clears_question(self):
        add_session(self.oc, "ses-stream", title="ops", directory="D:/Pro-manage/office-ops", agent="build")
        # Initial streaming row: question pending
        add_tool_message(self.oc, "ses-stream", 50, tool="question", command="", status="running")
        snap1 = self.poller.poll(now_ms=NOW_MS)
        self.assertTrue(snap1["chief_metrics"]["awaiting_desktop_input"])
        self.assertEqual(self._task(snap1["chief_task_id"])[0], "[office-ops] Awaiting User Input")

        # OpenCode updates seq=50 in place with completed question + later seq=51 initially empty, then updated
        q_done = json.dumps({"role": "assistant", "content": [{"type": "tool", "name": "question", "state": {"status": "completed", "input": {}}}]})
        self.oc.execute(
            "UPDATE session_message SET data = ?, time_updated = ? WHERE session_id = 'ses-stream' AND seq = 50",
            (q_done, NOW_MS - 3000),
        )
        empty_shell = json.dumps({"role": "assistant", "content": [{"type": "tool", "name": "shell", "state": {"status": "pending", "input": {}}}]})
        self.oc.execute(
            "INSERT INTO session_message (session_id, seq, type, time_updated, data) VALUES ('ses-stream', 51, 'assistant', ?, ?)",
            (NOW_MS - 2500, empty_shell),
        )
        self.oc.commit()
        snap2 = self.poller.poll(now_ms=NOW_MS + 500)
        self.assertFalse(snap2["chief_metrics"]["awaiting_desktop_input"])
        self.assertEqual(self._task(snap1["chief_task_id"])[0], "[office-ops] Office Ops Task")

        # Now OpenCode updates seq=51 IN PLACE with the actual weekly report command (same seq=51, newer time_updated)
        filled_shell = json.dumps({
            "role": "assistant",
            "content": [{"type": "tool", "name": "shell", "state": {"status": "completed", "input": {"command": "node weekly-reports/run-weekly-draft.mjs"}}}],
        })
        self.oc.execute(
            "UPDATE session_message SET data = ?, time_updated = ? WHERE session_id = 'ses-stream' AND seq = 51",
            (filled_shell, NOW_MS - 1000),
        )
        self.oc.commit()
        snap3 = self.poller.poll(now_ms=NOW_MS + 1000)
        self.assertEqual(snap3["chief_metrics"]["activity_label"], "Weekly Report")
        self.assertEqual(self._task(snap1["chief_task_id"])[0], "[office-ops] Weekly Report")

    def test_edit_tool_path_not_truncated_by_large_newstring(self):
        add_session(self.oc, "ses-edit", title="ops", directory="D:/Pro-manage/office-ops", agent="build")
        edit_data = json.dumps({
            "role": "assistant",
            "content": [{
                "type": "tool",
                "name": "edit",
                "state": {
                    "status": "completed",
                    "input": {
                        "newString": "x" * 3000,
                        "oldString": "y" * 500,
                        "path": "D:/Pro-manage/office-ops/weekly-reports/run-weekly-draft.mjs",
                    },
                },
            }],
        })
        self.oc.execute(
            "INSERT INTO session_message (session_id, seq, type, time_updated, data) VALUES ('ses-edit', 1, 'assistant', ?, ?)",
            (NOW_MS - 1000, edit_data),
        )
        self.oc.commit()
        snap = self.poller.poll(now_ms=NOW_MS)
        self.assertEqual(snap["chief_metrics"]["activity_label"], "Weekly Report")
        self.assertEqual(self._task(snap["chief_task_id"])[0], "[office-ops] Weekly Report")

    def test_advancing_time_busy_closes_previous_task_instead_of_orphaning(self):
        t1 = NOW_MS - 5000
        t2 = NOW_MS - 1000
        add_session(self.oc, "ses-qa-turn", title="[AIVA-QA] fleet-pm", directory="D:/Pro-manage/fleet-pm", busy=t1, updated=t1)
        self.poller.poll(now_ms=NOW_MS)
        first_id = f"oc-{uuid.uuid5(uuid.NAMESPACE_URL, f'ses-qa-turn|{t1}')}"
        self.assertEqual(self._task(first_id)[5], "running")

        # Same session advances time_busy between polls without ever being observed idle
        self.oc.execute("UPDATE session_v2 SET time_busy = ?, time_updated = ? WHERE id = 'ses-qa-turn'", (t2, t2))
        self.oc.commit()
        self.poller.poll(now_ms=NOW_MS + 1000)
        second_id = f"oc-{uuid.uuid5(uuid.NAMESPACE_URL, f'ses-qa-turn|{t2}')}"
        self.assertEqual(self._task(first_id)[5], "completed")
        self.assertEqual(self._task(second_id)[5], "running")

        # Session goes idle -> zero running tasks remain
        self.oc.execute("UPDATE session_v2 SET time_idle = ?, idle_outcome = 'succeeded' WHERE id = 'ses-qa-turn'", (NOW_MS + 2000,))
        self.oc.commit()
        self.poller.poll(now_ms=NOW_MS + 3000)
        self.assertEqual(self._task(second_id)[5], "completed")
        running = self.hud_conn.execute("SELECT id FROM agent_tasks WHERE status = 'running'").fetchall()
        self.assertEqual(running, [])

    def test_antigravity_takeover_closes_tracked_oc_task(self):
        add_session(self.oc, "ses-qa-handover", title="[AIVA-QA] fleet-pm", directory="D:/Pro-manage/fleet-pm")
        self.poller.poll(now_ms=NOW_MS)
        oc_id = self.hud_conn.execute("SELECT id FROM agent_tasks WHERE id LIKE 'oc-%'").fetchone()[0]
        self.assertEqual(self._task(oc_id)[5], "running")

        # Antigravity TranscriptTailer starts owning aiva_qa
        self.hud_conn.execute(
            "INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level, pid)"
            " VALUES ('ag-qa-2', 'QA retest', 'aiva_qa', 'powershell', 'invoke-aiva', 'running', 'low', 9001)"
        )
        self.hud_conn.commit()
        self.poller.poll(now_ms=NOW_MS + 1000)
        self.assertEqual(self._task(oc_id)[5], "completed")
        self.assertEqual(self._task("ag-qa-2")[5], "running")

    def test_reconcile_closes_persisted_orphan_oc_task_only(self):
        self.hud_conn.execute(
            "INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level, pid)"
            " VALUES ('oc-orphan-qa', '[fleet-pm] Running Command', 'aiva_qa', 'plan', '', 'running', 'low', NULL)"
        )
        self.hud_conn.execute(
            "INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level, pid)"
            " VALUES ('ag-live-1', 'Live AG task', 'antigravity', 'powershell', 'echo hi', 'running', 'low', NULL)"
        )
        self.hud_conn.commit()
        self.poller.poll(now_ms=NOW_MS)
        self.assertEqual(self._task("oc-orphan-qa")[5], "completed")
        self.assertEqual(self._task("ag-live-1")[5], "running")

    def test_archived_zero_memory_bot_session_is_tracked_while_busy(self):
        add_session(
            self.oc,
            "ses-zero-mem-bot",
            title="[BOT-security-auditor] agent-hud",
            directory="D:/workspace/agent-hud",
            agent="build",
            archived=NOW_MS - 50,
        )
        self.poller.poll(now_ms=NOW_MS)
        row = self.hud_conn.execute(
            "SELECT executor, status, bot_id FROM agent_tasks WHERE id LIKE 'oc-%'"
        ).fetchone()
        self.assertIsNotNone(row)
        self.assertEqual(("aiva", "running", "security-auditor"), row)


if __name__ == "__main__":
    unittest.main()
