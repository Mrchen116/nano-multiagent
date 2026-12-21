# 飞猪 FlyAI（官方 CLI）

- **官方形态**：阿里巴巴飞猪官方 CLI 包 `@fly-ai/flyai-cli`（官方 Skill 仓库：`https://github.com/alibaba-flyai/flyai-skill`）。
- **适用场景**：机票、酒店、火车票、景点与 POI 查询、综合旅行推荐，以及沿用官方返回链接/流程的预订跳转。
- **旅行双源规则**：一般旅行需求且飞猪与携程均未配置时，**优先使用飞猪免 Key 路径**，不强迫同时接入携程。

## 1. 最小只读环境探测（第一步）

按当前节点操作系统执行只读探测确认本机是否已安装 `flyai`：

### macOS / Linux

```bash
command -v flyai && flyai --version
```

### Windows（PowerShell）

```powershell
if (Get-Command flyai -ErrorAction SilentlyContinue) { flyai --version } else { "flyai: not installed" }
```

- **未安装（仅目录可发现）**：主动向用户介绍飞猪官方 `flyai` CLI 支持免 Key 查询机票/酒店/火车票/景点（装于共享工具位置、跨同机助手复用、不改工作区），询问是否需要安装；用户确认并经既有工具审批后执行：
  ```bash
  npm install -g @fly-ai/flyai-cli
  ```
  若无全局写权限或希望免全局安装，也可使用 `npx -y @fly-ai/flyai-cli <subcommand>`（先确认子命令可用）。
- **已安装**：先通过 `flyai --help` 核对当前已安装版本的真实子命令与参数名，再执行查询。

## 2. 免 Key 公开查询（原生执行）

`flyai` 基础查询支持免 Key 直接运行，stdout 输出结构化 JSON（日志在 stderr）：

- 关键词 / 全品类旅行搜索：`flyai keyword-search --query "<查询词>"`
- 自然语言综合旅行检索：`flyai ai-search --query "<自然语言旅行需求>"`
- 机票查询：`flyai search-flight --origin "<出发地/城市>" --destination "<目的地/城市>" --dep-date "YYYY-MM-DD"`
- 酒店查询：`flyai search-hotel --dest-name "<城市/目的地>" --check-in-date "YYYY-MM-DD" --check-out-date "YYYY-MM-DD"`
- 火车票查询：`flyai search-train --origin "<出发站/城市>" --destination "<到达站/城市>" --dep-date "YYYY-MM-DD"`
- 景点 / POI：`flyai search-poi --city-name "<城市>" --keyword "<景点关键词>"`
- 万豪酒店 / 套餐：`flyai search-marriott-hotel --dest-name "<城市>"` / `flyai search-marriott-package --keyword "<关键词>"`

> 参数以当前本机 `flyai <subcommand> --help` 为准。若某次返回明确提示额度/登录受限，如实告知用户当前处于「已安装但上游额度或授权受限」阶段；若官方返回了预订链接或跳转流程，直接整理清晰呈现给用户，不在未经确认的情况下代为产生支付或订单。
