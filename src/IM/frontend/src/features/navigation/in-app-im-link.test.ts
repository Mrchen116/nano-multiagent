import type { RouteObject } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { appRoutes } from "../../app/router";
import enMessages from "../../i18n/en.json";
import zhMessages from "../../i18n/zh.json";
import { plainPreviewText } from "../chat/components/mention-parser";
import {
  formatFriendlyInAppLink,
  resolveDesktopExternalFallbackUrl,
  resolveInAppImRoute,
  splitBareUrls,
  stripTrailingUrlPunctuation,
  unwrapPreviewMarkdownLinks,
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
  "chat.inAppLinks.nodeDetail": "节点详情",
  "chat.inAppLinks.pairBrowser": "连接日常 Chrome",
  "chat.inAppLinks.usage": "使用统计",
  "chat.inAppLinks.models": "模型服务",
  "chat.inAppLinks.remoteAccess": "多设备与远程连接",
  "chat.inAppLinks.company": "成员管理",
  "chat.inAppLinks.policies": "存储容量",
  "chat.inAppLinks.general": "通用与桌面",
  "chat.inAppLinks.account": "账号设置",
  "chat.inAppLinks.people": "同事",
  "chat.inAppLinks.personProfile": "同事资料",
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
      ["https://im.nanoim.win/join?invitation_ref=ref", "invitation", "/join?invitation_ref=ref"],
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
      ["https://im.nanoim.win/settings/nodes/node-1", "settings_node_detail", "/settings/nodes/node-1"],
      ["https://im.nanoim.win/settings/usage", "settings_usage", "/settings/usage"],
      ["https://im.nanoim.win/settings/models", "settings_models", "/settings/models"],
      ["https://im.nanoim.win/settings/remote-access", "settings_remote_access", "/settings/remote-access"],
      ["https://im.nanoim.win/settings/company", "settings_company", "/settings/company"],
      ["https://im.nanoim.win/settings/policies", "settings_policies", "/settings/policies"],
      ["https://im.nanoim.win/settings/general", "settings_general", "/settings/general"],
      ["https://im.nanoim.win/settings/account", "settings_account", "/settings/account"],
      ["https://im.nanoim.win/people", "people", "/people"],
      ["https://im.nanoim.win/people/u_alice", "people_profile", "/people/u_alice"],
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

    const nodeDetail = resolveInAppImRoute("https://im.nanoim.win/settings/nodes/n1", WEB_URL)!;
    expect(formatFriendlyInAppLink(nodeDetail, lookup, t).label).toBe("节点详情");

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

  it("keeps router.tsx authenticated routes in lockstep with resolveInAppImRoute, zh/en labels, and plainPreviewText", () => {
    const NON_IN_APP_PUBLIC_OR_AUTH_ROUTES = new Set([
      "/",
      "/about",
      "/blog",
      "/membership",
      "/setup",
      "/pair",
      "/login",
      "/register",
      "/join",
      "/forgot-password",
      "/reset-password",
      "/auth/oauth/complete",
      // Ephemeral standalone image viewer route (never navigated to via chat in-app links).
      "/image-viewer",
    ]);

    function joinRoutePath(parent: string, segment: string): string {
      if (segment.startsWith("/")) return segment;
      const base = parent === "/" ? "" : parent.replace(/\/+$/, "");
      return `${base}/${segment.replace(/^\/+/, "")}`;
    }

    function collectRoutePatterns(routes: readonly RouteObject[], parent = ""): string[] {
      const collected: string[] = [];
      for (const route of routes) {
        const nextPath = route.path ? joinRoutePath(parent, route.path) : parent;
        if (route.index && nextPath) {
          collected.push(nextPath);
        } else if (route.path && (!route.children || route.children.length === 0)) {
          collected.push(nextPath);
        }
        if (route.children?.length) {
          collected.push(...collectRoutePatterns(route.children, nextPath));
        }
      }
      return [...new Set(collected)].sort();
    }

    function expandSamplePaths(pattern: string): string[] {
      if (pattern.includes("?")) {
        const segments = pattern.split("/").filter(Boolean);
        const optionalIdx = segments.findIndex((seg) => seg.endsWith("?"));
        const withoutOptional = "/" + segments.slice(0, optionalIdx).join("/");
        const withOptional =
          "/" +
          segments
            .map((seg) => (seg.startsWith(":") ? "sample-id" : seg))
            .join("/");
        return [withoutOptional, withOptional];
      }
      const instantiated =
        pattern === "/"
          ? "/"
          : "/" +
            pattern
              .split("/")
              .filter(Boolean)
              .map((seg) => (seg.startsWith(":") ? "sample-id" : seg))
              .join("/");
      return [instantiated];
    }

    function resolveI18n(dict: Record<string, unknown>, key: string): string {
      const parts = key.split(".");
      let current: unknown = dict;
      for (const part of parts) {
        if (!current || typeof current !== "object" || !(part in current)) return key;
        current = (current as Record<string, unknown>)[part];
      }
      return typeof current === "string" ? current : key;
    }

    const patterns = collectRoutePatterns(appRoutes);
    expect(patterns.length).toBeGreaterThan(15);

    for (const pattern of patterns) {
      for (const samplePath of expandSamplePaths(pattern)) {
        if (NON_IN_APP_PUBLIC_OR_AUTH_ROUTES.has(samplePath)) {
          expect(
            resolveInAppImRoute(samplePath, WEB_URL),
            `Public/auth route ${samplePath} must stay outside in-app route allowlist`,
          ).toBeNull();
          continue;
        }

        const webRoute = resolveInAppImRoute(samplePath, WEB_URL);
        expect(
          webRoute,
          `Missing route in in-app-im-link.ts for router.tsx path "${pattern}" (sample "${samplePath}")`,
        ).not.toBeNull();

        const desktopRoute = resolveInAppImRoute(`${DESKTOP_ORIGIN}${samplePath}`, DESKTOP_URL, DESKTOP_ORIGIN);
        expect(desktopRoute, `Desktop route resolution failed for "${samplePath}"`).not.toBeNull();
        expect(
          resolveDesktopExternalFallbackUrl(samplePath, DESKTOP_URL, DESKTOP_ORIGIN),
          `Desktop must navigate "${samplePath}" in-app instead of external browser`,
        ).toBeNull();

        const zhLabel = formatFriendlyInAppLink(webRoute!, null, (key) =>
          resolveI18n(zhMessages as unknown as Record<string, unknown>, key),
        ).label;
        const enLabel = formatFriendlyInAppLink(webRoute!, null, (key) =>
          resolveI18n(enMessages as unknown as Record<string, unknown>, key),
        ).label;
        expect(zhLabel, `Missing zh friendly label for "${samplePath}"`).not.toContain("chat.inAppLinks.");
        expect(enLabel, `Missing en friendly label for "${samplePath}"`).not.toContain("chat.inAppLinks.");

        expect(
          plainPreviewText(`请前往[示例入口](${samplePath})查看`, new Map()),
          `plainPreviewText leaked raw markdown for "${samplePath}"`,
        ).toBe("请前往示例入口查看");

        const truncated = `请前往[示例入口](${samplePath.slice(0, Math.min(samplePath.length, 10))}`;
        expect(
          plainPreviewText(truncated, new Map()),
          `plainPreviewText leaked truncated markdown for "${samplePath}"`,
        ).toBe("请前往示例入口");
      }
    }

    // Non-app paths and closed non-route/malformed links must never be unwrapped or swallow trailing text.
    expect(unwrapPreviewMarkdownLinks("参考 [本地文件](/etc/passwd) 说明")).toBe(
      "参考 [本地文件](/etc/passwd) 说明",
    );
    expect(unwrapPreviewMarkdownLinks("参考 [坏路径](/settings/invalid/deep/path) 说明")).toBe(
      "参考 [坏路径](/settings/invalid/deep/path) 说明",
    );
    expect(unwrapPreviewMarkdownLinks("看看 [链接](/chat/a/b) 然后讨论一下需求")).toBe(
      "看看 [链接](/chat/a/b) 然后讨论一下需求",
    );
    expect(unwrapPreviewMarkdownLinks("链接 [含空格](https://example.com/a b) 后面还有正文")).toBe(
      "链接 [含空格](https://example.com/a b) 后面还有正文",
    );
  });
});
