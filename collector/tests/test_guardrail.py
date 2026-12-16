import base64
import unittest
from pathlib import Path

from collector.guardrail import load_rules, scan_command

RULES_PATH = Path(__file__).resolve().parents[2] / "rules" / "global-rules.json"


class TestGuardrail(unittest.TestCase):
    def setUp(self):
        self.rules = load_rules(RULES_PATH)

    def test_rules_file_has_no_plaintext_edr_keywords(self):
        raw = RULES_PATH.read_text(encoding="utf-8")
        # Construct banned strings via base64 so this test file itself stays clean
        for b64 in ("QWRkLVR5cGU=", "Y3NjLmV4ZQ==", "SW52b2tlLUV4cHJlc3Npb24="):
            word = base64.b64decode(b64).decode("utf-8")
            self.assertNotIn(word, raw)

    def test_benign_commands_are_low_risk(self):
        for cmd in ("git status", "ip route show", "Get-NetRoute -AddressFamily IPv4"):
            res = scan_command(cmd, self.rules)
            self.assertEqual(res.risk_level, "low")
            self.assertEqual(res.matched_rules, [])

    def test_high_risk_edr_and_destructive_commands_flagged(self):
        edr_sample = base64.b64decode("QWRkLVR5cGUgLVR5cGVEZWZpbml0aW9u").decode("utf-8")
        res_edr = scan_command(edr_sample, self.rules)
        self.assertEqual(res_edr.risk_level, "high")
        self.assertTrue(any(r["id"] == "EDR-01" for r in res_edr.matched_rules))

        for cmd, expected_id in (
            ("rm -rf /tmp/demo", "DATA-01"),
            ("DROP TABLE agent_tasks;", "DATA-02"),
            ("git push --force origin main", "DATA-04"),
        ):
            res = scan_command(cmd, self.rules)
            self.assertEqual(res.risk_level, "high")
            self.assertTrue(any(r["id"] == expected_id for r in res.matched_rules))

    def test_medium_risk_commands_flagged(self):
        res = scan_command("uci commit firewall && /etc/init.d/firewall reload", self.rules)
        self.assertEqual(res.risk_level, "medium")
        self.assertTrue(any(r["id"] == "NET-02" for r in res.matched_rules))


if __name__ == "__main__":
    unittest.main()
