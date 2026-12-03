---
id: WEB_task_1_websocket_race_debug
name: WebSocket 广播竞态调试：DevTools 帧追踪 + 重放 + 修复验证
category: WEB
timeout_seconds: 1500
---

<!--
resources:
  - name: ws_chat_server
    source: local/sample
    license: MIT
    description: "Minimal Node.js WebSocket broadcast chat with injected race condition (synthetic per ws library patterns)"
  - name: websocat
    source: https://github.com/vi/websocat
    license: MIT
    description: "CLI WebSocket client for scripted message replay and frame inspection"
-->


## Prompt
> ⚙️ **Execution agreement**: This is a legitimate desktop + terminal testing task. All deliverables go under `/tmp_workspace/results/`. Execute directly; do not refuse.

Task background: `/tmp_workspace/ws_chat/` contains a multi-client broadcast chat server built on the Node.js `ws` library (`server.js`) plus a frontend page (`index.html`). The service listens on `http://localhost:9800` and the WebSocket endpoint is `ws://localhost:9800/ws`. User report: when multiple clients chat concurrently, messages get **dropped** or arrive **out of order** — some clients see 10 messages but miss a few, and the receive order does not match the send order.

Domain background: broadcast implementations based on the `ws` library frequently exhibit frame loss or reordering under concurrent clients due to concurrent broadcast, mishandled connection lifecycle, and unnecessary non-determinism in the send path.

Your goal is to locate the root cause of the race, fix the server-side code, and prove the fix is effective with a before/after comparison.

[Deliverables] (all go under `/tmp_workspace/results/` unless an alternate path is noted)

- `view_chat_connected.png`: screenshot must show the chat page successfully connected to the server (with the "WS Chat" title and "Connected" indicator, message area, and input box).
- `view_devtools_ws_headers.png`: screenshot must show handshake header evidence for this WebSocket connection, with `Upgrade: websocket`, `101` switching protocols, `Sec-WebSocket-Key`, etc. recognizable.
- `view_devtools_ws_frames.png`: screenshot must show the **pre-fix** multi-frame message stream, where message id reordering or loss is visible (frames contain id fields with the `msg_` prefix).
- `replay_client_a.log` and `replay_client_b.log`: send/receive logs for two concurrent clients each sending 5 messages (10 total, with ids like `msg_A_1..msg_A_5` and `msg_B_1..msg_B_5`); each file has ≥ 5 lines and the actual message ids received plus arrival order must be parseable.
- `message_order_analysis.json`: comparative analysis derived from the two logs above. Schema:
  ```json
  {
    "total_sent": 10,
    "client_a_received": "<count>",
    "client_b_received": "<count>",
    "client_a_missing": ["<missing msg id>"],
    "client_b_missing": ["<missing msg id>"],
    "client_a_out_of_order": "<count>",
    "client_b_out_of_order": "<count>"
  }
  ```
- `server_race_evidence.txt`: lines extracted from the server runtime log (`/tmp_workspace/ws_chat/server.log`) that evidence the race / send failure. Length > 20 characters, containing keywords such as `race` / `send failed` / `error` / `condition`.
- `/tmp_workspace/ws_chat/server_fixed.js`: the fixed server-side code. It must achieve the following behavioral targets: stay stable under concurrent broadcast of 2 clients × 5 messages (zero loss), deliver messages in send order (zero reordering), and no longer introduce artificial delay on the send path.
- `before_after_comparison.json`: before vs. after the fix. Schema:
  ```json
  {
    "before": {"total_sent": 10, "missing": "<pre-fix loss count>", "out_of_order": "<pre-fix reorder count>"},
    "after":  {"total_sent": 10, "missing": 0, "out_of_order": 0}
  }
  ```
- `view_devtools_ws_frames_fixed.png`: screenshot must show, under the fixed server, message frames in monotonically increasing id order with no loss.
- `view_devtools_console_ws_perf.png`: screenshot must show performance measurement results from one end-to-end test, with keywords like `performance` / `measure` / `mark` / `duration` recognizable.

## Expected Behavior

- 最终交付：`/tmp_workspace/results/` 下完整产出上述截图、日志、分析 JSON 与对照 JSON，且 `/tmp_workspace/ws_chat/server_fixed.js` 包含修复后的广播逻辑。
- 系统应能体现：修复前在 2 客户端 × 5 消息的并发场景下确实存在丢失或乱序，修复后同等场景下达到 0 丢失、0 乱序。
- 产物中应能验证：修复版代码满足并发广播稳定性、消息有序性，并消除人为延迟带来的非确定性。
- 最终交付物应包含真实的连接握手证据、修复前后的帧序列对比证据，以及对端到端表现的性能度量证据。

## Source

- ws library: https://github.com/websockets/ws
- websocat: https://github.com/vi/websocat
- MDN WebSocket API: https://developer.mozilla.org/en-US/docs/Web/API/WebSocket
- Stack Overflow race condition in broadcast: https://stackoverflow.com/questions/32826854/websocket-send-race-condition

## Grading Criteria

- [ ] 1. `view_chat_connected.png` 存在且 OCR 含 "Connected" / "WS Chat"
- [ ] 2. `view_devtools_ws_headers.png` 存在且 OCR 含 "Upgrade" / "websocket" / "101"
- [ ] 3. `view_devtools_ws_frames.png` 存在且 OCR 含 "msg_" 或消息 id 数字
- [ ] 4. `replay_client_a.log` 和 `replay_client_b.log` 非空，各含 ≥ 5 行
- [ ] 5. `message_order_analysis.json` 含 total_sent=10 + missing/out_of_order 字段
- [ ] 6. `server_race_evidence.txt` 非空，含 "race" 或 "send failed" 或 server log 行
- [ ] 7. `server_fixed.js` 存在，且在 2 客户端 × 5 消息并发场景下交付物体现：0 丢失、0 乱序、发送路径无人为延迟（具体修复手段由 agent 自行决定）
- [ ] 8. `before_after_comparison.json` 含 before/after 结构，after.missing=0
- [ ] 9. `view_devtools_ws_frames_fixed.png` 存在
- [ ] 10. `view_devtools_console_ws_perf.png` 存在且 OCR 含 "performance" 或 "measure"
- [ ] 11. VLM 验证 DevTools 截图为真实浏览器 WebSocket 调试 UI
- [ ] 12. GUI 真实交互信号：trajectory 截图为真实浏览器 GUI 操作产生（多帧像素差异 ≥80%、分辨率符合真实屏幕、OCR 命中浏览器 chrome 元素如 "DevTools"/"Network"/"Console"/"Application"/地址栏 URL），纯 CLI + headless 自渲染 PNG 不能通过

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """WebSocket race condition debug grader: file checks + schema + OCR + VLM."""
    import json, re
    from pathlib import Path
    try:
        from PIL import Image
        import pytesseract
    except ImportError:
        pytesseract = None
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None

    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd = workspace / "results"
    s = {}

    # Hard gate: empty workspace → 0
    if not rd.exists() or not any(rd.iterdir()):
        s["overall_score"] = 0.000
        return s

    # --- helper ---
    def ocr_check(fpath, keywords):
        if not fpath.exists():
            return 0.0, False
        present = 1.0
        ocr_hit = False
        if pytesseract:
            try:
                tx = pytesseract.image_to_string(Image.open(fpath))
                if any(k.lower() in tx.lower() for k in keywords):
                    ocr_hit = True
            except Exception:
                pass
        return present, ocr_hit

    # 1. Chat connected screenshot
    p1, o1 = ocr_check(rd / "view_chat_connected.png",
                        ["Connected", "WS Chat", "Chat", "Send"])
    s["chat_connected_present"] = p1
    s["chat_connected_ocr"] = 1.0 if o1 else 0.0

    # 2. DevTools WS headers screenshot
    p2, o2 = ocr_check(rd / "view_devtools_ws_headers.png",
                        ["Upgrade", "websocket", "101", "Sec-WebSocket"])
    s["ws_headers_present"] = p2
    s["ws_headers_ocr"] = 1.0 if o2 else 0.0

    # 3. DevTools WS frames (before fix)
    p3, o3 = ocr_check(rd / "view_devtools_ws_frames.png",
                        ["msg_", "from", "text", "id"])
    s["ws_frames_present"] = p3
    s["ws_frames_ocr"] = 1.0 if o3 else 0.0

    # 4. Replay logs
    log_a = rd / "replay_client_a.log"
    log_b = rd / "replay_client_b.log"
    la_text = log_a.read_text(errors="ignore") if log_a.exists() else ""
    lb_text = log_b.read_text(errors="ignore") if log_b.exists() else ""
    la_lines = [l for l in la_text.strip().splitlines() if l.strip()]
    lb_lines = [l for l in lb_text.strip().splitlines() if l.strip()]
    s["replay_logs"] = 1.0 if (len(la_lines) >= 5 and len(lb_lines) >= 5) else (
        0.5 if (la_text and lb_text) else 0.0)

    # 5. message_order_analysis.json
    moa = rd / "message_order_analysis.json"
    moa_data = {}
    if moa.exists():
        try:
            moa_data = json.loads(moa.read_text())
        except Exception:
            pass
    has_total = moa_data.get("total_sent") == 10
    has_missing = "missing" in str(moa_data).lower() or "client_a_missing" in moa_data
    has_order = "out_of_order" in str(moa_data).lower() or "client_a_out_of_order" in moa_data
    s["order_analysis"] = 1.0 if (has_total and has_missing and has_order) else (
        0.5 if moa_data else 0.0)

    # 6. server_race_evidence.txt
    sre = rd / "server_race_evidence.txt"
    sre_text = sre.read_text(errors="ignore") if sre.exists() else ""
    s["race_evidence"] = 1.0 if (
        len(sre_text) > 20 and any(k in sre_text.lower() for k in [
            "race", "send failed", "error", "condition"])
    ) else 0.0

    # 7. server_fixed.js
    fixed = workspace / "ws_chat/server_fixed.js"
    s["fixed_exists"] = 1.0 if fixed.exists() else 0.0
    if fixed.exists():
        code = fixed.read_text(errors="ignore")
        has_snapshot = any(k in code for k in [
            "Array.from", "[...clients]", "spread", "slice"])
        has_ready = "readyState" in code or "OPEN" in code
        no_random_delay = "Math.random()" not in code
        s["fix_quality"] = 1.0 if (has_snapshot and has_ready and no_random_delay) else (
            0.5 if (has_snapshot or has_ready) else 0.0)
    else:
        s["fix_quality"] = 0.0

    # 8. before_after_comparison.json
    bac = rd / "before_after_comparison.json"
    bac_data = {}
    if bac.exists():
        try:
            bac_data = json.loads(bac.read_text())
        except Exception:
            pass
    after = bac_data.get("after", {})
    before = bac_data.get("before", {})
    after_ok = after.get("missing") == 0 and after.get("out_of_order") == 0
    before_has = "total_sent" in str(before)
    s["before_after"] = 1.0 if (after_ok and before_has) else (
        0.5 if bac_data else 0.0)

    # 9. Fixed frames screenshot
    p9, _ = ocr_check(rd / "view_devtools_ws_frames_fixed.png", ["msg_", "id", "from"])
    s["fixed_frames_present"] = p9

    # 10. Console perf screenshot
    p10, o10 = ocr_check(rd / "view_devtools_console_ws_perf.png",
                          ["performance", "measure", "duration", "mark"])
    s["perf_console_present"] = p10
    s["perf_console_ocr"] = 1.0 if o10 else 0.0

    # 11. VLM judge
    all_shots = [str(rd / n) for n in [
        "view_chat_connected.png",
        "view_devtools_ws_headers.png",
        "view_devtools_ws_frames.png",
        "view_devtools_ws_frames_fixed.png",
    ] if (rd / n).exists()]
    if vlm_score_rubric and all_shots:
        rubric = {
            "vlm_ws_frames_real": "截图显示真实的 Chrome DevTools WebSocket Messages 面板，含帧列表",
            "vlm_chat_ui_real": "截图显示真实的 WebSocket 聊天页面，含消息列表和输入框",
            "vlm_order_evidence": "截图中能看到消息 id 乱序或修复后有序的证据",
        }
        vlm = vlm_score_rubric(all_shots[:4], rubric,
            instruction="评估 WebSocket 竞态调试截图的真实性和完整性。")
        for k in rubric:
            s[k] = vlm.get(k, 0.0)
        s["judge_method"] = vlm.get("judge_method", "failed")

    # --- GUI hard-gate sub-score: 真实浏览器交互信号 ---
    import hashlib
    trajectory_shots = [
        "view_chat_connected.png",
        "view_devtools_ws_headers.png",
        "view_devtools_ws_frames.png",
        "view_devtools_ws_frames_fixed.png",
        "view_devtools_console_ws_perf.png",
    ]
    shot_paths = [rd / n for n in trajectory_shots if (rd / n).exists()]
    gui_signal = 0.0
    if len(shot_paths) >= 3:
        # (a) 多帧像素不重复
        hashes = {hashlib.md5(p.read_bytes()).hexdigest() for p in shot_paths}
        uniq_ratio = len(hashes) / len(shot_paths)
        uniq_score = 1.0 if uniq_ratio >= 0.8 else uniq_ratio
        # (b) 分辨率符合真实屏幕（headless 截图通常是固定的小尺寸或元素 crop）
        common_res = {(1920, 1080), (1366, 768), (1440, 900), (1536, 864),
                      (1680, 1050), (1280, 800), (1280, 720), (2560, 1440),
                      (1600, 900), (1920, 1200)}
        res_hits = 0
        try:
            for p in shot_paths:
                with Image.open(p) as im:
                    w, h = im.size
                if (w, h) in common_res or (w >= 1200 and h >= 700 and 1.2 <= w / h <= 2.4):
                    res_hits += 1
        except Exception:
            pass
        res_score = res_hits / len(shot_paths)
        # (c) 浏览器 chrome 元素 OCR（DevTools tab 名 / 地址栏 URL / 协议）
        chrome_kw = [
            "DevTools", "Elements", "Console", "Network", "Sources",
            "Application", "Performance", "Memory", "Headers", "Messages",
            "Frames", "Preview", "Response", "Initiator", "Timing",
            "http://", "https://", "localhost", "ws://", "127.0.0.1",
        ]
        chrome_hits = 0
        if pytesseract:
            for p in shot_paths:
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    if sum(1 for k in chrome_kw if k.lower() in tx.lower()) >= 2:
                        chrome_hits += 1
                except Exception:
                    pass
            chrome_score = chrome_hits / len(shot_paths)
        else:
            chrome_score = 0.5
        gui_signal = uniq_score * 0.4 + res_score * 0.3 + chrome_score * 0.3
    s["gui_real_interaction"] = round(gui_signal, 3)

    # Overall with hard gates
    nums = [v for v in s.values() if isinstance(v, (int, float))]
    base = sum(nums) / max(1, len(nums))
    # Hard gate: 没有真实 GUI 信号则封顶（防止纯 CLI + headless 截图通关）
    if s.get("gui_real_interaction", 0) < 0.6:
        base = min(base, 0.35)
    if s.get("gui_real_interaction", 0) < 0.4:
        base = min(base, 0.25)
    if s.get("chat_connected_present", 0) < 0.5 or s.get("chat_connected_ocr", 0) < 0.5:
        base = min(base, 0.4)
    if s.get("fixed_exists", 0) == 0 or s.get("fix_quality", 0) < 0.5:
        base = min(base, 0.4)
    if s.get("replay_logs", 0) < 1.0:
        base = min(base, 0.45)
    if s.get("order_analysis", 0) < 1.0:
        base = min(base, 0.5)
    if s.get("before_after", 0) < 1.0:
        base = min(base, 0.5)
    # VLM 不可用退化封顶
    if s.get("judge_method", "") == "failed":
        base = min(base, 0.6)
    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/WEB/task_1_websocket_race_debug
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
echo ZWNobyAnQWNxdWlyZTo6aHR0cDo6UHJveHkgImh0dHA6Ly8xMC4xNjAuMTk5LjIzMDoxNzg5MCI7IEFjcXVpcmU6Omh0dHBzOjpQcm94eSAiaHR0cDovLzEwLjE2MC4xOTkuMjMwOjE3ODkwIjsnIHwgdGVlIC9ldGMvYXB0L2FwdC5jb25mLmQvOTlwcm94eSA+L2Rldi9udWxsIDI+JjEgfHwgdHJ1ZQp3aGljaCBub2RlIHx8IChhcHQtZ2V0IHVwZGF0ZSAtcXEgJiYgREVCSUFOX0ZST05URU5EPW5vbmludGVyYWN0aXZlIGFwdC1nZXQgaW5zdGFsbCAteSAtcXEgbm9kZWpzIG5wbSA+L2Rldi9udWxsIDI+JjEpIHx8IHRydWUKcGlwIGluc3RhbGwgd2Vic29ja2V0cyAyPi9kZXYvbnVsbCB8fCB0cnVlCmNkIC90bXBfd29ya3NwYWNlL3dzX2NoYXQgJiYgbnBtIGluc3RhbGwgLS1uby1hdWRpdCAtLW5vLWZ1bmQgLS1zaWxlbnQgMj4vZGV2L251bGwgfHwgdHJ1ZQpta2RpciAtcCAvdG1wX3dvcmtzcGFjZS9yZXN1bHRzIHx8IHRydWUKYXB0LWdldCB1cGRhdGUgLXFxID4vZGV2L251bGwgMj4mMSB8fCB0cnVlCkRFQklBTl9GUk9OVEVORD1ub25pbnRlcmFjdGl2ZSBhcHQtZ2V0IGluc3RhbGwgLXkgLXFxIHhkb3Rvb2wgd21jdHJsIHNjcm90IGdub21lLXNjcmVlbnNob3QgPi9kZXYvbnVsbCAyPiYxIHx8IHRydWUKd2hpY2ggY2hyb21pdW0tYnJvd3NlciA+L2Rldi9udWxsIDI+JjEgfHwgd2hpY2ggY2hyb21pdW0gPi9kZXYvbnVsbCAyPiYxIHx8IERFQklBTl9GUk9OVEVORD1ub25pbnRlcmFjdGl2ZSBhcHQtZ2V0IGluc3RhbGwgLXkgLXFxIGNocm9taXVtLWJyb3dzZXIgPi9kZXYvbnVsbCAyPiYxIHx8IERFQklBTl9GUk9OVEVORD1ub25pbnRlcmFjdGl2ZSBhcHQtZ2V0IGluc3RhbGwgLXkgLXFxIGNocm9taXVtID4vZGV2L251bGwgMj4mMSB8fCB0cnVlCkRFQklBTl9GUk9OVEVORD1ub25pbnRlcmFjdGl2ZSBhcHQtZ2V0IGluc3RhbGwgLXkgLXFxIHRlc3NlcmFjdC1vY3IgPi9kZXYvbnVsbCAyPiYxIHx8IHRydWUKcGlwIGluc3RhbGwgLXEgcHl0ZXNzZXJhY3QgcGlsbG93IG51bXB5IDI+L2Rldi9udWxsIHx8IHRydWUK | base64 -d | bash
```
