"""Live Passive Collector, Global-Rule Guardrail, Heartbeat & Safe Kill Switch for Agent HUD.

Reads Antigravity's latest transcript.jsonl and correlated task-*.log files,
evaluates commands against rules/global-rules.json, writes batched updates to
local SQLite (WAL mode), and safely terminates verified opencode-cli.exe PIDs
when marked 'killed' from the HUD.
"""

from __future__ import annotations

import argparse
import ctypes
import json
import os
import re
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

if __package__ is None or __package__ == "":
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from collector.guardrail import CompiledRule, load_rules, scan_command
from collector.privacy import (
    load_privacy_config,
    is_private_target,
    sanitize_task_fields,
    sanitize_telemetry_fields,
    scrub_private_rows,
)
from collector.opencode_poller import OpenCodePoller, DEFAULT_OPENCODE_DB

ROOT_DIR = Path(__file__).resolve().parents[1]
DEFAULT_DB = ROOT_DIR / "data" / "agent_hud.db"
DEFAULT_SCHEMA = ROOT_DIR / "db" / "schema.sql"
DEFAULT_RULES = ROOT_DIR / "rules" / "global-rules.json"
DEFAULT_BRAIN_ROOT = Path.home() / ".gemini" / "antigravity" / "brain"
DEFAULT_OPENCODE_CONFIG = Path.home() / ".config" / "opencode" / "opencode.json"
DEFAULT_AIVA_BASE_URL = "http://127.0.0.1:8000/v1"

TASK_ID_RE = re.compile(r'Task id[: ]+"?([a-z0-9_-]+/task-\d+)"?', re.IGNORECASE)
TASK_LOG_RE = re.compile(r"Task logs are available at:\s*file:///([^\s\r\n]+)", re.IGNORECASE)
EXIT_CODE_RE = re.compile(r"Command exited with code\s+(-?\d+)", re.IGNORECASE)
CANCELED_RE = re.compile(r"was canceled|Tool execution was canceled", re.IGNORECASE)
ERROR_LINE_RE = re.compile(r"(error|exception|fatal|access denied|blocked|failed|traceback)", re.IGNORECASE)
AIVA_CONN_ERR_RE = re.compile(
    r"(econnreset|etimedout|econnrefused|connection refused|timed out|\btimeout\b|unable to connect|socket hang up|cannot connect)",
    re.IGNORECASE,
)

# Generic helper completions ('OK', 'Showing lines ...', "Task 'x' cancelled") are NOT watched-tool
# outcomes — only these real results may ack/pop the IDE-ALLOW queue, otherwise a ~100ms helper
# silently drops the waiting run_command before the 2.5s Submit siren can fire.
WATCHED_GENERIC_RE = re.compile(
    r"(Task id|Command exited|Tool is running|Created file|Made |replacement|Written|Appended"
    r"|Error|Encountered error|Canceled|Rejected|denied)"
)
# Git-diff / source-comment / test noise never proves a live AIVA connection failure
SOURCE_ARTIFACT_PREFIXES = (
    "#", "+", "-", "//", "/*", "*", "diff --git", "@@", "def ", "test_", "it(", "expect(",
)
# Tool-call echo lines (⚙ / → / $ / { / tools.* / await tools) echo code containing
# setTimeout/clearTimeout and must never be read as a connection failure.
TOOL_ECHO_PREFIXES = ("⚙", "→", "$", "{", "tools.", "tools[", "await tools")
# OpenCode echoes '← Edit/Write' unified diffs whose UNCHANGED context lines have their leading
# space stripped — inside such a block every line is source code until the next '> ' turn header.
DIFF_ENTER_PREFIXES = ("← Edit", "← Write", "Index:", "diff --git", "===", "--- ", "+++ ", "@@ ")
# Standalone JS/TS/Python statements echoed into logs are source code, never transport errors.
CODE_STATEMENT_PREFIXES = (
    "const ", "let ", "var ", "function ", "async ", "return ", "if (", "for (", "while (",
    "try ", "try{", "catch ", "catch(", "import ", "export ", "class ", "throw ",
)
# OpenCode auto-retries brief socket hiccups (attempt 1-2); only persistent retries (attempt 3+)
# or non-retrying transport failures should flash red AIVA CONNECTION FAILED.
TRANSIENT_RETRY_RE = re.compile(r"^!\s*retrying\s*\(attempt\s*[12]\)(?:\s|:|$)", re.IGNORECASE)
ANY_RETRY_RE = re.compile(r"^!\s*retrying\b", re.IGNORECASE)


def extract_real_aiva_conn_error(lines: List[str]) -> Optional[str]:
    """First genuine AIVA connection-error line, skipping source/diff/test/tool-echo/early-retry noise."""
    in_diff = False
    for ln in lines:
        s = ln.strip()
        if not s:
            continue
        if s.startswith("> "):  # new OpenCode turn header closes any echoed diff block
            in_diff = False
            continue
        if in_diff:
            continue
        if s.startswith(DIFF_ENTER_PREFIXES):
            in_diff = True
            continue
        if s.startswith(SOURCE_ARTIFACT_PREFIXES) or s.startswith(TOOL_ECHO_PREFIXES):
            continue
        if s.startswith(CODE_STATEMENT_PREFIXES):
            continue
        if TRANSIENT_RETRY_RE.match(s):
            continue
        if s.endswith("... ok"):
            continue
        if AIVA_CONN_ERR_RE.search(s):
            return s[:160]
    return None


def load_aiva_base_url(config_path: Path = DEFAULT_OPENCODE_CONFIG) -> str:
    env_url = os.environ.get("AIVA_BASE_URL", "").strip()
    if env_url:
        return env_url.rstrip("/")
    try:
        if config_path.exists():
            cfg = json.loads(config_path.read_text(encoding="utf-8"))
            url = cfg.get("provider", {}).get("aiva", {}).get("options", {}).get("baseURL")
            if isinstance(url, str) and url.strip():
                return url.strip().rstrip("/")
    except Exception:
        pass
    return DEFAULT_AIVA_BASE_URL


def check_aiva_server_health(base_url: Optional[str] = None, timeout_sec: float = 1.5) -> Tuple[bool, str]:
    """Single lightweight HTTP check to configured AIVA LLM endpoint (zero sweep / EDR-safe)."""
    url = (base_url or load_aiva_base_url()).rstrip("/") + "/models"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    req = urllib.request.Request(url, method="GET")
    try:
        with opener.open(req, timeout=timeout_sec) as resp:
            if 200 <= resp.status < 500:
                return (True, f"AIVA server reachable ({resp.status})")
            return (False, f"AIVA server HTTP {resp.status}")
    except urllib.error.HTTPError as exc:
        if exc.code < 500:
            return (True, f"AIVA server reachable (HTTP {exc.code})")
        return (False, f"AIVA server HTTP {exc.code}")
    except Exception as exc:
        return (False, f"AIVA server unreachable ({type(exc).__name__}: {str(exc)[:80]})")


def utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


# --- Windows Native RAM & Process Inspection (Zero powershell.exe spawns) ---

class _MEMORYSTATUSEX(ctypes.Structure):
    _fields_ = [
        ("dwLength", ctypes.c_ulong),
        ("dwMemoryLoad", ctypes.c_ulong),
        ("ullTotalPhys", ctypes.c_ulonglong),
        ("ullAvailPhys", ctypes.c_ulonglong),
        ("ullTotalPageFile", ctypes.c_ulonglong),
        ("ullAvailPageFile", ctypes.c_ulonglong),
        ("ullTotalVirtual", ctypes.c_ulonglong),
        ("ullAvailVirtual", ctypes.c_ulonglong),
        ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
    ]


class _PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", ctypes.c_ulong),
        ("cntUsage", ctypes.c_ulong),
        ("th32ProcessID", ctypes.c_ulong),
        ("th32DefaultHeapID", ctypes.c_void_p),
        ("th32ModuleID", ctypes.c_ulong),
        ("cntThreads", ctypes.c_ulong),
        ("th32ParentProcessID", ctypes.c_ulong),
        ("pcPriClassBase", ctypes.c_long),
        ("dwFlags", ctypes.c_ulong),
        ("szExeFile", ctypes.c_wchar * 260),
    ]


def get_host_ram_pct() -> float:
    if os.name == "nt":
        try:
            stat = _MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(_MEMORYSTATUSEX)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                return float(stat.dwMemoryLoad)
        except Exception:
            pass
    return 0.0


def filter_cli_worker_pids(
    entries: List[Tuple[int, int, str]],
    exe_name: str = "opencode-cli.exe",
    protected_parents: Tuple[str, ...] = ("opencode.exe",),
) -> List[int]:
    """Pure filter over one Toolhelp32 snapshot of (pid, ppid, exe_lower) tuples.

    Returns PIDs matching exe_name, excluding any whose direct parent or
    grandparent (up to 2 hops) runs a protected exe — e.g. the long-running
    OpenCode Desktop daemon ('opencode-cli.exe serve --service', child of
    'OpenCode.exe') must never be bound to CLI tasks. No subprocess/WMI calls.
    """
    target = exe_name.lower()
    protected = {p.lower() for p in protected_parents}
    ppid_of = {int(pid): int(ppid) for pid, ppid, _ in entries}
    exe_of = {int(pid): exe for pid, _, exe in entries}

    def has_protected_ancestor(pid: int, hops: int = 2) -> bool:
        current = pid
        for _ in range(hops):
            parent = ppid_of.get(current)
            if parent is None or parent == current:
                return False
            if exe_of.get(parent, "") in protected:
                return True
            current = parent
        return False

    return [
        int(pid)
        for pid, _, exe in entries
        if exe == target and not has_protected_ancestor(int(pid))
    ]


def _snapshot_processes() -> List[Tuple[int, int, str]]:
    """Single Win32 Toolhelp32 snapshot as (pid, ppid, exe_lower) tuples."""
    if os.name != "nt":
        return []
    TH32CS_SNAPPROCESS = 0x00000002
    kernel32 = ctypes.windll.kernel32
    snap = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if snap == ctypes.c_void_p(-1).value:
        return []
    entries: List[Tuple[int, int, str]] = []
    try:
        entry = _PROCESSENTRY32W()
        entry.dwSize = ctypes.sizeof(_PROCESSENTRY32W)
        if kernel32.Process32FirstW(snap, ctypes.byref(entry)):
            while True:
                entries.append(
                    (
                        int(entry.th32ProcessID),
                        int(entry.th32ParentProcessID),
                        entry.szExeFile.lower(),
                    )
                )
                if not kernel32.Process32NextW(snap, ctypes.byref(entry)):
                    break
    finally:
        kernel32.CloseHandle(snap)
    return entries


def list_processes_by_name(exe_name: str = "opencode-cli.exe") -> List[int]:
    entries = _snapshot_processes()
    if not entries:
        return []
    if exe_name.lower() == "opencode-cli.exe":
        # Protect the OpenCode Desktop daemon PID from CLI task binding/killing
        return filter_cli_worker_pids(entries, exe_name="opencode-cli.exe")
    target = exe_name.lower()
    return [pid for pid, _, exe in entries if exe == target]


def is_protected_desktop_daemon(pid: int) -> bool:
    """True if pid is an opencode-cli.exe process with an OpenCode.exe ancestor."""
    if os.name != "nt":
        return False
    entries = _snapshot_processes()
    if not any(e[0] == int(pid) and e[2] == "opencode-cli.exe" for e in entries):
        return False
    return int(pid) not in filter_cli_worker_pids(entries, exe_name="opencode-cli.exe")


def get_process_name_by_pid(pid: int) -> Optional[str]:
    if os.name != "nt" or pid <= 0:
        return None
    TH32CS_SNAPPROCESS = 0x00000002
    kernel32 = ctypes.windll.kernel32
    snap = kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if snap == ctypes.c_void_p(-1).value:
        return None
    try:
        entry = _PROCESSENTRY32W()
        entry.dwSize = ctypes.sizeof(_PROCESSENTRY32W)
        if kernel32.Process32FirstW(snap, ctypes.byref(entry)):
            while True:
                if int(entry.th32ProcessID) == int(pid):
                    return entry.szExeFile
                if not kernel32.Process32NextW(snap, ctypes.byref(entry)):
                    break
    finally:
        kernel32.CloseHandle(snap)
    return None


def verify_and_kill_pid(
    pid: int,
    expected_exe: str = "opencode-cli.exe",
    lookup_fn: Callable[[int], Optional[str]] = get_process_name_by_pid,
    is_protected_fn: Callable[[int], bool] = is_protected_desktop_daemon,
    allowed_exes: Optional[Tuple[str, ...]] = None,
) -> Tuple[bool, str]:
    # Refuse before any lookup/taskkill: the OpenCode Desktop daemon is never killable here
    if is_protected_fn(pid) is True:
        return (False, f"refused: protected OpenCode Desktop daemon (PID {pid})")
    actual = lookup_fn(pid)
    if actual is None:
        return (False, f"pid {pid} not running")
    allowed = (
        tuple(e.lower() for e in allowed_exes)
        if allowed_exes is not None
        else (
            ("opencode-cli.exe", "powershell.exe")
            if expected_exe.lower() == "opencode-cli.exe"
            else (expected_exe.lower(),)
        )
    )
    if actual.lower() not in allowed:
        return (False, f"refused: process mismatch (found '{actual}', expected '{expected_exe}')")
    res = subprocess.run(
        ["taskkill", "/PID", str(pid), "/T", "/F"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if res.returncode == 0:
        return (True, f"terminated {actual} (PID {pid})")
    return (False, f"taskkill failed ({res.returncode}): {res.stderr.strip()}")


# --- Stale Task Hygiene (Critic edge cases #3 / #4) ---

SPEECH_SEPARATOR_RE = re.compile(r"^[-=_*#~:\s]{5,}$")
STALE_RUNNING_SECONDS = 120.0


def pick_free_pid(conn: sqlite3.Connection, pids: List[int]) -> Optional[int]:
    """Newest opencode-cli PID not already bound to another running task (concurrent Builder/QA/Critic safe)."""
    if not pids:
        return None
    busy = {
        str(r[0])
        for r in conn.execute(
            "SELECT pid FROM agent_tasks WHERE status = 'running' AND pid IS NOT NULL"
        ).fetchall()
    }
    for pid in reversed(pids):
        if str(pid) not in busy:
            return pid
    return None


def _parse_utc(ts: object) -> Optional[datetime]:
    try:
        dt = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def sweep_orphaned_ag_tasks(conn: sqlite3.Connection) -> int:
    """Close Antigravity tasks still 'running' from the previous chat when the collector switches transcripts."""
    cur = conn.execute(
        "UPDATE agent_tasks SET status = 'completed', finished_at = ? "
        "WHERE status = 'running' AND executor = 'antigravity'",
        (utc_now(),),
    )
    if cur.rowcount:
        conn.commit()
    return cur.rowcount


def sweep_stale_running_tasks(
    conn: sqlite3.Connection,
    aiva_pids: List[int],
    stale_seconds: float = STALE_RUNNING_SECONDS,
    pid_lookup_fn: Optional[Callable[[int], Optional[str]]] = None,
) -> int:
    """Close AIVA-owned 'running' tasks that died without task_finished: only when started_at is older than
    stale_seconds AND the bound pid is dead (or no pid bound and no opencode-cli.exe is alive at all).
    Monitor-Only rows (poller-inserted pid-NULL 'oc-' tasks, incl. aiva_chief) are the poller's business."""
    rows = conn.execute(
        "SELECT id, pid, started_at FROM agent_tasks "
        "WHERE status = 'running' AND executor IN ('aiva', 'aiva_qa', 'aiva_critic', 'aiva_chief') "
        "AND NOT (pid IS NULL AND id LIKE 'oc-%')"
    ).fetchall()
    if not rows:
        return 0
    alive = {str(p) for p in aiva_pids}
    now = datetime.now(timezone.utc)
    swept = 0
    for task_id, pid, started_at in rows:
        started = _parse_utc(started_at)
        if started is None or (now - started).total_seconds() < stale_seconds:
            continue
        if pid is not None:
            if str(pid) in alive:
                continue
            if pid_lookup_fn is not None:
                actual_exe = pid_lookup_fn(int(pid))
                if actual_exe and actual_exe.lower() in ("opencode-cli.exe", "powershell.exe"):
                    continue
            next_status = "failed"
        elif alive:
            continue
        else:
            next_status = "completed"
        now_iso = utc_now()
        dur_ms = int((now - started).total_seconds() * 1000)
        conn.execute(
            "UPDATE agent_tasks SET status = ?, finished_at = ?, duration_ms = ? WHERE id = ?",
            (next_status, now_iso, dur_ms, task_id),
        )
        # Keep linked `agent_missions` synchronized so reaped tasks never leave a stuck spinner card in UI
        try:
            m_rows = conn.execute(
                "SELECT id, steps_json FROM agent_missions "
                "WHERE root_task_id = ? AND status IN ('running', 'awaiting_approval')",
                (task_id,),
            ).fetchall()
            for m_id, m_steps_raw in m_rows:
                step_terminal = "done" if next_status == "completed" else "failed"
                label = (
                    "ดำเนินการเสร็จสมบูรณ์"
                    if next_status == "completed"
                    else "เซสชันสิ้นสุดการทำงานแล้ว (ปิดสถานะค้างอัตโนมัติ)"
                )
                try:
                    m_steps = json.loads(m_steps_raw or "[]")
                    if isinstance(m_steps, list):
                        for st in m_steps:
                            if isinstance(st, dict) and st.get("status") == "running":
                                st["status"] = step_terminal
                                st["summary"] = label
                                st["finished_at"] = now_iso
                    patched_steps = json.dumps(m_steps, ensure_ascii=False)
                except Exception:
                    patched_steps = m_steps_raw or "[]"
                conn.execute(
                    "UPDATE agent_missions SET status = ?, step_label = ?, steps_json = ?, "
                    "finished_at = COALESCE(finished_at, ?), duration_ms = COALESCE(duration_ms, ?) "
                    "WHERE id = ?",
                    (next_status, label, patched_steps, now_iso, dur_ms, m_id),
                )
        except sqlite3.OperationalError:
            # Isolated legacy unit-test DBs without `agent_missions` table
            pass
        conn.execute(
            """INSERT INTO agent_telemetry
               (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload, created_at)
               VALUES (?, 'guardrail', 'antigravity', 'error', ?, ?, ?)""",
            (
                task_id,
                "🧹 Auto-reaped stale AIVA task (process no longer alive)",
                json.dumps({"reaped": True, "pid": pid}, ensure_ascii=False),
                now_iso,
            ),
        )
        swept += 1
    if swept:
        conn.commit()
    return swept


# --- Transcript Parsing & DB Ingestion ---

def infer_tool_category(tool_name: str, command_line: str = "") -> str:
    lower_tool = (tool_name or "").lower()
    lower_cmd = (command_line or "").lower()
    if lower_tool in ("read_file", "write_file", "edit_file"):
        return "file"
    if "sql" in lower_tool or "psql" in lower_cmd or "sqlite" in lower_cmd:
        return "sql"
    if "curl" in lower_cmd or "nslookup" in lower_cmd or "plink" in lower_cmd or "ssh" in lower_cmd:
        return "network"
    if "git " in lower_cmd or "docker" in lower_cmd or "deploy" in lower_cmd:
        return "deploy"
    if "py -3" in lower_cmd or "python" in lower_cmd or "pytest" in lower_cmd or "vitest" in lower_cmd or "npm " in lower_cmd:
        return "script"
    if lower_tool == "run_command":
        return "powershell"
    return "plan"


def _unquote(val: object) -> str:
    s = str(val or "")
    if len(s) >= 2 and s[0] == '"' and s[-1] == '"':
        try:
            return json.loads(s)
        except Exception:
            return s[1:-1]
    return s


MISSION_STEP_STATUSES = ("pending", "in_progress", "done", "skipped", "failed")
MISSION_STATUS_ALIASES = {
    "running": "in_progress",
    "active": "in_progress",
    "complete": "done",
    "completed": "done",
    "finished": "done",
    "todo": "pending",
    "waiting": "pending",
    "queued": "pending",
    "not_started": "pending",
    "canceled": "skipped",
    "cancelled": "skipped",
    "error": "failed",
}


def parse_mission_steps(raw: object) -> List[dict]:
    """Defensively decode update_steps args.steps (JSON list or stringified JSON) into clamped mission steps."""
    steps_raw = _unquote(raw) if isinstance(raw, str) else raw
    if isinstance(steps_raw, str):
        try:
            steps_raw = json.loads(steps_raw)
        except json.JSONDecodeError:
            return []
    if not isinstance(steps_raw, list):
        return []
    steps: List[dict] = []
    for item in steps_raw:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or item.get("content") or item.get("name") or "").strip()
        if not title:
            continue
        status = str(item.get("status") or "pending").strip().lower().replace(" ", "_").replace("-", "_")
        status = MISSION_STATUS_ALIASES.get(status, status)
        if status not in MISSION_STEP_STATUSES:
            status = "pending"
        steps.append({"title": title[:90], "status": status})
        if len(steps) >= 12:
            break
    return steps


def parse_transcript_line(line: str) -> List[dict]:
    """Parse one complete JSONL line from Antigravity transcript.jsonl into normalized events."""
    line = line.strip()
    if not line:
        return []
    try:
        obj = json.loads(line)
    except json.JSONDecodeError:
        return []

    events: List[dict] = []
    rec_type = obj.get("type", "")
    created_at = obj.get("created_at") or utc_now()

    if rec_type == "PLANNER_RESPONSE":
        tool_calls = obj.get("tool_calls") or []
        tokens_in = obj.get("input_tokens")
        tokens_out = obj.get("output_tokens")
        response_text = str(obj.get("response") or obj.get("text") or "")
        if "[SECURITY RULE ALERT]" in response_text.upper():
            events.append(
                {
                    "kind": "ide_approval_prompt",
                    "summary": "Antigravity แจ้งเตือน [SECURITY RULE ALERT] — เปิดหน้าต่าง Antigravity เพื่อกด Allow / Deny",
                    "command_payload": response_text[:500],
                    "created_at": created_at,
                }
            )
        if not tool_calls and "[SECURITY RULE ALERT]" not in response_text.upper():
            events.append({"kind": "planner_idle", "created_at": created_at})
        for tc in tool_calls:
            name = str(tc.get("name", ""))
            args = tc.get("args") or {}
            if name == "update_steps":
                mission = parse_mission_steps(args.get("steps"))
                if mission:
                    events.append({"kind": "mission_steps", "steps": mission, "created_at": created_at})
                continue
            if name == "update_focus":
                focus = _unquote(args.get("focus") or args.get("Focus") or "").strip()[:120]
                if focus:
                    events.append({"kind": "mission_focus", "focus": focus, "created_at": created_at})
                continue
            cmd = _unquote(args.get("CommandLine") or args.get("Path") or "")
            raw_summary = _unquote(args.get("toolSummary") or name)
            if name in ("edit_file", "write_file", "read_file") and cmd:
                base_name = Path(cmd).name or cmd
                summary = f"{name} → {base_name}"
            else:
                summary = raw_summary
            is_aiva = (
                name == "run_command"
                and "invoke-aiva" in cmd.lower()
                and "-taskprompt" in cmd.lower()
            )
            is_aiva_qa = is_aiva and bool(re.search(r'-role\s+["\']?qa\b', cmd, re.IGNORECASE))
            is_aiva_critic = is_aiva and bool(re.search(r'-role\s+["\']?critic\b', cmd, re.IGNORECASE))
            # invoke-aiva.ps1 -Bot <slug> dispatches a named bot — persist it on the task row
            bot_id: Optional[str] = None
            if is_aiva:
                bot_m = re.search(r"-bot\s+['\"]?([a-z0-9][a-z0-9_-]{0,63})\b", cmd, re.IGNORECASE)
                bot_id = bot_m.group(1).lower() if bot_m else None
            executor = (
                "aiva_qa"
                if is_aiva_qa
                else "aiva_critic"
                if is_aiva_critic
                else "aiva"
                if is_aiva
                else "antigravity"
            )
            args_str = json.dumps(args, ensure_ascii=False)
            immediate_approval = name == "ask_question" or (
                name in ("write_file", "edit_file")
                and '"RequestFeedback": true' in args_str
            )
            needs_ide_watch = name in ("run_command", "write_file", "edit_file", "ask_question")
            events.append(
                {
                    "kind": "tool_call",
                    "tool_name": name,
                    "executor": executor,
                    "is_handoff": is_aiva,
                    "bot_id": bot_id,
                    "immediate_approval": immediate_approval,
                    "needs_ide_watch": needs_ide_watch,
                    "tool_category": "plan" if is_aiva_critic else infer_tool_category(name, cmd),
                    "command_payload": cmd[:4000],
                    "summary": summary[:200],
                    "created_at": created_at,
                    "tokens_in": tokens_in,
                    "tokens_out": tokens_out,
                }
            )
    elif rec_type == "USER_INPUT":
        events.append({"kind": "user_ack", "created_at": created_at})
    elif rec_type == "GENERIC":
        status = obj.get("status")
        content = str(obj.get("content", ""))
        if status == "RUNNING" or WATCHED_GENERIC_RE.search(content):
            events.append({"kind": "generic_ack", "status": status, "created_at": created_at})
        if status == "RUNNING":
            tid_m = TASK_ID_RE.search(content)
            log_m = TASK_LOG_RE.search(content)
            if tid_m or log_m:
                events.append(
                    {
                        "kind": "task_started",
                        "external_task_id": tid_m.group(1) if tid_m else None,
                        "log_path": log_m.group(1) if log_m else None,
                        "created_at": created_at,
                    }
                )
        else:
            # Synchronous run_command finishes inline in GENERIC with "Command exited with code N."
            # Popping it immediately keeps _pending_cmd_queue in lockstep with later background tasks.
            exit_m = EXIT_CODE_RE.search(content)
            if exit_m and not TASK_ID_RE.search(content):
                events.append(
                    {
                        "kind": "sync_cmd_finished",
                        "exit_code": int(exit_m.group(1)),
                        "created_at": created_at,
                    }
                )
    elif rec_type == "SYSTEM_MESSAGE":
        content = str(obj.get("content", ""))
        tid_m = TASK_ID_RE.search(content)
        exit_m = EXIT_CODE_RE.search(content)
        if tid_m and exit_m:
            events.append(
                {
                    "kind": "task_finished",
                    "external_task_id": tid_m.group(1),
                    "exit_code": int(exit_m.group(1)),
                    "created_at": created_at,
                }
            )
        elif tid_m and CANCELED_RE.search(content):
            events.append(
                {
                    "kind": "task_finished",
                    "external_task_id": tid_m.group(1),
                    "exit_code": -1,
                    "canceled": True,
                    "created_at": created_at,
                }
            )
    return events


def _migrate_schema_for_aiva_chief(conn: sqlite3.Connection, schema_sql: str) -> None:
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agent_tasks'"
    ).fetchone()
    if not row or not row[0] or "aiva_chief" in row[0]:
        return
    conn.execute("PRAGMA foreign_keys = OFF;")
    conn.executescript(
        """
        BEGIN TRANSACTION;
        ALTER TABLE agent_tasks RENAME TO _old_agent_tasks;
        ALTER TABLE agent_telemetry RENAME TO _old_agent_telemetry;
        ALTER TABLE agent_heartbeats RENAME TO _old_agent_heartbeats;
        """
        + schema_sql
        + """
        INSERT INTO agent_tasks (id, parent_task_id, title, executor, tool_category,
            command_payload, status, risk_level, matched_rules, pid, started_at,
            finished_at, duration_ms)
        SELECT id, parent_task_id, title, executor, tool_category,
            command_payload, status, risk_level, matched_rules, pid, started_at,
            finished_at, duration_ms
        FROM _old_agent_tasks;
        INSERT INTO agent_telemetry SELECT * FROM _old_agent_telemetry;
        INSERT INTO agent_heartbeats SELECT * FROM _old_agent_heartbeats;
        DROP TABLE _old_agent_telemetry;
        DROP TABLE _old_agent_tasks;
        DROP TABLE _old_agent_heartbeats;
        COMMIT;
        """
    )
    conn.execute("PRAGMA foreign_keys = ON;")


def _migrate_add_bot_id_column(conn: sqlite3.Connection) -> None:
    """Idempotently add nullable bot_id to agent_tasks (legacy DBs pre-bot_id)."""
    cols = {
        str(r[1])
        for r in conn.execute("PRAGMA table_info(agent_tasks)").fetchall()
    }
    if "bot_id" not in cols:
        conn.execute("ALTER TABLE agent_tasks ADD COLUMN bot_id TEXT NULL;")


def init_db(db_path: Path, schema_path: Path = DEFAULT_SCHEMA) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=5.0, check_same_thread=False)
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA busy_timeout = 5000;")
    conn.execute("PRAGMA foreign_keys = ON;")
    schema_sql = schema_path.read_text(encoding="utf-8")
    conn.executescript(schema_sql)
    _migrate_schema_for_aiva_chief(conn, schema_sql)
    _migrate_add_bot_id_column(conn)
    conn.commit()
    return conn


class TranscriptTailer:
    """Incrementally tails transcript.jsonl & correlated task-*.log files into SQLite."""

    ROLE_SPEECH = {
        "antigravity": "ANTIGRAVITY",
        "aiva": "AIVA",
        "aiva_qa": "AIVA QA",
        "aiva_critic": "AIVA CRITIC",
    }

    def __init__(self, conn: sqlite3.Connection, rules: List[CompiledRule], privacy_cfg=None):
        self.conn = conn
        self.rules = rules
        self.privacy_cfg = privacy_cfg if privacy_cfg is not None else load_privacy_config()
        # db_task_id -> private project name; drives metadata-only log streaming & sirens
        self._private_tasks: Dict[str, str] = {}
        self._line_buffer: str = ""
        self._last_task_id: Optional[str] = None
        self._last_cmd_task_id: Optional[str] = None
        self._pending_cmd_queue: List[str] = []
        self._task_executor: Dict[str, str] = {}
        self._ext_to_db_task: Dict[str, str] = {}
        self._task_start_ts: Dict[str, float] = {}
        self._active_log_offsets: Dict[str, Tuple[str, str, int]] = {}  # log_path -> (db_task_id, executor, byte_offset)
        self._rule_alerts_count: int = 0
        self._pending_ide_queue: List[Tuple[str, str, float]] = []  # FIFO list of (task_id, summary, armed_ts)
        self._awaiting_ide_task_id: Optional[str] = None
        self._ag_status: str = "idle"
        self._last_ag_activity_ts: float = 0.0
        self._aiva_conn_errors: Dict[str, str] = {}  # per-owner ('aiva' | 'aiva_qa' | 'aiva_critic')
        self._mission_steps: List[dict] = []
        self._mission_focus: Optional[str] = None

    def reset_mission(self) -> None:
        """Chat switched → drop the previous conversation's plan so its progress never bleeds into the new chat."""
        self._mission_steps = []
        self._mission_focus = None

    @property
    def _pending_ide_watch(self) -> Optional[Tuple[str, str, float]]:
        return self._pending_ide_queue[0] if self._pending_ide_queue else None

    def feed_chunk(self, chunk: str, live: bool = True) -> int:
        """Feed raw UTF-8 text chunk (handles partial/truncated trailing lines safely)."""
        self._line_buffer += chunk
        lines = self._line_buffer.splitlines(keepends=True)
        complete_lines: List[str] = []
        if lines and not lines[-1].endswith(("\n", "\r")):
            self._line_buffer = lines[-1]
            complete_lines = lines[:-1]
        else:
            self._line_buffer = ""
            complete_lines = lines

        processed = 0
        for line in complete_lines:
            for ev in parse_transcript_line(line):
                self._apply_event(ev, live=live)
                processed += 1
        if processed:
            self.conn.commit()
        return processed

    def _trigger_ide_approval(self, task_id: str, summary: str, now: str) -> None:
        row = self.conn.execute(
            "SELECT matched_rules FROM agent_tasks WHERE id = ?", (task_id,)
        ).fetchone()
        existing_rules: List[dict] = []
        if row and row[0]:
            try:
                existing_rules = json.loads(row[0])
            except Exception:
                existing_rules = []
        if not any(r.get("id") == "IDE-ALLOW" for r in existing_rules):
            existing_rules.append(
                {
                    "id": "IDE-ALLOW",
                    "title": "Open Antigravity to Allow",
                    "severity": "medium",
                    "reason": "Antigravity IDE กำลังรอคุณกด Allow / ตอบคำถามในหน้าต่าง Antigravity",
                }
            )
        self.conn.execute(
            """UPDATE agent_tasks
               SET status = 'awaiting_approval',
                   risk_level = CASE WHEN risk_level = 'high' THEN 'high' ELSE 'medium' END,
                   matched_rules = ?
               WHERE id = ?""",
            (json.dumps(existing_rules, ensure_ascii=False), task_id),
        )
        private_proj = self._private_tasks.get(task_id)
        approval_speech = (
            f"🔔 เปิดหน้าต่าง Antigravity เพื่อกด Allow: [{private_proj}] Metadata-Only Task"
            if private_proj
            else f"🔔 เปิดหน้าต่าง Antigravity เพื่อกด Allow: {summary}"
        )
        self.conn.execute(
            """INSERT INTO agent_telemetry
               (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload, created_at)
               VALUES (?, 'guardrail', 'antigravity', 'approval_req', ?, ?, ?)""",
            (
                task_id,
                approval_speech,
                json.dumps(
                    {"rule_id": "IDE-ALLOW", "risk_level": "medium", "requires_ide_window": True},
                    ensure_ascii=False,
                ),
                now,
            ),
        )
        self._awaiting_ide_task_id = task_id
        self._ag_status = "awaiting_approval"
        self.conn.execute(
            """INSERT INTO agent_heartbeats (agent_name, status, current_task_id, metrics, last_seen_at)
               VALUES ('antigravity', 'awaiting_approval', ?, ?, ?)
               ON CONFLICT(agent_name) DO UPDATE SET status='awaiting_approval', current_task_id=excluded.current_task_id, last_seen_at=excluded.last_seen_at""",
            (task_id, json.dumps({"ram_used_pct": get_host_ram_pct()}), now),
        )

    def _clear_ide_approval(
        self, next_task_status: str, now: str, clear_all: bool = False
    ) -> None:
        if clear_all:
            self._pending_ide_queue.clear()
            had_pending = bool(self._awaiting_ide_task_id)
            self._awaiting_ide_task_id = None
            cur = self.conn.execute(
                """UPDATE agent_tasks
                   SET status = ?
                   WHERE status = 'awaiting_approval'
                     AND (executor = 'antigravity' OR matched_rules LIKE '%IDE-ALLOW%')""",
                (next_task_status,),
            )
            if had_pending or cur.rowcount > 0:
                self._ag_status = "working" if next_task_status == "running" else "idle"
                self.conn.execute(
                    """UPDATE agent_heartbeats
                       SET status = ?, current_task_id = NULL, last_seen_at = ?
                       WHERE agent_name = 'antigravity'""",
                    (self._ag_status, now),
                )
            return

        # Single-ack mode (e.g. one GENERIC event arrived when multiple parallel commands were queued):
        # Clear the currently active awaiting task OR pop the head of the pending queue,
        # and re-arm any remaining queued tool calls so the next Submit dialog STILL fires an alert!
        if self._awaiting_ide_task_id:
            cleared_id = self._awaiting_ide_task_id
            self._awaiting_ide_task_id = None
            self.conn.execute(
                """UPDATE agent_tasks
                   SET status = ?
                   WHERE id = ? AND status = 'awaiting_approval'""",
                (next_task_status, cleared_id),
            )
            self._ag_status = "working" if next_task_status == "running" else "idle"
            self.conn.execute(
                """UPDATE agent_heartbeats
                   SET status = ?, current_task_id = NULL, last_seen_at = ?
                   WHERE agent_name = 'antigravity'""",
                (self._ag_status, now),
            )
            # Re-stamp remaining queued items to start counting 2.5s from now for the next Submit prompt
            if self._pending_ide_queue:
                now_mono = time.time()
                self._pending_ide_queue = [
                    (tid, summ, now_mono) for (tid, summ, _ts) in self._pending_ide_queue
                ]
        elif self._pending_ide_queue:
            self._pending_ide_queue.pop(0)
            if self._pending_ide_queue:
                now_mono = time.time()
                self._pending_ide_queue = [
                    (tid, summ, now_mono) for (tid, summ, _ts) in self._pending_ide_queue
                ]

    def check_pending_ide_approval(
        self, now_ts: Optional[float] = None, timeout_sec: float = 2.5
    ) -> bool:
        """Promote the next stalled tool call to awaiting_approval when Antigravity IDE waits for Submit/Allow."""
        if self._awaiting_ide_task_id or not self._pending_ide_queue:
            return False
        current = time.time() if now_ts is None else now_ts
        task_id, summary, armed_ts = self._pending_ide_queue[0]
        if current - armed_ts < timeout_sec:
            return False
        self._pending_ide_queue.pop(0)
        self._trigger_ide_approval(task_id, summary, utc_now())
        self.conn.commit()
        return True

    def _apply_event(self, ev: dict, live: bool = True) -> None:
        kind = ev["kind"]
        now = ev.get("created_at") or utc_now()

        if kind == "mission_steps":
            self._mission_steps = ev["steps"]
            return

        if kind == "mission_focus":
            self._mission_focus = ev["focus"]
            return

        if kind == "ide_approval_prompt":
            task_id = str(uuid.uuid4())
            san = sanitize_task_fields(
                self.privacy_cfg,
                title=ev["summary"],
                command_payload=ev.get("command_payload", ""),
            )
            if san["is_private"]:
                self._private_tasks[task_id] = san["project_name"] or "private"
            self.conn.execute(
                """INSERT INTO agent_tasks
                   (id, title, executor, tool_category, command_payload, status, risk_level, matched_rules, pid, started_at)
                   VALUES (?, ?, 'antigravity', 'plan', ?, 'awaiting_approval', 'high', '[]', NULL, ?)""",
                (task_id, san["title"], san["command_payload"], now),
            )
            if live:
                self._trigger_ide_approval(task_id, ev["summary"], now)
            return

        if kind == "planner_idle":
            self._clear_ide_approval("completed", now, clear_all=True)
            self._ag_status = "idle"
            # Any Antigravity foreground run_command NOT tracked as a background task has already ended
            tracked_bg = set(self._ext_to_db_task.values())
            untracked_ag = [
                row[0]
                for row in self.conn.execute(
                    "SELECT id FROM agent_tasks WHERE executor = 'antigravity' AND status = 'running'"
                ).fetchall()
                if row[0] not in tracked_bg
            ]
            for tid in untracked_ag:
                self.conn.execute(
                    "UPDATE agent_tasks SET status = 'completed', finished_at = ? WHERE id = ? AND status = 'running'",
                    (now, tid),
                )
            if untracked_ag:
                closed_set = set(untracked_ag)
                self._pending_cmd_queue = [tid for tid in self._pending_cmd_queue if tid not in closed_set]
            return

        if kind == "user_ack":
            self._clear_ide_approval("completed", now, clear_all=True)
            self._ag_status = "working"
            self._last_ag_activity_ts = time.time()
            return

        if kind == "generic_ack":
            next_st = "running" if ev.get("status") == "RUNNING" else "completed"
            self._clear_ide_approval(next_st, now, clear_all=False)
            self._last_ag_activity_ts = time.time()
            return

        if kind == "tool_call":
            self._ag_status = "working"
            self._last_ag_activity_ts = time.time()
            # Deterministic UUID prevents duplicate work orders when collector restarts and replays tail
            task_key = f"{now}|{ev['tool_name']}|{ev['summary']}|{ev['command_payload'][:120]}"
            task_id = str(uuid.uuid5(uuid.NAMESPACE_URL, task_key))
            scan = scan_command(ev["command_payload"], self.rules)
            # Privacy choke point: scan stays in-memory on the RAW payload; only whitelist fields persist
            san = sanitize_task_fields(
                self.privacy_cfg,
                title=ev["summary"] or ev["tool_name"],
                command_payload=ev["command_payload"],
                tool_name=ev["tool_name"],
            )
            if san["is_private"]:
                self._private_tasks[task_id] = san["project_name"] or "private"
            status = "running" if (live and ev["tool_name"] == "run_command") else "completed"
            pid = None
            if ev["executor"] in ("aiva", "aiva_qa", "aiva_critic"):
                pid = pick_free_pid(self.conn, list_processes_by_name("opencode-cli.exe"))

            cur = self.conn.execute(
                """INSERT OR IGNORE INTO agent_tasks
                   (id, title, executor, tool_category, command_payload, status, risk_level, matched_rules, pid, started_at, bot_id)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    task_id,
                    san["title"],
                    ev["executor"],
                    ev["tool_category"],
                    san["command_payload"],
                    status,
                    scan.risk_level,
                    json.dumps(scan.matched_rules, ensure_ascii=False),
                    pid,
                    now,
                    ev.get("bot_id"),
                ),
            )
            self._last_task_id = task_id
            self._task_executor[task_id] = ev["executor"]
            if ev["tool_name"] == "run_command":
                self._last_cmd_task_id = task_id
                if live:
                    self._pending_cmd_queue.append(task_id)
            self._task_start_ts[task_id] = time.time()
            if cur.rowcount == 0:
                return
            if live:
                if ev.get("immediate_approval"):
                    self._trigger_ide_approval(task_id, ev["summary"] or ev["tool_name"], now)
                elif ev.get("needs_ide_watch"):
                    self._pending_ide_queue.append((task_id, ev["summary"] or ev["tool_name"], time.time()))

            role_label = self.ROLE_SPEECH.get(ev["executor"], "AIVA")
            if ev["is_handoff"]:
                self._aiva_conn_errors.pop(ev["executor"], None)
                handoff_speech = (
                    ev["summary"]
                    or (
                        "Delegating QA audit to AIVA QA"
                        if ev["executor"] == "aiva_qa"
                        else "Requesting 2nd opinion from AIVA Critic"
                        if ev["executor"] == "aiva_critic"
                        else "Delegating task to AIVA"
                    )
                )
                handoff_raw_payload: dict = {"latency_ms": 15, "pid": pid}
                if ev.get("bot_id"):
                    handoff_raw_payload["bot_id"] = ev["bot_id"]
                handoff_speech, handoff_raw, _ = sanitize_telemetry_fields(
                    self.privacy_cfg,
                    speech_summary=handoff_speech,
                    raw_payload=handoff_raw_payload,
                    role_label=role_label,
                    activity_label=san["activity_label"],
                    force_private=san["is_private"],
                )
                self.conn.execute(
                    """INSERT INTO agent_telemetry
                       (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload, created_at)
                       VALUES (?, 'antigravity', ?, 'handoff', ?, ?, ?)""",
                    (
                        task_id,
                        ev["executor"],
                        handoff_speech,
                        json.dumps(handoff_raw, ensure_ascii=False),
                        now,
                    ),
                )
            else:
                solo_speech, solo_raw, _ = sanitize_telemetry_fields(
                    self.privacy_cfg,
                    speech_summary=ev["summary"] or ev["tool_name"],
                    raw_payload={
                        "tokens_in": ev.get("tokens_in"),
                        "tokens_out": ev.get("tokens_out"),
                    },
                    role_label=role_label,
                    activity_label=san["activity_label"],
                    force_private=san["is_private"],
                )
                self.conn.execute(
                    """INSERT INTO agent_telemetry
                       (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload, created_at)
                       VALUES (?, ?, ?, 'solo_work', ?, ?, ?)""",
                    (
                        task_id,
                        ev["executor"],
                        ev["executor"],
                        solo_speech,
                        json.dumps(solo_raw, ensure_ascii=False),
                        now,
                    ),
                )

            if scan.risk_level in ("medium", "high"):
                self._rule_alerts_count += 1
                top_rule = scan.matched_rules[0]
                alert_speech, alert_raw, alert_priv = sanitize_telemetry_fields(
                    self.privacy_cfg,
                    speech_summary=f"[{top_rule['id']}] {top_rule['title']}",
                    raw_payload={
                        "rule_id": top_rule["id"],
                        "risk_level": scan.risk_level,
                        "stderr": f"Global Rule Alert ({scan.risk_level.upper()}): {top_rule['reason']}",
                    },
                    role_label="GUARDRAIL",
                    activity_label=san["activity_label"],
                    force_private=san["is_private"],
                )
                if alert_priv:
                    alert_raw = {
                        "rule_id": top_rule["id"],
                        "risk_level": scan.risk_level,
                        "project_name": alert_raw.get("project_name"),
                        "is_private": True,
                    }
                self.conn.execute(
                    """INSERT INTO agent_telemetry
                       (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload, created_at)
                       VALUES (?, 'guardrail', ?, 'rule_alert', ?, ?, ?)""",
                    (
                        task_id,
                        ev["executor"],
                        alert_speech,
                        json.dumps(alert_raw, ensure_ascii=False),
                        now,
                    ),
                )

        elif kind == "sync_cmd_finished":
            exit_code = int(ev.get("exit_code", 0))
            db_task_id = self._pending_cmd_queue.pop(0) if self._pending_cmd_queue else self._last_cmd_task_id
            if db_task_id:
                start_t = self._task_start_ts.pop(db_task_id, time.time())
                dur_ms = max(0, int((time.time() - start_t) * 1000))
                next_status = "completed" if exit_code == 0 else "failed"
                owner = self._task_executor.get(db_task_id, "antigravity")
                self.conn.execute(
                    """UPDATE agent_tasks
                       SET status = CASE WHEN status = 'killed' THEN 'killed' ELSE ? END,
                           finished_at = ?, duration_ms = ?
                       WHERE id = ?""",
                    (next_status, now, dur_ms, db_task_id),
                )
                exit_summary = f"Task exited with code {exit_code}"
                dup_exit = self.conn.execute(
                    "SELECT 1 FROM agent_telemetry WHERE task_id = ? AND speech_summary = ? LIMIT 1",
                    (db_task_id, exit_summary),
                ).fetchone()
                if not dup_exit:
                    self.conn.execute(
                        """INSERT INTO agent_telemetry
                           (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload, created_at)
                           VALUES (?, ?, 'antigravity', ?, ?, ?, ?)""",
                        (
                            db_task_id,
                            owner,
                            "dialogue" if exit_code == 0 else "error",
                            exit_summary,
                            json.dumps({"exit_code": exit_code, "latency_ms": dur_ms}, ensure_ascii=False),
                            now,
                        ),
                    )
                if owner in ("aiva", "aiva_qa", "aiva_critic") and exit_code == 0:
                    self._aiva_conn_errors.pop(owner, None)

        elif kind == "task_started":
            ext_id = ev.get("external_task_id")
            log_path = ev.get("log_path")
            target_db_id = None
            # Skip any stale already-closed task IDs so background tasks never bind to an older finished task
            while self._pending_cmd_queue:
                cand = self._pending_cmd_queue.pop(0)
                st_row = self.conn.execute("SELECT status FROM agent_tasks WHERE id = ?", (cand,)).fetchone()
                if st_row and st_row[0] in ("running", "awaiting_approval"):
                    target_db_id = cand
                    break
            if not target_db_id:
                target_db_id = self._last_cmd_task_id or self._last_task_id
            if ext_id and target_db_id:
                self._ext_to_db_task[ext_id] = target_db_id
                if log_path:
                    owner = self._task_executor.get(target_db_id, "antigravity")
                    self._active_log_offsets[log_path] = (target_db_id, owner, 0)

        elif kind == "task_finished":
            ext_id = ev.get("external_task_id")
            exit_code = int(ev.get("exit_code", 0))
            db_task_id = self._ext_to_db_task.get(ext_id or "") or self._last_cmd_task_id or self._last_task_id
            if db_task_id:
                start_t = self._task_start_ts.pop(db_task_id, time.time())
                dur_ms = max(0, int((time.time() - start_t) * 1000))
                next_status = "completed" if exit_code == 0 else "failed"
                self._clear_ide_approval(next_status, now)
                owner = self._task_executor.get(db_task_id, "antigravity")
                self.conn.execute(
                    """UPDATE agent_tasks
                       SET status = CASE WHEN status = 'killed' THEN 'killed' ELSE ? END,
                           finished_at = ?, duration_ms = ?
                       WHERE id = ?""",
                    (next_status, now, dur_ms, db_task_id),
                )
                exit_summary = f"Task exited with code {exit_code}"
                dup_exit = self.conn.execute(
                    "SELECT 1 FROM agent_telemetry WHERE task_id = ? AND speech_summary = ? LIMIT 1",
                    (db_task_id, exit_summary),
                ).fetchone()
                if not dup_exit:
                    self.conn.execute(
                        """INSERT INTO agent_telemetry
                           (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload, created_at)
                           VALUES (?, ?, 'antigravity', ?, ?, ?, ?)""",
                        (
                            db_task_id,
                            owner,
                            "dialogue" if exit_code == 0 else "error",
                            exit_summary,
                            json.dumps({"exit_code": exit_code, "latency_ms": dur_ms}, ensure_ascii=False),
                            now,
                        ),
                    )
                if owner in ("aiva", "aiva_qa", "aiva_critic"):
                    if exit_code == 0:
                        self._aiva_conn_errors.pop(owner, None)
                    else:
                        owner_err = self._aiva_conn_errors.get(owner) or f"{owner.upper()} exited with code {exit_code}"
                        self._aiva_conn_errors[owner] = owner_err
                        self.conn.execute(
                            """INSERT INTO agent_heartbeats (agent_name, status, current_task_id, metrics, last_seen_at)
                               VALUES (?, 'error', ?, ?, ?)
                               ON CONFLICT(agent_name) DO UPDATE SET status='error', current_task_id=excluded.current_task_id, metrics=excluded.metrics, last_seen_at=excluded.last_seen_at""",
                            (
                                owner,
                                db_task_id,
                                json.dumps({"ram_used_pct": get_host_ram_pct(), "last_error": owner_err}, ensure_ascii=False),
                                now,
                            ),
                        )

    def poll_task_logs(self) -> int:
        """Read incremental stdout/stderr from correlated task-*.log files (500ms batch)."""
        emitted = 0
        for log_path, (task_id, owner, offset) in list(self._active_log_offsets.items()):
            p = Path(log_path)
            if not p.exists():
                continue
            try:
                with p.open("rb") as f:
                    f.seek(offset)
                    raw = f.read(32768)
                    new_offset = f.tell()
            except OSError:
                continue
            if not raw:
                continue
            self._active_log_offsets[log_path] = (task_id, owner, new_offset)
            text = raw.decode("utf-8", errors="replace").strip()
            if not text:
                continue
            stdout_lines: List[str] = []
            stderr_lines: List[str] = []
            for ln in text.splitlines():
                if ERROR_LINE_RE.search(ln):
                    stderr_lines.append(ln)
                else:
                    stdout_lines.append(ln)
            scan = scan_command(text, self.rules)
            lines = text.splitlines()
            private_proj = self._private_tasks.get(task_id)
            if private_proj:
                # Metadata-Only Mode: never persist stdout/stderr of private project tasks
                payload = {"project_name": private_proj, "is_private": True}
                speech_line = (
                    f"[{private_proj}] {self.ROLE_SPEECH.get(owner, 'AIVA')} • Metadata-Only Mode"
                )
            else:
                payload = {
                    "stdout": "\n".join(stdout_lines)[-2000:] if stdout_lines else "",
                    "stderr": "\n".join(stderr_lines)[-2000:] if stderr_lines else "",
                }
                # Decorative separator banners ('=====', '-----') are never useful footer speech
                speech_line = next(
                    (ln for ln in reversed(lines) if ln.strip() and not SPEECH_SEPARATOR_RE.fullmatch(ln.strip())),
                    f"{owner} log stream active",
                )
            self.conn.execute(
                """INSERT INTO agent_telemetry
                   (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload, created_at)
                   VALUES (?, ?, ?, 'log_stream', ?, ?, ?)""",
                (task_id, owner, owner, speech_line[:140], json.dumps(payload, ensure_ascii=False), utc_now()),
            )
            err_line = (
                extract_real_aiva_conn_error(lines)
                if owner in ("aiva", "aiva_qa", "aiva_critic")
                else None
            )
            if err_line:
                # Private task: keep the transport error generic so log echoes never persist
                safe_err = (
                    f"[{private_proj}] Metadata-Only Mode — connection error"
                    if private_proj
                    else err_line
                )
                self._aiva_conn_errors[owner] = safe_err
                now_err = utc_now()
                self.conn.execute(
                    """INSERT INTO agent_telemetry
                       (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload, created_at)
                       VALUES (?, ?, 'antigravity', 'error', ?, ?, ?)""",
                    (
                        task_id,
                        owner,
                        f"⚠ AIVA เชื่อมต่อไม่สำเร็จ: {safe_err}",
                        json.dumps({"stderr": safe_err}, ensure_ascii=False),
                        now_err,
                    ),
                )
                # Immediately flip AIVA heartbeat to error even while retrying so 3D flashes red at once
                self.conn.execute(
                    """INSERT INTO agent_heartbeats (agent_name, status, current_task_id, metrics, last_seen_at)
                       VALUES (?, 'error', ?, ?, ?)
                       ON CONFLICT(agent_name) DO UPDATE SET status='error', current_task_id=excluded.current_task_id, metrics=excluded.metrics, last_seen_at=excluded.last_seen_at""",
                    (
                        owner,
                        task_id,
                        json.dumps({"ram_used_pct": get_host_ram_pct(), "last_error": safe_err}, ensure_ascii=False),
                        now_err,
                    ),
                )
            elif owner in self._aiva_conn_errors:
                has_healthy_progress = any(
                    ln.strip()
                    and not SPEECH_SEPARATOR_RE.fullmatch(ln.strip())
                    and not ANY_RETRY_RE.match(ln.strip())
                    for ln in lines
                )
                if has_healthy_progress:
                    self._aiva_conn_errors.pop(owner, None)
                    self.conn.execute(
                        """INSERT INTO agent_heartbeats (agent_name, status, current_task_id, metrics, last_seen_at)
                           VALUES (?, 'working', ?, ?, ?)
                           ON CONFLICT(agent_name) DO UPDATE SET status='working', current_task_id=excluded.current_task_id, metrics=excluded.metrics, last_seen_at=excluded.last_seen_at""",
                        (
                            owner,
                            task_id,
                            json.dumps(
                                {"ram_used_pct": get_host_ram_pct(), "server_reachable": True},
                                ensure_ascii=False,
                            ),
                            utc_now(),
                        ),
                    )
            if scan.risk_level in ("medium", "high"):
                self._rule_alerts_count += 1
                top = scan.matched_rules[0]
                self.conn.execute(
                    """INSERT INTO agent_telemetry
                       (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload, created_at)
                       VALUES (?, 'guardrail', ?, 'rule_alert', ?, ?, ?)""",
                    (
                        task_id,
                        owner,
                        f"[{top['id']}] {top['title']}",
                        json.dumps({"rule_id": top["id"], "risk_level": scan.risk_level}, ensure_ascii=False),
                        utc_now(),
                    ),
                )
            emitted += 1
        if emitted:
            self.conn.commit()
        return emitted


def find_latest_transcript(brain_root: Path = DEFAULT_BRAIN_ROOT) -> Optional[Path]:
    if not brain_root.exists():
        return None
    candidates = list(brain_root.glob("*/.system_generated/logs/transcript.jsonl"))
    if not candidates:
        return None
    return max(candidates, key=lambda p: p.stat().st_mtime)


def process_kill_requests(conn: sqlite3.Connection) -> None:
    rows = conn.execute(
        "SELECT id, pid FROM agent_tasks WHERE status = 'killed' AND pid IS NOT NULL"
    ).fetchall()
    for task_id, pid in rows:
        ok, msg = verify_and_kill_pid(int(pid))
        if ok or "not running" in msg.lower():
            conn.execute("UPDATE agent_tasks SET pid = NULL WHERE id = ?", (task_id,))
        conn.execute(
            """INSERT INTO agent_telemetry
               (task_id, source_agent, target_agent, event_type, speech_summary, raw_payload, created_at)
               VALUES (?, 'guardrail', 'aiva', 'dialogue', ?, ?, ?)""",
            (task_id, msg, json.dumps({"pid": pid, "killed": ok}, ensure_ascii=False), utc_now()),
        )
    if rows:
        conn.commit()


def update_heartbeats(
    conn: sqlite3.Connection,
    alerts_count: int,
    conv_id: Optional[str],
    ag_status: str = "idle",
    ag_task_id: Optional[str] = None,
    aiva_conn_error: Optional[str] = None,
    aiva_pids_override: Optional[List[int]] = None,
    aiva_server_reachable: bool = True,
    aiva_server_detail: Optional[str] = None,
    aiva_conn_errors: Optional[Dict[str, str]] = None,
    mission_steps: Optional[List[dict]] = None,
    mission_focus: Optional[str] = None,
    chief: Optional[dict] = None,
    privacy_cfg=None,
) -> None:
    now = utc_now()
    ram_pct = get_host_ram_pct()
    aiva_pids = (
        list_processes_by_name("opencode-cli.exe")
        if aiva_pids_override is None
        else aiva_pids_override
    )
    active_pid = aiva_pids[-1] if aiva_pids else None
    # A connection failure on ONE role must not turn every AIVA engineer red
    owner_errors: Dict[str, str] = dict(aiva_conn_errors or {})
    if aiva_conn_error:
        owner_errors.setdefault("aiva", aiva_conn_error)
    aiva_err = owner_errors.get("aiva")
    qa_err = owner_errors.get("aiva_qa")
    critic_err = owner_errors.get("aiva_critic")

    # Preserve operator's fallback_mode choice ("antigravity_solo") stored via /api/aiva/health
    existing_aiva_hb = conn.execute(
        "SELECT metrics FROM agent_heartbeats WHERE agent_name = 'aiva'"
    ).fetchone()
    existing_fallback = None
    if existing_aiva_hb and existing_aiva_hb[0]:
        try:
            existing_fallback = json.loads(existing_aiva_hb[0]).get("fallback_mode")
        except Exception:
            existing_fallback = None

    # Named custom bots (bot_id set) render on their own department Chibi avatar —
    # only non-bot core tasks should flip core Builder/QA/Critic heartbeats to working.
    aiva_running = conn.execute(
        "SELECT id FROM agent_tasks WHERE executor = 'aiva' AND (bot_id IS NULL OR bot_id = '') AND status = 'running' LIMIT 1"
    ).fetchone()
    aiva_awaiting = conn.execute(
        "SELECT id FROM agent_tasks WHERE executor = 'aiva' AND (bot_id IS NULL OR bot_id = '') AND status = 'awaiting_approval' LIMIT 1"
    ).fetchone()
    qa_running = conn.execute(
        "SELECT id FROM agent_tasks WHERE executor = 'aiva_qa' AND (bot_id IS NULL OR bot_id = '') AND status = 'running' LIMIT 1"
    ).fetchone()
    qa_awaiting = conn.execute(
        "SELECT id FROM agent_tasks WHERE executor = 'aiva_qa' AND (bot_id IS NULL OR bot_id = '') AND status = 'awaiting_approval' LIMIT 1"
    ).fetchone()
    chief_running = conn.execute(
        "SELECT id FROM agent_tasks WHERE executor = 'aiva_chief' AND status = 'running' LIMIT 1"
    ).fetchone()
    critic_running = conn.execute(
        "SELECT id FROM agent_tasks WHERE executor = 'aiva_critic' AND (bot_id IS NULL OR bot_id = '') AND status = 'running' LIMIT 1"
    ).fetchone()
    critic_awaiting = conn.execute(
        "SELECT id FROM agent_tasks WHERE executor = 'aiva_critic' AND (bot_id IS NULL OR bot_id = '') AND status = 'awaiting_approval' LIMIT 1"
    ).fetchone()
    any_bot_active = conn.execute(
        "SELECT id FROM agent_tasks WHERE bot_id IS NOT NULL AND bot_id != '' AND status IN ('running', 'awaiting_approval') LIMIT 1"
    ).fetchone()
    # Any AIVA role (incl. Desktop Chief or custom bot) actively working proves the shared LLM server is reachable
    effective_server_reachable = bool(
        aiva_server_reachable
        or aiva_running
        or aiva_awaiting
        or qa_running
        or qa_awaiting
        or critic_running
        or critic_awaiting
        or chief_running
        or any_bot_active
    )
    if aiva_awaiting:
        aiva_status = "awaiting_approval"
        aiva_task_id = aiva_awaiting[0]
    elif aiva_err:
        # Connection errors (ETIMEDOUT / ECONNRESET) override running retries immediately
        aiva_status = "error"
        aiva_task_id = aiva_running[0] if aiva_running else None
    elif aiva_running:
        aiva_status = "working"
        aiva_task_id = aiva_running[0]
    elif not effective_server_reachable:
        aiva_status = "offline"
        aiva_task_id = None
    else:
        aiva_status = "idle"
        aiva_task_id = None
        existing_fallback = None  # Clear fallback automatically once AIVA is back online

    # Metadata-Only privacy: plan/focus text may echo private project work — persist whitelist labels only
    if privacy_cfg is not None and (mission_focus or mission_steps):
        probe = " ".join(
            [mission_focus or ""] + [str(s.get("title") or "") for s in (mission_steps or [])]
        )
        mission_private, mission_project = is_private_target(privacy_cfg, None, probe)
        if mission_private:
            mission_focus = f"[{mission_project}] Metadata-Only Mode"
            mission_steps = [
                {"title": f"[{mission_project}] Metadata-Only Mode", "status": s.get("status", "pending")}
                for s in (mission_steps or [])
            ]
    ag_metrics: Dict[str, object] = {
        "ram_used_pct": ram_pct,
        "rule_alerts_count": alerts_count,
        "conversation_id": conv_id,
    }
    if mission_steps:
        ag_metrics["mission_steps"] = mission_steps
    if mission_focus:
        ag_metrics["mission_focus"] = mission_focus
    conn.execute(
        """INSERT INTO agent_heartbeats (agent_name, status, current_task_id, metrics, last_seen_at)
           VALUES ('antigravity', ?, ?, ?, ?)
           ON CONFLICT(agent_name) DO UPDATE SET status=excluded.status, current_task_id=excluded.current_task_id, metrics=excluded.metrics, last_seen_at=excluded.last_seen_at""",
        (
            ag_status,
            ag_task_id,
            json.dumps(ag_metrics, ensure_ascii=False),
            now,
        ),
    )
    aiva_metrics: Dict[str, object] = {
        "ram_used_pct": ram_pct,
        "active_pid": active_pid,
        "rule_alerts_count": alerts_count,
        "server_reachable": effective_server_reachable,
        "server_url": load_aiva_base_url(),
    }
    if aiva_err:
        aiva_metrics["last_error"] = aiva_err
    elif not effective_server_reachable and aiva_server_detail:
        aiva_metrics["last_error"] = aiva_server_detail
    if existing_fallback:
        aiva_metrics["fallback_mode"] = existing_fallback
    conn.execute(
        """INSERT INTO agent_heartbeats (agent_name, status, current_task_id, metrics, last_seen_at)
           VALUES ('aiva', ?, ?, ?, ?)
           ON CONFLICT(agent_name) DO UPDATE SET status=excluded.status, current_task_id=excluded.current_task_id, metrics=excluded.metrics, last_seen_at=excluded.last_seen_at""",
        (
            aiva_status,
            aiva_task_id,
            json.dumps(aiva_metrics, ensure_ascii=False),
            now,
        ),
    )

    # Track 3rd Engineer: AIVA #2 (QA / Auditor)
    if qa_awaiting:
        qa_status, qa_task_id = "awaiting_approval", qa_awaiting[0]
    elif qa_err and qa_running:
        qa_status, qa_task_id = "error", qa_running[0]
    elif qa_running:
        qa_status, qa_task_id = "working", qa_running[0]
    elif not effective_server_reachable:
        qa_status, qa_task_id = "offline", None
    else:
        qa_status, qa_task_id = "idle", None

    qa_metrics = {k: v for k, v in aiva_metrics.items() if k not in ("last_error", "fallback_mode")}
    if qa_err:
        qa_metrics["last_error"] = qa_err
    elif not effective_server_reachable and aiva_server_detail:
        qa_metrics["last_error"] = aiva_server_detail
    conn.execute(
        """INSERT INTO agent_heartbeats (agent_name, status, current_task_id, metrics, last_seen_at)
           VALUES ('aiva_qa', ?, ?, ?, ?)
           ON CONFLICT(agent_name) DO UPDATE SET status=excluded.status, current_task_id=excluded.current_task_id, metrics=excluded.metrics, last_seen_at=excluded.last_seen_at""",
        (
            qa_status,
            qa_task_id,
            json.dumps(qa_metrics, ensure_ascii=False),
            now,
        ),
    )
    # Track 4th Engineer: AIVA #3 (Critic / 2nd Opinion)
    if critic_awaiting:
        critic_status, critic_task_id = "awaiting_approval", critic_awaiting[0]
    elif critic_err and critic_running:
        critic_status, critic_task_id = "error", critic_running[0]
    elif critic_running:
        critic_status, critic_task_id = "working", critic_running[0]
    elif not effective_server_reachable:
        critic_status, critic_task_id = "offline", None
    else:
        critic_status, critic_task_id = "idle", None

    critic_metrics = {k: v for k, v in aiva_metrics.items() if k not in ("last_error", "fallback_mode")}
    if critic_err:
        critic_metrics["last_error"] = critic_err
    elif not effective_server_reachable and aiva_server_detail:
        critic_metrics["last_error"] = aiva_server_detail
    conn.execute(
        """INSERT INTO agent_heartbeats (agent_name, status, current_task_id, metrics, last_seen_at)
           VALUES ('aiva_critic', ?, ?, ?, ?)
           ON CONFLICT(agent_name) DO UPDATE SET status=excluded.status, current_task_id=excluded.current_task_id, metrics=excluded.metrics, last_seen_at=excluded.last_seen_at""",
        (
            critic_status,
            critic_task_id,
            json.dumps(critic_metrics, ensure_ascii=False),
            now,
        ),
    )
    # Track 5th Engineer: AIVA Chief (OpenCode Desktop, Monitor-Only — fed by OpenCodePoller snapshot)
    chief_state = chief or {}
    chief_cm = chief_state.get("chief_metrics") or {}
    if chief_state.get("chief_status") == "awaiting_desktop_input" or chief_cm.get("awaiting_desktop_input"):
        chief_status, chief_task_id = "awaiting_approval", chief_state.get("chief_task_id")
    elif chief_state.get("chief_status") == "working" or chief_running:
        chief_status = "working"
        chief_task_id = chief_state.get("chief_task_id") or (chief_running[0] if chief_running else None)
    elif not effective_server_reachable:
        chief_status, chief_task_id = "offline", None
    else:
        chief_status, chief_task_id = "idle", None
    chief_metrics: Dict[str, object] = {
        "ram_used_pct": ram_pct,
        "session_source": "opencode_desktop",
        "server_reachable": effective_server_reachable,
    }
    for _k in ("project_name", "activity_label", "is_private", "session_id", "awaiting_desktop_input"):
        if chief_cm.get(_k) is not None:
            chief_metrics[_k] = chief_cm[_k]
    conn.execute(
        """INSERT INTO agent_heartbeats (agent_name, status, current_task_id, metrics, last_seen_at)
           VALUES ('aiva_chief', ?, ?, ?, ?)
           ON CONFLICT(agent_name) DO UPDATE SET status=excluded.status, current_task_id=excluded.current_task_id, metrics=excluded.metrics, last_seen_at=excluded.last_seen_at""",
        (chief_status, chief_task_id, json.dumps(chief_metrics, ensure_ascii=False), now),
    )
    conn.commit()


def prune_old_rows(conn: sqlite3.Connection, max_tasks: int = 150, max_tel: int = 300) -> None:
    keep_task_sql = "SELECT id FROM agent_tasks ORDER BY started_at DESC LIMIT ?"
    # Clear FK references before deleting old agent_tasks rows
    conn.execute(
        f"UPDATE agent_heartbeats SET current_task_id = NULL WHERE current_task_id IS NOT NULL AND current_task_id NOT IN ({keep_task_sql})",
        (max_tasks,),
    )
    conn.execute(
        f"UPDATE agent_tasks SET parent_task_id = NULL WHERE parent_task_id IS NOT NULL AND parent_task_id NOT IN ({keep_task_sql})",
        (max_tasks,),
    )
    conn.execute(
        f"DELETE FROM agent_telemetry WHERE task_id IS NOT NULL AND task_id NOT IN ({keep_task_sql})",
        (max_tasks,),
    )
    conn.execute(
        """DELETE FROM agent_telemetry WHERE id NOT IN (
               SELECT id FROM agent_telemetry ORDER BY id DESC LIMIT ?
           )""",
        (max_tel,),
    )
    conn.execute(
        f"DELETE FROM agent_tasks WHERE id NOT IN ({keep_task_sql})",
        (max_tasks,),
    )
    conn.commit()


def run_collector(
    db_path: Path,
    rules_path: Path,
    brain_root: Path,
    opencode_db: Optional[Path] = None,
    privacy_config: Optional[Path] = None,
) -> None:
    conn = init_db(db_path)
    # Mark any stale running tasks from previous collector runs as completed and keep DB lean
    conn.execute(
        """UPDATE agent_tasks
           SET status = 'completed', finished_at = ?
           WHERE status = 'running'
              OR (status = 'awaiting_approval' AND (executor = 'antigravity' OR matched_rules LIKE '%IDE-ALLOW%'))""",
        (utc_now(),),
    )
    # Clean legacy misattributed AST-check rows without clobbering bot/poller file-inspection rows
    conn.execute(
        "UPDATE agent_tasks SET executor = 'antigravity' WHERE executor = 'aiva' AND id NOT LIKE 'oc-%' AND bot_id IS NULL AND title LIKE '%Verify PowerShell AST%'"
    )
    conn.execute(
        "DELETE FROM agent_telemetry WHERE source_agent = 'aiva' AND event_type = 'log_stream' AND (speech_summary LIKE '%Ready in%' OR speech_summary LIKE '%run-hud.mjs%' OR speech_summary LIKE '%Starting...%')"
    )
    conn.execute(
        "DELETE FROM agent_telemetry WHERE event_type = 'handoff' AND (speech_summary LIKE 'edit_file%' OR speech_summary LIKE 'read_file%' OR speech_summary LIKE '%Verify PowerShell AST%')"
    )
    prune_old_rows(conn)
    privacy_cfg = load_privacy_config(privacy_config) if privacy_config else load_privacy_config()
    tasks_scrubbed, telemetry_scrubbed = scrub_private_rows(conn, privacy_cfg)
    if tasks_scrubbed or telemetry_scrubbed:
        print(
            f"[agent-hud] Privacy scrub: sanitized {tasks_scrubbed} task(s), {telemetry_scrubbed} telemetry row(s)",
            flush=True,
        )
    rules = load_rules(rules_path)
    tailer = TranscriptTailer(conn, rules, privacy_cfg)
    poller = OpenCodePoller(conn, privacy_cfg, opencode_db or DEFAULT_OPENCODE_DB)
    chief_state: dict = {}

    current_file: Optional[Path] = None
    file_offset = 0
    is_initial_attach = True
    last_hb = 0.0
    last_poll = 0.0
    last_kill_check = 0.0
    last_aiva_health_check = 0.0
    aiva_server_reachable, aiva_server_detail = check_aiva_server_health()
    last_aiva_health_check = time.time()

    print(
        f"[agent-hud] Collector started | DB={db_path} | Rules={len(rules)} | AIVA_SERVER={'ONLINE' if aiva_server_reachable else 'OFFLINE'}",
        flush=True,
    )
    while True:
        try:
            latest = find_latest_transcript(brain_root)
            if latest and latest != current_file:
                if current_file is not None:
                    # Chat switched → the previous Antigravity conversation is over; close its orphaned tasks
                    closed = sweep_orphaned_ag_tasks(conn)
                    if closed:
                        print(f"[agent-hud] Chat switch: closed {closed} orphaned Antigravity task(s)", flush=True)
                    tailer.reset_mission()
                current_file = latest
                is_initial_attach = True
                # Start near tail (last 16 KB) on initial attach so UI shows recent activity without replaying huge history
                size = current_file.stat().st_size
                file_offset = max(0, size - 16384)
                if file_offset > 0:
                    with current_file.open("rb") as f:
                        f.seek(file_offset)
                        f.readline()  # align to next full line
                        file_offset = f.tell()
                print(f"[agent-hud] Watching transcript: {current_file}", flush=True)

            if current_file and current_file.exists():
                size = current_file.stat().st_size
                if size < file_offset:
                    file_offset = 0
                if size > file_offset:
                    with current_file.open("rb") as f:
                        f.seek(file_offset)
                        chunk = f.read(65536)
                        file_offset = f.tell()
                    if chunk:
                        tailer.feed_chunk(chunk.decode("utf-8", errors="replace"), live=not is_initial_attach)
                is_initial_attach = False

            tailer.check_pending_ide_approval()
            tailer.poll_task_logs()

            now_ts = time.time()
            if now_ts - last_poll >= 1.0:
                prev_roles = set(chief_state.get("active_roles") or [])
                chief_state = poller.poll()
                last_poll = now_ts
                new_roles = set(chief_state.get("active_roles") or []) - prev_roles
                if new_roles:
                    print(
                        f"[agent-hud] OpenCode Desktop working: {', '.join(sorted(new_roles))}",
                        flush=True,
                    )
            if now_ts - last_kill_check >= 1.0:
                process_kill_requests(conn)
                last_kill_check = now_ts

            if now_ts - last_aiva_health_check >= 60.0:
                aiva_server_reachable, aiva_server_detail = check_aiva_server_health()
                if aiva_server_reachable and tailer._aiva_conn_errors:
                    tailer._aiva_conn_errors.clear()
                last_aiva_health_check = now_ts

            if now_ts - last_hb >= 5.0:
                conv_id = current_file.parents[2].name if current_file else None
                ag_st = tailer._ag_status
                has_in_progress_step = any(
                    str(s.get("status") or "") == "in_progress"
                    for s in tailer._mission_steps
                )
                # Keep Antigravity working while thinking deeply (planner_idle flips to idle immediately when done)
                ag_idle_timeout = 180.0 if has_in_progress_step else 90.0
                if ag_st == "working" and (now_ts - tailer._last_ag_activity_ts) > ag_idle_timeout:
                    ag_st = "idle"
                    tailer._ag_status = "idle"
                swept = sweep_stale_running_tasks(
                    conn,
                    list_processes_by_name("opencode-cli.exe"),
                    pid_lookup_fn=get_process_name_by_pid,
                )
                if swept:
                    print(f"[agent-hud] Reaped {swept} stale AIVA task(s) with dead PIDs", flush=True)
                update_heartbeats(
                    conn,
                    tailer._rule_alerts_count,
                    conv_id,
                    ag_st,
                    tailer._awaiting_ide_task_id,
                    tailer._aiva_conn_errors.get("aiva"),
                    None,
                    aiva_server_reachable,
                    aiva_server_detail,
                    dict(tailer._aiva_conn_errors),
                    list(tailer._mission_steps),
                    tailer._mission_focus,
                    chief=chief_state,
                    privacy_cfg=privacy_cfg,
                )
                last_hb = now_ts

            time.sleep(0.5)
        except KeyboardInterrupt:
            print("[agent-hud] Collector stopped.", flush=True)
            break
        except Exception as exc:
            print(f"[agent-hud] Collector warning: {exc}", file=sys.stderr, flush=True)
            time.sleep(1.0)


def main() -> None:
    parser = argparse.ArgumentParser(description="Agent HUD Live Passive Collector")
    parser.add_argument("--db", type=Path, default=DEFAULT_DB)
    parser.add_argument("--rules", type=Path, default=DEFAULT_RULES)
    parser.add_argument("--brain-root", type=Path, default=DEFAULT_BRAIN_ROOT)
    parser.add_argument(
        "--opencode-db",
        type=Path,
        default=DEFAULT_OPENCODE_DB,
        help="OpenCode Desktop DB polled read-only for the AIVA Chief heartbeat",
    )
    parser.add_argument(
        "--privacy-config",
        type=Path,
        default=None,
        help="Privacy whitelist JSON (defaults to rules/privacy-config.json)",
    )
    args = parser.parse_args()
    run_collector(args.db, args.rules, args.brain_root, args.opencode_db, args.privacy_config)


if __name__ == "__main__":
    main()
