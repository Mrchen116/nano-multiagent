# 携程问道（官方接入 · 收敛原 `tripai-skill`）

- **官方形态**：携程官方「问道」自然语言旅行查询接口（`https://wendao-skill-prod.ctrip.com/skill/query`，官方申请入口：`https://www.ctrip.com/wendao/openclaw`）。
- **适用场景**：复杂口语化中文旅行需求——一站式查酒店、机票、火车票、景点门票、一日游与当地玩乐、演唱会/话剧/展览。
- **旅行双源规则**：用户点名携程或本机已有携程凭证时直接使用；一般旅行需求未点名且未配置携程时可优先用免 Key 的飞猪，不强迫同时接通两家。
- **固定端点安全脚本**：本 Skill 随附 `scripts/ctrip-query.mjs`（与本文件同属 `nano-ecosystem/` 目录，纯 Node 内置 `fetch`，硬编码官方端点且严禁打印 token）。

## 1. 优先安全复用本机已有凭证（严禁 `cat`/`read` 读取密钥文件）

1. 先用本 Skill 目录下的固定脚本执行只读存在性检查（跨 macOS / Windows / Linux，**不会打印文件内容**；请按当前系统原生路径分隔符填写脚本绝对路径并加引号，Windows 例如 `"C:\...\nano-ecosystem\scripts\ctrip-query.mjs"`）：
   ```bash
   node "<nano-ecosystem目录>/scripts/ctrip-query.mjs" --check-local-file
   ```
   - 若返回 `{"exists": true}`：说明节点已有历史 `~/.config/tripai-skill/api_key`（Windows 为 `%USERPROFILE%\.config\tripai-skill\api_key`）本地凭证，直接调用脚本查询（明文仅在脚本进程内读取并发送至携程官方端点，绝不回显到终端或模型上下文）：
     ```bash
     node "<nano-ecosystem目录>/scripts/ctrip-query.mjs" --use-local-file --query "<尽量详细的中文自然语言查询>"
     ```
     若上游返回认证失效，再转入第 2 步通过受保护卡片更新 Key。
2. 若本地文件不存在：检查 `external_credential(action="status", consumer_id="ctrip-wendao")`：
   - 若返回包含 `credential_slot: "api_key"` 且 `configured: true`：直接进入第 3 步 `run_cli` 执行（存量已绑定的旧路径凭据由宿主自动兼容新脚本路径）。
   - 若未配置：调用 `external_credential(action="request")` 弹受保护凭据卡片（严禁要求用户在聊天正文发送明文 Key）。

## 2. 统一受保护凭据卡片参数（受控 CLI 注入）

> 请将 `<nano-ecosystemScriptPath>` 替换为 `ctrip-query.mjs` 在当前系统上的完整原生绝对路径（macOS / Linux 用 `/`，Windows 用 `\`，例如 `C:\\Users\\...\\nano-ecosystem\\scripts\\ctrip-query.mjs`）。**`request` 的 `target_binding.args_prefix[0]` 与后续 `run_cli` 的 `args[0]` 必须使用逐字符完全一致的路径字符串**，避免跨斜杠不匹配导致受控 CLI 校验拒绝。

```json
{
  "action": "request",
  "consumer_id": "ctrip-wendao",
  "credential_slot": "api_key",
  "delivery_mode": "cli",
  "title": "携程问道 API Key",
  "description": "用于通过固定携程官方脚本查询机票、酒店、火车票、门票与行程。请前往携程问道页面申请个人 API Key。",
  "official_url": "https://www.ctrip.com/wendao/openclaw",
  "fields": [
    {
      "key": "api_key",
      "label": "携程问道 API Key",
      "placeholder": "输入携程问道 API Key",
      "secret": true
    }
  ],
  "target_binding": {
    "kind": "cli",
    "command": "node",
    "args_prefix": ["<nano-ecosystemScriptPath>"],
    "delivery": "env",
    "env_names": ["TRIPAI_API_KEY"]
  }
}
```

## 3. 受控执行查询

凭据保存后，使用 `external_credential(action="run_cli")` 执行固定脚本（`args[0]` 须与第 2 步 `args_prefix[0]` 完全一致；宿主仅向该单次受控子进程注入 `TRIPAI_API_KEY` 并对输出执行防回流脱敏）：

```json
{
  "action": "run_cli",
  "consumer_id": "ctrip-wendao",
  "credential_slot": "api_key",
  "command": "node",
  "args": [
    "<nano-ecosystemScriptPath>",
    "--query",
    "查询明天北京到上海的高铁二等座和外滩附近 1000 元以内评分 4.7 以上的酒店"
  ]
}
```

- `query` 越具体（日期、城市、预算、房型/席位/偏好）效果越好。
- 严禁以 `cat ~/.config/tripai-skill/api_key` 或 `read_file` 读取用户本地 Key 文件。
