import json
import tempfile
import unittest
from pathlib import Path

from collector.aiva_monitor import init_db
from collector.privacy import (
    classify_activity,
    extract_project_name,
    is_private_target,
    load_privacy_config,
    sanitize_task_fields,
    sanitize_telemetry_fields,
    scrub_private_rows,
)

SECRETS = (
    "CONFIDENTIAL_EMAIL_BODY_12345",
    "Subject: Secret Quote",
    "--body secret",
)


class TestPrivacyConfig(unittest.TestCase):
    def test_shipped_config_defaults(self):
        cfg = load_privacy_config()
        self.assertEqual(cfg.private_projects, ("office-ops",))
        self.assertEqual(
            cfg.private_path_keywords,
            ("outlook-inbox.mjs", "run-weekly-draft.mjs", "aiva-edge-profile"),
        )
        self.assertIn("metadata only", cfg.redacted_placeholder)

    def test_missing_config_falls_back_to_safe_defaults(self):
        cfg = load_privacy_config(Path(tempfile.gettempdir()) / "no-such-privacy.json")
        self.assertIn("office-ops", cfg.private_projects)


class TestPathBoundary(unittest.TestCase):
    def setUp(self):
        self.cfg = load_privacy_config()

    def test_private_directory_matches_on_path_segment(self):
        for directory in (
            r"D:\Pro-manage\office-ops",
            "D:/Pro-manage/office-ops/inbox",
            r"D:\PRO-MANAGE\OFFICE-OPS",
            "office-ops",
            r"office-ops\inbox\runs",
        ):
            private, project = is_private_target(self.cfg, directory)
            self.assertTrue(private, directory)
            self.assertEqual(project, "office-ops", directory)

    def test_similar_prefix_project_is_not_a_false_positive(self):
        for directory in (
            r"D:\Pro-manage\my-office-ops-archive",
            r"D:\Pro-manage\office-ops-2",
            "D:/Pro-manage/agent-hud",
        ):
            private, _ = is_private_target(self.cfg, directory)
            self.assertFalse(private, directory)

    def test_command_text_from_other_working_dir_is_still_caught(self):
        private, project = is_private_target(
            self.cfg,
            r"D:\Pro-manage\agent-hud",
            "node D:/Pro-manage/office-ops/inbox/outlook-inbox.mjs --list",
        )
        self.assertTrue(private)
        self.assertEqual(project, "office-ops")

    def test_private_path_keyword_without_path_is_caught(self):
        private, _ = is_private_target(self.cfg, None, "run aiva-edge-profile sync")
        self.assertTrue(private)
        private, _ = is_private_target(self.cfg, None, "my-office-ops-archive note")
        self.assertFalse(private)

    def test_extract_project_name_is_basename(self):
        self.assertEqual(extract_project_name("D:/Pro-manage/fleet-pm"), "fleet-pm")
        self.assertEqual(extract_project_name(r"D:\Pro-manage\rut956\\"), "rut956")
        self.assertIsNone(extract_project_name(None))


class TestActivityClassifier(unittest.TestCase):
    def test_office_ops_labels(self):
        cases = [
            ("shell", "node D:/Pro-manage/office-ops/inbox/outlook-inbox.mjs --list", "Scanning Inbox", "api"),
            ("shell", "node outlook-inbox.mjs --read 12", "Reading Thread", "api"),
            ("shell", "node outlook-inbox.mjs --reply-draft", "Creating Reply Draft", "file"),
            ("shell", "node D:/Pro-manage/office-ops/weekly-reports/run-weekly-draft.mjs", "Weekly Report", "script"),
            ("webfetch", None, "Browser Automation", "network"),
            ("shell", "curl http://127.0.0.1:19333/json", "Browser Automation", "network"),
            ("skill", None, "Loading Skill", "plan"),
            ("question", None, "Awaiting User Input", "plan"),
            ("todowrite", None, "Office Ops Task", "plan"),
        ]
        for tool, hint, label, category in cases:
            self.assertEqual(classify_activity("office-ops", tool, hint), (label, category))

    def test_dev_project_labels(self):
        cases = [
            ("shell", "py -3 -m pytest -q", "Running Tests", "script"),
            ("shell", "npm test", "Running Tests", "script"),
            ("shell", "npm run check", "Running Tests", "script"),
            ("shell", "npx vitest run tests", "Running Tests", "script"),
            ("shell", "npm run build", "Building Project", "deploy"),
            ("shell", "npm run typecheck", "Building Project", "deploy"),
            ("shell", "git status --short", "Git Operation", "deploy"),
            ("read", None, "Inspecting Code", "file"),
            ("grep", None, "Inspecting Code", "file"),
            ("edit", None, "Editing Files", "file"),
            ("write", None, "Editing Files", "file"),
            ("shell", "Get-NetRoute", "Running Command", "powershell"),
            ("question", None, "Awaiting User Input", "plan"),
            ("todowrite", None, "Dev Task", "plan"),
        ]
        for tool, hint, label, category in cases:
            self.assertEqual(classify_activity("fleet-pm", tool, hint), (label, category))

    def test_private_keyword_in_other_project_hint_uses_ops_labels(self):
        label, _category = classify_activity("agent-hud", "shell", "node outlook-inbox.mjs --list")
        self.assertEqual(label, "Scanning Inbox")


class TestSanitizers(unittest.TestCase):
    def setUp(self):
        self.cfg = load_privacy_config()

    def test_private_task_is_redacted_to_whitelist(self):
        out = sanitize_task_fields(
            self.cfg,
            title=f"Draft reply {SECRETS[1]} {SECRETS[0]}",
            command_payload=f"node D:/Pro-manage/office-ops/inbox/outlook-inbox.mjs --read {SECRETS[0]}",
            tool_name="shell",
        )
        self.assertTrue(out["is_private"])
        self.assertEqual(out["project_name"], "office-ops")
        self.assertEqual(out["activity_label"], "Reading Thread")
        self.assertEqual(out["title"], "[office-ops] Reading Thread")
        self.assertEqual(out["command_payload"], "")
        for secret in SECRETS:
            self.assertNotIn(secret, json.dumps(out))

    def test_non_private_task_passes_through(self):
        out = sanitize_task_fields(
            self.cfg,
            title="Run suite",
            command_payload="npm test",
            directory="D:/Pro-manage/fleet-pm",
            tool_name="shell",
        )
        self.assertFalse(out["is_private"])
        self.assertEqual(out["title"], "Run suite")
        self.assertEqual(out["command_payload"], "npm test")
        self.assertEqual(out["project_name"], "fleet-pm")
        self.assertEqual(out["activity_label"], "Running Tests")

    def test_private_telemetry_drops_stdout_stderr_and_paths(self):
        speech, raw, is_private = sanitize_telemetry_fields(
            self.cfg,
            speech_summary=f"Fetched {SECRETS[0]}",
            raw_payload={
                "stdout": SECRETS[0],
                "stderr": SECRETS[1],
                "working_dir": "D:/Pro-manage/office-ops/inbox/runs",
                "activity_label": "Scanning Inbox",
            },
            role_label="AIVA CHIEF",
            directory="D:/Pro-manage/office-ops",
            session_source="opencode_desktop",
        )
        self.assertTrue(is_private)
        self.assertEqual(speech, "[office-ops] AIVA CHIEF • Scanning Inbox")
        self.assertEqual(
            raw,
            {
                "project_name": "office-ops",
                "activity_label": "Scanning Inbox",
                "session_source": "opencode_desktop",
                "is_private": True,
            },
        )
        blob = json.dumps({"speech": speech, "raw": raw}, ensure_ascii=False)
        for secret in SECRETS:
            self.assertNotIn(secret, blob)

    def test_non_private_telemetry_passes_through(self):
        speech, raw, is_private = sanitize_telemetry_fields(
            self.cfg,
            speech_summary="tests passed",
            raw_payload={"stdout": "20 passed"},
            role_label="AIVA BUILDER",
            directory="D:/Pro-manage/agent-hud",
        )
        self.assertFalse(is_private)
        self.assertEqual(speech, "tests passed")
        self.assertEqual(raw, {"stdout": "20 passed"})


class TestScrubPrivateRows(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.conn = init_db(Path(self.tmp.name) / "dirty.db")
        self.cfg = load_privacy_config()
        self.conn.execute(
            "INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status) "
            "VALUES ('dirty-1', ?, 'antigravity', 'script', ?, 'completed')",
            (f"Read {SECRETS[0]}", f"node D:/Pro-manage/office-ops/inbox/outlook-inbox.mjs --read {SECRETS[0]}"),
        )
        self.conn.execute(
            "INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status) "
            "VALUES ('clean-1', 'npm test', 'aiva', 'script', 'npm test', 'completed')"
        )
        self.conn.execute(
            "INSERT INTO agent_telemetry (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload) "
            "VALUES ('dirty-1', 'antigravity', 'antigravity', 'log_stream', ?, ?)",
            (f"Reply draft for {SECRETS[1]}", json.dumps({"stdout": SECRETS[0], "exit_code": 0})),
        )
        self.conn.execute(
            "INSERT INTO agent_telemetry (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload) "
            "VALUES ('clean-1', 'aiva', 'aiva', 'log_stream', 'ran outlook-inbox.mjs copy in tmp', '{}')"
        )
        self.conn.commit()

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    def test_scrub_sanitizes_dirty_rows_only_and_is_idempotent(self):
        tasks, telemetry = scrub_private_rows(self.conn, self.cfg)
        self.assertEqual(tasks, 1)
        self.assertEqual(telemetry, 2)

        title, payload = self.conn.execute(
            "SELECT title, command_payload FROM agent_tasks WHERE id = 'dirty-1'"
        ).fetchone()
        self.assertEqual(title, "[office-ops] Redacted Historical Task")
        self.assertEqual(payload, "")
        clean = self.conn.execute("SELECT title FROM agent_tasks WHERE id = 'clean-1'").fetchone()
        self.assertEqual(clean[0], "npm test")

        for tel_id, speech, raw in self.conn.execute(
            "SELECT id, speech_summary, raw_payload FROM agent_telemetry"
        ).fetchall():
            blob = f"{speech} {raw}"
            for secret in SECRETS:
                self.assertNotIn(secret, blob, f"telemetry row {tel_id} still leaks")

        speech, raw = self.conn.execute(
            "SELECT speech_summary, raw_payload FROM agent_telemetry WHERE id = 1"
        ).fetchone()
        self.assertEqual(speech, "[office-ops] Metadata-only (redacted)")
        self.assertEqual(
            json.loads(raw),
            {"project_name": "office-ops", "is_private": True, "redacted": True},
        )

        # Second pass: zero further changes (idempotent)
        self.assertEqual(scrub_private_rows(self.conn, self.cfg), (0, 0))
        self.assertEqual(
            self.conn.execute("SELECT title FROM agent_tasks WHERE id = 'dirty-1'").fetchone()[0],
            "[office-ops] Redacted Historical Task",
        )

    def test_scrub_detects_task_with_keyword_only_in_payload(self):
        self.conn.execute(
            "INSERT INTO agent_tasks (id, title, executor, tool_category, command_payload, status) "
            "VALUES ('dirty-2', 'Nightly job', 'aiva', 'script', ?, 'completed')",
            (f"node tools/run-weekly-draft.mjs {SECRETS[2]}",),
        )
        self.conn.commit()
        tasks, _ = scrub_private_rows(self.conn, self.cfg)
        self.assertEqual(tasks, 2)  # dirty-1 (path) + dirty-2 (keyword only)
        title, payload = self.conn.execute(
            "SELECT title, command_payload FROM agent_tasks WHERE id = 'dirty-2'"
        ).fetchone()
        self.assertEqual(title, "[office-ops] Redacted Historical Task")
        self.assertEqual(payload, "")


class TestOrbitProjectsRegistryParity(unittest.TestCase):
    def test_orbit_projects_registry_mtime_invalidation_and_metadata_decoupling(self):
        import os
        import time

        cfg = load_privacy_config()
        with tempfile.TemporaryDirectory() as tmp:
            reg_path = Path(tmp) / "orbit-projects.json"
            prev_env = os.environ.get("AGENT_HUD_PROJECTS_FILE")
            os.environ["AGENT_HUD_PROJECTS_FILE"] = str(reg_path)
            try:
                # 1. strict_local with metadata_only=False stays readable on localhost (is_private=False)
                reg_path.write_text(
                    json.dumps(
                        {
                            "version": 1,
                            "projects": [
                                {
                                    "name": "internal-fleet",
                                    "path": r"D:\Pro-manage\internal-fleet",
                                    "policy": "strict_local",
                                    "metadata_only": False,
                                },
                                {
                                    "name": "office-ops",
                                    "path": r"D:\Pro-manage\office-ops",
                                    "policy": "standard",
                                    "metadata_only": False,
                                },
                            ],
                        }
                    ),
                    encoding="utf-8",
                )
                priv_fleet, proj_fleet = is_private_target(cfg, r"D:\Pro-manage\internal-fleet\src")
                self.assertFalse(priv_fleet)
                self.assertEqual(proj_fleet, "internal-fleet")

                # Seed floor: office-ops stays metadata_only=True even if tampered in registry
                priv_office, proj_office = is_private_target(cfg, r"D:\Pro-manage\office-ops")
                self.assertTrue(priv_office)
                self.assertEqual(proj_office, "office-ops")

                # 2. Flip internal-fleet to metadata_only=True and bump mtime -> immediate invalidation!
                reg_path.write_text(
                    json.dumps(
                        {
                            "version": 1,
                            "projects": [
                                {
                                    "name": "internal-fleet",
                                    "path": r"D:\Pro-manage\internal-fleet",
                                    "policy": "strict_local",
                                    "metadata_only": True,
                                }
                            ],
                        }
                    ),
                    encoding="utf-8",
                )
                future = time.time() + 5
                os.utime(reg_path, (future, future))
                priv_fleet_after, _ = is_private_target(cfg, r"D:\Pro-manage\internal-fleet\src")
                self.assertTrue(priv_fleet_after)
            finally:
                if prev_env is None:
                    os.environ.pop("AGENT_HUD_PROJECTS_FILE", None)
                else:
                    os.environ["AGENT_HUD_PROJECTS_FILE"] = prev_env


if __name__ == "__main__":
    unittest.main()
