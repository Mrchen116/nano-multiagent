import { describe, expect, it } from "vitest";
import {
  formatFriendlyInAppLink,
  resolveDesktopExternalFallbackUrl,
  resolveInAppImRoute,
  splitBareUrls,
  stripTrailingUrlPunctuation,
} from "./in-app-im-link";

const WEB_URL = "https://im.nanoim.win/chat/pa";
const DESKTOP_URL = "http://127.0.0.1:41234/chat/pa";
const DESKTOP_ORIGIN = "https://im.nanoim.win";

const ZH_DICT: Record<string, string> = {
  "chat.inAppLinks.chatList": "消息列表",
  "chat.inAppLinks.openChat": "打开会话",
  "chat.inAppLinks.chatMessage": "查看原消息",
  "chat.inAppLinks.chatMessageWithTitle": "{{title}} · 原消息",
  "chat.inAppLinks.chatThread": "查看话题",
  "chat.inAppLinks.chatThreadWithTitle": "{{title}} · 话题",
  "chat.inAppLinks.tasksList": "任务列表",
  "chat.inAppLinks.viewTask": "查看任务",
  "chat.inAppLinks.agentsList": "助手列表",
  "chat.inAppLinks.newAgent": "新建助手",
  "chat.inAppLinks.agentSettings": "助手设置",
  "chat.inAppLinks.agentSettingsWithName": "{{name}} · 设置",
  "chat.inAppLinks.agentWork": "工作记录",
  "chat.inAppLinks.agentWorkWithName": "{{name}} · 工作记录",
  "chat.inAppLinks.agentEvents": "事件源",
  "chat.inAppLinks.agentEventsWithName": "{{name}} · 事件源",
  "chat.inAppLinks.agentChannels": "外部通道",
  "chat.inAppLinks.agentChannelsWithName": "{{name}} · 外部通道",
  "chat.inAppLinks.nodes": "节点管理",
  "chat.inAppLinks.pairBrowser": "连接日常 Chrome",
  "chat.inAppLinks.models": "模型服务",
  "chat.inAppLinks.company": "成员管理",
  "chat.inAppLinks.policies": "用量与规则",
  "chat.inAppLinks.account": "账号设置",
  "chat.inAppLinks.people": "同事",
  "chat.inAppLinks.onboarding": "初始化引导",
  "chat.inAppLinks.bindConfirm": "确认设备绑定",
};

const t = (key: string, params?: Record<string, string>) => {
  let out = ZH_DICT[key] ?? key;
  for (const [k, v] of Object.entries(params ?? {})) {
    out = out.replace(`{{${k}}}`, v);
  }
  return out;
};

describe("in-app-im-link", () => {
  it("resolves all known main app routes for Desktop imOrigin and preserves canonical public href", () => {
    const cases: Array<[string, string, string]> = [
      ["https://im.nanoim.win/chat", "chat_list", "/chat"],
      ["https://im.nanoim.win/chat/c_a3lezz", "chat_conversation", "/chat/c_a3lezz"],
      ["https://im.nanoim.win/chat/c_a3lezz?message_id=m_1", "chat_conversation", "/chat/c_a3lezz?message_id=m_1"],
      ["https://im.nanoim.win/chat/c_a3lezz?thread=t_1", "chat_conversation", "/chat/c_a3lezz?thread=t_1"],
      ["https://im.nanoim.win/tasks", "tasks_list", "/tasks"],
      ["https://im.nanoim.win/tasks/tg_1?scope=root&node=n_1", "task_detail", "/tasks/tg_1?scope=root&node=n_1"],
      ["https://im.nanoim.win/settings", "settings_root", "/settings"],
      ["https://im.nanoim.win/settings/agents", "settings_agents_list", "/settings/agents"],
      ["https://im.nanoim.win/settings/agents/new", "settings_agent_new", "/settings/agents/new"],
      ["https://im.nanoim.win/settings/nodes/node-1/agents/new", "settings_node_agent_new", "/settings/nodes/node-1/agents/new"],
      ["https://im.nanoim.win/settings/agents/family-health-assistant", "settings_agent_detail", "/settings/agents/family-health-assistant"],
      ["https://im.nanoim.win/settings/agents/family-health-assistant?view=work", "settings_agent_detail", "/settings/agents/family-health-assistant?view=work"],
      ["https://im.nanoim.win/settings/nodes?pair_browser=1", "settings_nodes", "/settings/nodes?pair_browser=1"],
      ["https://im.nanoim.win/settings/models", "settings_models", "/settings/models"],
      ["https://im.nanoim.win/settings/company", "settings_company", "/settings/company"],
      ["https://im.nanoim.win/settings/policies", "settings_policies", "/settings/policies"],
      ["https://im.nanoim.win/settings/account", "settings_account", "/settings/account"],
      ["https://im.nanoim.win/people", "people", "/people"],
      ["https://im.nanoim.win/me", "me", "/me"],
      ["https://im.nanoim.win/onboarding", "onboarding", "/onboarding"],
      ["https://im.nanoim.win/bind/confirm#token=abc", "bind_confirm", "/bind/confirm#token=abc"],
    ];

    for (const [href, expectedKind, expectedPath] of cases) {
      const resolved = resolveInAppImRoute(href, DESKTOP_URL, DESKTOP_ORIGIN);
      expect(resolved, href).not.toBeNull();
      expect(resolved?.kind, href).toBe(expectedKind);
      expect(resolved?.appPath, href).toBe(expectedPath);
      expect(resolved?.canonicalHref, href).toBe(`${DESKTOP_ORIGIN}${expectedPath}`);
    }

    // Relative links on Desktop also produce canonical public `imOrigin` href (never 127.0.0.1).
    const rel = resolveInAppImRoute("/chat/c_a3lezz", DESKTOP_URL, DESKTOP_ORIGIN);
    expect(rel?.appPath).toBe("/chat/c_a3lezz");
    expect(rel?.canonicalHref).toBe("https://im.nanoim.win/chat/c_a3lezz");
  });

  it("rejects foreign IM origins, external sites, credentials, and non-app same-origin paths", () => {
    const rejected = [
      "https://other-im.example.com/chat/c_1",
      "https://example.com/docs",
      "https://user:pass@im.nanoim.win/chat/c_1",
      "https://im.nanoim.win/",
      "https://im.nanoim.win/about",
      "https://im.nanoim.win/blog",
      "https://im.nanoim.win/openapi.json",
      "https://im.nanoim.win/im/v1/conversations/c_1/attachments/a_1",
      "/about",
      "/blog",
      "mailto:hi@nanoim.win",
      "file:///Users/test/a.txt",
      "#section",
    ];
    for (const href of rejected) {
      expect(resolveInAppImRoute(href, DESKTOP_URL, DESKTOP_ORIGIN), href).toBeNull();
    }
  });

  it("computes Desktop external fallback URLs for relative non-app paths and external links", () => {
    expect(resolveDesktopExternalFallbackUrl("/about", DESKTOP_URL, DESKTOP_ORIGIN)).toBe("https://im.nanoim.win/about");
    expect(resolveDesktopExternalFallbackUrl("/openapi.json", DESKTOP_URL, DESKTOP_ORIGIN)).toBe("https://im.nanoim.win/openapi.json");
    expect(resolveDesktopExternalFallbackUrl("https://im.nanoim.win/blog", DESKTOP_URL, DESKTOP_ORIGIN)).toBe("https://im.nanoim.win/blog");
    expect(resolveDesktopExternalFallbackUrl("https://other.example.com/chat/c1", DESKTOP_URL, DESKTOP_ORIGIN)).toBe("https://other.example.com/chat/c1");
    expect(resolveDesktopExternalFallbackUrl("/chat/c_a3lezz", DESKTOP_URL, DESKTOP_ORIGIN)).toBeNull();
    expect(resolveDesktopExternalFallbackUrl("#anchor", DESKTOP_URL, DESKTOP_ORIGIN)).toBeNull();
    expect(resolveDesktopExternalFallbackUrl("mailto:hi@example.com", DESKTOP_URL, DESKTOP_ORIGIN)).toBeNull();
  });

  it("formats friendly labels with entity names when cached and clean fallbacks when uncached", () => {
    const lookup = {
      conversationTitle: (id: string) => (id === "c_a3lezz" ? "家庭健康助手" : undefined),
      agentName: (id: string) => (id === "family-health-assistant" ? "家庭健康助手" : undefined),
    };

    const chatCached = resolveInAppImRoute("https://im.nanoim.win/chat/c_a3lezz", WEB_URL)!;
    expect(formatFriendlyInAppLink(chatCached, lookup, t).label).toBe("家庭健康助手");

    const chatFallback = resolveInAppImRoute("https://im.nanoim.win/chat/c_unknown", WEB_URL)!;
    expect(formatFriendlyInAppLink(chatFallback, lookup, t).label).toBe("打开会话");

    const msgCached = resolveInAppImRoute("https://im.nanoim.win/chat/c_a3lezz?message_id=m1", WEB_URL)!;
    expect(formatFriendlyInAppLink(msgCached, lookup, t).label).toBe("家庭健康助手 · 原消息");

    const agentCached = resolveInAppImRoute("https://im.nanoim.win/settings/agents/family-health-assistant", WEB_URL)!;
    expect(formatFriendlyInAppLink(agentCached, lookup, t).label).toBe("家庭健康助手 · 设置");

    const agentWork = resolveInAppImRoute("https://im.nanoim.win/settings/agents/family-health-assistant?view=work", WEB_URL)!;
    expect(formatFriendlyInAppLink(agentWork, lookup, t).label).toBe("家庭健康助手 · 工作记录");

    const agentEvents = resolveInAppImRoute("https://im.nanoim.win/settings/agents/other?view=events", WEB_URL)!;
    expect(formatFriendlyInAppLink(agentEvents, lookup, t).label).toBe("事件源");

    const pairBrowser = resolveInAppImRoute("https://im.nanoim.win/settings/nodes?pair_browser=1", WEB_URL)!;
    expect(formatFriendlyInAppLink(pairBrowser, lookup, t).label).toBe("连接日常 Chrome");

    const nodeNewAgent = resolveInAppImRoute("https://im.nanoim.win/settings/nodes/n1/agents/new", WEB_URL)!;
    expect(formatFriendlyInAppLink(nodeNewAgent, lookup, t).label).toBe("新建助手");
  });

  it("strips trailing CJK punctuation and splits bare URLs cleanly after Chinese colons", () => {
    expect(stripTrailingUrlPunctuation("https://im.nanoim.win/chat/c_a3lezz。")).toEqual({
      url: "https://im.nanoim.win/chat/c_a3lezz",
      trailing: "。",
    });
    expect(stripTrailingUrlPunctuation("https://en.wikipedia.org/wiki/Foo_(bar))")).toEqual({
      url: "https://en.wikipedia.org/wiki/Foo_(bar)",
      trailing: ")",
    });
    expect(splitBareUrls("聊天：https://im.nanoim.win/chat/c_a3lezz，设置：https://im.nanoim.win/settings/agents/a1。")).toEqual([
      { kind: "text", text: "聊天：" },
      { kind: "url", url: "https://im.nanoim.win/chat/c_a3lezz" },
      { kind: "text", text: "，设置：" },
      { kind: "url", url: "https://im.nanoim.win/settings/agents/a1" },
      { kind: "text", text: "。" },
    ]);
  });
});
