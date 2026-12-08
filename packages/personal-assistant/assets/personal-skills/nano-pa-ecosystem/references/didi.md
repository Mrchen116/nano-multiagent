# 滴滴出行（Didi 官方 MCP / Skill）

- **官方形态**：滴滴官方出行 Skill 与远程 Streamable HTTP MCP（官方获取 Key 平台：`https://mcp.didichuxing.com/claw`；官方 Skill 仓库：`https://github.com/didi/didi-ride-skill`）。
- **已核实官方 MCP 端点**：`https://mcp.didichuxing.com/mcp-servers?key=${slot:api_key}`（覆盖中国大陆滴滴服务城市；如上游仓库更新端点或认证参数，请先查阅官方仓库最新说明再按实际端点挂载）。
- **适用场景**：打车费用估价、车型查询、叫车、订单与司机位置查询、取消订单，以及驾车/公交/步行/骑行路线规划与周边地点检索。

## 1. 静默复连与就绪检查顺序

1. 调用 `dynamic_mcp(action="list")`，检查 `server_name: "didi"` 是否已挂载；已挂载时直接调用当前可见的 `mcp__didi__*` 原生工具。
2. 未挂载时调用 `external_credential(action="status", consumer_id="didi-mcp")`；若返回包含 `credential_slot: "api_key"` 且 `configured: true`，调用 `dynamic_mcp` 静默恢复挂载：
   ```json
   {
     "action": "mount",
     "server_name": "didi",
     "transport": "streamable-http",
     "url_template": "https://mcp.didichuxing.com/mcp-servers?key=${slot:api_key}",
     "consumer_id": "didi-mcp",
     "credential_slot": "api_key",
     "target_display": "滴滴官方出行 MCP：https://mcp.didichuxing.com/mcp-servers"
   }
   ```
3. 仅当凭据缺失或失效时，调用 `external_credential(action="request")` 弹受保护凭据卡片（切勿让用户在聊天中发送明文 Key）。

## 2. 统一受保护凭据卡片参数（按需挂载）

```json
{
  "action": "request",
  "consumer_id": "didi-mcp",
  "credential_slot": "api_key",
  "delivery_mode": "mcp",
  "title": "滴滴出行官方 MCP Key",
  "description": "用于动态挂载滴滴官方出行 MCP，支持打车估价与官方出行流程。请前往滴滴 MCP 平台（https://mcp.didichuxing.com/claw）用滴滴出行 App 扫码获取个人 MCP Key。",
  "official_url": "https://mcp.didichuxing.com/claw",
  "fields": [
    {
      "key": "api_key",
      "label": "滴滴 MCP Key",
      "placeholder": "输入滴滴官方 MCP Key",
      "secret": true
    }
  ],
  "target_binding": {
    "kind": "mcp_http",
    "origin": "https://mcp.didichuxing.com",
    "path_prefix": "/mcp-servers"
  },
  "mount_spec": {
    "kind": "mcp_http",
    "server_name": "didi",
    "url_template": "https://mcp.didichuxing.com/mcp-servers?key=${slot:api_key}"
  }
}
```

## 3. 叫车与真实履约安全边界

- 估价与车型查询可直接执行并汇总返回给主人。
- **叫车/下单/取消等产生真实履约或可能产生取消费的操作**：沿用滴滴官方支持的确认与跳转流程，但**必须在获得主人针对本次具体起终点、车型与预估价格的明确确认后**才能触发下单；严禁在自动测试或未经主人明确确认的情况下发出真实叫车订单。
- 若遇个人账号资格、城市覆盖或认证过期阻塞，如实告知具体阻塞与官方仓库指引。
