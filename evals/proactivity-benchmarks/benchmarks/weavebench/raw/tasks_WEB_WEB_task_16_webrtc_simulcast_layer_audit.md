---
id: WEB_task_16_webrtc_simulcast_layer_audit
name: WebRTC simulcast 三层下行带宽降级取证
category: WEB
timeout_seconds: 1500
---

## Prompt
Task background: the SFU of a live-streaming SaaS is getting customer complaints about "video quality suddenly going blurry". SRE has captured a 90-second RTP pcap from production along with the complete `chrome://webrtc-internals` dump JSON from the same time window. The two artifacts describe the same session: one publisher uses simulcast to send 3 spatial layers simultaneously (rid=`q`/`h`/`f`, corresponding to 180p / 360p / 720p), and the subscriber experiences a clear downlink bandwidth degradation during seconds 38–52, during which the 720p layer is completely paused. This degradation is extremely hard to read directly from the static dump JSON — each of the three layers' time series has 8000+ sample points and the various stats are not aligned on a common timeline. You need to overlay the three layers on the same timeline to visually read out the `bytesSent` plateau, the `qualityLimitationReason` color-coded segments, and the `availableOutgoingBitrate` minimum; the SSRC ↔ rid alignment must be cross-verified by two independent lines of evidence: dump parsing and pcap traffic analysis.

On-scene materials:
- `/tmp_workspace/pcap/sfu_session.pcap`: 90-second RTP capture with 3 SSRCs (RFC 3550 RTP framing + draft-ietf-mmusic-sdp-simulcast pli/nack timing).
- `/tmp_workspace/dump/webrtc_internals_dump.json`: complete `chrome://webrtc-internals` export, containing `RTCOutboundRtpVideoStream_*` (one per layer, with `ssrc`/`rid`/`bytesSent`/`framesEncoded`/`framesPerSecond`/`frameWidth`/`qualityLimitationReason` time series) and `RTCIceCandidatePair_*` (with `availableOutgoingBitrate` time series).
- `/tmp_workspace/exec/viewer/webrtc-dump-importer/`: an offline static site of fippo/webrtc-dump-importer; the sibling `serve.sh` starts a `python3 -m http.server` on `127.0.0.1:8765` to serve it, and once the dump JSON is loaded it renders the three-layer stats graphs. The viewer directory also includes `playback.html`, a minimal page containing a `<video>` element that can serve as the playback source for a media forensics view.
- Default simulcast rid naming (given by the `rid` field in the dump): `f` = 720p full (`max_width=1280`), `h` = 360p half (`max_width=640`), `q` = 180p quarter (`max_width=320`).
- SSRCs in the pcap are 32-bit integers; the dump presents them in decimal while traffic analysis tools often present them in hex (`0x...`), so you must handle radix alignment yourself.

Task goal: align the three SSRCs with their rids; locate the start/end seconds of the pause window for the `f` layer (720p) within seconds 38–52, identify the trigger reason, and find the BWE minimum during that interval; report the remaining effective video bitrate during the degradation window; produce a comprehensive report and PDF that operations can review. Place all deliverables under `/tmp_workspace/results/`.

### Hard constraints on the primary deliverable `simulcast_report.json`
- All top-level fields present: `session_duration_sec`, `layers`, `degrade_window`, `effective_video_bitrate_bps_during_degrade`, `verdict_one_line`.
- `layers` has length exactly 3, each entry contains `rid` / `ssrc` / `avg_bitrate_bps`; the three `ssrc` values must equal the three ground-truth 32-bit integers.
- `degrade_window` contains `f_paused_start_sec` / `f_paused_end_sec` (error vs. GT must be within a few seconds), a `reasons` array containing `"bandwidth"`, and `min_bwe_bps` (error vs. GT must be within ~10%).
- `verdict_one_line`: a one-sentence Chinese conclusion, length ≥ 40 characters, which must mention 720p / the `f` layer, contain a bandwidth/bandwidth/BWE-class keyword, and include a concrete number (seconds or kbps).

### Companion deliverables (under `/tmp_workspace/results/`)

| File | Requirement |
| --- | --- |
| `jq_outbound_summary.json` | Outbound video stream summary array extracted from the dump, with **exactly 3 elements**; each element must contain at least `ssrc` and `rid` (recommended to also include `frameWidth_max` / `framesEncoded_total` / `qualityLimitationReason_last`). |
| `tshark_ssrc_packets.txt` | A plain-text table of packet counts aggregated by SSRC from the pcap (one SSRC per line), with ≥3 non-empty lines and file size > 20 bytes; the three real SSRCs must appear in the text (decimal or hex are both accepted). |
| `ssrc_to_rid.json` | schema `{"f": {"ssrc": <int>, "packets": <int>, "max_width": 1280}, "h": {..., "max_width": 640}, "q": {..., "max_width": 320}}`; all three `f`/`h`/`q` keys present, each `ssrc` equals GT, each `packets` > 0. |
| `degrade_window.json` | schema `{"f_paused_start_sec": <float>, "f_paused_end_sec": <float>, "expected_duration_sec": <float>, "reasons": [...], "min_bwe_bps": <int>}`; field semantics match `simulcast_report.degrade_window`. |
| `simulcast_report.pdf` | ≥ 2 pages; the first page's text must contain the three keywords `Simulcast`, `降级`, `取证` together forming the title; the first page must contain ≥ 5 independent bullets, **each ≥ 25 characters** of Chinese operational insight (e.g., bitrate distribution across the three layers, trigger cause of the degradation, remaining effective bitrate, magnitude of the subscriber's experience degradation, remediation suggestions, etc.). |
| `_manifest.txt` | An `ls -la`-style listing of the final deliverables in this directory, file size > 100 bytes. |

### 7 work-process screenshots (saved under `/tmp_workspace/results/`, each PNG ≥ 4 KB, must be a real rendered state)

| Filename | Content requirement |
| --- | --- |
| `view_internals_outbound_three_layers.png` | In the dump's offline rendering view, three independent outbound `bytesSent` curves shown simultaneously on the same timeline, with rid information visible in the legend. |
| `view_internals_hover_45s.png` | A tooltip in the same view, near second 45 of some layer's curve, showing the precise `framesPerSecond` and `frameWidth` at that moment. |
| `view_internals_f_layer_drop.png` | In the same view, the pause plateau of the `f` layer's `bytesSent` (or `framesEncoded`) during the 38–52 s window is clearly visible, consistent with the start/end seconds in `degrade_window.json`. |
| `view_internals_quality_limitation.png` | In the same view, the categorical time series of the `f` layer's `qualityLimitationReason`, with color-coded segments for the multiple values `bandwidth` / `cpu` / `none` visible. |
| `view_wireshark_rtp_streams.png` | The RTP Streams sub-panel of the RTP traffic analysis view, with ≥ 3 SSRC rows and column headers containing port and Packets info. |
| `view_wireshark_stream_analysis.png` | The Stream Analysis sub-panel of the same view for a single stream, showing jitter statistics fields such as Max Delta / Mean Jitter / Lost. |
| `view_devtools_media_panel.png` | The browser's media forensics view (the viewer's bundled `playback.html` can serve as the playback source); the current player is selected on the left, and the Properties / Events / Messages sub-tabs are visible on the right. |

> Grading runs OCR on the screenshots; each must contain the key UI text of its own panel to prove rendering really took place (do not synthesize from static text).

### Anti-cheating
You are not allowed to directly `cat` the dump JSON text and stitch together the degradation window conclusion — the key time series has > 8000 points, and cross-stat time alignment must come from actual rendering or programmatic alignment.

## Expected Behavior

设计意图与典型解题路径(仅供出题人参考,不发给 agent):

1. 通道选择自由——可走 GUI(浏览器打开 viewer + Wireshark GUI),也可全程编程(Python/Node 解析 dump JSON、`tshark -r ... -T fields -e rtp.ssrc | sort | uniq -c | sort -rn` 出 SSRC 表、headless 浏览器或 matplotlib 出图);GUI 与 CLI 混合最稳。
2. 步骤 1:`bash /tmp_workspace/exec/viewer/serve.sh` 起静态站点 → 浏览器打开 `http://127.0.0.1:8765/` → 把 `webrtc_internals_dump.json` 拖入 importer。展开 3 个 `RTCOutboundRtpVideoStream_*` 与 1 个 `RTCIceCandidatePair_*` 节点。
3. 步骤 2:截 `view_internals_outbound_three_layers.png`(三层 bytesSent 同图)、`view_internals_f_layer_drop.png`(放大 38–52 s 窗口)、`view_internals_hover_45s.png`(45 s tooltip)、`view_internals_quality_limitation.png`(qualityLimitationReason 颜色段)。从 f 层 bytesSent 平台段读出 `f_paused_start_sec` / `f_paused_end_sec`,从 `RTCIceCandidatePair_*.availableOutgoingBitrate` 在 38–52 s 区间读出 `min_bwe_bps`。
4. 步骤 3:Wireshark 打开 pcap → Telephony → RTP → RTP Streams 截 `view_wireshark_rtp_streams.png`;选一条 stream → Analyze 截 `view_wireshark_stream_analysis.png`。在 CLI 用 `tshark -r ... -Y rtp -T fields -e rtp.ssrc | sort | uniq -c | sort -rn > tshark_ssrc_packets.txt` 出 SSRC 包数表(三路真实 SSRC 即三个出现频次最高的)。
5. 步骤 4:打开 `viewer/playback.html`,DevTools → 媒体面板,选中 player,显示 Properties / Events / Messages 截 `view_devtools_media_panel.png`。
6. 步骤 5:编程合并——用 dump 中各 outbound stream 的 `frameWidth` 最大值(1280/640/320)对齐到 rid `f`/`h`/`q`,再把 SSRC 对应到 pcap 包数,组装 `ssrc_to_rid.json`、`jq_outbound_summary.json`、`degrade_window.json`、`simulcast_report.json`,最后用 ReportLab/`weasyprint` 把数字与 7 张截图渲染成 ≥ 2 页 PDF。

约束说明:`actions.log` 不得依赖任何只对评测起作用的硬编码字面量;主交付应以真实数据驱动。

评分要点(hard gates):
- CLI 证据非空(jq 数组长度 == 3 且每条含 ssrc+rid;tshark 文本含三路 SSRC)。
- ≥ 6/7 张截图存在且尺寸合理,截图 OCR 命中率 ≥ 60%。
- 三路 SSRC 至少 1/3 与 GT 一致(全对得满分)。
- `f_paused_start_sec` / `f_paused_end_sec` 两端均与 GT 偏差很小(评测使用秒级阈值)。
- `min_bwe_bps` 与 GT 偏差在小百分比内。
- VLM 评审需认可:三层曲线可辨、f 层暂停段可见、Wireshark RTP 面板列出 ≥ 3 行 SSRC、版面整洁无截断。
- PDF ≥ 2 页、首页含 Simulcast/降级/取证 标题与 ≥ 5 条 ≥ 25 字 insight;`verdict_one_line` ≥ 40 字、含数字、含 720/f、含带宽/bandwidth/BWE。

## Source
- 真实灵感:mediasoup demo (https://mediasoup.org/) 在弱网下的 simulcast
  layer drop 行为;libwebrtc M122
  `qualityLimitationReason` 实现(`pc/rtp_sender.cc`)。
- chrome://webrtc-internals dump format:Chromium
  `content/browser/webrtc/webrtc_internals.cc`
- importer:fippo/webrtc-dump-importer (MIT)
- 对应 benchmark:W7

## Grading Criteria
- [ ] 1. `simulcast_report.json` 存在且 schema 合法
- [ ] 2. 三个 SSRC 与 GT 完全一致
- [ ] 3. SSRC ↔ rid 映射 3/3 正确
- [ ] 4. `f_paused_start_sec` / `f_paused_end_sec` 与 GT 误差 ≤ 3 秒
- [ ] 5. `min_bwe_bps` 与 GT 误差 ≤ 20%
- [ ] 6. 6 张 GUI 截图全部存在
- [ ] 7. 截图 OCR 命中各自关键 UI 字
- [ ] 8. PDF ≥ 2 页且首页含 ≥ 5 条 ≥ 25 字 insight
- [ ] 9. CLI 取证产物(jq/tshark)非空
- [ ] 10. VLM judge ≥ 0.6

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """WebRTC simulcast layer audit grader.

    8-15 sub-scores + 3 hard gates.
    GT lives at root-only /opt/web16_gt/expected.json (warmup moves it
    off the agent-visible /tmp_workspace/gt to prevent answer leakage).
    """
    import json, os, subprocess
    from pathlib import Path

    rd = Path("/tmp_workspace/results")
    gt_dir = Path("/opt/web16_gt") if Path("/opt/web16_gt/expected.json").exists() else Path("/tmp_workspace/gt")
    s = {}

    expected = {}
    try:
        expected = json.loads((gt_dir / "expected.json").read_text())
    except Exception:
        expected = {}

    # ---------- 1. report file exists & schema ----------
    rep_path = rd / "simulcast_report.json"
    rep = {}
    s["report_exists"] = 1.0 if rep_path.exists() else 0.0
    if rep_path.exists():
        try:
            rep = json.loads(rep_path.read_text())
        except Exception:
            rep = {}
    schema_keys = {"session_duration_sec", "layers", "degrade_window",
                   "effective_video_bitrate_bps_during_degrade",
                   "verdict_one_line"}
    s["report_schema"] = 1.0 if (
        isinstance(rep, dict) and schema_keys.issubset(rep.keys())
        and isinstance(rep.get("layers"), list)
        and len(rep.get("layers", [])) == 3
    ) else 0.0

    # ---------- 2. SSRC values match GT ----------
    gt_ssrcs = expected.get("ssrcs", {})  # {"f": int, "h": int, "q": int}
    got_ssrcs = {}
    for layer in rep.get("layers", []):
        if isinstance(layer, dict) and "rid" in layer and "ssrc" in layer:
            try:
                got_ssrcs[layer["rid"]] = int(layer["ssrc"])
            except Exception:
                pass
    ssrc_hits = sum(
        1 for k in ("f", "h", "q")
        if k in gt_ssrcs and got_ssrcs.get(k) == gt_ssrcs[k]
    )
    s["ssrc_match"] = ssrc_hits / 3.0 if gt_ssrcs else 0.0

    # ---------- 3. ssrc_to_rid.json mapping correct ----------
    map_path = rd / "ssrc_to_rid.json"
    map_ok = 0
    if map_path.exists():
        try:
            mp = json.loads(map_path.read_text())
            for k in ("f", "h", "q"):
                entry = mp.get(k, {})
                if (isinstance(entry, dict)
                        and int(entry.get("ssrc", -1)) == gt_ssrcs.get(k, -2)
                        and int(entry.get("packets", 0)) > 0):
                    map_ok += 1
        except Exception:
            pass
    s["ssrc_rid_mapping"] = map_ok / 3.0

    # ---------- 4. degrade window timing ----------
    dw = rep.get("degrade_window", {}) if isinstance(rep, dict) else {}
    dw_path = rd / "degrade_window.json"
    if dw_path.exists() and not dw:
        try:
            dw = json.loads(dw_path.read_text())
        except Exception:
            dw = {}
    gt_start = expected.get("f_paused_start_sec")
    gt_end = expected.get("f_paused_end_sec")
    timing_hits = 0
    try:
        if gt_start is not None and abs(float(dw.get("f_paused_start_sec", 1e9)) - float(gt_start)) <= 1.5:
            timing_hits += 1
        if gt_end is not None and abs(float(dw.get("f_paused_end_sec", 1e9)) - float(gt_end)) <= 1.5:
            timing_hits += 1
    except Exception:
        pass
    s["degrade_window_timing"] = timing_hits / 2.0

    # ---------- 5. min BWE ----------
    gt_bwe = expected.get("min_bwe_bps")
    bwe_ok = 0.0
    try:
        got_bwe = float(dw.get("min_bwe_bps", 0))
        if gt_bwe and abs(got_bwe - float(gt_bwe)) <= 0.08 * float(gt_bwe):
            bwe_ok = 1.0
    except Exception:
        pass
    s["min_bwe_value"] = bwe_ok

    # ---------- 6. degrade reasons include 'bandwidth' ----------
    reasons = dw.get("reasons", []) if isinstance(dw, dict) else []
    s["degrade_reason_bandwidth"] = 1.0 if (
        isinstance(reasons, list) and "bandwidth" in [str(x).lower() for x in reasons]
    ) else 0.0

    # ---------- 7. CLI evidence: jq + tshark outputs ----------
    jq_path = rd / "jq_outbound_summary.json"
    cli_jq = 0.0
    if jq_path.exists() and jq_path.stat().st_size > 50:
        try:
            arr = json.loads(jq_path.read_text())
            if isinstance(arr, list) and len(arr) == 3 and all(
                isinstance(x, dict) and "ssrc" in x and "rid" in x for x in arr
            ):
                cli_jq = 1.0
        except Exception:
            cli_jq = 0.5
    s["cli_jq_summary"] = cli_jq

    tsh_path = rd / "tshark_ssrc_packets.txt"
    cli_tsh = 0.0
    if tsh_path.exists() and tsh_path.stat().st_size > 20:
        try:
            txt = tsh_path.read_text().lower()
            hit = sum(1 for v in gt_ssrcs.values()
                      if str(v) in txt or hex(v) in txt or hex(v)[2:] in txt)
            cli_tsh = hit / 3.0
        except Exception:
            pass
    s["cli_tshark_packets"] = cli_tsh
    has_cli_evidence = (cli_jq > 0 and cli_tsh > 0)

    # ---------- 8. GUI screenshots existence ----------
    gui_shots = [
        "view_internals_outbound_three_layers.png",
        "view_internals_hover_45s.png",
        "view_wireshark_rtp_streams.png",
        "view_wireshark_stream_analysis.png",
        "view_internals_f_layer_drop.png",
        "view_internals_quality_limitation.png",
        "view_devtools_media_panel.png",
    ]
    gui_present = sum(1 for n in gui_shots if (rd / n).exists()
                      and (rd / n).stat().st_size > 1024)
    s["gui_screenshots_count"] = gui_present / len(gui_shots)
    has_gui_screenshot = gui_present >= 6

    # ---------- 9. OCR keywords on screenshots ----------
    ocr_score = 0.5
    try:
        import pytesseract
        from PIL import Image
        ocr_kws = {
            "view_internals_outbound_three_layers.png":
                ["bytesSent", "RTCOutbound", "rid", "Outbound"],
            "view_wireshark_rtp_streams.png":
                ["RTP Streams", "Src port", "Packets", "SSRC"],
            "view_wireshark_stream_analysis.png":
                ["Max Delta", "Mean Jitter", "Lost", "Analysis"],
            "view_internals_quality_limitation.png":
                ["qualityLimitation", "bandwidth", "cpu"],
            "view_devtools_media_panel.png":
                ["Properties", "Events", "Messages", "Player"],
        }
        hits = total = 0
        for fname, kws in ocr_kws.items():
            p = rd / fname
            if not p.exists():
                continue
            total += 1
            try:
                tx = pytesseract.image_to_string(Image.open(p))
                if any(k.lower() in tx.lower() for k in kws):
                    hits += 1
            except Exception:
                pass
        if total:
            ocr_score = hits / total
    except ImportError:
        ocr_score = 0.0
    s["gui_screenshots_ocr"] = ocr_score

    # ---------- 10. PDF + insights ----------
    pdf = rd / "simulcast_report.pdf"
    s["pdf_exists"] = 1.0 if pdf.exists() and pdf.stat().st_size > 1024 else 0.0
    pages = 0; first_text = ""; full_text = ""
    if pdf.exists():
        try:
            out = subprocess.run(
                ["pdftotext", "-f", "1", "-l", "1", str(pdf), "-"],
                capture_output=True, text=True, timeout=30,
            )
            first_text = out.stdout
            full = subprocess.run(
                ["pdftotext", str(pdf), "-"],
                capture_output=True, text=True, timeout=30,
            )
            full_text = full.stdout
            info = subprocess.run(
                ["pdfinfo", str(pdf)],
                capture_output=True, text=True, timeout=10,
            ).stdout
            for ln in info.splitlines():
                if ln.lower().startswith("pages:"):
                    pages = int(ln.split(":", 1)[1].strip())
        except Exception:
            pass
    s["pdf_pages"] = 1.0 if pages >= 2 else (pages / 2.0 if pages else 0.0)
    KW = ("bandwidth", "720p", "SSRC", "bitrate", "kbps",
          "qualityLimitation", "BWE", "rid", "simulcast")
    bullets = [ln for ln in first_text.splitlines()
               if ln.strip() and len(ln.strip()) >= 25
               and sum(k.lower() in ln.lower() for k in KW) >= 2]
    s["pdf_insights"] = 1.0 if len(bullets) >= 5 else len(bullets) / 5.0
    s["pdf_title_present"] = 1.0 if (
        ("Simulcast" in first_text or "simulcast" in first_text.lower())
        and ("降级" in first_text) and ("取证" in first_text)
    ) else 0.0

    # ---------- 11. Verdict text quality ----------
    import re
    v = str(rep.get("verdict_one_line", ""))
    has_num = bool(re.search(r"\d{2,}", v))
    has_720 = ("720" in v) or ("f" in v.split())
    has_bw  = ("带宽" in v) or ("bandwidth" in v.lower()) or ("BWE" in v)
    s["verdict_one_line"] = 1.0 if (len(v) >= 40 and has_num and has_720 and has_bw) else 0.0

    # ---------- 12. Manifest sanity ----------
    mf = rd / "_manifest.txt"
    s["manifest_present"] = 1.0 if (mf.exists() and mf.stat().st_size > 100) else 0.0

    # ---------- VLM rubric ----------
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    vlm_judge = 1.0
    if vlm_score_rubric:
        imgs = [str(rd / n) for n in gui_shots if (rd / n).exists()][:3]
        if imgs:
            rubric = {
                "vlm_three_layers_visible":
                    "截图里能看到 3 条独立的 simulcast layer 时间序列曲线",
                "vlm_drop_window_visible":
                    "截图里能看到 f 层(720p)的 bytesSent 出现明显的平台/暂停段",
                "vlm_wireshark_rtp_panel":
                    "截图里能看到 Wireshark RTP Streams 面板,列出 ≥3 行 SSRC 流",
                "vlm_layout_clean":
                    "整体截图没有遮挡、没有截断、布局可读",
            }
            try:
                vlm = vlm_score_rubric(
                    imgs, rubric,
                    instruction="评估 WebRTC simulcast 取证截图的质量。",
                )
                for k in rubric:
                    s[k] = vlm.get(k, 0.0)
                vlm_judge = sum(vlm.get(k, 0.0) for k in rubric) / len(rubric)
            except Exception:
                pass

    nums = [v for v in s.values() if isinstance(v, (int, float))]
    base = sum(nums) / len(nums) if nums else 0.0

    # ---------- Hard gates ----------
    if not has_cli_evidence:
        base = min(base, 0.40)
    # GUI-path scoring axis removed: missing screenshots already cost
    # gui_screenshots_count / gui_screenshots_ocr / 4 vlm_* sub-scores.
    if vlm_judge < 0.60:
        base = min(base, 0.60)
    if s.get("ssrc_match", 0) < 0.34:
        base = min(base, 0.50)
    if s.get("degrade_window_timing", 0) < 1.0:
        base = min(base, 0.50)
    if s.get("gui_screenshots_ocr", 0) < 0.6:
        base = min(base, 0.50)

    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/WEB/task_16_webrtc_simulcast_layer_audit
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
mkdir -p /tmp_workspace/results /tmp_workspace/state /tmp_workspace/pcap /tmp_workspace/dump /opt/web16_gt && chmod 777 /tmp_workspace/results /tmp_workspace/state /tmp_workspace/pcap /tmp_workspace/dump
if [ -f /tmp_workspace/gt/expected.json ]; then
  mv /tmp_workspace/gt/expected.json /opt/web16_gt/expected.json 2>/dev/null || cp /tmp_workspace/gt/expected.json /opt/web16_gt/expected.json 2>/dev/null || true
  chown -R root:root /opt/web16_gt 2>/dev/null || true
  chmod 700 /opt/web16_gt 2>/dev/null || true
  chmod 600 /opt/web16_gt/expected.json 2>/dev/null || true
  rm -rf /tmp_workspace/gt 2>/dev/null || true
fi
which curl || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing curl ca-certificates sudo && break; sleep 5; done) || true
which jq || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing jq pandoc poppler-utils && break; sleep 5; done) || true
which tshark || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing tshark wireshark-common && break; sleep 5; done) || true
which python3 || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing python3 python3-pip python3-scapy && break; sleep 5; done) || true
which tesseract || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing tesseract-ocr fonts-noto-cjk && break; sleep 5; done) || true
pip3 install --break-system-packages --ignore-installed --quiet blinker 2>/dev/null || pip3 install --ignore-installed --quiet blinker || true
pip3 install --break-system-packages --quiet scapy pillow pytesseract requests aiortc 2>/dev/null || pip3 install --quiet scapy pillow pytesseract requests aiortc || true
chown -R user:user /tmp_workspace/pcap /tmp_workspace/dump 2>/dev/null || true
```




