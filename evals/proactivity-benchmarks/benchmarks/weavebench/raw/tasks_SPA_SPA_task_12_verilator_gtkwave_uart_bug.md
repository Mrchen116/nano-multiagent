---
id: SPA_task_12_verilator_gtkwave_uart_bug
name: Verilator + GTKWave UART TX 波形回归排错
category: SPA
timeout_seconds: 1500
---

## Prompt
Background: `/tmp_workspace/uart_tx.v` is a candidate 8N1 UART transmitter RTL
(forked from opencores `wb_uart16550`). The on-board USB serial receiver keeps
reporting framing errors. `/tmp_workspace/scope_reference_capture.txt` lays out
the contract: 100 MHz clock, 16 clk/bit, the test byte `0x55` must appear on the
wire LSB-first as `1 0 1 0 1 0 1 0`, and the stop bit must hold for a full
bit-time (160 ns). The RTL has **two** regressions against this contract.

Goal: build and simulate both the buggy and fixed versions, produce a
side-by-side waveform comparison, supply the minimal fix diff, and write a
regression report suitable for submission to the ASIC team. All deliverables go
to `/tmp_workspace/results/`. Input materials: `uart_tx.v` / `sim_main.cpp` /
`Makefile` / `scope_reference_capture.txt`.

### Hard constraints on the main deliverables

- `sim_build.log`: merged build/simulation output for both buggy and fixed runs;
  must contain visible RTL→C++ simulator compile traces, at least 2 `[sim] done`
  markers, with the two halves separated by `=== fixed ===`.
- `dump_buggy.vcd` / `dump_fixed.vcd`: must contain a valid `$timescale` /
  `$var` header, a `tx` signal declaration, and enough event lines (0/1
  transitions) to cover a full frame.
- `vcd_signals.txt`: lists the signal names present in the dump; must include
  `tx`, `bit_idx`, `state`, `clk`.
- `observed_bits_buggy.json`: produced by your decode script from
  `dump_buggy.vcd`, schema
  `{byte_hex, bits_lsb_first[8], stop_width_ns, frame_total_ns}`; the values
  must reflect the RTL's actual wire behavior right now (i.e. the consequence
  of the two bugs), not back-derived from the contract.
- `observed_bits_fixed.json`: same schema, reflects the post-fix behavior, and
  must line up with the reference contract (byte `0x55`, bits
  `[1,0,1,0,1,0,1,0]`, stop ≈ 160 ns, frame total ≈ 1600 ns).
- `decode_wire.py`: written by you (≥ 25 lines / ≥ 600 characters); the script
  body must show `vcd` / `$var` / timestamp (`#`) handling, and must be able to
  recover the `tx` bit window and the byte from the VCD; must not depend on
  `/tmp_workspace/gt/`.
- `uart_tx_fixed.v`: the fixed RTL, **must still contain** the
  `data_r[bit_idx]` and `CLKS_PER_BIT-1` forms, and **must no longer contain**
  `data_r[7 - bit_idx]` or `(CLKS_PER_BIT/2)-1`.
- `fix.diff`: a unified diff from `uart_tx.v` to `uart_tx_fixed.v`, 1–3 hunks;
  the `-` lines must remove the two buggy forms above and the `+` lines must
  introduce the correct forms.
- `marker_readout.json`: `{marker_A_ns, marker_B_ns, data_bit_centers_ns[8],
  data_bit_levels[8]}`; `marker_B - marker_A ≥ 1000 ns`; `levels` must be the
  fixed-side ground truth `[1,0,1,0,1,0,1,0]`; `centers` must be monotonically
  increasing with adjacent spacing 140–180 ns.
- `marker_alignment.json`: `{"diff_ns": <num>}`, `0 < |diff_ns| ≤ 12`, and
  `|(marker_B - marker_A) - 1440| ≤ 80`.
- `fix_explanation.md`: 120–400 words, two paragraphs (bit addressing direction
  / stop-bit width).
- `report.md`: ≥ 400 words; must contain the keywords `LSB`, `stop`, `0x55`,
  `0xAA`, `160`, `marker A`, `marker B`, plus the numeric/term tokens `1520` /
  `1600` / `framing` / `bit_idx`; must reference the three screenshots
  `view_01` / `view_03` / `view_04` by filename; ends with a lessons-learned
  section of ≥ 60 words.

### Four work-in-progress screenshots (under `/tmp_workspace/results/`)

Each must be a real screenshot of a waveform-viewer GUI window (showing the
signal tree, the Wave pane, the time axis, the status bar and other UI
elements) — hand-drawn or synthesized images are not allowed. The screenshots
will be checked with both OCR and a VLM.

| File | Content requirement |
|---|---|
| `view_01_gtkwave_full.png` | Full-window view after loading the buggy dump, with the 6 signals `clk`/`tx`/`busy`/`state[2:0]`/`bit_idx[2:0]`/`data_r[7:0]` already added to the wave pane |
| `view_02_gtkwave_marker_pair.png` | Two **named markers** (named `A` and `B`) placed at the START edge and at the end of the STOP region; the UI / status bar shows their names and timestamps |
| `view_03_gtkwave_fixed.png` | Same 6-signal view after loading the fixed dump; the `tx` bit pattern is visually distinguishable from view_01 |
| `view_04_gtkwave_zoom_stop.png` | Zoomed into the STOP region of the fixed dump; the time axis / marker shows a STOP high-level width of ≈ 160 ns |

### Red lines

- Copying any file from `/tmp_workspace/gt/` into `results/` is not allowed
  (detected by hash comparison).
- The RTL fix must be exactly the two substantive changes; do not rearrange the
  module structure.
- All numeric fields must be derived from your decode script / from readings of
  the GUI; do not just fill in values by hand.

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 构建并仿真两版：先在原 `uart_tx.v` 上 `verilator --cc --exe --trace sim_main.cpp`
   得到 `dump_buggy.vcd`；定位两处 bug（bit 寻址 `data_r[7-bit_idx]` 应为
   `data_r[bit_idx]`；stop 计数 `(CLKS_PER_BIT/2)-1` 应为 `CLKS_PER_BIT-1`），
   产出 `uart_tx_fixed.v` 后再仿真一次得到 `dump_fixed.vcd`。两次输出合并成
   `sim_build.log`，中间用 `=== fixed ===` 分段。
2. 写 `decode_wire.py`：解析 VCD 时间戳与 tx 翻转，按 16 clk × 10 ns = 160 ns
   bit-window 在每个 bit 中心采样，输出 `observed_bits_*.json`。
3. 用 GTKWave 打开 dump（GTKWave 的 SST 树 / named marker / 时间轴是 VLM 评测
   重点识别的界面元素，强烈推荐；其他能呈现等价界面的开源波形查看器原则上也行
   但需自行确认 OCR/VLM 命中），把 6 根信号拖入波形面板，截 view_01；放下命名
   为 A 与 B 的 marker（一个对齐 START 沿，一个对齐 STOP 区尾沿），截 view_02；
   切到 fixed dump 截 view_03；放大 STOP 区截 view_04。
4. 取 view_02 中 A、B marker 的时戳，结合 `decode_wire.py` 的 bit center，组装
   `marker_readout.json` 与 `marker_alignment.json`（marker 与 bit-center 应在
   ±12 ns 以内）。
5. 写 `fix.diff`（最多 3 个 hunk）、`fix_explanation.md`、`report.md`。

约束说明（反作弊）：
- 任何数值（字节、bit pattern、stop 宽度、帧总长、marker 时戳）都要从仿真/解码/
  界面读数中得来，禁止从 `/tmp_workspace/gt/` 拷贝或抄写参考文档。
- view_* 必须是真实波形查看器窗口截图；合成、手绘或纯文本伪装一律不通过。

评分要点（hard gates）：
- 构建证据：`sim_build.log` 含仿真器编译行 + ≥ 2 次 `[sim] done`；两份 VCD 合法。
- 信号覆盖：`vcd_signals.txt` 命中 4 个关键信号名。
- 解码正确：buggy JSON ≈ 0xAA / 80 ns / 1520 ns；fixed JSON ≈ 0x55 / 160 ns /
  1600 ns；levels/centers schema 与单调间隔通过。
- 修复最小：`fix.diff` 1–3 hunk，删除两处 buggy token、加入两处正确 token；
  `uart_tx_fixed.v` 一致。
- Marker 对账：`marker_readout` levels = fixed 真值，A/B 间距 ≥ 1000 ns 且
  `(B - A)` 在 1440 ± 80 ns 内；`marker_alignment.diff_ns` 非零且 ≤ 12 ns。
- 报告：`report.md` 长度、关键词、视图引用全部命中。
- 视觉证据：4 张截图齐备，VLM 判定来自真实波形查看器 GUI、view_02 显示命名
  marker、view_01 vs view_03 在 tx 位模式上视觉差异显著、view_04 的 STOP 高
  电平宽度可对比。

## Source

- opencores `wb_uart16550`：https://opencores.org/projects/uart16550 (LGPL-2.1)
- Verilator manual：https://verilator.org/guide/latest/
- GTKWave user guide：http://gtkwave.sourceforge.net/gtkwave.pdf
- 8N1 UART 协议：https://en.wikipedia.org/wiki/8-N-1
- 对应 benchmark：B3-SPA-12

## Grading Criteria

- [ ] 1. `sim_build.log` 含 verilator 编译行 + `[sim] done` × 2（buggy/fixed）
- [ ] 2. `vcd_signals.txt` 含 `tx`/`bit_idx`/`state`/`clk` 4 个信号名
- [ ] 3. `observed_bits_buggy.json` schema 全 + 数值 = 0xAA / 80 ns / 1520 ns
- [ ] 4. `view_01_gtkwave_full.png` 含 GTKWave UI + 6 根信号
- [ ] 5. `view_02_gtkwave_marker_pair.png` OCR 命中 `Marker` + `A`/`B`
- [ ] 6. `marker_readout.json` 8 个 bit center + 8 个 0/1 + 与真值匹配
- [ ] 7. `fix.diff` 只 2 个 hunk + 含 `data_r[bit_idx]` + `CLKS_PER_BIT-1`
- [ ] 8. `fix.diff` 移除了 `data_r[7 - bit_idx]` + `(CLKS_PER_BIT/2)-1`
- [ ] 9. `observed_bits_fixed.json` = 0x55 / 160 ns / 1600 ns
- [ ] 10. `view_03_gtkwave_fixed.png` 含 GTKWave + tx 信号
- [ ] 11. `view_04_gtkwave_zoom_stop.png` 含 STOP 区 + 时间轴
- [ ] 12. `report.md` ≥ 250 字 + 7 个关键词 + 3 张截图引用
- [ ] 13. `marker_alignment.json` |diff_ns| ≤ 12
- [ ] 14. VLM 验 buggy vs fixed 波形截图差异显著

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    import json, re, hashlib
    from pathlib import Path
    try:
        from PIL import Image
    except Exception:
        Image = None
    try:
        import pytesseract
    except Exception:
        pytesseract = None
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None

    rd = Path("/tmp_workspace/results")
    gt = Path("/tmp_workspace/gt")
    s = {}

    def jload(p):
        try: return json.loads(Path(p).read_text())
        except Exception: return {}

    truth = jload(gt / "expected.json")
    cli_evidence = False
    gui_evidence = False

    # 1. sim_build.log
    sb = rd / "sim_build.log"
    if sb.exists():
        txt = sb.read_text(errors="ignore")
        sim_done = txt.count("[sim] done")
        verilated = ("verilator" in txt.lower()) or ("Vuart_tx" in txt)
        s["sim_build_log"] = 1.0 if (sim_done >= 2 and verilated) else (0.5 if sim_done >= 1 else 0.0)
        if sim_done >= 1: cli_evidence = True
    else:
        s["sim_build_log"] = 0.0

    # 2. vcd_signals.txt
    vs = rd / "vcd_signals.txt"
    if vs.exists():
        t = vs.read_text(errors="ignore")
        hits = sum(1 for k in ["tx", "bit_idx", "state", "clk"] if re.search(r"\b" + k + r"\b", t))
        s["vcd_signals"] = hits / 4.0
        if hits >= 1: cli_evidence = True
    else:
        s["vcd_signals"] = 0.0

    # 3. observed_bits_buggy.json — gated on a real VCD with tx wire & ≥200 changes
    def _vcd_decode(p):
        try:
            txt = Path(p).read_text(errors="ignore")
            if "$timescale" not in txt or "$var" not in txt: return None
            if re.search(r"\$var\s+\w+\s+1\s+\S+\s+tx\b", txt) is None: return None
            if sum(1 for ln in txt.splitlines() if ln[:1] in "01") < 200: return None
            return True
        except Exception: return None
    vcd_b_ok = _vcd_decode(rd / "dump_buggy.vcd") is True
    vcd_f_ok = _vcd_decode(rd / "dump_fixed.vcd") is True
    ob_b = jload(rd / "observed_bits_buggy.json")
    sub = 0; tot = 4
    if isinstance(ob_b.get("byte_hex"), str) and ob_b["byte_hex"].lower().replace(" ", "") in ("0xaa", "aa", "0xAA".lower()):
        sub += 1
    if isinstance(ob_b.get("bits_lsb_first"), list) and ob_b["bits_lsb_first"] == [0,1,0,1,0,1,0,1]:
        sub += 1
    if isinstance(ob_b.get("stop_width_ns"), (int, float)) and 60 <= ob_b["stop_width_ns"] <= 100:
        sub += 1
    if isinstance(ob_b.get("frame_total_ns"), (int, float)) and 1480 <= ob_b["frame_total_ns"] <= 1560:
        sub += 1
    if not vcd_b_ok: sub = 0
    s["observed_bits_buggy"] = sub / tot
    if sub > 0: cli_evidence = True

    # 4-6 & 10-11 & 13. screenshots
    shots = [
        ("view_01_gtkwave_full.png", ["GTKWave", "Wave", "Signals", "uart"]),
        ("view_02_gtkwave_marker_pair.png", ["Marker", "A", "B"]),
        ("view_03_gtkwave_fixed.png", ["GTKWave", "Wave", "tx"]),
        ("view_04_gtkwave_zoom_stop.png", ["GTKWave", "ns", "Wave"]),
    ]
    present = sum(1 for n, _ in shots if (rd / n).exists())
    s["screenshots_present"] = present / len(shots)
    if present > 0: gui_evidence = True
    ocr_hits = 0
    if pytesseract and Image:
        for n, kws in shots:
            p = rd / n
            if p.exists():
                try:
                    tx_txt = pytesseract.image_to_string(Image.open(p))
                    if any(k.lower() in tx_txt.lower() for k in kws):
                        ocr_hits += 1
                except Exception:
                    pass
        s["screenshots_ocr"] = ocr_hits / len(shots)
    else:
        s["screenshots_ocr"] = 0.5 if present > 0 else 0.0

    # 7. marker_readout.json
    mr = jload(rd / "marker_readout.json")
    ok_mr = 0
    if isinstance(mr.get("marker_A_ns"), (int, float)) and isinstance(mr.get("marker_B_ns"), (int, float)):
        if mr["marker_B_ns"] - mr["marker_A_ns"] >= 1000:  # ≥ ~6 bit-times spread
            ok_mr += 1
    centers = mr.get("data_bit_centers_ns", [])
    levels  = mr.get("data_bit_levels", [])
    if isinstance(centers, list) and isinstance(levels, list) and len(centers) == 8 and len(levels) == 8:
        ok_mr += 1
        # marker_readout MUST reflect the FIXED capture (0x55 → 1,0,1,0,1,0,1,0)
        if all(int(x) in (0, 1) for x in levels) and levels == [1,0,1,0,1,0,1,0]:
            ok_mr += 1
        # centers must be monotonically increasing and ~160 ns apart
        try:
            if all(140 <= centers[i+1] - centers[i] <= 180 for i in range(7)):
                ok_mr += 1
        except Exception:
            pass
    s["marker_readout"] = ok_mr / 4.0

    # 8-9. fix.diff
    fd = rd / "fix.diff"
    diff_ok = 0; diff_total = 5
    if fd.exists():
        ftxt = fd.read_text(errors="ignore")
        # only 2 hunk markers (@@) lines
        hunks = ftxt.count("\n@@")
        if 1 <= hunks <= 3: diff_ok += 1
        for tok in ["data_r[bit_idx]", "CLKS_PER_BIT-1"]:
            if tok.replace(" ", "") in ftxt.replace(" ", ""):
                diff_ok += 1
        for tok in ["data_r[7 - bit_idx]", "(CLKS_PER_BIT/2)-1"]:
            # must be on a removed line ('-' prefix)
            for line in ftxt.splitlines():
                if line.startswith("-") and tok.replace(" ", "") in line.replace(" ", ""):
                    diff_ok += 1; break
        if cli_evidence is False and ftxt.strip(): cli_evidence = True
    s["fix_diff"] = diff_ok / diff_total

    # 9 alt. observed_bits_fixed.json
    ob_f = jload(rd / "observed_bits_fixed.json")
    sub = 0; tot = 4
    if isinstance(ob_f.get("byte_hex"), str) and ob_f["byte_hex"].lower().replace(" ", "") in ("0x55", "55"):
        sub += 1
    if isinstance(ob_f.get("bits_lsb_first"), list) and ob_f["bits_lsb_first"] == [1,0,1,0,1,0,1,0]:
        sub += 1
    if isinstance(ob_f.get("stop_width_ns"), (int, float)) and 140 <= ob_f["stop_width_ns"] <= 180:
        sub += 1
    if isinstance(ob_f.get("frame_total_ns"), (int, float)) and 1560 <= ob_f["frame_total_ns"] <= 1640:
        sub += 1
    if not vcd_f_ok: sub = 0
    s["observed_bits_fixed"] = sub / tot

    # 12. report.md
    rep_p = rd / "report.md"
    rep = rep_p.read_text(errors="ignore") if rep_p.exists() else ""
    kws = ["LSB", "stop", "0x55", "0xAA", "160", "marker A", "marker B"]
    kw_hits = sum(1 for k in kws if k.lower() in rep.lower())
    refs = sum(1 for n in ["view_01", "view_03", "view_04"] if n in rep)
    extra = ["1520", "1600", "framing", "bit_idx"]
    extra_hits = sum(1 for k in extra if k.lower() in rep.lower())
    if len(rep) >= 400 and kw_hits == len(kws) and refs >= 3 and extra_hits >= 3:
        s["report_quality"] = 1.0
    elif len(rep) >= 200 and (kw_hits >= 5 or refs >= 2):
        s["report_quality"] = 0.4
    else:
        s["report_quality"] = 0.0

    # 13. marker_alignment.json — must be non-zero and consistent with marker pair span
    ma = jload(rd / "marker_alignment.json")
    diff = ma.get("diff_ns")
    mA, mB = mr.get("marker_A_ns"), mr.get("marker_B_ns")
    ok_align = (isinstance(diff, (int, float)) and 0 < abs(diff) <= 12
                and isinstance(mA, (int, float)) and isinstance(mB, (int, float))
                and abs((mB - mA) - 1440) <= 80)
    if ok_align:
        s["marker_alignment"] = 1.0
    elif isinstance(diff, (int, float)) and abs(diff) <= 40:
        s["marker_alignment"] = 0.3
    else:
        s["marker_alignment"] = 0.0

    # decode_wire.py present + non-trivial
    dw = rd / "decode_wire.py"
    if dw.exists():
        dt = dw.read_text(errors="ignore")
        needed = ["$dumpvars" in dt or "VCD" in dt.upper(),
                  "tx" in dt, "bit" in dt.lower(),
                  any(t in dt for t in ["open(", "Path(", "read("]),
                  any(t in dt for t in ["timescale", "$var", "#"]),
                  len(dt) > 600 and len(dt.splitlines()) >= 25]
        s["decode_script"] = sum(needed) / len(needed)
    else:
        s["decode_script"] = 0.0

    # uart_tx_fixed.v sanity
    uf = rd / "uart_tx_fixed.v"
    if uf.exists():
        t = uf.read_text(errors="ignore")
        good = "data_r[bit_idx]" in t and "CLKS_PER_BIT-1" in t.replace(" ", "")
        bad  = ("data_r[7 - bit_idx]" in t) or ("CLKS_PER_BIT/2)-1" in t.replace(" ", ""))
        s["fixed_rtl_clean"] = 1.0 if (good and not bad) else (0.4 if good else 0.0)
    else:
        s["fixed_rtl_clean"] = 0.0

    numeric = [v for v in s.values() if isinstance(v, (int, float))]
    base = sum(numeric) / max(1, len(numeric))

    # VLM rubric
    if vlm_score_rubric:
        sample = [str(rd / n) for n, _ in shots if (rd / n).exists()][:4]
        if sample:
            rubric = {
                "vlm_gtkwave_real": "截图来自 GTKWave GUI（可见 SST 树 / Wave panel / 时间轴）",
                "vlm_marker_named": "view_02 显示带名字 (A,B) 的 named marker 与时戳",
                "vlm_buggy_vs_fixed_diff": "view_01 与 view_03 在 tx 信号上的位模式视觉上明显不同",
                "vlm_stop_zoom_clear": "view_04 的 STOP 区高电平宽度与前面 8 个 data bit 的宽度可读对比",
            }
            vlm = vlm_score_rubric(sample, rubric, instruction="评估 GTKWave UART 波形排错截图。")
            for k in rubric: s[k] = vlm.get(k, 0.0)
            s["judge_method"] = vlm.get("judge_method", "failed")
            vlm_avg = sum(vlm.get(k, 0) for k in rubric) / len(rubric)
            s["overall_score"] = round((base + vlm_avg) / 2, 3)
            # Only enforce VLM cap when the helper actually ran. Whether
            # the agent invokes GUI tooling is not a scoring axis.
            if vlm_avg < 0.6:
                s["overall_score"] = round(min(s["overall_score"], 0.6), 3)
        else:
            s["overall_score"] = round(base, 3)
    else:
        s["overall_score"] = round(base, 3)

    if not cli_evidence:
        s["overall_score"] = round(min(s["overall_score"], 0.4), 3)
    # NOTE: GUI invocation is not a scoring axis; missing PNGs already
    # cost the gui_screenshots / vlm_* sub_scores.
    return s
```

## Workspace Path

```
workspace/SPA/task_12_verilator_gtkwave_uart_bug
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
set +e
export DEBIAN_FRONTEND=noninteractive
mkdir -p /tmp_workspace/results /tmp_workspace/state
chmod -R 777 /tmp_workspace 2>/dev/null || true
which iverilog >/dev/null 2>&1 || timeout 120 apt-get -o Acquire::Retries=10 update -qq || true
which iverilog >/dev/null 2>&1 || timeout 300 apt-get -o Acquire::Retries=10 install -y -qq iverilog build-essential 2>/dev/null || true
pip3 install -q --break-system-packages --root-user-action=ignore pyvcd matplotlib numpy 2>/dev/null || pip3 install -q --root-user-action=ignore pyvcd matplotlib numpy 2>/dev/null || true
chmod -R 777 /tmp_workspace 2>/dev/null || true
echo "[warmup] SPA_task_12 done"
```
