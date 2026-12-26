"""Unit tests for Crewden Desktop archive graph closure, commit normalization, and Inno Setup contract."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]


def _load_module(name: str, rel_path: str):
    path = ROOT / rel_path
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_normalize_commit_sha_resolves_short_sha_and_rejects_invalid_ref() -> None:
    bda = _load_module("build_desktop_archives", "scripts/build-desktop-archives.py")
    full_head = bda.normalize_commit_sha("HEAD", ROOT)
    assert len(full_head) == 40
    assert full_head == full_head.lower()

    short_head = full_head[:9]
    assert bda.normalize_commit_sha(short_head, ROOT) == full_head

    with pytest.raises(ValueError, match="Invalid --source-commit"):
        bda.normalize_commit_sha("not-a-valid-git-commit-ref-999999", ROOT)


def test_origin_and_release_base_security_rules() -> None:
    bda = _load_module("build_desktop_archives", "scripts/build-desktop-archives.py")

    assert bda.normalize_im_origin("https://im.crewden.work/") == (
        "https://im.crewden.work",
        "https",
    )
    assert bda.normalize_im_origin("http://10.24.8.15:8011") == (
        "http://10.24.8.15:8011",
        "private_http",
    )
    assert bda.normalize_im_origin("http://crewden-box.local:8011") == (
        "http://crewden-box.local:8011",
        "private_http",
    )
    assert bda.normalize_im_origin("http://127.0.0.1:18080") == (
        "http://127.0.0.1:18080",
        "loopback_http",
    )

    for bad_origin in (
        "http://im.crewden.work",
        "http://sub.crewden.work:8080",
        "http://10.evil.com",
        "http://192.168.evil.com",
        "http://100.64.0.1:8011",
        "https://im.crewden.work/subpath",
    ):
        with pytest.raises(ValueError):
            bda.normalize_im_origin(bad_origin)

    assert bda.normalize_release_base_url("http://10.24.8.15:9000/releases") == (
        "http://10.24.8.15:9000/releases/",
        "private_http",
    )
    with pytest.raises(ValueError):
        bda.normalize_release_base_url("http://im.crewden.work/releases")
    with pytest.raises(ValueError):
        bda.normalize_release_base_url("http://10.evil.com/releases")


def test_build_graph_closes_multi_version_hoists_and_dsh_web_zod_edge() -> None:
    bda = _load_module("build_desktop_archives", "scripts/build-desktop-archives.py")
    bwa = _load_module("build_windows_archives", "scripts/build-windows-archives.py")

    for graph_fn in (lambda: bda.build_graph(set()), bwa.build_graph):
        _app, runtime, groups = graph_fn()
        deps = json.loads(runtime["dependencies.json"].decode("utf-8"))

        visited_pkg_names = {label.rsplit("@", 1)[0] for label in groups.values()}
        missing_hoists = [
            pkg for pkg in visited_pkg_names if f"p/node_modules/{pkg}" not in deps
        ]
        assert missing_hoists == [], f"Missing fallback hoists: {missing_hoists}"
        assert "p/node_modules/zod" in deps

        dsh_web_prefixes = [
            prefix
            for prefix, label in groups.items()
            if label.startswith("@deepseek-ai/dsh-web@")
        ]
        assert dsh_web_prefixes, "Expected @deepseek-ai/dsh-web in runtime graph"
        for prefix in dsh_web_prefixes:
            assert deps.get(f"{prefix}/node_modules/zod") == deps["p/node_modules/zod"]


def test_inno_setup_manifest_defines_default_checked_desktop_shortcut_and_close_apps() -> (
    None
):
    iss_text = (ROOT / "packaging/desktop/windows/CrewdenDesktop.iss").read_text(
        encoding="utf-8"
    )
    assert "CloseApplications=yes" in iss_text
    assert "AppMutex=" not in iss_text
    assert "function PrepareToInstall" in iss_text
    assert '#include "WindowsHostArgs.generated.iss"' in iss_text
    assert "PrepareOverwriteHostArgs(InstalledExe, DesktopHome(''))" in iss_text
    host_args = (
        ROOT / "packaging/desktop/windows/WindowsHostArgs.generated.iss"
    ).read_text()
    assert "Result := 'prepare-overwrite'" in host_args
    assert 'Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"' in iss_text
    # Must be checked by default (no `unchecked` flag on desktopicon task).
    task_lines = [
        line for line in iss_text.splitlines() if 'Name: "desktopicon"' in line
    ]
    assert len(task_lines) == 1
    assert "unchecked" not in task_lines[0].lower()
    assert 'Name: "{userdesktop}\\Crewden Desktop"' in iss_text
    assert "Tasks: desktopicon" in iss_text
    assert 'Name: "{userprograms}\\Crewden Desktop"' in iss_text
    assert not any(
        "postinstall" in line.lower()
        for line in iss_text.splitlines()
        if line.startswith("Filename:")
    )
    assert "安装后连接此 IM" in iss_text


def test_desktop_smoke_scripts_wait_for_seed_ready_flag_in_host_state() -> None:
    mac_wf = (ROOT / "packaging/desktop/macos/mac-candidate.sh").read_text(
        encoding="utf-8"
    )
    win_smoke = (ROOT / "packaging/desktop/windows/smoke.ps1").read_text(
        encoding="utf-8"
    )
    mac_smoke = (ROOT / "packaging/desktop/macos/smoke.sh").read_text(encoding="utf-8")
    assert 'data.get("ready") is True' in mac_wf
    assert 'if [ -f "$ISO_ROOT/desktop/host-state.json" ]; then break; fi' not in mac_wf
    assert 'runtime/layout.mjs" verify "$ISO_ROOT/desktop/versions/$SHA"' in mac_wf
    assert 'runtime/layout.mjs" verify "$ISO_ROOT/desktop/versions/$SHA"' in mac_smoke
    assert "if ($status.seed_error) { throw" in win_smoke
    assert "if ($status.solo_startup_error) { throw" in win_smoke
    assert "if ($status.ready) { break }" in win_smoke
    assert (
        r'& $bundledNode "$versionRoot\runtime\layout.mjs" verify $versionRoot'
        in win_smoke
    )


def test_private_versioned_asset_base_preserves_flat_and_official_layouts() -> None:
    builder = _load_module(
        "build_desktop_archives", "scripts/build-desktop-archives.py"
    )
    trust = "http://192.168.1.10/downloads/"
    tag = "v2.3.0"
    assert builder.desktop_asset_base(trust, tag, True) == trust + tag + "/"
    assert builder.desktop_asset_base(trust, tag, False) == trust
    assert (
        builder.desktop_asset_base(None, tag, False)
        == "https://github.com/Mrchen116/nano-multiagent/releases/download/v2.3.0/"
    )
    with pytest.raises(ValueError, match="base-url"):
        builder.desktop_asset_base(None, tag, True)


def test_desktop_shell_protocol_versions() -> None:
    builder = _load_module(
        "build_desktop_archives", "scripts/build-desktop-archives.py"
    )
    graph = _load_module("desktop_archive_graph", "scripts/desktop_archive_graph.py")
    spec = json.loads(
        (ROOT / "packages/product-contracts/src/desktop-shell-protocol.json").read_text(
            encoding="utf-8"
        )
    )
    mac_proto = spec["platforms"]["desktop-darwin-arm64"]["shell_protocol"]
    win_proto = spec["platforms"]["desktop-win32-x64"]["shell_protocol"]
    assert mac_proto == 7
    assert win_proto == 8
    assert (
        builder.PLATFORM_CONFIG["desktop-darwin-arm64"]["shell_protocol"] == mac_proto
    )
    assert builder.PLATFORM_CONFIG["desktop-win32-x64"]["shell_protocol"] == win_proto
    generated_local = (ROOT / "apps/desktop/src/generated_desktop_local.rs").read_text(
        encoding="utf-8"
    )
    assert (
        f'pub const CURRENT_DESKTOP_SHELL_PROTOCOL: u64 = if cfg!(target_os = "windows") {{ {win_proto} }} else {{ {mac_proto} }};'
        in generated_local
    )
    tracked = graph.tracked_release_assets(ROOT)
    assert "apps/im-server/assets/install.sh" in tracked


def test_usage_distribution_defaults_require_explicit_safe_receiver() -> None:
    bda = _load_module("build_desktop_archives", "scripts/build-desktop-archives.py")
    defaults = bda.usage_distribution_defaults
    assert defaults("", "official", False, "") == {}
    url = "https://stats.example.test/im/v1/usage/ingest"
    assert defaults(url, "internal-beta", False, "write-only") == {
        "usage_receiver_url": url,
        "usage_channel": "internal-beta",
        "usage_allow_private_http": False,
        "usage_write_token": "write-only",
    }
    for address in (
        "",
        "http://example.test/im/v1/usage/ingest",
        "https://stats.example.test/invalid",
        "https://user:secret@example.test/im/v1/usage/ingest",
        url + "?token=x",
        url + "#fragment",
    ):
        with pytest.raises(ValueError):
            defaults(address, "official", True, "write-only")
    for token in ("", " ", "line\nbreak", "x" * 513):
        with pytest.raises(ValueError):
            defaults(url, "official", False, token)
    private = "http://10.0.0.2:8011/im/v1/usage/ingest"
    with pytest.raises(ValueError):
        defaults(private, "internal", False, "write-only")
    assert defaults(private, "internal", True, "write-only")["usage_allow_private_http"]
    with pytest.raises(ValueError):
        defaults(url, "private team name", False, "write-only")


def test_official_usage_metadata_cannot_include_a_private_policy(
    tmp_path: Path,
) -> None:
    candidate = _load_module("verify_usage", "packaging/desktop/verify-usage.py")
    builder = _load_module(
        "build_desktop_archives", "scripts/build-desktop-archives.py"
    )
    url = "https://stats.example.test/im/v1/usage/ingest"
    verify = candidate.verify
    verify(tmp_path, "", "")
    with pytest.raises(ValueError):
        verify(tmp_path, url, "fixture")
    policy = tmp_path / "desktop-defaults.json"
    defaults = builder.usage_distribution_defaults(url, "official", False, "fixture")
    policy.write_text(json.dumps(defaults))
    verify(tmp_path, url, "fixture")
    with pytest.raises(ValueError):
        verify(tmp_path, "", "")
    for key in (
        "default_im_origin",
        "trusted_release_base_url",
        "allow_private_http_release_base",
    ):
        policy.write_text(json.dumps({**defaults, key: "private"}))
        with pytest.raises(ValueError):
            verify(tmp_path, url, "fixture")


def test_windows_desktop_offers_location_only_for_first_install():
    setup = (ROOT / "packaging/desktop/windows/CrewdenDesktop.iss").read_text(
        encoding="utf-8"
    )
    assert "DisableDirPage=auto" in setup
    assert "UsePreviousAppDir=yes" in setup
    assert "DefaultDirName={localappdata}\\CrewdenDesktop\\bin" in setup
    assert "PrepareInstallHostArgs(" in setup
    assert "uninsdeletevalue" in setup
    assert "if ExitCode = 2 then begin" in setup
    assert "Result := CustomMessage('PathTooLong');" in setup
    assert "function NextButtonClick(CurPageID: Integer): Boolean;" in setup
    assert "CurPageID = wpSelectDir" in setup
    assert "LongPathsEnabled" in setup
    assert "en.PathTooLong=" in setup
    assert "zh.PathTooLong=" in setup


def test_windows_desktop_long_path_guard_and_manifest() -> None:
    import xml.etree.ElementTree as ET

    host_cs = (ROOT / "packaging/desktop/windows/DesktopGatewayHost.cs").read_text(
        encoding="utf-8"
    )
    assert "const int MaxLegacyInstallPathLength = 80;" in host_cs
    assert "const int ExitCodePathTooLong = 2;" in host_cs
    assert "LongPathsEnabled" in host_cs
    assert "ValidateInstallPathLength(rawDir, WindowsLongPathsEnabled());" in host_cs
    assert (
        "ValidateInstallPathLength(dir.FullName, WindowsLongPathsEnabled());" in host_cs
    )
    assert host_cs.index(
        "ValidateInstallPathLength(rawDir, WindowsLongPathsEnabled());"
    ) < host_cs.index("PrepareInstall(new DirectoryInfo(rawDir), acl);")
    assert (
        "if (ex is InstallPathTooLongException || ex is PathTooLongException)"
        in host_cs
    )

    build_rs = (ROOT / "apps/desktop/build.rs").read_text(encoding="utf-8")
    start = build_rs.index('<assembly xmlns="urn:schemas-microsoft-com:asm.v1"')
    end = build_rs.index("</assembly>") + len("</assembly>")
    manifest_xml = build_rs[start:end]
    root = ET.fromstring(manifest_xml)
    long_path_node = root.find(
        "{urn:schemas-microsoft-com:asm.v3}application/"
        "{urn:schemas-microsoft-com:asm.v3}windowsSettings/"
        "{http://schemas.microsoft.com/SMI/2016/WindowsSettings}longPathAware"
    )
    assert (
        long_path_node is not None and (long_path_node.text or "").strip() == "true"
    ), (
        f"Expected <longPathAware>true</longPathAware> under asm.v3 application/windowsSettings: {manifest_xml}"
    )
    assert any(
        elem.attrib.get("name") == "Microsoft.Windows.Common-Controls"
        for elem in root.iter()
    )


def test_inno_setup_uninstall_clears_startup_approved_run_when_owned() -> None:
    setup = (ROOT / "packaging/desktop/windows/CrewdenDesktop.iss").read_text(
        encoding="utf-8"
    )
    approved_delete = (
        "RegDeleteValue(HKCU, "
        "'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run', "
        "'CrewdenDesktop');"
    )
    assert setup.count(approved_delete) == 2
    assert "else if not RegValueExists(HKCU, RunKey, 'CrewdenDesktop') then" in setup


def test_attach_platform_runtime_and_host_requires_compiled_windows_gateway_host(
    tmp_path: Path,
) -> None:
    bda = _load_module("build_desktop_archives", "scripts/build-desktop-archives.py")
    node_root = tmp_path / "node"
    node_root.mkdir()

    mac_app: dict[str, object] = {}
    mac_runtime: dict[str, object] = {}
    bda.attach_platform_runtime_and_host(
        "desktop-darwin-arm64", mac_app, mac_runtime, node_root, tmp_path
    )
    assert mac_runtime["bin/node"] == node_root / "bin/node"
    assert "apps/node/lib/DesktopGatewayHost.exe" not in mac_app

    win_app: dict[str, object] = {}
    win_runtime: dict[str, object] = {}
    with pytest.raises(RuntimeError, match="DesktopGatewayHost.exe"):
        bda.attach_platform_runtime_and_host(
            "desktop-win32-x64", win_app, win_runtime, node_root, tmp_path
        )

    host_exe = tmp_path / "dist/desktop-windows-build/DesktopGatewayHost.exe"
    host_exe.parent.mkdir(parents=True)
    host_exe.write_bytes(b"MZ")
    bda.attach_platform_runtime_and_host(
        "desktop-win32-x64", win_app, win_runtime, node_root, tmp_path
    )
    assert win_runtime["node.exe"] == node_root / "node.exe"
    assert win_app["apps/node/lib/DesktopGatewayHost.exe"] == host_exe


def test_dev_host_probe_command_windows_python_fallback_and_exit_code_validation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import subprocess

    dev_host = _load_module("dev_host", "scripts/dev_host.py")

    store_stub = r"C:\Users\alice\AppData\Local\Microsoft\WindowsApps\python3.exe"
    real_python = r"C:\Users\alice\AppData\Local\Programs\Python\Python312\python.exe"

    monkeypatch.setattr(
        dev_host.shutil,
        "which",
        lambda name: {
            "python3": store_stub,
            "python": real_python,
        }.get(name),
    )

    def fake_run(cmd, **_kwargs):
        if cmd[0] == store_stub:
            return subprocess.CompletedProcess(
                cmd, 9009, stdout="", stderr="Python was not found"
            )
        if cmd[0] == real_python:
            return subprocess.CompletedProcess(
                cmd, 0, stdout="Python 3.12.8\n", stderr=""
            )
        raise AssertionError(f"unexpected command {cmd}")

    monkeypatch.setattr(dev_host.subprocess, "run", fake_run)
    assert dev_host._probe_command("python3", is_windows=True) == {
        "path": real_python,
        "version": "Python 3.12.8",
    }
    # On POSIX, `python3` must never silently fall back to an unversioned `python`.
    assert dev_host._probe_command("python3", is_windows=False) == {
        "path": None,
        "version": None,
    }

    # If only a broken Store execution alias exists on Windows, fail closed instead of false-green.
    monkeypatch.setattr(
        dev_host.shutil,
        "which",
        lambda name: store_stub if name == "python3" else None,
    )

    def broken_alias(cmd, **_kwargs):
        raise OSError("WinError 1920: The file cannot be accessed by the system")

    monkeypatch.setattr(dev_host.subprocess, "run", broken_alias)
    assert dev_host._probe_command("python3", is_windows=True) == {
        "path": None,
        "version": None,
    }
