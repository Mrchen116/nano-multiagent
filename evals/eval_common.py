"""Shared Python utilities for offline Node-backed Personal Assistant evaluation suites.

Provides the thread-safe stdio JSON-lines worker client, model spec parsing, and
dedicated approval-reviewer model guard shared across evaluation suites (HALO,
TriggerBench, etc.).
"""

from __future__ import annotations

import json
import os
import select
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


class NodeWorkerClient:
    """Thread-safe stdio JSON-lines RPC client for a TypeScript evaluation worker."""

    def __init__(
        self,
        service_script: Path,
        cwd: Path,
        *,
        worker_name: str = "EvalWorker",
    ) -> None:
        self._worker_name = worker_name
        self._proc = subprocess.Popen(
            ["pnpm", "exec", "tsx", str(service_script)],
            cwd=str(cwd),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=sys.stderr,
            text=True,
            bufsize=1,
            start_new_session=True,
        )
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
            if timeout_s is not None:
                ready, _, _ = select.select([self._proc.stdout], [], [], timeout_s)
                if not ready:
                    raise TimeoutError(
                        f"{self._worker_name} timed out waiting for {op}"
                    )
            resp_line = self._proc.stdout.readline()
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
                and self._proc.stdin is not None
                and not self._proc.stdin.closed
            ):
                try:
                    self.request("shutdown", {}, timeout_s=2.0)
                except Exception:  # noqa: BLE001
                    pass
                try:
                    self._proc.stdin.close()
                except Exception:  # noqa: BLE001
                    pass
            if self._proc.poll() is None:
                try:
                    self._proc.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    pass
            if self._proc.poll() is None:
                try:
                    os.killpg(os.getpgid(self._proc.pid), signal.SIGTERM)
                except ProcessLookupError:
                    pass
                except Exception:  # noqa: BLE001
                    self._proc.terminate()
                try:
                    self._proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    try:
                        os.killpg(os.getpgid(self._proc.pid), signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    except Exception:  # noqa: BLE001
                        self._proc.kill()
        finally:
            try:
                if self._proc.stdout is not None:
                    self._proc.stdout.close()
            except Exception:  # noqa: BLE001
                pass
