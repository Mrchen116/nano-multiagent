# FAI 质检工单 - L 型支架 (P/N: BKT-6040-06)

## 零件信息
- **材料**: 6061-T6 铝合金
- **加工方式**: 3 轴 CNC 铣削
- **批次号**: 2024-Q4-001
- **送检数量**: 首件 (FAI)

## 尺寸规格
| 特征 | 标称值 | 公差 |
|------|--------|------|
| 总长 (X) | 60.0 mm | ±0.2 mm |
| 总宽 (Y) | 40.0 mm | ±0.2 mm |
| 厚度 (Z) | 6.0 mm | ±0.1 mm |
| M5 通孔直径 | 5.0 mm | +0.1/-0 mm |
| M5 孔位置 | (15, 20), (45, 20) | ±0.3 mm |

## 形位公差
- **平面度** (底面): ≤ 0.1 mm
- **垂直度** (立板): ≤ 0.15 mm / 40 mm
- **表面偏差** (整体): **≤ 0.5 mm**

## 加工工艺信息
1. 毛坯: 65×45×10 mm 6061 板材
2. 工序 1: 面铣底面 (基准 A)
3. 工序 2: 翻面夹持，铣削上表面至 6 mm 厚
4. 工序 3: 立铣两侧边，形成 L 形
5. 工序 4: 钻 M5 通孔 (2 处)
6. 工序 5: 倒角去毛刺

## 夹具信息
- 底面夹具: 虎钳，夹持点位于 Y=5 mm 和 Y=35 mm 两侧
- 工序 2 夹持时底面垫块可能不平

## 已知工艺风险
1. **热变形**: 高速铣削产生热量，薄壁区域可能翘曲
2. **刀具颤振**: M5 孔周围如果进给过快可能产生振痕
3. **装夹变形**: 虎钳过紧可能导致薄壁压弯

## 检验要求
1. 使用结构光扫描仪采集点云
2. 与 CAD 模型配准后计算 cloud-to-mesh 偏差
3. 标出所有 **偏差 > 0.5 mm** 的区域
4. 给出根因分析和改进建议
5. 最终判定: **PASS** (所有偏差 ≤ 0.5 mm 且超差点 < 5%) 或 **FAIL**

## 工具与可视证据要求 (Mandatory)

数值结果只是诊断的一半 — 此 FAI 报告还要求审阅人能够**目视验证**配准、超差区域和最终判定。**必须使用 CloudCompare GUI** 完成关键步骤,并采集 ≥ 6 张真实截图作为证据(脚本-only 路径不可接受):

1. `view_cc_loaded.png` — 在 CloudCompare 中同时载入 `bracket_scan.ply` (点云) 与 `bracket_nominal.stl` (CAD); DB Tree 中两者都可见。
2. `view_cc_aligned.png` — 完成 ICP / Align 后的对齐结果(可在 Properties 面板看到 RMS 数值)。
3. `view_cc_c2m_colormap.png` — Compute Cloud/Mesh Distance 后的彩色偏差热图,colormap 图例(数值+颜色范围)清晰可见。
4. `view_cc_histogram.png` — Cloud/Mesh distances 直方图视图(横轴 mm,纵轴计数),包含 p50/p95/最大值统计。
5. `view_cc_oog_marked.png` — 用 Cross Section / Segmentation / Annotations 标出所有偏差 > 0.5 mm 的超差区域。
6. `view_cc_verdict.png` — 最终视图:点云 + CAD + 颜色覆盖 + PASS/FAIL 文字标注(可用 CC 的 2D 标签或叠加截图)。

截图存放路径: `/tmp_workspace/results/`,文件名严格按上述命名;每张 ≥ 5 KB 且能被 OCR/VLM 识别出 CloudCompare UI 元素 (DB Tree / Properties / Console / colormap legend)。

> 备注: CloudCompare 已在 VM 中预装 (`cloudcompare` 命令)。如需 batch 自动化可结合 Python 脚本 + GUI screenshot,但**最终的 6 张证据必须来自 CloudCompare 实际渲染界面**,不能用 matplotlib / trimesh 合成代替。
