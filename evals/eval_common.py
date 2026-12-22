"""Shared Python utilities for offline Node-backed Personal Assistant evaluation suites.

Provides the thread-safe stdio JSON-lines worker client, model spec parsing, and
dedicated approval-reviewer model guard shared across evaluation suites (HALO,
TriggerBench, etc.).
"""

from __future__ import annotations

import json
import os
import queue
import signal
import subprocess
import sys
import threading
import uuid
from pathlib import Path
from typing import Any

FORBIDDEN_REVIEWER_ALIASES = frozenset({"same", "inherit", "auto", "main", "default"})

# Canonical Nano evaluation defaults shared across PA evaluation suites.
# Candidate PA and LLM judge both default to gpt-6.2-sol @ high so runs match
# production PA capability and avoid silent downgrade to weaker models/efforts.
DEFAULT_EVAL_CANDIDATE_MODEL = "codexOAuth:gpt-6.2-sol"
DEFAULT_EVAL_REASONING_EFFORT = "high"
DEFAULT_EVAL_JUDGE_MODEL = "codexOAuth:gpt-6.2-sol"
DEFAULT_EVAL_JUDGE_REASONING_EFFORT = "high"


def parse_model_spec(
    raw: str, *, default_provider: str = "halo-eval"
) -> tuple[str, str]:
    """Strip common provider prefixes and normalize to `(provider, model_id)`.

    Args:
        raw: User-supplied model string, optionally prefixed with provider hint.
        default_provider: Provider alias expected by the sandbox provider patch.

    Returns:
        Tuple of `(provider, normalized_model_id)`.
    """
    cleaned = raw.strip()
    for prefix in (
        "openai-compatible:",
        "openai:",
        "anthropic:",
        "halo-eval:",
        "pa-eval:",
    ):
        if cleaned.startswith(prefix):
            return default_provider, cleaned[len(prefix) :].strip()
    return default_provider, cleaned


def resolve_approval_reviewer_model(explicit: str, base_url: str) -> str:
    """Resolve the dedicated approval/disclosure reviewer model.

    Never falls back to the evaluated main agent model: defaults to production
    ``gpt-6-luna`` (with ``codexOAuth:`` prefix outside direct OpenAI endpoints).

    Args:
        explicit: Explicit ``--approval-reviewer-model`` override or empty string.
        base_url: Model API base URL used to select default routing prefix.

    Returns:
        Resolved approval reviewer model identifier.
    """
    cleaned = explicit.strip()
    if cleaned:
        if cleaned.casefold() in FORBIDDEN_REVIEWER_ALIASES:
            raise ValueError(
                f"Invalid --approval-reviewer-model={explicit!r}: "
                "approval reviewer must never follow --model; omit the flag for default "
                "gpt-6-luna or pass an explicit reviewer model ID."
            )
        return parse_model_spec(cleaned)[1]
    if "api.openai.com" in base_url.lower():
        return "gpt-6-luna"
    return "codexOAuth:gpt-6-luna"


class _WindowsWorkerJob:
    """Keep a handle to this worker's descendants even after the leader exits."""

    def __init__(self, proc: subprocess.Popen[str]) -> None:
        import ctypes

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.CreateJobObjectW.restype = ctypes.c_void_p
        self._kernel = kernel
        self._handle = ctypes.c_void_p(kernel.CreateJobObjectW(None, None))
        if not self._handle:
            raise ctypes.WinError(ctypes.get_last_error())
        if not kernel.AssignProcessToJobObject(
            self._handle, ctypes.c_void_p(int(proc._handle))
        ):
            error = ctypes.get_last_error()
            kernel.CloseHandle(self._handle)
            raise ctypes.WinError(error)

    def close(self) -> None:
        import ctypes

        try:
            if not self._kernel.TerminateJobObject(self._handle, 1):
                raise ctypes.WinError(ctypes.get_last_error())
        finally:
            self._kernel.CloseHandle(self._handle)


class WorkerProcess:
    """Local TypeScript worker with bounded line reads on both pipes and POSIX fds."""

    def __init__(
        self, service_script: Path, cwd: Path, *, env: dict[str, str] | None = None
    ) -> None:
        # Do not launch pnpm.cmd via a shell. Resolve tsx from this checkout.
        command = ["pnpm", "exec", "tsx"]
        if os.name == "nt":
            # Block before tsx or the service can spawn children outside our job.
            gate = "import {readSync} from 'node:fs';if(!readSync(0,Buffer.alloc(1),0,1,null))process.exit(1)"
            command = [
                "node",
                "--import",
                "data:text/javascript," + gate,
                "--import",
                "tsx",
            ]
        self._proc = subprocess.Popen(
            [*command, str(service_script)],
            cwd=str(cwd),
            env=env,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=sys.stderr,
            encoding="utf-8",
            bufsize=1,
            start_new_session=os.name != "nt",
        )
        self._finished = False
        if os.name == "nt":
            try:
                self._job = _WindowsWorkerJob(self._proc)
                assert self._proc.stdin is not None
                self._proc.stdin.write("1")
                self._proc.stdin.flush()
            except BaseException:
                self._proc.kill()
                self._proc.wait()
                if hasattr(self, "_job"):
                    self._job.close()
                raise
        # select on Windows cannot wait on anonymous pipes. A single reader also
        # bounds a partial line and keeps shutdown from racing a second readline.
        self._lines: queue.SimpleQueue[str] = queue.SimpleQueue()
        self._reader = threading.Thread(target=self._read_lines, daemon=True)
        self._reader.start()

    def _read_lines(self) -> None:
        assert self._proc.stdout is not None
        try:
            for line in self._proc.stdout:
                self._lines.put(line)
        finally:
            self._lines.put("")

    def _readline(self, timeout_s: float | None) -> str:
        try:
            return self._lines.get(timeout=timeout_s)
        except queue.Empty as error:
            raise TimeoutError("Worker reply timed out") from error

    def _finish(self, grace: float) -> None:
        if self._finished:
            return
        self._finished = True
        proc = self._proc
        if proc.stdin is not None and not proc.stdin.closed:
            try:
                proc.stdin.close()
            except BrokenPipeError:
                pass
        try:
            proc.wait(timeout=grace)
        except subprocess.TimeoutExpired:
            if os.name != "nt":
                try:
                    os.killpg(proc.pid, signal.SIGTERM)
                    proc.wait(timeout=3)
                except (ProcessLookupError, subprocess.TimeoutExpired):
                    pass
        finally:
            # The leader can exit before its child. Keep using the group created
            # at launch, never try to rediscover ownership from a dead PID.
            if os.name == "nt":
                self._job.close()
            else:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            proc.wait(timeout=3)
        self._reader.join(timeout=2)
        if proc.stdout is not None and not self._reader.is_alive():
            proc.stdout.close()


class NodeWorkerClient(WorkerProcess):
    """Thread-safe stdio JSON-lines RPC client for a TypeScript evaluation worker."""

    def __init__(
        self,
        service_script: Path,
        cwd: Path,
        *,
        worker_name: str = "EvalWorker",
    ) -> None:
        super().__init__(service_script, cwd)
        self._worker_name = worker_name
        self._lock = threading.Lock()
        self._closed = False

    def request(
        self, op: str, payload: dict[str, Any], *, timeout_s: float | None = None
    ) -> dict[str, Any]:
        """Send one JSON-lines RPC request and wait for its correlated response.

        Args:
            op: Worker operation name.
            payload: JSON-serializable request body.
            timeout_s: Optional read timeout in seconds.

        Returns:
            Result dictionary returned by the worker.
        """
        req_id = str(uuid.uuid4())
        line = json.dumps(
            {"id": req_id, "op": op, "payload": payload}, ensure_ascii=False
        )
        with self._lock:
            assert self._proc.stdin is not None and self._proc.stdout is not None
            self._proc.stdin.write(line + "\n")
            self._proc.stdin.flush()
            try:
                resp_line = self._readline(timeout_s)
            except TimeoutError as error:
                raise TimeoutError(
                    f"{self._worker_name} timed out waiting for {op}"
                ) from error
        if not resp_line:
            raise RuntimeError(f"{self._worker_name} exited unexpectedly")
        resp = json.loads(resp_line)
        if resp.get("id") != req_id:
            raise RuntimeError(f"{self._worker_name} returned a mismatched request id")
        if not resp.get("ok"):
            raise RuntimeError(resp.get("error", "Unknown worker error"))
        return dict(resp.get("result") or {})

    def close(self) -> None:
        """Gracefully shut down the worker subprocess group without leaving orphans."""
        if self._closed:
            return
        self._closed = True
        try:
            if (
                self._proc.poll() is None
                and self._proc.stdin
                and not self._proc.stdin.closed
            ):
                self.request("shutdown", {}, timeout_s=2.0)
        except (OSError, RuntimeError, ValueError):
            pass
        finally:
            self._finish(2)
