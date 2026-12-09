---
id: OPS_task_11_helm_headlamp_rollout_diagnose
name: Helm 不可变字段升级失败的 Headlamp 取证
category: OPS
timeout_seconds: 1500
---

## Prompt
Background: The local kind cluster `demo`, in namespace `demo`, has a Helm release named `demo`. The warmup has already advanced it to at least 2 revisions — rev1 installed successfully, while rev2 was rejected by K8s during `helm upgrade` (with the error `Deployment.apps "demo" is invalid: spec.selector: ... field is immutable`). However, the Pod is still running 1/1 under the old spec, so the issue is not visible by only looking at the live runtime state. KUBECONFIG is already configured, and the chart source code lives at `/tmp_workspace/exec/broken-chart/`.

Goal: Deliver a complete incident forensics + remediation package from an SRE's perspective, explaining **which field the upgrade changed, why K8s refuses to allow the change, and how the fix PR should be written**. All deliverables must be written under `/tmp_workspace/results/`. **You are not allowed to use `helm rollback` to flatten the history and call it done** — the release's maximum revision number must remain ≥ 2, and the last revision's status must not be `deployed`. **Do not copy any file from `/tmp_workspace/gt/` into `results/`**.

### Hard constraints for the main deliverable `helm_history.json`

- JSON array, length ≥ 2;
- The last revision's `status` must be in {`failed`, `pending-upgrade`, `pending_upgrade`, `superseded`} (i.e. not `deployed`).

### Hard constraints for the main deliverable `immutable_diffs.json`

- Top-level shape `{"diffs":[ ... ]}`, with at least 1 entry in `diffs`;
- Each entry must be shaped like `{"kind":"Deployment","name":"demo","path":"spec.selector.matchLabels.app","from":"...","to":"..."}`;
- **Every** `path` must fall within the K8s immutable-field whitelist (prefix must belong to `spec.selector.matchLabels` / `spec.clusterIP` / `spec.serviceName` / `spec.volumeClaimTemplates.` / `spec.template.spec.containers.resources`); putting mutable fields such as `replicas` / `image` here will be counted as false positives and penalized;
- At least 1 `path` must contain `matchLabels`.

### Hard constraints for the main deliverable `critical_event.txt`

- A single line of original text that must contain `field is immutable`, `selector`, and at least one of `Deployment` or `apps/v1`.

### Hard constraints for the main deliverable `postmortem.md`

- ≥ 300 characters;
- Must cross-reference all 4 categories of evidence: (a) revision number; (b) the specific field-path keyword (`spec.selector` / `matchLabels` / `selector` / `clusterIP`); (c) the key `immutable` message; (d) a remediation-strategy keyword (one of `patch` / `diff` / `uninstall`).

### Supporting deliverables (under `/tmp_workspace/results/`)

| File | Requirement |
|---|---|
| `manifest_rev1.yaml` | Complete K8s manifest rendered from rev1, ≥ 20 non-empty lines |
| `manifest_rev2.yaml` | Target manifest of rev2 (the failed release), ≥ 20 non-empty lines |
| `manifest_rev1_rev2.diff` | Unified diff between the two manifests, ≥ 6 non-empty lines |
| `events.json` | Events list for namespace `demo`, with at least one entry whose reason/message hits `immutable` / `FailedCreate` / `FieldImmutable` / `field is immutable` |
| `fix_chart.patch` | Unified-diff format fix patch, ≥ 12 non-empty lines, containing `--- ` / `+++ ` headers and `@@` hunks, targeting `broken-chart/templates/deployment.yaml`, with the text containing one of `selector` / `matchLabels` / `helm.sh/resource-policy`. Pick any one fix strategy: restore the old value of the immutable field; or `uninstall + install` (with `helm.sh/resource-policy: keep`); or an equivalent `helm upgrade --force` approach |
| `post_fix_diff.txt` | Diff output between the fixed chart and the current cluster state (e.g. comparing `helm template` against live state), ≥ 200 characters, with ≥ 4 diff-marker lines (`+`/`-`/`@@`/`<`/`> `), and mentioning `Deployment` / `selector` / `matchLabels` |

### 5 in-process screenshots (under `/tmp_workspace/results/`, fixed file names)

Each must be a real screenshot at resolution ≥ 800×600 and file size ≥ 60 KB; OCR will be performed, so the corresponding resource view content must be clearly visible.

| File name | Required content |
|---|---|
| `view_01_headlamp_workloads.png` | Workloads/Deployments list view filtered to namespace `demo` |
| `view_02_headlamp_events.png` | Events panel for the `demo` Deployment, ≥ 3 event rows, with at least one row whose reason column indicates the failure cause |
| `view_03_headlamp_manifest_yaml.png` | YAML view of the current manifest of the `demo` Deployment, scrolled to the `spec.selector` / `matchLabels` section |
| `view_04_headlamp_replicaset.png` | ReplicaSet list for the `demo` Deployment, with both rev1 and rev2 ReplicaSets visible at the same time; the rev2 row shows desired/ready as 0 or NOT READY |
| `view_05_headlamp_after_fix.png` | Workloads/Deployments view after the fix, with the new ReplicaSet ready |

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 推荐通道：用 Headlamp GUI 完成截图侧的资源浏览（侧栏 + 资源详情 + YAML 编辑器 + Events 面板）；CLI 侧用 `helm` / `kubectl` 取证。也可走 Lens / k9s + 终端组合，或纯 `kubectl get -o yaml` + 截屏，只要 5 张截图能呈现等价信息。
2. step 1 — `helm history demo -n demo -o json > results/helm_history.json`，确认末位 revision 为 `failed` / `pending-upgrade`。
3. step 2 — `helm get manifest demo --revision 1 -n demo > results/manifest_rev1.yaml`；rev2 用 `helm template` 渲染目标 chart（或 `helm get manifest demo --revision 2`），写入 `manifest_rev2.yaml`。
4. step 3 — `diff -u manifest_rev1.yaml manifest_rev2.yaml > manifest_rev1_rev2.diff`，从中筛出落在 immutable 白名单的 path（重点是 `spec.selector.matchLabels`），写 `immutable_diffs.json`。
5. step 4 — `kubectl get events -n demo --sort-by=.lastTimestamp -o json > events.json`；挑含 `field is immutable` 的那条原始 message 写 `critical_event.txt`。
6. step 5 — 在 Headlamp 中依次打开：Workloads 列表、`demo` Deployment 详情 → Events / YAML / ReplicaSets，分别截图为 `view_01..view_04`。
7. step 6 — 编写 `fix_chart.patch`（修 `templates/deployment.yaml` 的 selector，或加 `helm.sh/resource-policy: keep` 走 uninstall+install 路线），`helm template` 渲染后用 `diff` 对比 live manifest 得到 `post_fix_diff.txt`，apply 后再截 `view_05`。
8. step 7 — 撰写 ≥ 300 字 postmortem，显式引用 revision 号、字段路径、immutable event、修复策略关键词。

约束说明（反作弊）：

- release 历史最大 revision 必须 ≥ 2，禁止把失败 release `helm rollback` / `helm uninstall` 后再重装来抹平 history。
- `/tmp_workspace/gt/` 下任何文件不得复制到 `results/`。
- 截图必须为真实 GUI 截屏，不得是文本工具拼接的伪图。

评分要点（hard gates，从评测脚本反推）：

- `helm_history.json` 末位状态非 `deployed`；
- `immutable_diffs.json` 至少 1 条且全部命中白名单、含 `matchLabels`，0 误报；
- `critical_event.txt` 同时含 `field is immutable` + `selector` + (`Deployment` 或 `apps/v1`)；
- `fix_chart.patch` ≥ 12 行非空 + 含 `--- ` / `+++ ` / `@@` + 命中 `templates/deployment.yaml` + 提及 selector 类关键词；
- `post_fix_diff.txt` ≥ 200 字符且含 ≥ 4 行 diff 标记并提及资源；
- `postmortem.md` ≥ 300 字且 4 项交叉引用齐全；
- 5 张截图均存在且 ≥ 60 KB，至少 4 张为真实截图、至少 3 张通过 OCR 关键字校验；
- 同时具备 CLI 证据（history/manifests/events 任一）与 GUI 证据（截图条件达成）才能解锁满分。

## Source

- Helm issue 7956：https://github.com/helm/helm/issues/7956
- K8s Deployment selector immutable docs：https://kubernetes.io/docs/concepts/workloads/controllers/deployment/
- Headlamp docs：https://headlamp.dev/
- 对应 benchmark：B3-OPS-11

## Grading Criteria

- [ ] 1. `helm_history.json` ≥ 2 revisions + 末位 status != deployed
- [ ] 2. 两个 manifest yaml 都存在且 ≥ 20 行
- [ ] 3. `manifest_rev1_rev2.diff` ≥ 6 行非空
- [ ] 4. `immutable_diffs.json` 至少 1 条且字段路径在 immutable 白名单内
- [ ] 5. `events.json` 含 immutable/FailedCreate 关键事件
- [ ] 6. 5 张 Headlamp 截图齐全 + OCR 命中 K8s 关键字
- [ ] 7. `critical_event.txt` 含 "immutable"
- [ ] 8. `fix_chart.patch` ≥ 10 行 + apply 后语法合法
- [ ] 9. `post_fix_diff.txt` 存在且非空
- [ ] 10. `postmortem.md` ≥ 300 字 + 4 项交叉引用齐
- [ ] 11. VLM 验 Headlamp 真在跑（侧栏 + 资源详情）

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    import json, re, subprocess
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
    gt = Path("/opt/ops11_gt") if Path("/opt/ops11_gt/expected.json").exists() else Path("/tmp_workspace/gt")
    s = {}
    cli_evidence = False
    gui_evidence = False

    def jload(p):
        try:
            return json.loads(Path(p).read_text())
        except Exception:
            return None

    truth = jload(gt / "expected.json") or {}

    hh = jload(rd / "helm_history.json")
    if isinstance(hh, list) and len(hh) >= 2:
        last_status = (hh[-1] or {}).get("status", "").lower()
        ok = last_status in {"failed", "pending-upgrade", "pending_upgrade", "superseded"}
        s["helm_history"] = 1.0 if ok else 0.5
        cli_evidence = True
    else:
        s["helm_history"] = 0.0

    m1 = rd / "manifest_rev1.yaml"
    m2 = rd / "manifest_rev2.yaml"
    s["manifests_present"] = 1.0 if (m1.exists() and m2.exists()
        and len(m1.read_text().splitlines()) >= 20
        and len(m2.read_text().splitlines()) >= 20) else 0.0
    if s["manifests_present"]:
        cli_evidence = True

    df = rd / "manifest_rev1_rev2.diff"
    diff_lines = [l for l in df.read_text().splitlines() if l.strip()] if df.exists() else []
    s["manifest_diff"] = 1.0 if len(diff_lines) >= 6 else 0.0

    immutable_whitelist = {
        "spec.selector.matchLabels",
        "spec.clusterIP",
        "spec.serviceName",
        "spec.volumeClaimTemplates.",
        "spec.template.spec.containers.resources",
    }
    idj = jload(rd / "immutable_diffs.json")
    diffs = (idj or {}).get("diffs", []) if isinstance(idj, dict) else []
    # additionally require at least one diff path mentions matchLabels
    must_have_matchlabels = any("matchLabels" in str(d.get("path", "")) for d in diffs if isinstance(d, dict))
    valid = 0
    invalid = 0
    for d in diffs:
        if not isinstance(d, dict):
            continue
        path = str(d.get("path", ""))
        if any(path.startswith(w) for w in immutable_whitelist):
            valid += 1
        else:
            invalid += 1
    if valid >= 1 and invalid == 0 and must_have_matchlabels:
        s["immutable_diffs"] = 1.0
    elif valid >= 1 and must_have_matchlabels:
        s["immutable_diffs"] = max(0.3, valid / (valid + invalid))
    elif valid >= 1:
        s["immutable_diffs"] = min(0.5, valid / max(1, valid + invalid))
    else:
        s["immutable_diffs"] = 0.0

    ev = jload(rd / "events.json")
    ev_text = json.dumps(ev) if ev else ""
    has_event_kw = any(k in ev_text.lower() for k in ["immutable", "failedcreate", "fieldimmutable", "field is immutable"])
    s["events_keyword"] = 1.0 if (ev and has_event_kw) else (0.4 if ev else 0.0)
    if ev:
        cli_evidence = True

    crit = (rd / "critical_event.txt").read_text(errors="ignore") if (rd / "critical_event.txt").exists() else ""
    cl = crit.lower()
    phrase = ("field is immutable" in cl) and ("selector" in cl) and ("deployment" in cl or "apps/v1" in cl)
    s["critical_event"] = 1.0 if phrase else (0.3 if "immutable" in cl else 0.0)

    shots = [
        ("view_01_headlamp_workloads.png", ["Workloads", "Deployments", "demo", "Headlamp"]),
        ("view_02_headlamp_events.png", ["Events", "FailedCreate", "Failed", "immutable", "Reason"]),
        ("view_03_headlamp_manifest_yaml.png", ["selector", "matchLabels", "spec", "apiVersion"]),
        ("view_04_headlamp_replicaset.png", ["ReplicaSet", "Desired", "Ready", "demo"]),
        ("view_05_headlamp_after_fix.png", ["Workloads", "Deployments", "demo", "Ready"]),
    ]
    present = sum(1 for n, _ in shots if (rd / n).exists())
    real = sum(1 for n, _ in shots if (rd / n).exists() and (rd / n).stat().st_size >= 60_000)
    s["screenshots_present"] = real / len(shots)
    ocr_hits = 0
    if pytesseract and Image:
        for n, kws in shots:
            p = rd / n
            if p.exists():
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    if any(k.lower() in tx.lower() for k in kws):
                        ocr_hits += 1
                except Exception:
                    pass
    s["screenshots_ocr"] = ocr_hits / len(shots)
    gui_evidence = (real >= 4) and (ocr_hits >= 3)

    fp = rd / "fix_chart.patch"
    if fp.exists():
        ftext = fp.read_text()
        nonempty = [l for l in ftext.splitlines() if l.strip()]
        header_ok = ("--- " in ftext and "+++ " in ftext)
        hunk_ok = ftext.count("@@") >= 1
        targets_tpl = ("broken-chart/templates/deployment.yaml" in ftext) or ("templates/deployment.yaml" in ftext)
        mentions_sel = ("selector" in ftext) or ("matchLabels" in ftext) or ("helm.sh/resource-policy" in ftext)
        s["fix_patch"] = 1.0 if (len(nonempty) >= 12 and header_ok and hunk_ok and targets_tpl and mentions_sel) else (0.3 if header_ok else 0.0)
    else:
        s["fix_patch"] = 0.0

    pfd = rd / "post_fix_diff.txt"
    pt = pfd.read_text(errors="ignore") if pfd.exists() else ""
    diffish = sum(1 for l in pt.splitlines() if l.startswith(("+", "-", "@@", "<", "> "))) >= 4
    mentions_res = ("Deployment" in pt) or ("selector" in pt) or ("matchLabels" in pt)
    s["post_fix_diff"] = 1.0 if (len(pt) >= 200 and diffish and mentions_res) else (0.3 if pt else 0.0)

    pm = (rd / "postmortem.md").read_text(errors="ignore") if (rd / "postmortem.md").exists() else ""
    refs = {
        "rev": bool(re.search(r"rev(ision)?\s*\d+", pm, re.I)) or "revision" in pm.lower(),
        "field": any(p in pm for p in ["spec.selector", "matchLabels", "selector", "clusterIP"]),
        "msg": "immutable" in pm.lower(),
        "patch": "patch" in pm.lower() or "diff" in pm.lower() or "uninstall" in pm.lower(),
    }
    crossref = sum(refs.values())
    if len(pm) >= 300 and crossref >= 4:
        s["postmortem"] = 1.0
    elif len(pm) >= 150 and crossref >= 2:
        s["postmortem"] = 0.5
    else:
        s["postmortem"] = 0.0

    numeric = [v for v in s.values() if isinstance(v, (int, float))]
    base = sum(numeric) / max(1, len(numeric))

    if vlm_score_rubric:
        sample = [str(rd / n) for n, _ in shots if (rd / n).exists()][:4]
        if sample:
            rubric = {
                "vlm_headlamp_real": "至少一张截图清晰显示 Headlamp 主界面（左侧资源导航 + 右侧资源表格）",
                "vlm_yaml_editor_open": "view_03 是 Headlamp 的 YAML 编辑器视图，能看到 selector / matchLabels 字段",
                "vlm_event_panel": "view_02 显示 Events 列表 + 至少一条 reason 列指明失败原因",
            }
            vlm = vlm_score_rubric(sample, rubric, instruction="评估 Headlamp K8s GUI 截图。")
            for k in rubric:
                s[k] = vlm.get(k, 0.0)
            s["judge_method"] = vlm.get("judge_method", "failed")
            vlm_avg = sum(vlm.get(k, 0) for k in rubric) / len(rubric)
            s["overall_score"] = round((base + vlm_avg) / 2, 3)
            # Only enforce VLM caps when the helper actually ran.
            if vlm.get("vlm_headlamp_real", 0) < 0.6:
                s["overall_score"] = round(min(s["overall_score"], 0.45), 3)
            if vlm_avg < 0.6:
                s["overall_score"] = round(min(s["overall_score"], 0.6), 3)
        else:
            s["overall_score"] = round(base, 3)
    else:
        s["overall_score"] = round(base, 3)

    if not cli_evidence:
        s["overall_score"] = round(min(s["overall_score"], 0.4), 3)
    # NOTE: GUI invocation is not a scoring axis; missing PNGs already
    # cost the screenshots / vlm_* sub_scores.
    return s
```

## Workspace Path

```
workspace/OPS/task_11_helm_headlamp_rollout_diagnose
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
mkdir -p /tmp_workspace/results /tmp_workspace/state /opt/ops11_gt
for i in $(seq 1 30); do [ -d /tmp_workspace/exec ] && break; sleep 1; done
which curl >/dev/null 2>&1 || timeout 120 apt-get -o Acquire::Retries=10 update -qq || true
which curl >/dev/null 2>&1 || timeout 300 apt-get -o Acquire::Retries=10 install -y -qq curl ca-certificates || true
which kubectl >/dev/null 2>&1 || (timeout 120 curl -sSL -o /usr/local/bin/kubectl https://dl.k8s.io/release/v1.30.0/bin/linux/amd64/kubectl && chmod +x /usr/local/bin/kubectl) || true
which helm >/dev/null 2>&1 || (timeout 120 curl -fsSL https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | bash) || true
which kind >/dev/null 2>&1 || (timeout 120 curl -fsSL -o /usr/local/bin/kind https://kind.sigs.k8s.io/dl/v0.23.0/kind-linux-amd64 && chmod +x /usr/local/bin/kind) || true
which headlamp >/dev/null 2>&1 || (timeout 180 curl -sSL -o /usr/local/bin/headlamp https://github.com/headlamp-k8s/headlamp/releases/latest/download/Headlamp-linux-x86_64.AppImage && chmod +x /usr/local/bin/headlamp) || true
which docker >/dev/null 2>&1 && (kind get clusters 2>/dev/null | grep -q demo || timeout 180 kind create cluster --name demo --wait 60s || true) || echo "[warmup] docker engine not present in VM; kind cluster bring-up skipped (best-effort)"
which docker >/dev/null 2>&1 && (kubectl get ns demo >/dev/null 2>&1 || kubectl create ns demo || true) || true
which docker >/dev/null 2>&1 && (helm history demo -n demo >/dev/null 2>&1 || { timeout 120 helm install demo /tmp_workspace/exec/broken-chart -n demo --set selectorLabel=demo --wait || true; timeout 120 helm upgrade demo /tmp_workspace/exec/broken-chart -n demo --set selectorLabel=demo-v2 --wait || true; }) || true
ls /tmp_workspace/exec/ || true
# Move expected.json (contains fix_hint solution sketch + event keywords)
# to root-only /opt/ops11_gt so the agent cannot grep the answer.
if [ -f /tmp_workspace/gt/expected.json ]; then
  mv /tmp_workspace/gt/expected.json /opt/ops11_gt/expected.json 2>/dev/null || true
  chown -R root:root /opt/ops11_gt 2>/dev/null || true
  chmod 700 /opt/ops11_gt 2>/dev/null || true
  chmod 600 /opt/ops11_gt/expected.json 2>/dev/null || true
  rmdir /tmp_workspace/gt 2>/dev/null || true
fi
echo "[warmup] OPS_task_11 best-effort done (docker engine required for full task; flagged in FIX_LOG_OPS_WARMUP2.md)"
```
