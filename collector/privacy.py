"""Metadata-Only Privacy Engine (whitelist-only choke point) shared by every collector DB writer.

Path matching is SEGMENT-based (never blind substring): a configured private project name
matches only when it is a full path segment / token, so `my-office-ops-archive` is safe
while `D:/Pro-manage/office-ops/inbox/...` always matches regardless of slashes or casing.
Command TEXT is also scanned so a task launched from another working directory that merely
touches a private path or keyword (outlook-inbox.mjs, ...) is caught before persistence.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple

ROOT_DIR = Path(__file__).resolve().parents[1]
DEFAULT_PRIVACY_CONFIG = ROOT_DIR / "rules" / "privacy-config.json"

DEFAULT_PRIVATE_PROJECTS: Tuple[str, ...] = ("office-ops",)
DEFAULT_PRIVATE_PATH_KEYWORDS: Tuple[str, ...] = (
    "outlook-inbox.mjs",
    "run-weekly-draft.mjs",
    "aiva-edge-profile",
)
DEFAULT_REDACTED_PLACEHOLDER = "[REDACTED: private project — metadata only]"

# Path characters become separators, then everything splits on the remaining shell/word punctuation.
_PATH_SEPARATORS = str.maketrans("/\\*?<>|\"'", "         ")
_TOKEN_SPLIT_RE = re.compile(r"[\s,;=()\[\]{}&+^%$#@!~`:@]+")


@dataclass(frozen=True)
class PrivacyConfig:
    private_projects: Tuple[str, ...]
    private_path_keywords: Tuple[str, ...]
    redacted_placeholder: str


def load_privacy_config(path: Path = DEFAULT_PRIVACY_CONFIG) -> PrivacyConfig:
    try:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        return PrivacyConfig(
            private_projects=tuple(
                str(p).casefold()
                for p in raw.get("private_projects") or DEFAULT_PRIVATE_PROJECTS
            ),
            private_path_keywords=tuple(
                str(k).casefold()
                for k in raw.get("private_path_keywords") or DEFAULT_PRIVATE_PATH_KEYWORDS
            ),
            redacted_placeholder=str(raw.get("redacted_placeholder") or DEFAULT_REDACTED_PLACEHOLDER),
        )
    except Exception:
        return PrivacyConfig(DEFAULT_PRIVATE_PROJECTS, DEFAULT_PRIVATE_PATH_KEYWORDS, DEFAULT_REDACTED_PLACEHOLDER)


_default_cfg: Optional[PrivacyConfig] = None
_projects_reg_cache_path: Optional[str] = None
_projects_reg_cache_mtime_ns: int = -1
_projects_reg_cache_entries: Tuple[dict, ...] = ()


def _shared_cfg() -> PrivacyConfig:
    global _default_cfg
    if _default_cfg is None:
        _default_cfg = load_privacy_config()
    return _default_cfg


def _resolve_projects_registry_path() -> Path:
    override = (os.environ.get("AGENT_HUD_PROJECTS_FILE") or "").strip()
    if override:
        return Path(override).expanduser()
    return Path.home() / ".gemini" / "orbit-projects.json"


def _load_projects_registry_entries() -> Tuple[dict, ...]:
    global _projects_reg_cache_path, _projects_reg_cache_mtime_ns, _projects_reg_cache_entries
    reg_path = _resolve_projects_registry_path()
    key = str(reg_path)
    try:
        st = reg_path.stat()
        mtime_ns = int(getattr(st, "st_mtime_ns", int(st.st_mtime * 1_000_000_000)))
        if _projects_reg_cache_path == key and _projects_reg_cache_mtime_ns == mtime_ns:
            return _projects_reg_cache_entries
        raw = json.loads(reg_path.read_text(encoding="utf-8"))
        entries: List[dict] = []
        for item in raw.get("projects") or ():
            if not isinstance(item, dict):
                continue
            p = str(item.get("path") or "").strip()
            if not p:
                continue
            norm_p = _normalize_path(p)
            name = str(item.get("name") or "").strip() or extract_project_name(p) or p
            entries.append(
                {
                    "name": name,
                    "name_cf": name.casefold(),
                    "norm_path": norm_p,
                    "policy": str(item.get("policy") or "standard"),
                    "metadata_only": bool(item.get("metadata_only")),
                }
            )
        # Sort longest path first so nested child overrides win deterministically
        entries.sort(key=lambda e: len(e["norm_path"]), reverse=True)
        _projects_reg_cache_path = key
        _projects_reg_cache_mtime_ns = mtime_ns
        _projects_reg_cache_entries = tuple(entries)
        return _projects_reg_cache_entries
    except Exception:
        _projects_reg_cache_path = key
        _projects_reg_cache_mtime_ns = -1
        _projects_reg_cache_entries = ()
        return ()


def _normalize_path(path_str: str) -> str:
    return path_str.replace("/", "\\").casefold().rstrip("\\")


def _tokens(text: str) -> List[str]:
    spaced = text.casefold().translate(_PATH_SEPARATORS).replace("\\", " ")
    return [tok for tok in _TOKEN_SPLIT_RE.split(spaced) if tok]


def extract_project_name(path_str: Optional[str]) -> Optional[str]:
    """Basename of a normalized path (e.g. `D:/Pro-manage/fleet-pm` → `fleet-pm`)."""
    if not path_str:
        return None
    segments = [seg for seg in _normalize_path(path_str).split("\\") if seg]
    return segments[-1] if segments else None


def is_private_target(
    cfg: PrivacyConfig,
    directory: Optional[str] = None,
    text: Optional[str] = None,
) -> Tuple[bool, Optional[str]]:
    """(is_private, project_name) for a working directory and/or free command/payload text.

    Decoupled in Phase I: `is_private` reflects `metadata_only` (plus immutable seed floor
    for `cfg.private_projects` such as `office-ops` and `cfg.private_path_keywords`),
    so `strict_local` coding projects with `metadata_only = False` remain readable locally.
    """
    reg_entries = _load_projects_registry_entries()
    matched_reg: Optional[dict] = None

    if directory:
        norm_dir = _normalize_path(directory)
        for entry in reg_entries:
            np = entry["norm_path"]
            if np and (norm_dir == np or norm_dir.startswith(np + "\\")):
                matched_reg = entry
                break

        segments = set(_tokens(directory))
        # Immutable seed confidential project floor (e.g. office-ops)
        for project in cfg.private_projects:
            if project in segments:
                return (True, project)

        if matched_reg is not None:
            if matched_reg["metadata_only"]:
                return (True, matched_reg["name"])
        else:
            # Bare basename fallback for metadata_only custom projects
            for entry in reg_entries:
                if entry["metadata_only"] and entry["name_cf"] in segments:
                    return (True, entry["name"])

    combined = " ".join(part for part in (directory, text) if part)
    if combined:
        tokens = set(_tokens(combined))
        for project in cfg.private_projects:
            if project in tokens:
                return (True, project)
        norm_combined = _normalize_path(combined)
        for entry in reg_entries:
            if not entry["metadata_only"]:
                continue
            np = entry["norm_path"]
            if np and (
                (np + "\\") in norm_combined
                or norm_combined.endswith(np)
                or (np + " ") in norm_combined
            ):
                return (True, entry["name"])
        lowered = combined.casefold()
        for keyword in cfg.private_path_keywords:
            if keyword in lowered:
                return (True, cfg.private_projects[0] if cfg.private_projects else None)

    if matched_reg is not None:
        return (False, matched_reg["name"])
    if directory:
        return (False, extract_project_name(directory))
    return (False, None)


def classify_activity(
    project_name: Optional[str],
    tool_name: Optional[str],
    raw_hint: Optional[str] = None,
) -> Tuple[str, str]:
    """In-memory-only mapping to a fixed (activity_label, tool_category). Nothing is persisted here."""
    cfg = _shared_cfg()
    tool = (tool_name or "").casefold()
    hint = (raw_hint or "").casefold()
    if tool == "question":
        return ("Awaiting User Input", "plan")
    reg_meta_names = {e["name_cf"] for e in _load_projects_registry_entries() if e["metadata_only"]}
    private = bool(
        (project_name and (project_name.casefold() in cfg.private_projects or project_name.casefold() in reg_meta_names))
        or any(keyword in hint for keyword in cfg.private_path_keywords)
    )
    if private:
        if "run-weekly-draft" in hint or "weekly-report" in hint or "weekly report" in hint:
            return ("Weekly Report", "script")
        if "outlook-inbox" in hint or "inbox" in hint:
            if "--reply-draft" in hint:
                return ("Creating Reply Draft", "file")
            if "--read" in hint:
                return ("Reading Thread", "api")
            if "--list" in hint:
                return ("Scanning Inbox", "api")
            if "outlook-inbox" in hint:
                return ("Office Ops Task", "plan")
        if "chrome-devtools" in tool or tool == "webfetch" or "19333" in hint:
            return ("Browser Automation", "network")
        if tool == "skill":
            return ("Loading Skill", "plan")
        return ("Office Ops Task", "plan")
    if tool == "skill":
        return ("Loading Skill", "plan")
    if any(k in hint for k in ("pytest", "vitest", "npm test", "run test", "npm run check", "unittest")):
        return ("Running Tests", "script")
    if any(k in hint for k in ("npm run build", "typecheck", "next build", "tsc")):
        return ("Building Project", "deploy")
    if "git " in hint or hint.startswith("git"):
        return ("Git Operation", "deploy")
    if tool in ("read", "grep", "glob", "search", "read_file", "ls"):
        return ("Inspecting Code", "file")
    if tool in ("edit", "write", "edit_file", "write_file", "multiedit"):
        return ("Editing Files", "file")
    if tool in ("shell", "execute", "bash", "run_command", "powershell"):
        return ("Running Command", "powershell")
    return ("Dev Task", "plan")


def sanitize_task_fields(
    cfg: PrivacyConfig,
    *,
    title: str,
    command_payload: str,
    directory: Optional[str] = None,
    tool_name: Optional[str] = None,
    activity_label: Optional[str] = None,
) -> dict:
    """Whitelist-only task fields: private tasks persist `[project] label` + empty payload only."""
    private, project = is_private_target(cfg, directory, command_payload)
    project = project or extract_project_name(directory)
    label = activity_label or classify_activity(project, tool_name, command_payload)[0]
    if private:
        return {
            "is_private": True,
            "project_name": project,
            "activity_label": label,
            "title": f"[{project}] {label}",
            "command_payload": "",
        }
    return {
        "is_private": False,
        "project_name": project,
        "activity_label": label,
        "title": title,
        "command_payload": command_payload,
    }


def sanitize_telemetry_fields(
    cfg: PrivacyConfig,
    *,
    speech_summary: str,
    raw_payload: dict,
    role_label: str,
    directory: Optional[str] = None,
    activity_label: Optional[str] = None,
    session_source: Optional[str] = None,
    force_private: bool = False,
) -> Tuple[str, dict, bool]:
    """Private telemetry keeps whitelist keys only (stdout/stderr/working_dir stripped)."""
    payload = raw_payload if isinstance(raw_payload, dict) else {}
    probe = speech_summary + " " + json.dumps(payload, ensure_ascii=False, default=str)
    private, project = is_private_target(cfg, directory, probe)
    private = private or force_private
    if not private:
        return (speech_summary, raw_payload, False)
    project = project or (cfg.private_projects[0] if cfg.private_projects else "private")
    label = activity_label or str(payload.get("activity_label") or "") or classify_activity(project, payload.get("tool_name"))[0]
    clean = {
        "project_name": project,
        "activity_label": label,
        "session_source": session_source,
        "is_private": True,
    }
    return (f"[{project}] {role_label} • {label}", clean, True)


def scrub_private_rows(conn: sqlite3.Connection, cfg: PrivacyConfig) -> Tuple[int, int]:
    """One-time idempotent startup scrub of legacy dirty rows; returns (tasks, telemetry) counts."""
    cfg = cfg or _shared_cfg()
    default_project = cfg.private_projects[0] if cfg.private_projects else "private"

    scrubbed_task_ids: List[str] = []
    tasks_scrubbed = 0
    for task_id, title, payload in conn.execute(
        "SELECT id, title, command_payload FROM agent_tasks"
    ).fetchall():
        private, project = is_private_target(cfg, None, f"{title or ''} {payload or ''}")
        if not private:
            continue
        project = project or default_project
        scrubbed_task_ids.append(str(task_id))
        new_title = f"[{project}] Redacted Historical Task"
        if (title or "") != new_title or (payload or "") != "":
            conn.execute(
                "UPDATE agent_tasks SET title = ?, command_payload = '' WHERE id = ?",
                (new_title, task_id),
            )
            tasks_scrubbed += 1

    telemetry_scrubbed = 0
    for tel_id, task_id, speech, raw in conn.execute(
        "SELECT id, task_id, speech_summary, raw_payload FROM agent_telemetry"
    ).fetchall():
        private, project = is_private_target(cfg, None, f"{speech or ''} {raw or ''}")
        if not private and task_id is not None and str(task_id) in set(scrubbed_task_ids):
            private, project = True, project
        if not private:
            continue
        project = project or default_project
        new_speech = f"[{project}] Metadata-only (redacted)"
        new_raw = json.dumps(
            {"project_name": project, "is_private": True, "redacted": True}, ensure_ascii=False
        )
        if (speech or "") != new_speech or (raw or "") != new_raw:
            conn.execute(
                "UPDATE agent_telemetry SET speech_summary = ?, raw_payload = ? WHERE id = ?",
                (new_speech, new_raw, tel_id),
            )
            telemetry_scrubbed += 1

    conn.commit()
    return (tasks_scrubbed, telemetry_scrubbed)
