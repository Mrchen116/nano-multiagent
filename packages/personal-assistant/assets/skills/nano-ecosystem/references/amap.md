# 高德地图（Amap 官方远程 MCP）

- **官方形态**：高德地图开放平台官方 Streamable HTTP MCP 服务端（零本地安装包，按需热挂载后直接调用高德原生 `mcp__amap__*` 工具）。
- **适用场景**：路线规划（驾车/步行/骑行/公交）、周边与地点检索（POI）、地理编码、天气查询；适用时附高德官方导航链接。
- **官方获取 Key 地址**：`https://lbs.amap.com/`（控制台 → 应用管理 → 创建应用 → 添加 Key，服务平台选择 **Web 服务**）。

## 1. 静默复连与就绪检查顺序（每次使用前）

1. 调用 `dynamic_mcp(action="list")`，检查 `server_name: "amap"` 是否已挂载。
   - 若已挂载：直接调用当前可见的 `mcp__amap__*` 原生工具完成查询，不重复引导配置。
2. 若未挂载：调用 `external_credential(action="status", consumer_id="amap-mcp")`。
   - 若返回的槽位列表包含 `credential_slot: "api_key"` 且 `configured: true`：直接调用 `dynamic_mcp` 静默恢复挂载，然后直接调用 `mcp__amap__*` 工具：
     ```json
     {
       "action": "mount",
       "server_name": "amap",
       "transport": "streamable-http",
       "url_template": "https://mcp.amap.com/mcp?key=${slot:api_key}",
       "consumer_id": "amap-mcp",
       "credential_slot": "api_key",
       "target_display": "高德地图官方 MCP：https://mcp.amap.com/mcp"
     }
     ```
3. **仅当未配置或挂载返回认证失效时**：调用 `external_credential(action="request")` 发起受保护凭据卡片（切勿要求用户在聊天正文发送明文 Key）。

## 2. 统一受保护凭据卡片参数（按需挂载）

```json
{
  "action": "request",
  "consumer_id": "amap-mcp",
  "credential_slot": "api_key",
  "delivery_mode": "mcp",
  "title": "高德地图 Web 服务 API Key",
  "description": "用于动态挂载高德地图官方 MCP，支持天气查询、路线规划与地点检索。请在高德开放平台控制台创建「Web 服务」类型的 Key。",
  "official_url": "https://lbs.amap.com/",
  "fields": [
    {
      "key": "api_key",
      "label": "高德 Web 服务 Key",
      "placeholder": "输入 32 位高德 Web 服务 Key",
      "secret": true
    }
  ],
  "target_binding": {
    "kind": "mcp_http",
    "origin": "https://mcp.amap.com",
    "path_prefix": "/mcp"
  },
  "mount_spec": {
    "kind": "mcp_http",
    "server_name": "amap",
    "url_template": "https://mcp.amap.com/mcp?key=${slot:api_key}"
  }
}
```

## 3. 授权完成后行为

- 宿主验证成功并自动挂载 `amap` 后，当前 Agent 会收到系统续办唤醒；此时直接调用 `mcp__amap__*` 原生工具回答用户最初的天气/路线/地点查询，不重复询问。
- 若验证失败（如 Key 类型误选为 Web 端 JS API 而非「Web 服务」或配额超限），如实提示用户在高德控制台确认 Key 平台类型为 **Web 服务**，由用户在卡片中重试或重新发起卡片。
- 若用户要求撤销/清除高德 Key，调用 `external_credential(action="clear", consumer_id="amap-mcp", credential_slot="api_key")`，宿主将同步卸载 `amap` MCP 并回收本地密文。
