"""Global-Rule & WatchGuard EDR Guardrail Scanner (Pure Python, In-Memory Decode)."""

from __future__ import annotations

import base64
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import List


@dataclass(frozen=True)
class CompiledRule:
    id: str
    title: str
    severity: str  # "medium" | "high"
    category: str
    reason: str
    regex: re.Pattern[str]


@dataclass(frozen=True)
class ScanResult:
    risk_level: str  # "low" | "medium" | "high"
    matched_rules: List[dict] = field(default_factory=list)


def load_rules(path: str | Path) -> List[CompiledRule]:
    raw_text = Path(path).read_text(encoding="utf-8")
    items = json.loads(raw_text)
    compiled: List[CompiledRule] = []
    for item in items:
        decoded_pattern = base64.b64decode(item["pattern_b64"]).decode("utf-8")
        compiled.append(
            CompiledRule(
                id=str(item["id"]),
                title=str(item["title"]),
                severity=str(item["severity"]).lower(),
                category=str(item.get("category", "general")),
                reason=str(item.get("reason", "")),
                regex=re.compile(decoded_pattern, re.IGNORECASE),
            )
        )
    return compiled


def scan_command(text: str, rules: List[CompiledRule]) -> ScanResult:
    if not text:
        return ScanResult(risk_level="low", matched_rules=[])

    matched: List[dict] = []
    highest = "low"
    for rule in rules:
        if rule.regex.search(text):
            matched.append(
                {
                    "id": rule.id,
                    "title": rule.title,
                    "severity": rule.severity,
                    "reason": rule.reason,
                }
            )
            if rule.severity == "high":
                highest = "high"
            elif rule.severity == "medium" and highest == "low":
                highest = "medium"

    return ScanResult(risk_level=highest, matched_rules=matched)
