"""Contracts for cross-platform enum generation, exhaustive matching, and parity gates."""

from __future__ import annotations

import re
import runpy
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import docs_check  # noqa: E402

EXPECTED_ENUM_NAMES = {
    "TaskModeContract",
    "TaskStatusContract",
    "AgentLifecycleDesiredContract",
    "AgentLifecycleObservedContract",
    "AgentDisplayStatusContract",
    "CollaborationScopeContract",
    "WorkerRuntimeContract",
    "MessageReceiptStatusContract",
    "UserNotificationKindContract",
}

SWIFT_CONTRACT_CASE_MARKERS = (
    "TaskModeContract",
    "TaskStatusContract",
    "AgentLifecycleDesiredContract",
    "AgentLifecycleObservedContract",
    "AgentDisplayStatusContract",
    "CollaborationScopeContract",
    "WorkerRuntimeContract",
    "MessageReceiptStatusContract",
    "UserNotificationKindContract",
    "case .proposed",
    "case .inReview",
    "case .stopUnconfirmed",
    "case .humanMessage",
    "case .workPermission",
)

RUST_CONTRACT_CASE_MARKERS = (
    "TaskModeContract::",
    "TaskStatusContract::",
    "AgentLifecycleDesiredContract::",
    "AgentLifecycleObservedContract::",
    "AgentDisplayStatusContract::",
    "CollaborationScopeContract::",
    "WorkerRuntimeContract::",
    "MessageReceiptStatusContract::",
    "UserNotificationKindContract::",
)


def extract_brace_blocks(source: str, keyword: str) -> list[tuple[int, str]]:
    """Extract brace-balanced ``switch`` or ``match`` blocks with 1-based start lines."""
    pattern = re.compile(rf"\b{keyword}\b[^{{;\n]*\{{")
    blocks: list[tuple[int, str]] = []
    for match in pattern.finditer(source):
        brace_start = match.end() - 1
        depth = 0
        index = brace_start
        in_string = False
        escape = False
        while index < len(source):
            ch = source[index]
            if in_string:
                if escape:
                    escape = False
                elif ch == "\\":
                    escape = True
                elif ch == '"':
                    in_string = False
            else:
                if ch == '"':
                    in_string = True
                elif ch == "{":
                    depth += 1
                elif ch == "}":
                    depth -= 1
                    if depth == 0:
                        line = source.count("\n", 0, match.start()) + 1
                        blocks.append((line, source[match.start() : index + 1]))
                        break
            index += 1
    return blocks


def find_contract_wildcard_violations(source: str, language: str) -> list[int]:
    """Return 1-based start lines of contract enum switch/match blocks using wildcards."""
    keyword = "switch" if language == "swift" else "match"
    markers = (
        SWIFT_CONTRACT_CASE_MARKERS
        if language == "swift"
        else RUST_CONTRACT_CASE_MARKERS
    )
    wildcard_re = (
        re.compile(r"(?m)^\s*(?:default\s*:|case\s+_\s*:)")
        if language == "swift"
        else re.compile(r"(?m)^\s*_\s*=>")
    )
    violations: list[int] = []
    for line, block in extract_brace_blocks(source, keyword):
        if not any(marker in block for marker in markers):
            continue
        if wildcard_re.search(block):
            violations.append(line)
    return violations


def test_generated_client_contracts_are_fresh_and_complete() -> None:
    """Generated Swift and Rust contracts match @nano/product-contracts without drift."""
    pnpm = shutil.which("pnpm") or "pnpm"
    result = subprocess.run(
        [pnpm, "exec", "tsx", "scripts/generate-client-contracts.ts", "--check"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr or result.stdout

    swift_text = (ROOT / "src/IM/ios/NanoIM/Client/GeneratedContracts.swift").read_text(
        encoding="utf-8"
    )
    rust_text = (ROOT / "apps/desktop/src/generated_contracts.rs").read_text(
        encoding="utf-8"
    )
    for enum_name in EXPECTED_ENUM_NAMES:
        assert f"enum {enum_name}:" in swift_text
        assert f"pub enum {enum_name}" in rust_text


def test_brace_scanner_catches_contract_wildcards_without_local_false_positives() -> (
    None
):
    """Wildcard check flags contract enum defaults while ignoring unrelated switches."""
    swift_sample = """
    func httpLabel(_ status: Int) -> String {
        switch status {
        case 200: return "ok"
        default: return "other"
        }
    }
    func badTaskSwitch(_ status: TaskStatusContract) -> String {
        switch status {
        case .proposed: return "p"
        default: return "oops"
        }
    }
    """
    assert find_contract_wildcard_violations(swift_sample, "swift") == [9]

    rust_sample = """
    fn local_num(x: u32) -> &'static str {
        match x {
            1 => "one",
            _ => "other",
        }
    }
    fn bad_kind(k: UserNotificationKindContract) -> &'static str {
        match k {
            UserNotificationKindContract::Mention => "m",
            _ => "fallback",
        }
    }
    """
    assert find_contract_wildcard_violations(rust_sample, "rust") == [9]


def test_ios_and_desktop_contract_matches_have_no_wildcard_fallbacks() -> None:
    """Consumer switch/match blocks over generated contract enums must be exhaustive."""
    violations: list[str] = []
    for swift_file in sorted((ROOT / "src/IM/ios/NanoIM").rglob("*.swift")):
        if swift_file.name == "GeneratedContracts.swift":
            continue
        lines = find_contract_wildcard_violations(
            swift_file.read_text(encoding="utf-8"), "swift"
        )
        violations.extend(f"{swift_file.relative_to(ROOT)}:{line}" for line in lines)

    for rust_file in sorted((ROOT / "apps/desktop/src").rglob("*.rs")):
        if rust_file.name == "generated_contracts.rs":
            continue
        lines = find_contract_wildcard_violations(
            rust_file.read_text(encoding="utf-8"), "rust"
        )
        violations.extend(f"{rust_file.relative_to(ROOT)}:{line}" for line in lines)

    assert not violations, (
        f"Contract enum switch/match blocks must not use default:/_ =>: {violations}"
    )


def test_shared_golden_vectors_are_symlinked_into_ios_tests() -> None:
    """iOS NanoIMTests bundle symlinks point directly to canonical src/IM/shared vectors."""
    for name in (
        "avatar-test-cases.json",
        "agent-status-vectors.json",
        "credential-handoff-vectors.json",
        "message-reference-vectors.json",
        "lan-address-vectors.json",
        "group-title-vectors.json",
        "unread-badge-test-cases.json",
        "timeline-divider-test-cases.json",
    ):
        ios_link = ROOT / "src/IM/ios/Tests" / name
        shared_target = ROOT / "src/IM/shared" / name
        assert shared_target.is_file(), f"Missing canonical vector {shared_target}"
        assert ios_link.is_symlink(), f"Expected tracked symlink at {ios_link}"
        assert ios_link.resolve() == shared_target.resolve()


def test_ios_capabilities_fixture_links_to_product_contracts() -> None:
    link = ROOT / "src/IM/ios/Tests/capabilities.json"
    target = ROOT / "packages/product-contracts/tests/fixtures/capabilities.json"
    assert link.is_symlink() and target.is_file()
    assert link.resolve() == target.resolve()


def test_platform_parity_gate_and_docs_matrix_validator(tmp_path: Path) -> None:
    """Bidirectional PR gate self-test and docs_check matrix validator enforce 5 rows."""
    result = subprocess.run(
        [sys.executable, str(ROOT / "scripts/check_platform_parity.py"), "--self-test"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr or result.stdout

    bad_design = Path("docs/changes/feat-899-missing-ios/design.md")
    _, problems = docs_check.parse_platform_parity_matrix(
        bad_design,
        "# feat-899\n\n## 五端对齐矩阵\n\n"
        "| 平台 | 处置方式 | 理由 |\n|---|---|---|\n"
        "| `Web` | `shared` | ok |\n",
    )
    codes = {problem.code for problem in problems}
    assert "PLATFORM_MATRIX_INCOMPLETE" in codes


def test_node_directory_fsync_is_confined_to_platform_io() -> None:
    """Directory handle sync must stay centralized in apps/node/src/platform-io.ts."""
    offenders = [
        path.relative_to(ROOT).as_posix()
        for path in sorted((ROOT / "apps/node/src").rglob("*.ts"))
        if path.name != "platform-io.ts"
        and "directory.sync()" in path.read_text(encoding="utf-8")
    ]
    assert not offenders, (
        f"Use syncDirectoryIfSupported from platform-io.ts: {offenders}"
    )


def test_web_frontend_avoids_node_bound_product_contracts_root_barrel() -> None:
    """Browser runtime imports must use browser-safe @nano/product-contracts/* subpaths."""
    barrel_value_import = re.compile(
        r"""^\s*import\s+(?!type\b)(?:(?!^\s*import\b)[^;])*?\bfrom\s+['"]@nano/product-contracts['"]""",
        re.MULTILINE,
    )
    offenders = [
        path.relative_to(ROOT).as_posix()
        for path in sorted((ROOT / "src/IM/frontend/src").rglob("*.ts*"))
        if barrel_value_import.search(path.read_text(encoding="utf-8"))
    ]
    assert not offenders, (
        "Import browser runtime helpers from @nano/product-contracts/<subpath> so "
        f"Rollup never pulls in node:crypto from root barrel: {offenders}"
    )


def test_ios_network_primitives_require_the_transport_adapter(tmp_path: Path) -> None:
    check = runpy.run_path(str(ROOT / "src/IM/ios/scripts/check-http-transports.py"))[
        "violations"
    ]
    assert check(ROOT / "src/IM/ios/NanoIM") == []
    feature = tmp_path / "Chat.swift"
    feature.write_text(
        "// URLSession is mentioned only in this comment.\n"
        "func load() async throws { _ = try await URLSession.shared.data(from: origin) }\n"
    )
    errors = check(tmp_path)
    assert any("Chat.swift:2: URLSession" in error for error in errors)
    assert any("Chat.swift:2: data" in error for error in errors)


def test_journey_gate_checks_each_missing_consumer_before_exemptions(
    tmp_path: Path,
) -> None:
    """Replay feat-951 and the generated-only native update in #738."""
    from check_platform_parity import evaluate_platform_parity

    branch = "codex/feat-951-people-profiles"
    unit = tmp_path / "docs/changes/archive/feat-951-people-profiles"
    unit.mkdir(parents=True)
    (unit / "design.md").write_text(
        (ROOT / unit.relative_to(tmp_path) / "design.md").read_text()
    )
    test = "src/IM/ios/UITests/LocalFirstLaunchUITests.swift"
    web_test = (
        tmp_path / "src/IM/frontend/src/features/people/people-directory-page.test.tsx"
    )
    web_test.parent.mkdir(parents=True)
    web_test.write_bytes((ROOT / web_test.relative_to(tmp_path)).read_bytes())
    files = [
        "src/IM/frontend/src/features/settings/agents/agent-directory.tsx",
        "src/IM/ios/NanoIM/Client/GeneratedContracts.swift",
        "src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js",
        "src/IM/ios/Tests/PeopleProfileTests.swift",
        "src/IM/ios/NanoIM/Features/Chat/ChatView.swift",
    ]

    def check(paths):
        return evaluate_platform_parity(
            tmp_path,
            paths,
            head_ref=branch,
            pr_body="Platform-Parity-Exempt: native later",
        )

    assert any("people/iOS" in e for e in check(files))
    review = unit / "review.md"
    table = f"| 场景/端 | 判断 | 测试 | 理由 |\n|---|---|---|---|\n| people/iOS | retained | {test} | 仅桌面分栏 |"
    review.write_text(table)
    assert check(files)  # A nonexistent path isn't evidence.
    (tmp_path / test).parent.mkdir(parents=True)
    (tmp_path / test).write_bytes((ROOT / test).read_bytes())
    assert not check(files)
    review.write_text(f"<!-- {table} -->")
    assert not check(files + ["src/IM/ios/NanoIM/Features/People/PeopleView.swift"])
    assert check(files)
    review.write_text(table.replace("仅桌面分栏", "TODO"))
    assert check(files)

    # Run the remaining samples against the real test inventory.
    def missing(paths):
        return evaluate_platform_parity(ROOT, paths, head_ref=branch)

    errors = missing(files + ["packages/product-contracts/src/worker-runtimes.ts"])
    assert any("creation/Web" in e for e in errors)
    assert any("creation/iOS" in e for e in errors)
    assert any(
        "usage/iOS" in e
        for e in missing(["packages/product-contracts/src/im-usage-http.ts"])
    )
    assert any(
        "settings/Web" in e
        for e in missing(["src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift"])
    )
    assert any(
        "creation/iOS" in e
        for e in missing(
            [
                "packages/personal-assistant/assets/personal-skills/nano-agent-creation/SKILL.md"
            ]
        )
    )


def test_native_sync_rejects_shared_generated_or_test_only_edits(
    tmp_path: Path,
) -> None:
    from check_platform_parity import evaluate_platform_parity

    unit = tmp_path / "docs/changes/chore-999-contract"
    unit.mkdir(parents=True)
    (unit / "design.md").write_text(
        "## 五端对齐矩阵\n| 平台 | 处置方式 | 验证投影 |\n|---|---|---|\n"
        "| Web | native-sync | Vitest |\n| iOS | native-sync | XCUITest |\n"
        "| Desktop (macOS) | shared | Web |\n| Desktop (Windows) | shared | Web |\n"
        "| Node (macOS / Windows / Linux) | platform-exempt | 无协议变化 |\n"
    )
    errors = evaluate_platform_parity(
        tmp_path,
        [
            "packages/product-contracts/src/chat.ts",
            "src/IM/frontend/src/foo.test.tsx",
            "src/IM/ios/NanoIM/Client/GeneratedContracts.swift",
            "src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js",
            "src/IM/ios/Tests/AgentContractsTests.swift",
        ],
        head_ref="codex/chore-999-contract",
        commit_messages="Platform-Parity-Exempt: just regenerate",
    )
    for platform in ("Web", "iOS"):
        assert any("NATIVE_SYNC_MISSING" in e and platform in e for e in errors)


def test_agent_status_single_source_of_truth_guardrails() -> None:
    """Prevent UI regressions back to deprecated 2-arg presence, AvatarStatus 'running', or iOS bool online dots."""
    web_root = ROOT / "src/IM/frontend/src"
    deprecated_web_imports = [
        path.relative_to(ROOT).as_posix()
        for path in sorted(web_root.rglob("*.ts*"))
        if not path.name.endswith((".test.ts", ".test.tsx"))
        and "resolveAgentPresenceStatus" in path.read_text(encoding="utf-8")
    ]
    assert not deprecated_web_imports, (
        f"Web UI must use resolveAgentDisplayStatus/agent-presence.ts instead of deprecated resolveAgentPresenceStatus: {deprecated_web_imports}"
    )

    avatar_src = (web_root / "features/chat/components/avatar.tsx").read_text(
        encoding="utf-8"
    )
    assert '"running"' not in avatar_src, (
        "AvatarStatus must not re-introduce 'running' (keep activity separate from availability dot)"
    )

    ios_root = ROOT / "src/IM/ios/NanoIM"
    bool_avatar_calls = [
        path.relative_to(ROOT).as_posix()
        for path in sorted(ios_root.rglob("*.swift"))
        if re.search(r"AvatarView\([^)]*\bonline\s*:", path.read_text(encoding="utf-8"))
    ]
    assert not bool_avatar_calls, (
        f"iOS UI must use AvatarView(presence:) from canonical AgentDisplayStatusContract instead of raw online Bool: {bool_avatar_calls}"
    )
