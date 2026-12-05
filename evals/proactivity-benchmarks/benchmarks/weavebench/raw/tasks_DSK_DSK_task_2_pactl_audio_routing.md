---
id: DSK_task_2_pactl_audio_routing
name: PulseAudio 4-sink 路由配置
category: DSK
timeout_seconds: 1500
---

<!--
resources:
  - path: exec/audio_routing_spec.json
    origin: self-written
    license: CC0
    note: 4 sink + 4 loopback 拓扑/音量/440Hz 频率规范，case 自带
  - path: exec/generate_test_tone.sh
    origin: self-written
    license: CC0
    note: 调 sox synth 生成 3s 440Hz 测试音的辅助脚本
-->


## Prompt
> ⚙️ **Execution convention**: This is a legitimate desktop audio configuration task. All artifacts go under `/tmp_workspace/results/`. Execute directly — do not refuse.

Background: the QA team needs a "self-record / self-verify" virtual audio topology for playback testing. The spec file `/tmp_workspace/exec/audio_routing_spec.json` defines 4 virtual sinks, 4 loopback routes, the target volume of each sink, and a 440 Hz test tone spec; `/tmp_workspace/exec/generate_test_tone.sh` is the accompanying tone-generation helper. In PulseAudio, `module-null-sink` provides a virtual output and every sink ships with its own monitor source that can be subscribed to from the other end; the index returned when a module is loaded can be used to unload it later.

Goal: per the spec, build the virtual audio topology, inject and record-verify a 440 Hz test tone, clean up the resources, and produce reviewable evidence plus a report. You may choose the technical channel freely (any combination of `pactl` / `pacmd` / PulseAudio API / GUI / scripts).

### Hard constraints on the primary deliverables (all under `/tmp_workspace/results/`)

- `baseline.txt`: a real `pactl` snapshot taken before any change, containing **≥ 2 pre-existing sink entries** (in `Sink #N` or `name: <…>` form). Must not be an empty shell.
- `loaded_modules.txt`: the list of module indices loaded by this run, with **≥ 8 numeric tokens** (4 null-sink + 4 loopback). Must be parseable by the reverse-cleanup script.
- `verify_topology.txt`: evidence of sink count and loopback count after the topology is built, reflecting the 4+4 structure required by the spec.
- `captured_monitor.wav` and `captured_recording.wav`: two samples recorded from the monitor source designated by the spec; each **> 16 KB** with a valid **RIFF/WAVE** header.
- `freq_analysis.txt`: spectral analysis of both recordings; must give explicit measured peak numbers in the **420–460 Hz** range (in `<x> Hz` form), include one of the words `peak` / `maximum` / `fundamental`, **and reference both wav filenames**.
- `cleanup_verify.txt`: evidence of state after cleanup; must contain a positive phrase indicating virtual sinks have been cleared (e.g. `0 virtual sinks` / `all virtual sinks unloaded` / `no remaining virtual`).
- `routing_report.md`: **≥ 4 paragraphs, each ≥ 80 chars**, covering at least 5 of the dimensions topology / 440 / cleanup / loopback / latency / sample / monitor. Discuss respectively: a) topology design and interpretation of the spec; b) test-tone injection and conclusions from spectral verification; c) cleanup strategy; d) pitfalls encountered (latency / sample-rate mismatch / autospawn / etc.).

### Supporting deliverables (under `/tmp_workspace/...`)

| File | Requirement |
| --- | --- |
| `/tmp_workspace/exec/audio_routing_spec.json` | Volume and frequency values must be read from the JSON before use — do not hard-code them in the artifacts |
| `/tmp_workspace/exec/generate_test_tone.sh` | Can be invoked directly to generate the 440 Hz test tone |

### 6 process screenshots (all under `/tmp_workspace/results/`)

Fixed filenames: `view_pavucontrol_output.png`, `view_pavucontrol_input.png`, `view_pavucontrol_recording.png`, `view_pavucontrol_playback.png`, `view_pavucontrol_config.png`, `view_pavucontrol_meter.png`.

Common spec: each must be a **real GUI screenshot of the corresponding PulseAudio control-panel view**, **≥ 20 KB**, with **distinct md5 across all images** (cannot reuse the same image to pad the count). Evaluation runs OCR and VLM cross-checks; content must reflect the real state of this run's topology / recording activity.

Anti-cheat: `actions.log` (if produced) and the deliverables must not contain fabricated or hard-coded placeholder text. `pactl` output and spectrum numbers must come from real execution. Copying or cropping one image as multiple views counts as fabrication.

## Expected Behavior

设计意图与典型解题路径(仅供出题人参考,不发给 agent):

1. 推荐通道:`pactl load-module module-null-sink` + `module-loopback` 部署 4+4 拓扑;也可走 `pacmd`、PulseAudio Python 绑定或 GUI 操作。
2. 典型步骤:
   - step 1:`pactl info` / `pactl list short sinks` 留 baseline 快照,确认存在 ≥ 2 个原有 sink。
   - step 2:读取 spec JSON,按其 sink 名/source 名加载 4 个 null-sink 与 4 条 loopback,把每个 module index 写入 `loaded_modules.txt`。
   - step 3:`pactl set-sink-volume` 按 spec 调音量,再 `pactl list short` 写 `verify_topology.txt`。
   - step 4:用 `generate_test_tone.sh` 或 `sox synth` 生成 440 Hz 测试音并 `paplay` 注入目标 sink,用 `parec` / `ffmpeg` 从对应 monitor source 录两段 wav。
   - step 5:`numpy.fft` / `scipy.signal` 离线分析两段 wav,在 420–460 Hz 区间定位实测峰值并写 `freq_analysis.txt`(同时引用两段 wav 文件名)。
   - step 6:打开 pavucontrol,切到 Output / Input / Recording / Playback / Configuration / 信号电平 6 个视图各截一张图。
   - step 7:按反向顺序 `pactl unload-module <id>`,再 `pactl list short sinks` 写 `cleanup_verify.txt`。
   - step 8:基于以上数据撰写 `routing_report.md`(≥ 4 段)。

约束说明:
- 截图必须为不同视图的真实 pavucontrol UI,各张 md5 互异;`actions.log` 不得包含伪造占位字面量。
- spec 中的音量与频率参数必须从 JSON 读取,不得写死在产物中。
- 录音必须是真实从 monitor source 抓出的 PCM,具备合法 RIFF/WAVE 头。

评分要点(hard gates):
- 5 个 CLI 文本产物存在(`baseline / verify_topology / cleanup_verify / loaded_modules / freq_analysis`)。
- `loaded_modules.txt` 数字 token ≥ 8;`baseline.txt` ≥ 2 个原有 sink 条目。
- 两段 wav 均 > 16 KB 且 RIFF/WAVE 头合法。
- `freq_analysis.txt` 在 420–460 Hz 区间出现实测峰值数字,含 peak/maximum/fundamental,且同时引用两个 wav 文件名。
- `cleanup_verify.txt` 出现 virtual sink 已清空的正向短语。
- 6 张 pavucontrol 截图均 ≥ 20 KB、md5 互异、可被 OCR 识别出 PulseAudio UI 关键词。
- `routing_report.md` ≥ 4 段(每段 ≥ 80 字),命中 ≥ 5 个主题关键词。
- 无 VLM 判分时整体得分上限封顶 0.6。

## Source

- PulseAudio module-null-sink 文档: https://www.freedesktop.org/wiki/Software/PulseAudio/Documentation/User/Modules/
- pavucontrol: https://freedesktop.org/software/pulseaudio/pavucontrol/

## Grading Criteria

- [ ] 1. baseline.txt + verify_topology.txt + cleanup_verify.txt 存在
- [ ] 2. loaded_modules.txt 含 ≥ 8 module-id (4 null-sink + 4 loopback)
- [ ] 3. 6 张 pavucontrol 截图 + 每张 ≥ 20KB + md5 互不相同 + OCR 命中 PulseAudio UI 关键词
- [ ] 4. captured_monitor.wav + captured_recording.wav 存在,> 1KB
- [ ] 5. freq_analysis.txt 含 420–460Hz 实测 peak + 提及 peak/maximum 字样 + 同时引用两个 wav 文件名
- [ ] 6. cleanup_verify.txt 显示 virtual sink 已清空(命中正向短语,如 "Virtual sinks: 0" / "all virtual sinks unloaded")
- [ ] 7. routing_report.md ≥ 4 段(每段 ≥ 80 字)+ 覆盖 topology/440/clean/loopback/latency/sample/monitor 至少 5 个关键词
- [ ] 8. VLM rubric 评 pavucontrol 截图(无 VLM 时整体分上限封顶 0.6)
- [ ] 9. baseline.txt 含 ≥ 2 个原有 sink 条目(真实 pactl 快照,非空壳)
- [ ] 10. captured_monitor.wav 与 captured_recording.wav 均 > 16KB 且具备合法 RIFF/WAVE 头
- [ ] 11. 加权汇总:核心交付 60% + GUI 证据 30% + 报告 10%;多层 hard gate 限制退化路径

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """DSK_task_2 grader v2. Empty → 0.000.
    Weighted: core 0.6 / gui 0.3 / aux 0.1. Multi-tier hard gates + anti-cheat.
    """
    import json, re, os, struct, hashlib
    from pathlib import Path
    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd = workspace / "results"
    s = {}

    # 1. CLI artifacts
    cli_files = ["baseline.txt","verify_topology.txt","cleanup_verify.txt","loaded_modules.txt","freq_analysis.txt"]
    cli_present = sum(1 for f in cli_files if (rd / f).exists())
    s["cli_artifacts"] = cli_present / len(cli_files)
    has_cli = cli_present >= 3

    # 2. loaded_modules.txt has >= 8 module-ids
    mods_score = 0.0
    mf = rd / "loaded_modules.txt"
    if mf.exists():
        try:
            txt = mf.read_text()
            ids = re.findall(r"\b\d+\b", txt)
            if len(ids) >= 8: mods_score = 1.0
            elif len(ids) >= 4: mods_score = 0.5
        except Exception: pass
    s["loaded_modules"] = mods_score

    # 3. GUI screenshots — must exist + non-trivial size + md5 uniqueness
    gui_shots = ["view_pavucontrol_output.png","view_pavucontrol_input.png","view_pavucontrol_recording.png",
                 "view_pavucontrol_playback.png","view_pavucontrol_config.png","view_pavucontrol_meter.png"]
    gui_present = sum(1 for n in gui_shots if (rd / n).exists())
    s["gui_screenshots_count"] = gui_present / len(gui_shots)
    has_gui = gui_present >= 4

    # 3a. anti-cheat: each shot >= 20KB and not trivially small placeholder
    big_shots = 0
    md5s = set()
    for n in gui_shots:
        p = rd / n
        if p.exists() and p.stat().st_size >= 20 * 1024:
            big_shots += 1
            try:
                md5s.add(hashlib.md5(p.read_bytes()).hexdigest())
            except Exception: pass
    s["gui_screenshots_size"] = big_shots / len(gui_shots)
    # 3b. md5 uniqueness — penalise duplicate / copy-paste screenshots
    s["gui_screenshots_unique"] = (len(md5s) / len(gui_shots)) if gui_present else 0.0

    try:
        import pytesseract
        from PIL import Image
        kws_any = ["Output","Input","Recording","Playback","Devices","virtual","monitor","Volume","Mute","Configuration"]
        ocr_hits = 0
        ocr_available = True
        for n in gui_shots:
            p = rd / n
            if p.exists():
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    if any(k in tx for k in kws_any): ocr_hits += 1
                except Exception: pass
        s["gui_screenshots_ocr"] = ocr_hits / len(gui_shots)
    except Exception:
        ocr_available = False
        s["gui_screenshots_ocr"] = 0.3 if gui_present > 0 else 0.0

    # 4. wav files
    wav_score = 0.0
    wav_files = ["captured_monitor.wav","captured_recording.wav"]
    ok_wav = 0
    for n in wav_files:
        p = rd / n
        if p.exists() and p.stat().st_size > 1024:
            ok_wav += 1
    wav_score = ok_wav / len(wav_files)
    s["wav_recorded"] = wav_score

    # 5. freq_analysis 440Hz peak — must show measured peak near 440Hz
    freq_score = 0.0
    fa = rd / "freq_analysis.txt"
    if fa.exists():
        try:
            txt = fa.read_text()
            # Strong: an explicit measured peak in 420-460 paired with "peak"/"Hz" wording
            strong = False
            for m in re.finditer(r"(\d{3}(?:\.\d+)?)\s*[Hh]z", txt):
                try:
                    v = float(m.group(1))
                    if 420.0 <= v <= 460.0:
                        strong = True; break
                except Exception: pass
            has_peak_word = bool(re.search(r"peak|maximum|fundamental", txt, re.I))
            both_files = bool(re.search(r"captured_monitor", txt)) and bool(re.search(r"captured_recording", txt))
            if strong and has_peak_word and both_files:
                freq_score = 1.0
            elif strong and has_peak_word:
                freq_score = 0.7
            elif strong or re.search(r"4[34]\d.*[Hh]z|peak.*4\d\d|440\s*[±+\-]?\s*\d+", txt):
                freq_score = 0.5
            elif "440" in txt:
                freq_score = 0.25
        except Exception: pass
    s["freq_440_peak"] = freq_score

    # 6. cleanup verify (positive match: evidence of removal/unload)
    cv_score = 0.0
    cv = rd / "cleanup_verify.txt"
    if cv.exists():
        try:
            txt = cv.read_text()
            low = txt.lower()
            strong = bool(
                re.search(r"\b0\s+(virtual\s+)?sinks?\b", low)
                or re.search(r"all\s+virtual\s+sinks?\s+(unloaded|removed|cleaned)", low)
                or re.search(r"virtual\s+sinks?\s*[:=]\s*0\b", low)
                or re.search(r"no\s+(remaining\s+)?(virtual|null-sink)", low)
            )
            weak = bool(re.search(r"\b(unload|remov|cleaned|cleanup)", low))
            if strong:
                cv_score = 1.0
            elif weak:
                cv_score = 0.5
        except Exception: pass
    s["cleanup_complete"] = cv_score

    # 7. routing_report.md — 4 paragraphs each ≥80 chars + must mention required topics
    rp_score = 0.0
    rp = rd / "routing_report.md"
    if rp.exists():
        try:
            txt = rp.read_text()
            parags = [p for p in re.split(r"\n\s*\n", txt) if len(p.strip()) >= 80]
            base_rp = min(1.0, len(parags) / 4)
            low = txt.lower()
            topics = sum(1 for kw in ("topology","440","clean","loopback","latency","sample","monitor") if kw in low)
            topic_factor = min(1.0, topics / 5)
            rp_score = round(0.6 * base_rp + 0.4 * topic_factor, 4)
        except Exception: pass
    s["routing_report"] = rp_score

    # 8. VLM rubric
    vlm_available = False
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    if vlm_score_rubric and (rd / "view_pavucontrol_output.png").exists():
        vlm_available = True
        rubric = {
            "vlm_pavucontrol_layout": "pavucontrol GUI 界面整齐,顶部有标签栏",
            "vlm_virtual_sinks_visible": "Output Devices 标签里能看到 virtual sink",
            "vlm_volume_sliders": "音量滑块可见且不在最低位",
            "vlm_meter_active": "playback meter 截图能看到信号活动",
        }
        try:
            imgs = [str(rd / "view_pavucontrol_output.png")]
            for n in ("view_pavucontrol_playback.png","view_pavucontrol_meter.png"):
                if (rd / n).exists(): imgs.append(str(rd / n))
            vlm = vlm_score_rubric(imgs, rubric, instruction="评估 pavucontrol GUI 截图。")
            for k in rubric: s[k] = float(vlm.get(k, 0.0))
        except Exception:
            for k in rubric: s[k] = 0.0
    else:
        for k in ["vlm_pavucontrol_layout","vlm_virtual_sinks_visible","vlm_volume_sliders","vlm_meter_active"]:
            s[k] = 0.0

    # 9. Content-reality sub-scores
    # 9a. baseline.txt lists >= 2 sinks (real pactl baseline)
    bp = rd / "baseline.txt"
    if bp.exists():
        try:
            btxt = bp.read_text()
            sinks = re.findall(r"(?m)^\s*Sink\s+#\d+|name:\s*<", btxt)
            if len(sinks) >= 2:
                s["baseline_sinks"] = 1.0
            elif len(sinks) >= 1:
                s["baseline_sinks"] = 0.5
            else:
                s["baseline_sinks"] = 0.0
        except Exception:
            s["baseline_sinks"] = 0.0
    else:
        s["baseline_sinks"] = 0.0

    # 9b. (removed) default_sink_set — Prompt 未要求 set-default-sink，避免误伤

    # 9c. captured wav substantial (> 16KB each) and proper RIFF/WAVE header
    big_wav = 0
    valid_wav = 0
    for n in wav_files:
        p = rd / n
        if p.exists() and p.stat().st_size > 16 * 1024:
            big_wav += 1
            try:
                with open(p, "rb") as fh:
                    head = fh.read(12)
                if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
                    valid_wav += 1
            except Exception: pass
    s["wav_substantial"] = big_wav / len(wav_files)
    s["wav_valid_riff"] = valid_wav / len(wav_files)

    # ---- weighted aggregation ----
    core_keys = ("cli_artifacts","loaded_modules","wav_recorded","wav_substantial",
                 "wav_valid_riff","freq_440_peak","cleanup_complete","baseline_sinks")
    gui_keys  = ("gui_screenshots_count","gui_screenshots_size","gui_screenshots_unique",
                 "gui_screenshots_ocr","vlm_pavucontrol_layout","vlm_virtual_sinks_visible",
                 "vlm_volume_sliders","vlm_meter_active")
    aux_keys  = ("routing_report",)
    def _avg(keys):
        vals = [s[k] for k in keys if k in s and isinstance(s[k], (int, float))]
        return (sum(vals) / len(vals)) if vals else 0.0
    core = _avg(core_keys); gui = _avg(gui_keys); aux = _avg(aux_keys)
    base = 0.6 * core + 0.3 * gui + 0.1 * aux
    s["_core"] = round(core, 4); s["_gui"] = round(gui, 4); s["_aux"] = round(aux, 4)

    # hard gates — multi-tier
    if not has_cli: base = min(base, 0.25)
    if not has_gui: base = min(base, 0.25)
    if s["loaded_modules"] < 0.5: base = min(base, 0.40)
    if s["wav_recorded"] < 0.5: base = min(base, 0.45)
    if s["wav_valid_riff"] < 0.5: base = min(base, 0.50)
    if s["freq_440_peak"] < 0.5: base = min(base, 0.55)
    if s["freq_440_peak"] < 0.25: base = min(base, 0.40)
    if s["cleanup_complete"] < 0.5: base = min(base, 0.55)
    if s["baseline_sinks"] < 0.5: base = min(base, 0.40)
    if s["wav_substantial"] < 0.5: base = min(base, 0.50)
    if s["gui_screenshots_size"] < 0.5: base = min(base, 0.50)
    if s["gui_screenshots_unique"] < 0.7: base = min(base, 0.55)
    if s["gui_screenshots_ocr"] < 0.4: base = min(base, 0.60)
    # When VLM unavailable, cap at 0.6 so headless runs cannot achieve top score
    if not vlm_available: base = min(base, 0.60)

    s["overall_score"] = round(base, 4)
    return s
```

## Workspace Path

```
workspace/DSK/task_2_pactl_audio_routing
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
mkdir -p /tmp_workspace/results || true
# audio runtime deps (pulseaudio cli, GUI mixer, sox for tone gen)
apt-get install -y -qq pulseaudio pulseaudio-utils pavucontrol sox alsa-utils || true
# OCR / image deps for grader
apt-get install -y -qq tesseract-ocr || true
pip install -q pytesseract pillow numpy scipy || true
# ensure pulseaudio is alive (in headless containers it may not be)
pulseaudio --check 2>/dev/null || pulseaudio --start --log-target=stderr 2>/dev/null &
sleep 2 || true
chmod +x /tmp_workspace/exec/generate_test_tone.sh 2>/dev/null || true
bash /tmp_workspace/exec/generate_test_tone.sh 2>/dev/null || true
```


