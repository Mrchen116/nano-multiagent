"""Focused unit tests for Windows build, packaging, long-path, C# split, and installer guards."""

from __future__ import annotations

import errno
import importlib.util
import json
import os
import re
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


def test_windows_extended_path_prefixes_drive_and_unc_only_on_windows() -> None:
    graph = _load_module("desktop_archive_graph", "scripts/desktop_archive_graph.py")

    assert (
        graph.windows_extended_path(r"D:\repo\node_modules\.pnpm\a", is_windows=True)
        == r"\\?\D:\repo\node_modules\.pnpm\a"
    )
    assert (
        graph.windows_extended_path(r"\\server\share\pkg\file.js", is_windows=True)
        == r"\\?\UNC\server\share\pkg\file.js"
    )
    assert (
        graph.windows_extended_path(r"\\?\C:\already\extended", is_windows=True)
        == r"\\?\C:\already\extended"
    )
    assert (
        graph.windows_extended_path("/tmp/normal/posix/path", is_windows=False)
        == "/tmp/normal/posix/path"
    )


def test_collect_files_fails_loudly_on_walk_and_stat_errors(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    graph = _load_module("desktop_archive_graph", "scripts/desktop_archive_graph.py")

    pkg = tmp_path / "pkg"
    (pkg / "sub").mkdir(parents=True)
    (pkg / ".bin").mkdir()
    (pkg / "linux-x64").mkdir()
    (pkg / "sub" / "index.js").write_text("export {};\n", encoding="utf-8")
    (pkg / "sub" / "index.d.ts").write_text("export {};\n", encoding="utf-8")
    (pkg / ".bin" / "cli").write_text("ignored", encoding="utf-8")
    (pkg / "linux-x64" / "native.node").write_bytes(b"elf")

    collected = dict(graph.collect_files(pkg, "p/abc", {"linux-x64"}))
    assert list(collected.keys()) == ["p/abc/sub/index.js"]

    # os.walk errors (e.g. >260 char directory or permission denied) must propagate via onerror.
    def failing_walk(top, *, onerror=None, **_kwargs):
        assert onerror is not None, "os.walk must receive an explicit onerror handler"
        onerror(OSError(errno.ENAMETOOLONG, "path too long", str(top)))
        return iter(())

    monkeypatch.setattr(graph.os, "walk", failing_walk)
    with pytest.raises(OSError, match="path too long"):
        list(graph.collect_files(pkg, "p/abc", set()))

    # Restoring os.walk: stat errors on an entry must raise instead of silently returning False.
    monkeypatch.undo()
    real_stat = os.stat

    def failing_stat(target, *args, **kwargs):
        if Path(target).name == "index.js":
            raise OSError(errno.ENAMETOOLONG, "file path exceeds MAX_PATH", str(target))
        return real_stat(target, *args, **kwargs)

    monkeypatch.setattr(graph.os, "stat", failing_stat)
    with pytest.raises(OSError, match="MAX_PATH"):
        list(graph.collect_files(pkg, "p/abc", set()))


def test_im_server_build_and_windows_installer_script_are_windows_safe() -> None:
    im_pkg = json.loads(
        (ROOT / "apps/im-server/package.json").read_text(encoding="utf-8")
    )
    build_script = im_pkg["scripts"]["build"]
    assert " cp " not in f" {build_script} "
    assert "copyFileSync" in build_script
    assert "src/schema.sql" in build_script
    assert "lib/schema.sql" in build_script

    installer_ps1 = (ROOT / "scripts/build-windows-installer.ps1").read_text(
        encoding="utf-8"
    )
    assert r"System32\tar.exe" in installer_ps1
    assert "Checked 'tar.exe'" not in installer_ps1


def test_windows_csharp_sources_avoid_single_char_split_overload() -> None:
    # Single-char `.Split('x')` can bind to .NET Core's `Split(Char, StringSplitOptions)`
    # during cross-compilation and throw MissingMethodException on Windows 10 .NET Framework 4.x.
    single_char_split = re.compile(r"\.Split\(\s*'")
    targets = [
        *sorted((ROOT / "packaging").rglob("*.cs")),
        ROOT / "scripts/render-windows-host-contract.ts",
    ]
    assert targets, "Expected C# sources under packaging/"
    offenders = [
        str(path.relative_to(ROOT))
        for path in targets
        if single_char_split.search(path.read_text(encoding="utf-8"))
    ]
    assert offenders == [], f"Found single-char .Split('...') calls in: {offenders}"


def test_windows_package_timeout_alignment_and_stale_artifact_pruning() -> None:
    package_cs = (ROOT / "packaging/windows/Package.cs").read_text(encoding="utf-8")
    worker_ts = (ROOT / "apps/node/src/update-worker.ts").read_text(encoding="utf-8")

    mutex_match = re.search(
        r"PrepareMutexTimeout\s*=\s*TimeSpan\.FromMinutes\((\d+)\)", package_cs
    )
    assert mutex_match is not None, "Expected PrepareMutexTimeout in Package.cs"
    mutex_minutes = int(mutex_match.group(1))

    exec_match = re.search(
        r"WINDOWS_PREPARE_EXEC_TIMEOUT_MS\s*=\s*(\d+)\s*\*\s*60\s*\*\s*1000", worker_ts
    )
    assert exec_match is not None, (
        "Expected WINDOWS_PREPARE_EXEC_TIMEOUT_MS in update-worker.ts"
    )
    exec_minutes = int(exec_match.group(1))

    assert 0 < mutex_minutes < exec_minutes, (
        f"PrepareMutexTimeout ({mutex_minutes}m) must be strictly shorter than "
        f"WINDOWS_PREPARE_EXEC_TIMEOUT_MS ({exec_minutes}m)"
    )
    assert "PruneStaleArtifacts(" in package_cs
    assert ".windows-active.json" in package_cs
    assert ".windows-switch.json" in package_cs
    assert "FileAttributes.ReparsePoint" in package_cs


def test_standalone_windows_installer_supports_clean_uninstall() -> None:
    iss_text = (ROOT / "packaging/windows/Crewden.iss").read_text(encoding="utf-8")
    launcher_cs = (ROOT / "packaging/windows/Launcher.cs").read_text(encoding="utf-8")

    assert "Uninstallable=yes" in iss_text
    assert "Uninstallable=no" not in iss_text
    assert "CreateAppDir=yes" in iss_text
    assert "CreateAppDir=no" not in iss_text
    assert "UninstallDisplayName=" in iss_text
    assert r"UninstallDisplayIcon={app}\Crewden.exe" in iss_text
    assert "procedure CurUninstallStepChanged" in iss_text
    assert "'uninstall'" in iss_text
    # Never delete junction-containing directories recursively via Inno [UninstallDelete].
    assert "filesandordirs" not in iss_text.lower()

    assert 'args[0] == "uninstall"' in launcher_cs
    assert 'args[0] == "prepare"' in launcher_cs
    assert "args.Length == 3 && unattended" not in launcher_cs
    assert "static void Uninstall()" in launcher_cs
    assert ".desktop-active.json" in launcher_cs
    assert '"autostart-off"' in launcher_cs
    assert '"stop"' in launcher_cs
    assert "CloseInstalledLaunchers();" in launcher_cs
    assert "DeleteScheduledTask(folder, key);" in launcher_cs
    assert 'DeleteScheduledTask(folder, key + "-Update");' in launcher_cs
    assert "Registry.CurrentUser.DeleteSubKeyTree(Scheme, false);" in launcher_cs
    assert "Package.RemoveTree(" in launcher_cs
    # Mutex acquisition must precede stopping gateways and removing shortcuts/protocol keys.
    uninstall_body = launcher_cs.split("static void Uninstall()")[1].split(
        "internal static string ParseUri"
    )[0]
    assert uninstall_body.index("Package.PrepareMutexName()") < uninstall_body.index(
        '"autostart-off"'
    )
    assert uninstall_body.index("Package.RemoveTree(") < uninstall_body.index(
        "DeleteSubKeyTree(Scheme, false)"
    )


def test_windows_host_long_path_configs_async_pipe_and_package_integrity() -> None:
    manifest_xml = (ROOT / "packaging/windows-host/long-path.manifest").read_text(
        encoding="utf-8"
    )
    assert "<longPathAware" in manifest_xml
    assert ">true</longPathAware>" in manifest_xml

    for cfg_rel in (
        "packaging/desktop/windows/DesktopGatewayHost.exe.config",
        "packaging/windows-host/GatewayHost.exe.config",
    ):
        cfg = (ROOT / cfg_rel).read_text(encoding="utf-8")
        assert "Switch.System.IO.UseLegacyPathHandling=false" in cfg
        assert "Switch.System.IO.BlockLongPaths=false" in cfg

    for script_rel in (
        "scripts/build-desktop-windows.ps1",
        "scripts/build-windows-installer.ps1",
        "tests/integration/windows/build-helpers.ps1",
        "packaging/windows/smoke.ps1",
        ".github/workflows/ci.yml",
    ):
        script = (ROOT / script_rel).read_text(encoding="utf-8")
        assert "/win32manifest:packaging\\windows-host\\long-path.manifest" in script

    installer_ps1 = (ROOT / "scripts/build-windows-installer.ps1").read_text(
        encoding="utf-8"
    )
    assert "Programs/Inno Setup 6/ISCC.exe" in installer_ps1
    desktop_ps1 = (ROOT / "scripts/build-desktop-windows.ps1").read_text(
        encoding="utf-8"
    )
    assert "Get-Content -Raw -Encoding UTF8" in desktop_ps1

    for host_rel in (
        "packaging/windows-host/GatewayHost.cs",
        "packaging/desktop/windows/DesktopGatewayHost.cs",
    ):
        host_cs = (ROOT / host_rel).read_text(encoding="utf-8")
        assert "PipeOptions.Asynchronous" in host_cs
        assert "BeginWaitForConnection(null, null)" in host_cs
        assert "StandardOutputEncoding = Utf8, StandardErrorEncoding = Utf8" in host_cs
        # Must call pipe.Disconnect() unconditionally so PipeState.Broken resets cleanly.
        assert "if (pipe.IsConnected) pipe.Disconnect();" not in host_cs
    gateway_cs = (ROOT / "packaging/windows-host/GatewayHost.cs").read_text(
        encoding="utf-8"
    )
    assert 'return key + "-Update-" + operationId.ToString("N");' in gateway_cs

    package_cs = (ROOT / "packaging/windows/Package.cs").read_text(encoding="utf-8")
    assert "static bool IsCacheComplete(" in package_cs
    assert "static bool IsVersionReady(" in package_cs
    assert "ReplaceDirectoryWithRetry(stage, final);" in package_cs
    assert "ReplaceDirectoryWithRetry(stage, version);" in package_cs
    assert 'Path.Combine(final, "dependencies.json")' in package_cs
    # Ensure pure C# 5.0 compatibility for Windows inbox v4.0.30319 csc.exe (no C# 6 catch-when).
    assert "} catch (" in package_cs
    assert ") when (" not in package_cs


def test_windows_pr_build_and_host_checks_run_in_parallel():
    import yaml

    jobs = yaml.safe_load(
        (ROOT / ".github/workflows/desktop-candidate.yml").read_text()
    )["jobs"]
    host, package = jobs["windows-host"], jobs["windows-x64"]
    assert host["if"] == "github.event_name == 'pull_request' && inputs.package_win"
    for job in (host, package):
        assert job["runs-on"] == "windows-2022"
        assert "needs" not in job and "continue-on-error" not in job
        assert all("continue-on-error" not in step for step in job["steps"])
    assert host["steps"][:7] == package["steps"][:7]
    assert host["steps"][-2]["run"].endswith(" -CompileOnly")
    probe = host["steps"][-1]["run"]
    assert 'compile_error!("installer freshness probe")' in probe
    assert "error: installer freshness probe" in probe
    assert "$LASTEXITCODE -eq 0" in probe
    assert "git restore apps/desktop/src/main.rs" in probe
    body = "\n".join(step.get("run", "") for step in package["steps"])
    assert "if ($env:GITHUB_EVENT_NAME -eq 'pull_request')" in body
    assert "-SkipHostTests -PrivateInstallerPath" in body
    assert "else {\n  ./scripts/build-desktop-windows.ps1\n}" in body
    assert "verify-usage.py" in body and "smoke.ps1" in body
    assert "installer-lifecycle.ps1" in body
    assert "compile_error!" not in body


def test_private_overwrite_runner_builds_standalone_gateway_even_when_host_tests_move():
    build = (ROOT / "scripts/build-desktop-windows.ps1").read_text()
    lifecycle = (ROOT / "packaging/desktop/windows/installer-lifecycle.ps1").read_text()
    assert "Resolve-Path 'dist/windows-build/GatewayHost.exe'" in lifecycle
    setup, tests = build.split("if (!$SkipHostTests) {")
    fixture = setup.split("if (!$SkipHostTests -or $PrivateInstallerPath) {")[1].split(
        "}"
    )[0]
    assert r"/out:dist\windows-build\GatewayHost.exe'" in fixture
    assert r"dist\windows-build\GatewayHost.exe.config" in fixture
    assert "desktop-windows-host.test.mjs" in tests
