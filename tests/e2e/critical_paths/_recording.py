"""Shared recording-provider stack and wire inspection for deterministic E2E."""

from __future__ import annotations

import json
import os
import re
import socket
import subprocess
import sys
import time
from collections.abc import Callable, Iterator, Mapping
from contextlib import ExitStack, contextmanager
from functools import partial
from dataclasses import dataclass
from pathlib import Path

import httpx
import pytest
import yaml

from ._im_client import IMClient
from .conftest import E2EStack, _dump_logs, _parse_ports_env, _selected_llm_model

_REPO_ROOT = Path(__file__).resolve().parents[3]
_E2E_UP = _REPO_ROOT / "scripts" / "e2e-up.sh"
_E2E_DOWN = _REPO_ROOT / "scripts" / "e2e-down.sh"
_FREE_PORTS = _REPO_ROOT / "scripts" / "free-ports.sh"
_FIXTURE_DIR = _REPO_ROOT / "scripts" / "fixtures"
_RECORDING_STUB = _FIXTURE_DIR / "anthropic_sse_ok_recording.py"
_E2E_CONFIG = _REPO_ROOT / "config" / "e2e" / "gateway.yaml"


@dataclass
class StubLLMStack(E2EStack):
    """带 recording stub 的真进程栈。"""

    record_path: str
    stub_port: int

    def agent_home(self, agent_id: str) -> Path:
        """Return the isolated owner directory shared by role and heartbeat storage."""
        return Path(self.wt_dir) / ".gateway-owner" / "agents" / agent_id


def _message_blob(request: dict) -> str:
    """把 Anthropic /messages 请求里的可见文本拼成可搜索字符串。"""
    parts: list[str] = []
    for message in request.get("messages") or []:
        content = message.get("content")
        if isinstance(content, str):
            parts.append(content)
            continue
        if isinstance(content, list):
            for block in content:
                if isinstance(block, dict):
                    text = block.get("text")
                    if isinstance(text, str):
                        parts.append(text)
                elif isinstance(block, str):
                    parts.append(block)
    return "\n".join(parts)


def _current_role_content(request: dict) -> str:
    """Read the last role update; earlier role context remains in chat history."""
    roles = re.findall(
        r"<role_content>\n(.*?)\n</role_content>", _message_blob(request), re.S
    )
    assert roles, "request has no saved ROLE context"
    return roles[-1]


def _tool_names(request: dict) -> set[str]:
    names: set[str] = set()
    for tool in request.get("tools") or []:
        if isinstance(tool, dict) and isinstance(tool.get("name"), str):
            names.add(tool["name"])
    return names


def _system_blob(request: dict) -> str:
    """Flatten the Anthropic request's stable system content."""
    system = request.get("system")
    if isinstance(system, str):
        return system
    if not isinstance(system, list):
        return ""
    parts: list[str] = []
    for block in system:
        if isinstance(block, str):
            parts.append(block)
        elif isinstance(block, dict) and isinstance(block.get("text"), str):
            parts.append(block["text"])
    return "\n".join(parts)


def _load_records(path: Path) -> list[dict]:
    if not path.exists():
        return []
    out: list[dict] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        out.append(json.loads(line))
    return out


def _wait_records(path: Path, minimum: int, *, timeout: float = 60.0) -> list[dict]:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        records = _load_records(path)
        if len(records) >= minimum:
            return records
        time.sleep(0.2)
    records = _load_records(path)
    raise AssertionError(
        f"expected ≥{minimum} LLM requests within {timeout}s; got {len(records)}"
    )


def _rewrite_llm_to_stub(
    src: Path,
    dst: Path,
    stub_url: str,
    *,
    provider_name: str | None = None,
    context_window: int | None = None,
    peer_role: str | None = None,
) -> None:
    cfg = yaml.safe_load(src.read_text(encoding="utf-8"))
    llm = cfg.setdefault("llm", {})
    providers = llm.get("providers") or []
    if not providers:
        raise AssertionError(f"{src} has no llm.providers")
    for provider in providers:
        provider["base_url"] = stub_url
        if provider_name is not None:
            provider["name"] = provider_name
    # 去掉 thinking 附加体:stub 不需要,且部分模型附加项会改变请求形状。
    for provider in providers:
        for model in provider.get("models") or []:
            model.pop("extra_request_body", None)
            if context_window is not None:
                model["context_window"] = context_window
    # Background knowledge/task work is unrelated to these bounded protocol cases.
    for agent in cfg.get("agents", []):
        if peer_role and agent["agent_id"] == "e2e-peer":
            agent["initial_role"] = peer_role
            agent["tool_allowlist"] = ["download_attachment", "read"]
        agent.setdefault("features", {}).update(
            memory_curation=False,
            skill_creation=False,
            task_graph=False,
            intelligent_ui=False,
            cron_scheduling=False,
            heartbeat=False,
        )
    dst.write_text(
        yaml.safe_dump(cfg, allow_unicode=True, sort_keys=False),
        encoding="utf-8",
    )


def _read_pid(path: Path) -> int | None:
    if not path.is_file():
        return None
    return int(path.read_text(encoding="utf-8").strip())


def _wait_port_closed(port: int, *, timeout: float = 5.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                pass
        except OSError:
            return
        time.sleep(0.1)
    raise AssertionError(f"fixture teardown left port {port} listening")


def _wait_process_gone(pid: int, *, timeout: float = 5.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            waited_pid, _ = os.waitpid(pid, os.WNOHANG)
            if waited_pid == pid:
                return
        except ChildProcessError:
            pass
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return
        time.sleep(0.1)
    raise AssertionError(f"fixture teardown left process {pid} alive")


def _stop_stub(stub_proc: subprocess.Popen[str]) -> None:
    if stub_proc.poll() is None:
        stub_proc.terminate()
        try:
            stub_proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            stub_proc.kill()
            stub_proc.wait(timeout=5)


def _cleanup_stub_stack(
    wt_dir: Path,
    stub_proc: subprocess.Popen[str],
    *,
    preserve_logs: bool,
) -> subprocess.CompletedProcess[str]:
    """Stop a partially or fully started stack and reap its LLM stub."""
    if preserve_logs:
        _dump_logs(wt_dir)
    try:
        return subprocess.run(
            ["bash", str(_E2E_DOWN), "--wt", str(wt_dir)],
            cwd=str(_REPO_ROOT),
            capture_output=True,
            text=True,
        )
    finally:
        _stop_stub(stub_proc)


def _free_stub_port() -> int:
    return int(subprocess.check_output([str(_FREE_PORTS), "1"], text=True).split()[0])


def _wait_stub(stub_proc: subprocess.Popen[str], port: int, label: str) -> None:
    # stub 就绪探活:端口可连即可(它只处理 POST)。
    deadline = time.monotonic() + 5.0
    while time.monotonic() < deadline:
        if stub_proc.poll() is not None:
            err = stub_proc.stderr.read() if stub_proc.stderr else ""
            pytest.fail(f"{label} stub exited early: {err}")
        try:
            with httpx.Client(timeout=0.3) as probe:
                # GET 会 501,但证明端口已 listen。
                probe.get(f"http://127.0.0.1:{port}/")
            return
        except httpx.HTTPError:
            time.sleep(0.05)
    stub_proc.kill()
    pytest.fail(f"{label} stub did not listen in time")


def _start_stack(wt_dir: Path, config: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(_E2E_UP), "--wt", str(wt_dir), "--main-config", str(config)],
        cwd=_REPO_ROOT,
        capture_output=True,
        text=True,
        env={
            **os.environ,
            "PATH": f"{Path(sys.executable).parent}:{os.environ.get('PATH', '')}",
        },
    )


def _stack_metadata(wt_dir: Path, record_path: Path, stub_port: int) -> StubLLMStack:
    values = _parse_ports_env(wt_dir / ".e2e-ports.env")
    return StubLLMStack(
        im_url=values["IM_URL"],
        im_port=values["IM_PORT"],
        node_id=values.get("NODE_ID", ""),
        wt_dir=str(wt_dir),
        llm_model=_selected_llm_model(wt_dir / ".gateway-config.yaml"),
        record_path=str(record_path),
        stub_port=stub_port,
    )


@contextmanager
def _running_recording_stack(
    script: Path,
    record_path: Path,
    stub_port: int,
    config: Path,
    write_config: Callable[[Path, str], None],
    *,
    label: str = "recording",
    extra_env: Mapping[str, str] | None = None,
    verify_teardown: bool = True,
) -> Iterator[StubLLMStack]:
    wt_dir = config.parent / "stack"
    with ExitStack() as resources:
        stub_proc = resources.enter_context(
            subprocess.Popen(
                [sys.executable, str(script), str(stub_port)],
                env={
                    **os.environ,
                    "NANO_FIXTURE_RECORD_PATH": str(record_path),
                    **(extra_env or {}),
                },
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
            )
        )
        resources.callback(_stop_stub, stub_proc)
        _wait_stub(stub_proc, stub_port, label)
        write_config(config, f"http://127.0.0.1:{stub_port}")
        wt_dir.mkdir()

        try:
            up = _start_stack(wt_dir, config)
            if up.returncode == 0:
                stack = _stack_metadata(wt_dir, record_path, stub_port)
        except BaseException:
            _cleanup_stub_stack(wt_dir, stub_proc, preserve_logs=True)
            raise
        if up.returncode != 0:
            down = _cleanup_stub_stack(wt_dir, stub_proc, preserve_logs=True)
            message = f"e2e-up.sh failed (rc={up.returncode}):\n"
            if verify_teardown:
                pytest.fail(
                    f"{message}--- stdout ---\n{up.stdout}\n--- stderr ---\n{up.stderr}\n"
                    f"--- teardown stderr ---\n{down.stderr}"
                )
            pytest.fail(f"{message}{up.stdout}\n{up.stderr}")

        try:
            yield stack
        finally:
            if verify_teardown:
                gateway_pid = _read_pid(wt_dir / ".gateway.pid")
                im_pid = _read_pid(wt_dir / ".im.pid")
            down = _cleanup_stub_stack(wt_dir, stub_proc, preserve_logs=False)
            if verify_teardown:
                assert down.returncode == 0, down.stderr
                for pid in (gateway_pid, im_pid):
                    if pid is None:
                        continue
                    _wait_process_gone(pid)
                _wait_port_closed(int(stack.im_port))
                _wait_port_closed(stack.stub_port)
                for generated in (".gateway.pid", ".im.pid"):
                    assert not (wt_dir / generated).exists(), (
                        f"fixture teardown left PID: {generated}"
                    )
                # Runtime configuration and evidence remain available for diagnosis/restart.
                assert (wt_dir / ".gateway-config.yaml").exists()


@pytest.fixture
def stub_llm_stack(
    tmp_path: Path, request: pytest.FixtureRequest
) -> Iterator[StubLLMStack]:
    """起 recording Anthropic stub + 真 IM/Gateway;Gateway 的 llm 全指向 stub。"""
    assert _E2E_CONFIG.is_file(), f"repository E2E config missing: {_E2E_CONFIG}"

    stub_port = _free_stub_port()
    options = getattr(request, "param", {})
    if not isinstance(options, dict):
        raise ValueError("stub_llm_stack parameter must be a mapping")
    script_name = options.get("script", _RECORDING_STUB.name)
    if not isinstance(script_name, str) or Path(script_name).name != script_name:
        raise ValueError("stub fixture script must be a filename")
    recording_stub = _FIXTURE_DIR / script_name
    if not recording_stub.is_file():
        pytest.fail(f"missing fixture script: {recording_stub}")
    extra_env = options.get("env", {})
    if not isinstance(extra_env, Mapping):
        raise ValueError("stub fixture env must be a mapping")
    context_window = options.get("context_window")
    if context_window is not None and (
        not isinstance(context_window, int) or context_window <= 0
    ):
        raise ValueError("context_window must be a positive integer")
    provider_name = options.get("provider")
    if provider_name is not None and provider_name not in {
        "anthropic",
        "openai_compat",
    }:
        raise ValueError("provider must be anthropic or openai_compat")
    start_usage = options.get("message_start_usage")
    delta_usage = options.get("message_delta_usage")
    if start_usage is not None and not isinstance(start_usage, dict):
        raise ValueError("message_start_usage must be a mapping")
    if delta_usage is not None and not isinstance(delta_usage, dict):
        raise ValueError("message_delta_usage must be a mapping")
    stub_env = {str(key): str(value) for key, value in extra_env.items()}
    if start_usage is not None:
        stub_env["NANO_FIXTURE_MESSAGE_START_USAGE"] = json.dumps(start_usage)
    if delta_usage is not None:
        stub_env["NANO_FIXTURE_MESSAGE_DELTA_USAGE"] = json.dumps(delta_usage)
    with _running_recording_stack(
        recording_stub,
        tmp_path / "llm-requests.jsonl",
        stub_port,
        tmp_path / "main-config-stubbed.yaml",
        partial(
            _rewrite_llm_to_stub,
            _E2E_CONFIG,
            provider_name=provider_name,
            context_window=context_window,
            peer_role=options.get("peer_role"),
        ),
        extra_env=stub_env,
    ) as stack:
        yield stack


@pytest.fixture
def stub_im_user(stub_llm_stack: StubLLMStack) -> Iterator[IMClient]:
    client = IMClient(stub_llm_stack.im_url)
    client.register_or_login("nano", "nano1234", display_name="Test User")
    yield client
    client.close()
