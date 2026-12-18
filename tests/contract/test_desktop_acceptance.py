"""Desktop native acceptance records and byte-for-byte file receipt."""

from pathlib import Path
import os
import subprocess
import sys

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"
HEADER = """| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
"""
MAC = "| 文件粘贴 | macOS WKWebView | 实测 | SHA | Finder 复制文档，主聊天 Cmd+V | 收件方读回同一文档 | receipts/mac.log |\n"
WIN = "| 文件粘贴 | Windows WebView2 | 缺口 | — | — | — | 无 Windows 交互会话 |\n"


def test_pr_requires_both_native_clients_and_current_evidence(tmp_path):
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=tmp_path, text=True).strip()

    def commit():
        git("add", ".")
        git("commit", "-qm", "snapshot")
        return git("rev-parse", "HEAD")

    def check(body=""):
        return subprocess.run(
            [
                sys.executable,
                SCRIPTS / "check_desktop_acceptance.py",
                "--base-ref",
                base,
            ],
            cwd=tmp_path,
            capture_output=True,
            text=True,
            env=dict(os.environ, GITHUB_PR_BODY=body, GITHUB_HEAD_REF=""),
        )

    git("init", "-q", "-b", "codex/bugfix-1-test")
    git("config", "user.email", "test@example.invalid")
    git("config", "user.name", "test")
    frontend = tmp_path / "src/IM/frontend/src"
    frontend.mkdir(parents=True)
    composer = frontend / "composer.tsx"
    composer.write_text("onPaste={pasteComposerFiles}\n")
    base = commit()
    (frontend / "composer.test.tsx").write_text("window.confirm()\n")
    composer.write_text("onPaste={pasteComposerFiles}\nconst title = 'edit';\n")
    commit()
    assert check().returncode == 0

    # Removing the only native interaction must trigger the same gate as adding it.
    composer.write_text("const title = 'edit';\n")
    sha = commit()
    missing = check()
    assert missing.returncode == 1
    assert "文件粘贴" in missing.stderr and "Windows WebView2" in missing.stderr

    mac = MAC.replace("SHA", sha[:10])
    assert check(HEADER + mac + WIN).returncode == 0
    unit = tmp_path / "docs/changes/archive/bugfix-1-test"
    unit.mkdir(parents=True)
    review = unit / "review.md"
    for invalid in (
        "Chromium.log",
        "mock.mp4",
        "Web 浏览器.mov",
        "仅构建.log",
        "build.log",
        "Wry 内核实验.png",
        "已检查",
    ):
        review.write_text(HEADER + mac.replace("receipts/mac.log", invalid) + WIN)
        assert check().returncode == 1
    review.write_text(HEADER + mac)
    assert check().returncode == 1
    review.write_text(HEADER + mac + WIN.replace("无 Windows 交互会话", "TODO"))
    assert check().returncode == 1
    review.write_text(HEADER + mac + WIN)
    commit()
    valid = check()
    assert valid.returncode == 0, valid.stderr
    assert "缺口" in valid.stdout and "Windows WebView2" in valid.stdout

    assert "托盘" in check(" 桌面操作范围：文件粘贴、托盘 ").stderr
    assert check("<!-- 桌面操作范围：托盘 -->").returncode == 0
    composer.write_text("onPaste={newHandler}\n")
    commit()
    assert check().returncode == 1

    # A main-window change in tray.rs can break drop without touching tray actions.
    tray = tmp_path / "apps/desktop/src/tray.rs"
    tray.parent.mkdir(parents=True)
    tray.write_text(".disable_drag_drop_handler()\n")
    commit()
    missing = check().stderr
    assert "拖放" in missing and "托盘" not in missing

    composer.write_text("""<input type="file" onPaste={pasteComposerFiles} />
anchor.download = fileName;
navigator.clipboard.writeText(value);
window.confirm(message);
openExternal(url);
event.metaKey;
onContextMenu={show};
<video onPlay={play} />
player.requestFullscreen();
new Notification(title);
""")
    tray.write_text("TrayIconBuilder::new()\n")
    commit()
    missing = check().stderr
    for action in (
        "文件选择",
        "文件保存",
        "剪贴板",
        "系统确认",
        "外链与协议",
        "快捷键",
        "右键",
        "视频播放",
        "全屏",
        "通知",
        "托盘",
    ):
        assert f"缺少 {action} / macOS WKWebView" in missing


def test_received_file_must_be_independent_and_identical(tmp_path):
    source = tmp_path / "原件 A.docx"
    received = tmp_path / "收件 B.docx"
    source.write_bytes(b"abc")

    def verify(target):
        return subprocess.run(
            [sys.executable, SCRIPTS / "verify_desktop_file.py", source, target],
            capture_output=True,
            text=True,
        )

    assert verify(source).returncode != 0
    assert verify(received).returncode != 0
    received.write_bytes(b"abd")
    assert verify(received).returncode != 0
    received.write_bytes(b"abc")
    result = verify(received)
    assert result.returncode == 0, result.stderr
    assert "ba7816bf" in result.stdout and "收件 B.docx" in result.stdout
