import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from collector.aiva_monitor import (
    DEFAULT_RULES,
    TranscriptTailer,
    filter_cli_worker_pids,
    get_host_ram_pct,
    init_db,
    pick_free_pid,
    prune_old_rows,
    sweep_orphaned_ag_tasks,
    sweep_stale_running_tasks,
    update_heartbeats,
    utc_now,
    verify_and_kill_pid,
)
from collector.guardrail import load_rules
from collector.privacy import load_privacy_config


class TestMonitor(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "test.db"
        self.conn = init_db(self.db_path)
        self.rules = load_rules(DEFAULT_RULES)
        self.tailer = TranscriptTailer(self.conn, self.rules)

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    def test_partial_jsonl_line_buffered_without_crash(self):
        full_line = (
            json.dumps(
                {
                    "type": "PLANNER_RESPONSE",
                    "created_at": "2026-11-26T08:00:00Z",
                    "tool_calls": [
                        {
                            "name": "run_command",
                            "args": {
                                "CommandLine": '"git status"',
                                "toolSummary": '"ตรวจสถานะ git"',
                            },
                        }
                    ],
                },
                ensure_ascii=False,
            )
            + "\n"
        )
        half = len(full_line) // 2
        self.assertEqual(self.tailer.feed_chunk(full_line[:half]), 0)
        self.assertEqual(self.tailer.feed_chunk(full_line[half:]), 1)
        row = self.conn.execute("SELECT title, executor FROM agent_tasks").fetchone()
        self.assertEqual(row, ("ตรวจสถานะ git", "antigravity"))

    def test_handoff_thai_utf8_and_completion_lifecycle(self):
        handoff_line = (
            json.dumps(
                {
                    "type": "PLANNER_RESPONSE",
                    "created_at": "2026-11-26T08:01:00Z",
                    "tool_calls": [
                        {
                            "name": "run_command",
                            "args": {
                                "CommandLine": '"& \\"D:\\\\rut956\\\\invoke-aiva-opencode.ps1\\" -TaskPrompt \\"ตรวจเราเตอร์\\""',
                                "toolSummary": '"ส่งงานให้ AIVA ตรวจเราเตอร์"',
                            },
                        }
                    ],
                },
                ensure_ascii=False,
            )
            + "\n"
        )
        start_line = (
            json.dumps(
                {
                    "type": "GENERIC",
                    "status": "RUNNING",
                    "created_at": "2026-11-26T08:01:01Z",
                    "content": 'Task id: conv-1/task-99\nTask logs are available at: file:///D:/nonexistent/task-99.log',
                }
            )
            + "\n"
        )
        finish_line = (
            json.dumps(
                {
                    "type": "SYSTEM_MESSAGE",
                    "created_at": "2026-11-26T08:01:05Z",
                    "content": 'Task id "conv-1/task-99" finished with result:\nCommand exited with code 0.',
                }
            )
            + "\n"
        )

        self.tailer.feed_chunk(handoff_line + start_line + finish_line)
        task = self.conn.execute(
            "SELECT executor, status, duration_ms FROM agent_tasks"
        ).fetchone()
        self.assertEqual(task[0], "aiva")
        self.assertEqual(task[1], "completed")
        self.assertGreaterEqual(task[2], 0)

        tel = self.conn.execute(
            "SELECT event_type, speech_summary FROM agent_telemetry WHERE event_type = 'handoff'"
        ).fetchone()
        self.assertEqual(tel, ("handoff", "ส่งงานให้ AIVA ตรวจเราเตอร์"))

    def test_bot_flag_aiva_handoff_records_bot_id(self):
        # invoke-aiva.ps1 -Bot <slug> must attribute the task to the named bot
        cmd = (
            r"invoke-aiva.ps1 -WorkingDirectory 'D:\Pro-manage\fleet-pm'"
            r" -Bot marketing-strategist"
            r" -TaskPromptFile 'D:\Pro-manage\fleet-pm\.aiva-prompt.md'"
        )
        line = (
            json.dumps(
                {
                    "type": "PLANNER_RESPONSE",
                    "created_at": "2026-12-15T08:00:00Z",
                    "tool_calls": [
                        {
                            "name": "run_command",
                            "args": {
                                "CommandLine": cmd,
                                "toolSummary": '"ส่งงานให้ Bots Marketing"',
                            },
                        }
                    ],
                },
                ensure_ascii=False,
            )
            + "\n"
        )
        self.tailer.feed_chunk(line)
        row = self.conn.execute(
            "SELECT executor, bot_id FROM agent_tasks WHERE executor = 'aiva'"
        ).fetchone()
        self.assertIsNotNone(row, "invoke-aiva.ps1 -Bot must record an aiva task")
        self.assertEqual(row[0], "aiva")
        self.assertEqual(row[1], "marketing-strategist")

        tel = self.conn.execute(
            "SELECT raw_payload FROM agent_telemetry WHERE event_type = 'handoff'"
        ).fetchone()
        self.assertIsNotNone(tel)
        self.assertEqual(json.loads(tel[0]).get("bot_id"), "marketing-strategist")

    def test_verify_and_kill_pid_refuses_non_opencode_process(self):
        ok, msg = verify_and_kill_pid(99999, expected_exe="opencode-cli.exe", lookup_fn=lambda _: "explorer.exe")
        self.assertFalse(ok)
        self.assertIn("process mismatch", msg)

    def test_filter_cli_worker_pids_excludes_opencode_desktop_daemon(self):
        # One Toolhelp32-style snapshot: (pid, ppid, exe_lower)
        entries = [
            (100, 900, "opencode.exe"),        # OpenCode Desktop app
            (200, 100, "opencode-cli.exe"),    # Desktop daemon child -> PROTECTED
            (300, 900, "opencode-cli.exe"),    # normal CLI worker -> kept
            (301, 300, "powershell.exe"),       # non-CLI child -> never matched
        ]
        self.assertEqual(filter_cli_worker_pids(entries), [300])

    def test_filter_cli_worker_pids_excludes_two_hop_ancestors(self):
        # Grandchild of OpenCode.exe is protected too; great-grandchild is not
        entries = [
            (100, 900, "opencode.exe"),
            (200, 100, "conhost.exe"),
            (300, 200, "opencode-cli.exe"),    # grandchild -> PROTECTED
            (400, 900, "opencode-cli.exe"),    # kept
            (500, 300, "opencode-cli.exe"),    # great-grandchild -> kept
        ]
        self.assertEqual(filter_cli_worker_pids(entries), [400, 500])

    def test_verify_and_kill_pid_refuses_protected_desktop_daemon(self):
        looked_up = []
        ok, msg = verify_and_kill_pid(
            4242,
            expected_exe="opencode-cli.exe",
            lookup_fn=lambda pid: looked_up.append(pid) or "opencode-cli.exe",
            is_protected_fn=lambda pid: True,
        )
        self.assertFalse(ok)
        self.assertIn("protected OpenCode Desktop daemon (PID 4242)", msg)
        # Refused before any lookup/taskkill side effect
        self.assertEqual(looked_up, [])

    def test_host_ram_pct_in_valid_range(self):
        pct = get_host_ram_pct()
        self.assertIsInstance(pct, float)
        self.assertGreaterEqual(pct, 0.0)
        self.assertLessEqual(pct, 100.0)

    def test_ide_approval_timeout_triggers_and_clears_on_generic(self):
        cmd_line = (
            json.dumps(
                {
                    "type": "PLANNER_RESPONSE",
                    "created_at": "2026-11-30T08:30:00Z",
                    "tool_calls": [
                        {
                            "name": "run_command",
                            "args": {
                                "CommandLine": '"npm run build"',
                                "toolSummary": '"Build production bundle"',
                            },
                        }
                    ],
                }
            )
            + "\n"
        )
        self.tailer.feed_chunk(cmd_line, live=True)
        # Before timeout -> not yet flagged
        self.assertFalse(self.tailer.check_pending_ide_approval(now_ts=self.tailer._pending_ide_watch[2] + 1.0))
        # After 4s timeout -> flagged as awaiting_approval with IDE-ALLOW rule
        self.assertTrue(self.tailer.check_pending_ide_approval(now_ts=self.tailer._pending_ide_watch[2] + 5.0))
        row = self.conn.execute("SELECT status, matched_rules FROM agent_tasks").fetchone()
        self.assertEqual(row[0], "awaiting_approval")
        self.assertIn("IDE-ALLOW", row[1])
        hb = self.conn.execute(
            "SELECT status FROM agent_heartbeats WHERE agent_name='antigravity'"
        ).fetchone()
        self.assertEqual(hb[0], "awaiting_approval")

        # User clicks Allow in Antigravity -> GENERIC RUNNING arrives -> clears approval automatically
        ack_line = json.dumps({"type": "GENERIC", "status": "RUNNING", "created_at": "2026-11-30T08:30:06Z"}) + "\n"
        self.tailer.feed_chunk(ack_line, live=True)
        row_after = self.conn.execute("SELECT status FROM agent_tasks").fetchone()
        self.assertEqual(row_after[0], "running")
        hb_after = self.conn.execute(
            "SELECT status FROM agent_heartbeats WHERE agent_name='antigravity'"
        ).fetchone()
        self.assertEqual(hb_after[0], "working")

    def test_security_rule_alert_and_ask_question_trigger_immediate_approval(self):
        alert_line = (
            json.dumps(
                {
                    "type": "PLANNER_RESPONSE",
                    "created_at": "2026-11-30T08:31:00Z",
                    "response": "[SECURITY RULE ALERT] ต้องการรันคำสั่งเปลี่ยน route",
                    "tool_calls": [],
                },
                ensure_ascii=False,
            )
            + "\n"
        )
        self.tailer.feed_chunk(alert_line, live=True)
        row = self.conn.execute("SELECT status, matched_rules FROM agent_tasks").fetchone()
        self.assertEqual(row[0], "awaiting_approval")
        self.assertIn("IDE-ALLOW", row[1])

    def test_aiva_connection_error_and_offline_status(self):
        # 1. Server reachable even when on-demand opencode-cli.exe is not currently spawned -> idle (ONLINE)
        update_heartbeats(
            self.conn, 0, "conv-1", "idle", None, None,
            aiva_pids_override=[],
            aiva_server_reachable=True,
        )
        hb_ok = self.conn.execute("SELECT status FROM agent_heartbeats WHERE agent_name='aiva'").fetchone()
        self.assertEqual(hb_ok[0], "idle")

        # 1b. AIVA server unreachable -> offline (even if opencode-cli.exe exists)
        update_heartbeats(
            self.conn, 0, "conv-1", "idle", None, None,
            aiva_pids_override=[1234],
            aiva_server_reachable=False,
            aiva_server_detail="AIVA server unreachable (TimeoutError)",
        )
        hb_srv = self.conn.execute("SELECT status, metrics FROM agent_heartbeats WHERE agent_name='aiva'").fetchone()
        self.assertEqual(hb_srv[0], "offline")
        self.assertIn("unreachable", hb_srv[1])

        # 2. AIVA task fails OR errors while retrying -> error heartbeat overrides running!
        handoff = json.dumps({
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-11-30T09:00:00Z",
            "tool_calls": [{
                "name": "run_command",
                "args": {
                    "CommandLine": '"& invoke-aiva-opencode.ps1 -TaskPrompt test"',
                    "toolSummary": '"ส่งงานให้ AIVA"',
                },
            }],
        }) + "\n"
        start = json.dumps({
            "type": "GENERIC",
            "status": "RUNNING",
            "created_at": "2026-11-30T09:00:01Z",
            "content": "Task id: c1/task-77",
        }) + "\n"
        fail = json.dumps({
            "type": "SYSTEM_MESSAGE",
            "created_at": "2026-11-30T09:00:05Z",
            "content": 'Task id "c1/task-77" finished with result:\nCommand exited with code 1.',
        }) + "\n"
        self.tailer.feed_chunk(handoff + start + fail, live=True)
        hb_err = self.conn.execute("SELECT status, metrics FROM agent_heartbeats WHERE agent_name='aiva'").fetchone()
        self.assertEqual(hb_err[0], "error")
        self.assertIn("exited with code 1", hb_err[1])

    def test_prune_old_rows_respects_foreign_keys_and_edit_file_not_aiva(self):
        # Editing invoke-aiva.ps1 must stay attributed to antigravity, not aiva
        edit_line = json.dumps({
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-11-30T09:10:00Z",
            "tool_calls": [{
                "name": "edit_file",
                "args": {"Path": '"D:\\\\rut956\\\\invoke-aiva-opencode.ps1"'},
            }],
        }) + "\n"
        cmd_line = json.dumps({
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-11-30T09:11:00Z",
            "tool_calls": [{
                "name": "run_command",
                "args": {"CommandLine": '"git status"', "toolSummary": '"Check git"'},
            }],
        }) + "\n"
        self.tailer.feed_chunk(edit_line + cmd_line, live=True)
        executors = [r[0] for r in self.conn.execute("SELECT executor FROM agent_tasks").fetchall()]
        self.assertEqual(executors, ["antigravity", "antigravity"])
        # Prune down to 1 task while telemetry & heartbeats reference older task -> must NOT raise IntegrityError
        prune_old_rows(self.conn, max_tasks=1, max_tel=10)
        count = self.conn.execute("SELECT COUNT(*) FROM agent_tasks").fetchone()[0]
        self.assertEqual(count, 1)

    def test_role_qa_routes_to_aiva_qa_executor_and_heartbeat(self):
        qa_line = json.dumps({
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-12-01T03:00:00Z",
            "tool_calls": [{
                "name": "run_command",
                "args": {
                    "CommandLine": '"& \\"D:\\\\rut956\\\\invoke-aiva-opencode.ps1\\" -Role QA -TaskPrompt \\"Audit config\\""',
                    "toolSummary": '"Delegate QA audit"',
                },
            }],
        }) + "\n"
        self.tailer.feed_chunk(qa_line, live=True)
        row = self.conn.execute("SELECT executor, status FROM agent_tasks").fetchone()
        self.assertEqual(row, ("aiva_qa", "running"))
        update_heartbeats(self.conn, 0, "conv-qa", "idle", None, None, [], True)
        qa_hb = self.conn.execute("SELECT status FROM agent_heartbeats WHERE agent_name='aiva_qa'").fetchone()
        self.assertEqual(qa_hb[0], "working")

    def test_parallel_two_commands_fire_ide_allow_for_second_submit_too(self):
        # Two parallel run_command calls -> approving 1st must still alert for 2nd Submit dialog
        two_cmds = json.dumps({
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-12-01T03:44:00Z",
            "tool_calls": [
                {"name": "run_command", "args": {"CommandLine": '"echo first"', "toolSummary": '"First cmd"'}},
                {"name": "run_command", "args": {"CommandLine": '"echo second"', "toolSummary": '"Second cmd"'}},
            ],
        }) + "\n"
        self.tailer.feed_chunk(two_cmds, live=True)
        self.assertEqual(len(self.tailer._pending_ide_queue), 2)
        # First command triggers IDE-ALLOW
        self.assertTrue(self.tailer.check_pending_ide_approval(now_ts=self.tailer._pending_ide_watch[2] + 3.0))
        # User submits first command -> GENERIC RUNNING arrives -> clears 1st, keeps 2nd queued
        self.tailer.feed_chunk(json.dumps({"type": "GENERIC", "status": "RUNNING", "created_at": "2026-12-01T03:44:04Z"}) + "\n", live=True)
        self.assertEqual(len(self.tailer._pending_ide_queue), 1)
        # Second command still waiting for Submit -> triggers IDE-ALLOW too!
        self.assertTrue(self.tailer.check_pending_ide_approval(now_ts=self.tailer._pending_ide_watch[2] + 3.0))
        awaiting = self.conn.execute(
            "SELECT title FROM agent_tasks WHERE status = 'awaiting_approval'"
        ).fetchall()
        self.assertEqual([r[0] for r in awaiting], ["Second cmd"])

        # Both parallel commands bind FIFO to their own external task IDs and complete cleanly
        self.tailer.feed_chunk(
            json.dumps({"type": "GENERIC", "status": "RUNNING", "created_at": "2026-12-01T03:44:05Z", "content": "Task id: c1/task-101"}) + "\n"
            + json.dumps({"type": "GENERIC", "status": "RUNNING", "created_at": "2026-12-01T03:44:06Z", "content": "Task id: c1/task-102"}) + "\n"
            + json.dumps({"type": "SYSTEM_MESSAGE", "created_at": "2026-12-01T03:44:07Z", "content": 'Task id "c1/task-101" finished with result:\nCommand exited with code 0.'}) + "\n"
            + json.dumps({"type": "SYSTEM_MESSAGE", "created_at": "2026-12-01T03:44:08Z", "content": 'Task id "c1/task-102" finished with result:\nCommand exited with code 0.'}) + "\n",
            live=True,
        )
        statuses = [r[0] for r in self.conn.execute("SELECT status FROM agent_tasks").fetchall()]
        self.assertEqual(statuses, ["completed", "completed"])


    def test_role_critic_routes_to_aiva_critic_executor_plan_and_heartbeat(self):
        critic_line = json.dumps({
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-12-01T05:00:00Z",
            "tool_calls": [{
                "name": "run_command",
                "args": {
                    "CommandLine": '"& invoke-aiva-opencode.ps1 -Role Critic -TaskPrompt review plan"',
                    "toolSummary": '"Ch xin 2nd opinion from Critic"',
                },
            }],
        }) + "\n"
        self.tailer.feed_chunk(critic_line, live=True)
        row = self.conn.execute("SELECT executor, tool_category, status FROM agent_tasks").fetchone()
        self.assertEqual(row, ("aiva_critic", "plan", "running"))
        tel = self.conn.execute(
            "SELECT target_agent FROM agent_telemetry WHERE event_type = 'handoff'"
        ).fetchone()
        self.assertEqual(tel[0], "aiva_critic")
        update_heartbeats(self.conn, 0, "conv-critic", "idle", None, None, [], True)
        hb = self.conn.execute(
            "SELECT status FROM agent_heartbeats WHERE agent_name='aiva_critic'"
        ).fetchone()
        self.assertEqual(hb[0], "working")

    def test_critic_offline_when_aiva_server_unreachable(self):
        update_heartbeats(
            self.conn, 0, "conv-1", "idle", None, None,
            aiva_pids_override=[],
            aiva_server_reachable=False,
        )
        hb = self.conn.execute(
            "SELECT status FROM agent_heartbeats WHERE agent_name='aiva_critic'"
        ).fetchone()
        self.assertEqual(hb[0], "offline")

    def test_critic_connection_error_exit_marks_critic_error_heartbeat(self):
        handoff = json.dumps({
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-12-01T05:10:00Z",
            "tool_calls": [{
                "name": "run_command",
                "args": {
                    "CommandLine": '"& invoke-aiva-opencode.ps1 -Role CRITIC -TaskPrompt audit"',
                    "toolSummary": '"Delegate critic review"',
                },
            }],
        }) + "\n"
        start = json.dumps({
            "type": "GENERIC", "status": "RUNNING", "created_at": "2026-12-01T05:10:01Z",
            "content": "Task id: c9/task-88",
        }) + "\n"
        fail = json.dumps({
            "type": "SYSTEM_MESSAGE", "created_at": "2026-12-01T05:10:05Z",
            "content": 'Task id "c9/task-88" finished with result:\nCommand exited with code 1.',
        }) + "\n"
        self.tailer.feed_chunk(handoff + start + fail, live=True)
        hb = self.conn.execute(
            "SELECT status FROM agent_heartbeats WHERE agent_name='aiva_critic'"
        ).fetchone()
        self.assertEqual(hb[0], "error")

    # --- polish batch: per-owner conn errors, PID dedupe, separator speech, stale sweepers ---

    def _make_task(
        self,
        task_id: str,
        executor: str,
        pid=None,
        status: str = "running",
        started_at: str = "2026-11-30T00:00:00Z",
    ):
        self.conn.execute(
            "INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level, matched_rules, pid, started_at) "
            "VALUES (?, ?, ?, 'script', '', ?, 'low', '[]', ?, ?)",
            (task_id, f"{executor} job", executor, status, pid, started_at),
        )
        self.conn.commit()

    @staticmethod
    def _aged(minutes: float) -> str:
        return (datetime.now(timezone.utc) - timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M:%SZ")

    def test_per_owner_connection_error_is_scoped_to_that_role(self):
        self._make_task("t-aiva", "aiva")
        self._make_task("t-qa", "aiva_qa")
        self._make_task("t-critic", "aiva_critic")
        update_heartbeats(
            self.conn, 0, "conv-iso", "idle", None, None, [], True,
            aiva_conn_errors={"aiva_qa": "ECONNRESET boom"},
        )
        hb = {
            r[0]: (r[1], r[2])
            for r in self.conn.execute("SELECT agent_name, status, metrics FROM agent_heartbeats")
        }
        self.assertEqual(hb["aiva_qa"][0], "error")
        self.assertIn("ECONNRESET", hb["aiva_qa"][1])
        self.assertEqual(hb["aiva"][0], "working")
        self.assertNotIn("ECONNRESET", hb["aiva"][1])
        self.assertEqual(hb["aiva_critic"][0], "working")
        self.assertNotIn("ECONNRESET", hb["aiva_critic"][1])

    def test_pick_free_pid_skips_pids_bound_to_running_tasks(self):
        self._make_task("t-busy", "aiva", pid=4242)
        self.assertEqual(pick_free_pid(self.conn, [4242, 4243]), 4243)
        self.assertIsNone(pick_free_pid(self.conn, [4242]))
        # PIDs of already-finished tasks are reusable
        self._make_task("t-done", "aiva_qa", pid=4244, status="completed")
        self.assertEqual(pick_free_pid(self.conn, [4244]), 4244)

    def test_poll_task_logs_skips_pure_separator_speech(self):
        log = Path(self.tmp.name) / "task-sep.log"
        log.write_text("polishing workshop scene\n==========================\n", encoding="utf-8")
        self._make_task("t-sep", "aiva")
        self.tailer._active_log_offsets[str(log)] = ("t-sep", "aiva", 0)
        self.assertEqual(self.tailer.poll_task_logs(), 1)
        speech = self.conn.execute(
            "SELECT speech_summary FROM agent_telemetry WHERE event_type = 'log_stream' AND task_id = 't-sep'"
        ).fetchone()[0]
        self.assertEqual(speech, "polishing workshop scene")

    def test_transcript_switch_closes_orphaned_antigravity_tasks(self):
        self._make_task("t-ag", "antigravity")
        self._make_task("t-aiva", "aiva")
        self.assertEqual(sweep_orphaned_ag_tasks(self.conn), 1)
        ag = self.conn.execute("SELECT status, finished_at FROM agent_tasks WHERE id = 't-ag'").fetchone()
        self.assertEqual(ag[0], "completed")
        self.assertIsNotNone(ag[1])
        self.assertEqual(
            self.conn.execute("SELECT status FROM agent_tasks WHERE id = 't-aiva'").fetchone()[0],
            "running",
        )

    def test_stale_dead_pid_aiva_task_is_marked_failed(self):
        self._make_task("t-dead", "aiva", pid=4242, started_at=self._aged(10))
        self.assertEqual(sweep_stale_running_tasks(self.conn, [9999]), 1)
        row = self.conn.execute("SELECT status, finished_at FROM agent_tasks WHERE id = 't-dead'").fetchone()
        self.assertEqual(row[0], "failed")
        self.assertIsNotNone(row[1])

    def test_stale_task_with_live_pid_is_not_swept(self):
        self._make_task("t-alive", "aiva", pid=4242, started_at=self._aged(10))
        self.assertEqual(sweep_stale_running_tasks(self.conn, [4242, 4243]), 0)
        self.assertEqual(
            self.conn.execute("SELECT status FROM agent_tasks WHERE id = 't-alive'").fetchone()[0],
            "running",
        )

    def test_fresh_task_is_never_swept_even_with_dead_pid(self):
        self._make_task("t-fresh", "aiva_critic", pid=4242, started_at=self._aged(0.25))
        self.assertEqual(sweep_stale_running_tasks(self.conn, []), 0)
        self.assertEqual(
            self.conn.execute("SELECT status FROM agent_tasks WHERE id = 't-fresh'").fetchone()[0],
            "running",
        )

    def test_no_pid_task_swept_only_when_no_opencode_alive(self):
        self._make_task("t-nopid", "aiva_qa", started_at=self._aged(10))
        self.assertEqual(sweep_stale_running_tasks(self.conn, [9999]), 0)
        self.assertEqual(sweep_stale_running_tasks(self.conn, []), 1)
        self.assertEqual(
            self.conn.execute("SELECT status FROM agent_tasks WHERE id = 't-nopid'").fetchone()[0],
            "completed",
        )

    def test_legacy_schema_rebuild_detects_missing_aiva_critic(self):
        import sqlite3

        legacy_path = Path(self.tmp.name) / "legacy.db"
        conn2 = sqlite3.connect(str(legacy_path))
        conn2.executescript(
            """
            CREATE TABLE agent_tasks (
              id TEXT PRIMARY KEY,
              parent_task_id TEXT NULL REFERENCES agent_tasks(id),
              title TEXT NOT NULL,
              executor TEXT NOT NULL CHECK (executor IN ('antigravity', 'aiva', 'aiva_qa')),
              tool_category TEXT NOT NULL,
              command_payload TEXT NOT NULL DEFAULT '',
              status TEXT NOT NULL,
              risk_level TEXT NOT NULL DEFAULT 'low',
              matched_rules TEXT NOT NULL DEFAULT '[]',
              pid INTEGER NULL,
              started_at TEXT NOT NULL,
              finished_at TEXT NULL,
              duration_ms INTEGER NULL
            );
            CREATE TABLE agent_telemetry (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              task_id TEXT NULL REFERENCES agent_tasks(id),
              source_agent TEXT NOT NULL CHECK (source_agent IN ('antigravity', 'aiva', 'aiva_qa', 'user', 'guardrail')),
              target_agent TEXT NOT NULL CHECK (target_agent IN ('antigravity', 'aiva', 'aiva_qa', 'user')),
              event_type TEXT NOT NULL,
              speech_summary TEXT NOT NULL DEFAULT '',
              raw_payload TEXT NOT NULL DEFAULT '{}',
              created_at TEXT NOT NULL
            );
            CREATE TABLE agent_heartbeats (
              agent_name TEXT PRIMARY KEY CHECK (agent_name IN ('antigravity', 'aiva', 'aiva_qa')),
              status TEXT NOT NULL,
              current_task_id TEXT NULL,
              metrics TEXT NOT NULL DEFAULT '{}',
              last_seen_at TEXT NOT NULL
            );
            """
        )
        conn2.execute(
            "INSERT INTO agent_tasks (id, title, executor, tool_category, status, started_at) "
            "VALUES ('old-1', 'QA pass', 'aiva_qa', 'file', 'completed', '2026-11-30T00:00:00Z')"
        )
        conn2.execute(
            "INSERT INTO agent_heartbeats (agent_name, status, last_seen_at) VALUES ('aiva_qa', 'idle', '2026-11-30T00:00:00Z')"
        )
        conn2.commit()
        conn2.close()

        migrated = init_db(legacy_path)
        ddl = migrated.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agent_tasks'"
        ).fetchone()[0]
        self.assertIn("aiva_critic", ddl)
        rows = migrated.execute("SELECT COUNT(*) FROM agent_tasks").fetchone()[0]
        self.assertEqual(rows, 1)
        migrated.execute(
            "INSERT INTO agent_tasks (id, title, executor, tool_category, status, started_at) "
            "VALUES ('critic-ok', 'plan', 'aiva_critic', 'plan', 'completed', '2026-12-01T00:00:00Z')"
        )
        migrated.close()


    # --- live-test bugfix batch: diff-noise conn errors, sibling offline, helper-generic ack ---

    @staticmethod
    def _generic(content: str, status: str = "COMPLETED", ts: str = "2026-12-01T07:00:01Z") -> str:
        return json.dumps({"type": "GENERIC", "status": status, "created_at": ts, "content": content}) + "\n"

    def _planner_run_command(self, summary: str, ts: str = "2026-12-01T07:00:00Z") -> str:
        return (
            json.dumps(
                {
                    "type": "PLANNER_RESPONSE",
                    "created_at": ts,
                    "tool_calls": [
                        {"name": "update_steps", "args": {"toolSummary": '"update plan steps"'}},
                        {
                            "name": "run_command",
                            "args": {"CommandLine": '"npm run test"', "toolSummary": f'"{summary}"'},
                        },
                    ],
                },
                ensure_ascii=False,
            )
            + "\n"
        )

    def test_extract_real_aiva_conn_error_skips_diff_and_source_noise(self):
        from collector.aiva_monitor import extract_real_aiva_conn_error

        noise = [
            "- # Connection errors (ETIMEDOUT / ECONNRESET) override running retries immediately",
            "+ timeout connecting to aiva",
            "@@ -40,6 +40,9 @@ connection refused in old log",
            "def handle_etimedout():",
            "test_econnreset_is_retried",
            "    # timed out while polling",
            "it('retries ECONNRESET', () => {})",
            "expect(err).toContain('ETIMEDOUT')",
            "diff --git a/collector/aiva_monitor.py b/collector/aiva_monitor.py",
            "  * connection refused path in tests ... ok",
        ]
        self.assertIsNone(extract_real_aiva_conn_error(noise))
        real = ["polishing collector", "Error: ECONNRESET reading AIVA stream", "retrying"]
        self.assertIn("ECONNRESET", extract_real_aiva_conn_error(real))

    def test_extract_real_aiva_conn_error_skips_tool_echo_timeout_lines(self):
        from collector.aiva_monitor import extract_real_aiva_conn_error

        echoes = [
            "⚙ execute {'code':'await tools[\\'chrome-devtools\\'].evaluate_script(... setTimeout(r, 800) ...)'}",
            "→ await tools['chrome-devtools'].evaluate_script(() => new Promise(r => setTimeout(r, 3000)))",
            "$ mosquitto_pub -t x -q 1 # keepalive timeout 5",
            "{ 'retry': 'timeout after setTimeout', 'timeout_sec': 30 }",
            "tools['chrome-devtools'].wait_for(text) # never etimedout here",
            "await tools.browser.evaluate(clearTimeout(handle))",
            "keepalive helper setTimeout(r, 800) tick timeout_sec=30",
        ]
        self.assertIsNone(extract_real_aiva_conn_error(echoes))

        self.assertIn("ECONNRESET", extract_real_aiva_conn_error(["Error: ECONNRESET"]))
        self.assertIn("timed out", extract_real_aiva_conn_error(["Request timed out after 30s"]))
        self.assertIn("timeout", extract_real_aiva_conn_error(["AIVA connection timeout"]))

    def test_extract_real_aiva_conn_error_skips_edit_diff_context_and_code_statements(self):
        from collector.aiva_monitor import extract_real_aiva_conn_error

        # Exact live false-OFFLINE (02/12/2026): OpenCode '← Edit' unified diff block — unchanged
        # context lines have their leading space stripped, so 'const send = ...new Error('timeout')'
        # no longer matches any diff prefix and must still be filtered via diff-block tracking.
        live_diff = [
            "> run the debug probe",
            "← Edit C:\\Users\\dev\\AppData\\Local\\Temp\\opencode\\debug-sentitems.mjs",
            "Index: debug-sentitems.mjs",
            "=====",
            "--- debug-sentitems.mjs",
            "+++ debug-sentitems.mjs",
            "@@ -12,7 +12,7 @@",
            " const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, (m) => m.error ? rej(new Error(method + ': ' + m.error.message)) : res(m.result)); setTimeout(() => rej(new Error('timeout')), 15000); });",
            " await send('Page.bringToFront');",
            "-await new Promise((res, rej) => { setTimeout(rej, new Error('ws timeout'), 8000); });",
            "+await new Promise((res, rej) => { setTimeout(() => rej(new Error('ws timeout')), 8000); });",
        ]
        self.assertIsNone(extract_real_aiva_conn_error(live_diff))
        # A genuine error in a LATER turn (after '> ' header closes the diff block) must still match.
        self.assertIn(
            "ECONNRESET",
            extract_real_aiva_conn_error(live_diff + ["> fix readLastSent", "Error: ECONNRESET reading AIVA stream"]),
        )

        # Standalone JS/TS/Python source statements echoed into logs must never count as errors.
        code_lines = [
            "const timeoutMs = setTimeout(() => rej(new Error('timeout')), 8000)",
            "let retries = 3 // etimedout fallback",
            "var probe = 'cannot connect'  # literal string in source",
            "function handleEconnreset(err) { return 'ECONNRESET'; }",
            "async function poll(timeoutSec) { return true; }",
            "return 'timed out'  // canned message",
            "if (err.code === 'ECONNREFUSED') { retry(); }",
            "for (const t of timeouts) { log('timeout', t); }",
            "while (pending) { await sleep(timeoutMs); }",
            "try { connect(); } catch (e) { /* socket hang up */ }",
            "try{ /* econnreset guard */ }catch(err){ /* timeout */ }",
            "import { TIMEOUT_MS } from './constants'",
            "export const AIVA_TIMEOUT = 30000 // econnreset guard",
            "class TimeoutError extends Error {} // econnreset",
            "throw new Error('connection refused (simulated)')",
        ]
        self.assertIsNone(extract_real_aiva_conn_error(code_lines))

        # Genuine transport errors outside diff blocks must STILL match.
        for genuine in [
            ["Error: ECONNRESET reading AIVA stream"],
            ["Request timed out after 30s"],
            ["AIVA connection timeout"],
            ["connect ECONNREFUSED 192.0.2.10:8000"],
        ]:
            self.assertIsNotNone(extract_real_aiva_conn_error(genuine))

    def test_poll_task_logs_ignores_audit_diff_noise_conn_strings(self):
        noise_log = Path(self.tmp.name) / "task-noise.log"
        noise_log.write_text(
            "diff --git a/collector/aiva_monitor.py b/collector/aiva_monitor.py\n"
            "@@ -40,6 +40,9 @@\n"
            "+    # Connection errors (ETIMEDOUT / ECONNRESET) override running retries immediately\n"
            "-    elif not aiva_server_reachable:  # timed out path\n"
            "def test_etimedout_scoped(): ... ok\n",
            encoding="utf-8",
        )
        self._make_task("t-noise", "aiva_qa")
        self.tailer._active_log_offsets[str(noise_log)] = ("t-noise", "aiva_qa", 0)
        self.assertEqual(self.tailer.poll_task_logs(), 1)
        self.assertEqual(self.tailer._aiva_conn_errors, {})
        self.assertEqual(
            0,
            self.conn.execute("SELECT COUNT(*) FROM agent_telemetry WHERE event_type = 'error'").fetchone()[0],
        )
        self.assertFalse(
            self.conn.execute(
                "SELECT 1 FROM agent_heartbeats WHERE agent_name = 'aiva_qa' AND status = 'error'"
            ).fetchone()
        )

    def test_poll_task_logs_still_flags_real_aiva_conn_error(self):
        real_log = Path(self.tmp.name) / "task-real.log"
        real_log.write_text("starting audit\nError: ECONNRESET from AIVA server\n", encoding="utf-8")
        self._make_task("t-real", "aiva_qa")
        self.tailer._active_log_offsets[str(real_log)] = ("t-real", "aiva_qa", 0)
        self.tailer.poll_task_logs()
        hb = self.conn.execute(
            "SELECT status, metrics FROM agent_heartbeats WHERE agent_name = 'aiva_qa'"
        ).fetchone()
        self.assertEqual(hb[0], "error")
        self.assertIn("ECONNRESET", hb[1])
        self.assertIn("ECONNRESET", self.tailer._aiva_conn_errors["aiva_qa"])

    def test_transient_retry_attempt_1_and_2_ignored_while_attempt_3_flags_error(self):
        from collector.aiva_monitor import extract_real_aiva_conn_error

        self.assertIsNone(
            extract_real_aiva_conn_error(
                ["! retrying (attempt 1): ECONNRESET: The socket connection was closed unexpectedly."]
            )
        )
        self.assertIsNone(
            extract_real_aiva_conn_error(
                [
                    "! retrying (attempt 2): ECONNRESET: The socket connection was closed unexpectedly. "
                    "For more information, pass `verbose: true` in the second argument to fetch()"
                ]
            )
        )
        err3 = extract_real_aiva_conn_error(
            ["! retrying (attempt 3): ECONNRESET: The socket connection was closed unexpectedly."]
        )
        self.assertIsNotNone(err3)
        self.assertIn("attempt 3", err3)
        self.assertIsNotNone(extract_real_aiva_conn_error(["! retrying (attempt 4): ETIMEDOUT"]))

    def test_poll_task_logs_clears_conn_error_on_subsequent_healthy_output(self):
        rec_log = Path(self.tmp.name) / "task-recover.log"
        rec_log.write_text(
            "! retrying (attempt 3): ECONNRESET: The socket connection was closed unexpectedly.\n",
            encoding="utf-8",
        )
        self._make_task("t-rec", "aiva")
        self.tailer._active_log_offsets[str(rec_log)] = ("t-rec", "aiva", 0)
        self.tailer.poll_task_logs()
        self.assertIn("aiva", self.tailer._aiva_conn_errors)
        hb_err = self.conn.execute(
            "SELECT status, metrics FROM agent_heartbeats WHERE agent_name = 'aiva'"
        ).fetchone()
        self.assertEqual(hb_err[0], "error")

        # Pure separator / blank noise must NOT clear an active connection error
        with rec_log.open("a", encoding="utf-8") as fh:
            fh.write("\n==========\n")
        self.tailer.poll_task_logs()
        self.assertIn("aiva", self.tailer._aiva_conn_errors)

        # Real OpenCode progress proves recovery -> immediately clear error & flip back to working
        with rec_log.open("a", encoding="utf-8") as fh:
            fh.write("> build · qwen3.8-flash-next\n$ node --check script.mjs\nALL PASS\n")
        self.tailer.poll_task_logs()
        self.assertNotIn("aiva", self.tailer._aiva_conn_errors)
        hb_ok = self.conn.execute(
            "SELECT status, metrics FROM agent_heartbeats WHERE agent_name = 'aiva'"
        ).fetchone()
        self.assertEqual(hb_ok[0], "working")
        self.assertNotIn("last_error", json.loads(hb_ok[1]))

    def test_sibling_aiva_roles_stay_idle_while_qa_working_despite_failed_health_probe(self):
        self._make_task("t-qa-live", "aiva_qa", started_at=self._aged(0.1))
        update_heartbeats(
            self.conn, 0, "conv-sib", "idle", None, None,
            aiva_pids_override=[],
            aiva_server_reachable=False,
            aiva_server_detail="AIVA server unreachable (TimeoutError)",
        )
        rows = {
            r[0]: (r[1], json.loads(r[2]))
            for r in self.conn.execute("SELECT agent_name, status, metrics FROM agent_heartbeats")
        }
        self.assertEqual(rows["aiva_qa"][0], "working")
        self.assertEqual(rows["aiva"][0], "idle")
        self.assertEqual(rows["aiva_critic"][0], "idle")
        self.assertTrue(rows["aiva"][1]["server_reachable"])
        self.assertNotIn("last_error", rows["aiva"][1])

    def test_awaiting_aiva_task_also_proves_server_reachable(self):
        self._make_task("t-await", "aiva", status="awaiting_approval", started_at=self._aged(0.1))
        update_heartbeats(
            self.conn, 0, "conv-await", "idle", None, None,
            aiva_pids_override=[],
            aiva_server_reachable=False,
        )
        rows = {
            r[0]: r[1]
            for r in self.conn.execute("SELECT agent_name, status FROM agent_heartbeats")
        }
        self.assertEqual(rows["aiva"], "awaiting_approval")
        self.assertEqual(rows["aiva_critic"], "idle")
        self.assertEqual(rows["aiva_qa"], "idle")

    def test_parallel_helper_generic_completion_does_not_pop_ide_allow_queue(self):
        self.tailer.feed_chunk(self._planner_run_command("Run test suite"), live=True)
        self.assertEqual(len(self.tailer._pending_ide_queue), 1)  # only run_command is queued
        # Helper tools finish in ~100ms and emit generic completions while run_command still waits for Submit
        for content in ("OK", "Showing lines 1-40 of aiva_monitor.py", "Message sent to AIVA Builder"):
            self.tailer.feed_chunk(self._generic(content), live=True)
        self.assertEqual(len(self.tailer._pending_ide_queue), 1)
        # IDE-ALLOW siren must STILL fire for the waiting run_command after 2.5s
        self.assertTrue(self.tailer.check_pending_ide_approval(now_ts=self.tailer._pending_ide_watch[2] + 2.6))
        awaiting = self.conn.execute(
            "SELECT title FROM agent_tasks WHERE status = 'awaiting_approval'"
        ).fetchall()
        self.assertEqual([r[0] for r in awaiting], ["Run test suite"])

    def test_awaiting_alert_survives_nonwatched_generics_until_watched_outcome(self):
        self.tailer.feed_chunk(self._planner_run_command("Restart bridge"), live=True)
        self.assertTrue(self.tailer.check_pending_ide_approval(now_ts=self.tailer._pending_ide_watch[2] + 3.0))
        for content in ("Task 'update_steps' cancelled", "No running tasks", "OK"):
            self.tailer.feed_chunk(self._generic(content), live=True)
        row = self.conn.execute("SELECT status FROM agent_tasks WHERE title = 'Restart bridge'").fetchone()
        self.assertEqual(row[0], "awaiting_approval")
        # Only a real watched outcome clears the alert
        self.tailer.feed_chunk(self._generic("Created file notes.md"), live=True)
        row_after = self.conn.execute("SELECT status FROM agent_tasks WHERE title = 'Restart bridge'").fetchone()
        self.assertEqual(row_after[0], "completed")


    # --- mission capture: update_steps / update_focus without noisy task rows ---

    @staticmethod
    def _planner_mission(steps: object, focus: object, ts: str = "2026-12-01T09:00:00Z") -> str:
        return (
            json.dumps(
                {
                    "type": "PLANNER_RESPONSE",
                    "created_at": ts,
                    "tool_calls": [
                        {"name": "update_steps", "args": {"steps": steps}},
                        {"name": "update_focus", "args": {"focus": focus}},
                    ],
                },
                ensure_ascii=False,
            )
            + "\n"
        )

    def test_update_steps_and_focus_intercepted_without_task_rows(self):
        line = self._planner_mission(
            [
                {"title": "วิเคราะห์สคริปต์ CPN/SDR", "status": "in_progress"},
                {"title": "Critic 2nd Opinion", "status": "PENDING"},
                {"title": "QA Audit & Sign-off", "status": "done"},
            ],
            "เตรียม OnSite Kit ก่อน Deploy",
        )
        self.tailer.feed_chunk(line, live=True)
        self.assertEqual(0, self.conn.execute("SELECT COUNT(*) FROM agent_tasks").fetchone()[0])
        self.assertEqual(0, self.conn.execute("SELECT COUNT(*) FROM agent_telemetry").fetchone()[0])
        self.assertEqual(
            [
                {"title": "วิเคราะห์สคริปต์ CPN/SDR", "status": "in_progress"},
                {"title": "Critic 2nd Opinion", "status": "pending"},
                {"title": "QA Audit & Sign-off", "status": "done"},
            ],
            self.tailer._mission_steps,
        )
        self.assertEqual("เตรียม OnSite Kit ก่อน Deploy", self.tailer._mission_focus)

    def test_update_steps_defensive_stringified_json_and_clamps(self):
        steps_json = json.dumps(
            [{"title": "x" * 140, "status": "bogus"}]
            + [{"title": f"step {i} ทดสอบ", "status": "running"} for i in range(14)],
            ensure_ascii=False,
        )
        line = (
            json.dumps(
                {
                    "type": "PLANNER_RESPONSE",
                    "created_at": "2026-12-01T09:01:00Z",
                    "tool_calls": [{"name": "update_steps", "args": {"steps": steps_json}}],
                },
                ensure_ascii=False,
            )
            + "\n"
        )
        self.tailer.feed_chunk(line, live=True)
        self.assertEqual(12, len(self.tailer._mission_steps))
        self.assertEqual("pending", self.tailer._mission_steps[0]["status"])
        self.assertEqual(90, len(self.tailer._mission_steps[0]["title"]))
        self.assertTrue(all(s["status"] == "in_progress" for s in self.tailer._mission_steps[1:]))
        # quoted stringified JSON must still parse, unparseable garbage must never create rows
        quoted = (
            json.dumps(
                {
                    "type": "PLANNER_RESPONSE",
                    "created_at": "2026-12-01T09:02:00Z",
                    "tool_calls": [
                        {"name": "update_steps", "args": {"steps": json.dumps(json.dumps([{"title": "quoted step", "status": "done"}], ensure_ascii=False))}}
                    ],
                },
                ensure_ascii=False,
            )
            + "\n"
        )
        self.tailer.feed_chunk(quoted, live=True)
        self.assertEqual([{"title": "quoted step", "status": "done"}], self.tailer._mission_steps)
        bad = (
            json.dumps(
                {
                    "type": "PLANNER_RESPONSE",
                    "created_at": "2026-12-01T09:03:00Z",
                    "tool_calls": [{"name": "update_steps", "args": {"steps": "not-json["}}],
                },
                ensure_ascii=False,
            )
            + "\n"
        )
        self.tailer.feed_chunk(bad, live=True)
        self.assertEqual(0, self.conn.execute("SELECT COUNT(*) FROM agent_tasks").fetchone()[0])
        self.assertEqual([{"title": "quoted step", "status": "done"}], self.tailer._mission_steps)

    def test_mission_persists_across_heartbeat_ticks_with_thai_utf8(self):
        self.tailer.feed_chunk(
            self._planner_mission(
                [
                    {"title": "ตรวจ AST custom script", "status": "in_progress"},
                    {"title": "QA รับทราบ", "status": "pending"},
                ],
                "โฟกัสหลักของงาน",
            ),
            live=True,
        )
        for _ in range(2):
            update_heartbeats(
                self.conn, 0, "conv-mission", "working", None, None,
                mission_steps=list(self.tailer._mission_steps),
                mission_focus=self.tailer._mission_focus,
            )
        row = self.conn.execute(
            "SELECT metrics FROM agent_heartbeats WHERE agent_name = 'antigravity'"
        ).fetchone()[0]
        metrics = json.loads(row)
        self.assertEqual(2, len(metrics["mission_steps"]))
        self.assertEqual("ตรวจ AST custom script", metrics["mission_steps"][0]["title"])
        self.assertEqual("โฟกัสหลักของงาน", metrics["mission_focus"])
        self.assertIn("ตรวจ AST", row)  # ensure_ascii=False keeps Thai readable, no \uXXXX escapes

    def test_reset_mission_stops_old_chat_bleeding_into_new(self):
        self.tailer.feed_chunk(
            self._planner_mission([{"title": "งานเก่า", "status": "done"}], "โฟกัสเก่า"), live=True
        )
        self.assertEqual(1, len(self.tailer._mission_steps))
        self.tailer.reset_mission()
        self.assertEqual([], self.tailer._mission_steps)
        self.assertIsNone(self.tailer._mission_focus)

    def test_sync_run_command_pops_pending_cmd_queue_so_next_bg_task_binds_correctly(self):
        # 1) A synchronous command runs and exits inline via GENERIC (no Task id)
        sync_cmd = self._planner_run_command("Sync opencode check", ts="2026-12-02T01:41:00Z")
        sync_done = self._generic("Command exited with code 0.\nOK", ts="2026-12-02T01:41:02Z")
        # 2) Next, a background command runs and finishes via SYSTEM_MESSAGE
        bg_cmd = self._planner_run_command("Sync global skills", ts="2026-12-02T01:53:00Z")
        bg_start = json.dumps({
            "type": "GENERIC", "status": "RUNNING", "created_at": "2026-12-02T01:53:02Z",
            "content": "Tool is running as a background task with task id: conv/task-5735",
        }) + "\n"
        bg_done = json.dumps({
            "type": "SYSTEM_MESSAGE", "created_at": "2026-12-02T01:53:15Z",
            "content": 'Task id "conv/task-5735" finished with result:\nCommand exited with code 0.',
        }) + "\n"
        self.tailer.feed_chunk(sync_cmd + sync_done + bg_cmd + bg_start + bg_done, live=True)
        rows = dict(self.conn.execute("SELECT title, status FROM agent_tasks").fetchall())
        self.assertEqual(rows["Sync opencode check"], "completed")
        self.assertEqual(rows["Sync global skills"], "completed")

    def test_planner_idle_closes_untracked_foreground_antigravity_command(self):
        fg_cmd = self._planner_run_command("Foreground check", ts="2026-12-02T01:54:00Z")
        idle = json.dumps({
            "type": "PLANNER_RESPONSE", "created_at": "2026-12-02T01:54:05Z",
            "response": "Done!", "tool_calls": [],
        }) + "\n"
        self.tailer.feed_chunk(fg_cmd + idle, live=True)
        status = self.conn.execute(
            "SELECT status FROM agent_tasks WHERE title = 'Foreground check'"
        ).fetchone()[0]
        self.assertEqual(status, "completed")


SECRET_BODY = "CONFIDENTIAL_EMAIL_BODY_12345"
SECRET_SUBJECT = "Subject: Secret Quote"


class TestPrivacyChokePoint(unittest.TestCase):
    """Metadata-Only Mode: private Antigravity activity must persist whitelist fields only."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = Path(self.tmp.name) / "test.db"
        self.conn = init_db(self.db_path)
        self.rules = load_rules(DEFAULT_RULES)
        self.privacy_cfg = load_privacy_config()
        self.tailer = TranscriptTailer(self.conn, self.rules, self.privacy_cfg)

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    def _dump_all_text(self) -> str:
        parts: list = []
        for table in ("agent_tasks", "agent_telemetry", "agent_heartbeats"):
            for row in self.conn.execute(f"SELECT * FROM {table}").fetchall():
                parts.extend(str(cell) for cell in row if cell is not None)
        return " | ".join(parts)

    def _private_inbox_line(self, ts: str = "2026-12-03T02:00:00Z") -> str:
        return (
            json.dumps(
                {
                    "type": "PLANNER_RESPONSE",
                    "created_at": ts,
                    "tool_calls": [
                        {
                            "name": "run_command",
                            "args": {
                                "CommandLine": (
                                    'node "D:/Pro-manage/office-ops/inbox/outlook-inbox.mjs" --read'
                                ),
                                "toolSummary": f"Read thread {SECRET_SUBJECT} {SECRET_BODY}",
                            },
                        }
                    ],
                },
                ensure_ascii=False,
            )
            + "\n"
        )

    def test_private_run_command_task_and_telemetry_persist_metadata_only(self):
        self.tailer.feed_chunk(self._private_inbox_line(), live=True)
        task = self.conn.execute(
            "SELECT title, command_payload FROM agent_tasks"
        ).fetchone()
        self.assertEqual(task[0], "[office-ops] Reading Thread")
        self.assertEqual(task[1], "")
        speech, raw = self.conn.execute(
            "SELECT speech_summary, raw_payload FROM agent_telemetry WHERE event_type = 'solo_work'"
        ).fetchone()
        self.assertEqual(speech, "[office-ops] ANTIGRAVITY • Reading Thread")
        self.assertNotIn("stdout", raw)
        dump = self._dump_all_text()
        self.assertNotIn(SECRET_BODY, dump)
        self.assertNotIn(SECRET_SUBJECT, dump)
        self.assertNotIn("outlook-inbox", dump)
        # whitelist dict on the private-task map proves the choke point fired, not a missed match
        self.assertEqual(1, len(self.tailer._private_tasks))

    def test_poll_task_logs_for_private_task_leaks_nothing(self):
        self.tailer.feed_chunk(self._private_inbox_line(), live=True)
        task_id = self.conn.execute("SELECT id FROM agent_tasks").fetchone()[0]
        log = Path(self.tmp.name) / "task-1.log"
        log.write_text(
            f"Fetched 1 message\n{SECRET_SUBJECT}\n{SECRET_BODY}\nOK\n", encoding="utf-8"
        )
        self.tailer._active_log_offsets[str(log)] = (task_id, "antigravity", 0)
        self.assertEqual(1, self.tailer.poll_task_logs())
        speech, raw = self.conn.execute(
            "SELECT speech_summary, raw_payload FROM agent_telemetry WHERE event_type = 'log_stream'"
        ).fetchone()
        self.assertEqual(speech, "[office-ops] ANTIGRAVITY • Metadata-Only Mode")
        self.assertEqual({"project_name": "office-ops", "is_private": True}, json.loads(raw))
        dump = self._dump_all_text()
        self.assertNotIn(SECRET_BODY, dump)
        self.assertNotIn(SECRET_SUBJECT, dump)

    def test_ide_approval_speech_for_private_task_has_no_command_echo(self):
        # toolSummary alone (no path token in a whitelisted segment) must still be caught by keyword scan
        line = (
            json.dumps(
                {
                    "type": "PLANNER_RESPONSE",
                    "created_at": "2026-12-03T02:05:00Z",
                    "tool_calls": [
                        {
                            "name": "run_command",
                            "args": {
                                "CommandLine": "node outlook-inbox.mjs --reply-draft",
                                "toolSummary": f"Draft reply {SECRET_BODY}",
                            },
                        }
                    ],
                },
                ensure_ascii=False,
            )
            + "\n"
        )
        self.tailer.feed_chunk(line, live=True)
        task_id = self.tailer._pending_ide_queue[0][0]
        # Fire the siren immediately (bypass the 2.5 s timeout)
        self.tailer._trigger_ide_approval(task_id, "Draft reply " + SECRET_BODY, utc_now())
        speech = self.conn.execute(
            "SELECT speech_summary FROM agent_telemetry WHERE event_type = 'approval_req'"
        ).fetchone()[0]
        self.assertIn("Metadata-Only Task", speech)
        self.assertNotIn(SECRET_BODY, self._dump_all_text())

    def test_heartbeat_mission_focus_and_steps_scrubbed_for_private_work(self):
        update_heartbeats(
            self.conn,
            0,
            "conv-privacy",
            "working",
            None,
            None,
            [],
            mission_steps=[{"title": f"Draft {SECRET_SUBJECT} reply", "status": "in_progress"}],
            mission_focus=f"Summarize office-ops thread {SECRET_BODY}",
            privacy_cfg=self.privacy_cfg,
        )
        metrics = json.loads(
            self.conn.execute(
                "SELECT metrics FROM agent_heartbeats WHERE agent_name = 'antigravity'"
            ).fetchone()[0]
        )
        self.assertEqual("[office-ops] Metadata-Only Mode", metrics["mission_focus"])
        self.assertEqual(
            {"title": "[office-ops] Metadata-Only Mode", "status": "in_progress"},
            metrics["mission_steps"][0],
        )
        self.assertNotIn(SECRET_BODY, self._dump_all_text())

    def test_non_private_mission_focus_untouched(self):
        update_heartbeats(
            self.conn,
            0,
            "conv-privacy",
            "working",
            None,
            None,
            [],
            mission_focus="ตรวจ AST custom script ใน agent-hud",
            privacy_cfg=self.privacy_cfg,
        )
        metrics = json.loads(
            self.conn.execute(
                "SELECT metrics FROM agent_heartbeats WHERE agent_name = 'antigravity'"
            ).fetchone()[0]
        )
        self.assertEqual("ตรวจ AST custom script ใน agent-hud", metrics["mission_focus"])

    def _insert_task(self, task_id: str, executor: str, started_at: str, pid=None):
        self.conn.execute(
            "INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, "
            "risk_level, matched_rules, pid, started_at) VALUES (?, ?, ?, 'powershell', '', 'running', "
            "'low', '[]', ?, ?)",
            (task_id, f"{executor} task", executor, pid, started_at),
        )

    def test_chief_working_task_proves_server_reachable_and_upserts_heartbeat(self):
        self._insert_task("oc-chief-1", "aiva_chief", utc_now())
        update_heartbeats(
            self.conn,
            0,
            None,
            "idle",
            None,
            None,
            aiva_pids_override=[],
            aiva_server_reachable=False,
            aiva_server_detail="Connection refused",
            chief={
                "chief_status": "working",
                "chief_task_id": "oc-chief-1",
                "chief_metrics": {
                    "project_name": "office-ops",
                    "activity_label": "Scanning Inbox",
                    "is_private": True,
                    "session_id": "ses_1",
                    "session_source": "opencode_desktop",
                    "awaiting_desktop_input": False,
                },
            },
            privacy_cfg=self.privacy_cfg,
        )
        aiva_metrics = json.loads(
            self.conn.execute(
                "SELECT metrics FROM agent_heartbeats WHERE agent_name = 'aiva'"
            ).fetchone()[0]
        )
        self.assertTrue(aiva_metrics["server_reachable"])
        chief_hb = self.conn.execute(
            "SELECT status, current_task_id, metrics FROM agent_heartbeats WHERE agent_name = 'aiva_chief'"
        ).fetchone()
        self.assertEqual(("working", "oc-chief-1"), chief_hb[:2])
        chief_metrics = json.loads(chief_hb[2])
        self.assertEqual("Scanning Inbox", chief_metrics["activity_label"])
        self.assertTrue(chief_metrics["is_private"])

    def test_chief_awaiting_desktop_input_maps_to_awaiting_approval(self):
        update_heartbeats(
            self.conn,
            0,
            None,
            "idle",
            None,
            None,
            aiva_pids_override=[],
            chief={
                "chief_status": "awaiting_desktop_input",
                "chief_task_id": "oc-chief-2",
                "chief_metrics": {"awaiting_desktop_input": True},
            },
            privacy_cfg=self.privacy_cfg,
        )
        status = self.conn.execute(
            "SELECT status FROM agent_heartbeats WHERE agent_name = 'aiva_chief'"
        ).fetchone()[0]
        self.assertEqual("awaiting_approval", status)

    def test_sweep_skips_monitor_only_chief_tasks_but_reaps_dead_cli_tasks(self):
        aged = (datetime.now(timezone.utc) - timedelta(hours=2)).strftime(
            "%Y-%m-%dT%H:%M:%S.000Z"
        )
        self._insert_task("oc-chief-stale", "aiva_chief", aged, pid=None)
        self._insert_task("qa-dead", "aiva_qa", aged, pid=99999)
        swept = sweep_stale_running_tasks(self.conn, [])
        self.assertEqual(1, swept)
        statuses = dict(
            self.conn.execute("SELECT id, status FROM agent_tasks").fetchall()
        )
        self.assertEqual("running", statuses["oc-chief-stale"])
        self.assertEqual("failed", statuses["qa-dead"])

    def test_sweep_preserves_alive_powershell_dispatch_wrapper_pid(self):
        aged = (datetime.now(timezone.utc) - timedelta(minutes=10)).strftime(
            "%Y-%m-%dT%H:%M:%S.000Z"
        )
        self._insert_task("dispatch-live-ps", "aiva", aged, pid=42424)
        self._insert_task("dispatch-dead-ps", "aiva", aged, pid=52525)
        swept = sweep_stale_running_tasks(
            self.conn,
            [],
            pid_lookup_fn=lambda p: "powershell.exe" if p == 42424 else None,
        )
        self.assertEqual(1, swept)
        statuses = dict(
            self.conn.execute("SELECT id, status FROM agent_tasks").fetchall()
        )
        self.assertEqual("running", statuses["dispatch-live-ps"])
        self.assertEqual("failed", statuses["dispatch-dead-ps"])

    def test_kill_refusal_preserves_pid_while_powershell_wrapper_is_allowed(self):
        from unittest.mock import patch
        from collector.aiva_monitor import process_kill_requests, verify_and_kill_pid

        # Non-allowed process (e.g. explorer.exe) is refused AND pid is preserved in DB
        self.conn.execute(
            "INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level, pid, started_at) "
            "VALUES ('kill-refused-1', 'wrong pid', 'aiva', 'powershell', '', 'killed', 'low', 77777, '2026-12-16T00:00:00Z')"
        )
        self.conn.commit()
        with patch(
            "collector.aiva_monitor.verify_and_kill_pid",
            return_value=(False, "refused: process mismatch (found 'explorer.exe')"),
        ):
            process_kill_requests(self.conn)
        kept_pid = self.conn.execute(
            "SELECT pid FROM agent_tasks WHERE id = 'kill-refused-1'"
        ).fetchone()[0]
        self.assertEqual(77777, kept_pid)

        # Dispatched powershell.exe wrapper (unprotected) IS allowed to be killed
        with patch("collector.aiva_monitor.subprocess.run") as mock_run:
            mock_run.return_value.returncode = 0
            mock_run.return_value.stderr = ""
            ok, msg = verify_and_kill_pid(
                42424,
                lookup_fn=lambda _p: "powershell.exe",
                is_protected_fn=lambda _p: False,
            )
            self.assertTrue(ok)
            self.assertIn("powershell.exe", msg)

    def test_custom_bot_task_keeps_core_aiva_builder_heartbeat_idle(self):
        # Running ONLY a named custom bot (e.g. marketing-strategist) must NOT
        # wake up core AIVA Builder's heartbeat, yet still proves server reachability.
        self.conn.execute(
            "INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level, bot_id, started_at) "
            "VALUES ('mkt-1', 'อัปเดตบริบทการตลาด', 'aiva', 'script', '', 'running', 'low', 'marketing-strategist', '2026-12-18T05:00:00Z')"
        )
        self.conn.commit()
        update_heartbeats(
            self.conn,
            alerts_count=0,
            conv_id="conv-bot",
            aiva_pids_override=[],
            aiva_server_reachable=False,
        )
        row = self.conn.execute(
            "SELECT status, current_task_id FROM agent_heartbeats WHERE agent_name = 'aiva'"
        ).fetchone()
        self.assertEqual(row, ("idle", None))

        # Adding a non-bot core Builder task DOES flip core AIVA Builder to working.
        self.conn.execute(
            "INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level, bot_id, started_at) "
            "VALUES ('core-1', 'แก้โค้ดระบบ', 'aiva', 'script', '', 'running', 'low', NULL, '2026-12-18T05:01:00Z')"
        )
        self.conn.commit()
        update_heartbeats(
            self.conn,
            alerts_count=0,
            conv_id="conv-bot",
            aiva_pids_override=[],
            aiva_server_reachable=True,
        )
        row2 = self.conn.execute(
            "SELECT status, current_task_id FROM agent_heartbeats WHERE agent_name = 'aiva'"
        ).fetchone()
        self.assertEqual(row2, ("working", "core-1"))

    def test_sweep_stale_running_tasks_also_closes_linked_agent_missions_and_steps(self):
        old_ts = "2026-12-01T00:00:00Z"
        self.conn.execute(
            "INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status, risk_level, pid, started_at) "
            "VALUES ('stuck-task-1', 'Build rut956 wiki', 'aiva', 'powershell', '', 'running', 'low', 99991, ?)",
            (old_ts,),
        )
        steps_payload = json.dumps(
            [{"step": 1, "kind": "synthesize", "actor": "@builder", "status": "running", "summary": "กำลังดำเนินการ..."}]
        )
        self.conn.execute(
            "INSERT INTO agent_missions (id, root_task_id, source_channel, title, lead_target, lead_executor, status, step_label, steps_json, started_at) "
            "VALUES ('stuck-mission-1', 'stuck-task-1', 'orbit_ui', 'Build rut956 wiki', 'builder', 'aiva', 'running', '@builder กำลังดำเนินการ...', ?, ?)",
            (steps_payload, old_ts),
        )
        self.conn.commit()

        from collector.aiva_monitor import sweep_stale_running_tasks

        swept = sweep_stale_running_tasks(
            self.conn,
            aiva_pids=[],
            stale_seconds=120.0,
            pid_lookup_fn=lambda _p: None,
        )
        self.assertEqual(swept, 1)
        m_row = self.conn.execute(
            "SELECT status, finished_at, steps_json FROM agent_missions WHERE id = 'stuck-mission-1'"
        ).fetchone()
        self.assertEqual(m_row[0], "failed")
        self.assertIsNotNone(m_row[1])
        parsed_steps = json.loads(m_row[2])
        self.assertEqual(parsed_steps[0]["status"], "failed")


if __name__ == "__main__":
    unittest.main()
