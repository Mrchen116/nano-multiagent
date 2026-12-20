import { useEffect, useState } from "react";
import type {
  DesktopSidebarLinkOpenMode,
  DesktopSidebarPreferences,
  DesktopSidebarSearchEngine,
} from "../../../desktop/desktop-api";
import { isDesktopClient } from "../../../desktop/desktop-context";
import {
  ensureDesktopSidebarPreferencesLoaded,
  getCachedDesktopSidebarPreferences,
  saveDesktopSidebarPreferences,
  subscribeDesktopSidebarPreferences,
} from "../../../desktop/desktop-link-router";
import { useTranslation } from "../../../i18n";

const SEARCH_ENGINE_OPTIONS: Array<{ value: DesktopSidebarSearchEngine; zh: string; en: string }> = [
  { value: "google", zh: "Google", en: "Google" },
  { value: "bing", zh: "Bing", en: "Bing" },
  { value: "duckduckgo", zh: "DuckDuckGo", en: "DuckDuckGo" },
  { value: "baidu", zh: "百度", en: "Baidu" },
];

/** Desktop-only Settings card for right-sidebar browser link opening mode and default search engine. */
export function DesktopSidebarPreferencesCard() {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const desktop = isDesktopClient();
  const [prefs, setPrefs] = useState<DesktopSidebarPreferences>(getCachedDesktopSidebarPreferences);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void ensureDesktopSidebarPreferencesLoaded().then(loaded => {
      if (active) setPrefs(loaded);
    });
    const unsubscribe = subscribeDesktopSidebarPreferences(next => {
      if (active) setPrefs(next);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [desktop]);

  if (!desktop) return null;

  const updatePatch = async (patch: Partial<DesktopSidebarPreferences>) => {
    setSaving(true);
    setError(null);
    try {
      const saved = await saveDesktopSidebarPreferences(patch);
      setPrefs(saved);
    } catch {
      setError(zh ? "保存偏好失败，请稍后重试。" : "Failed to save preference. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      className="settings-card settings-section max-sm:!gap-3 max-sm:!p-4"
      data-testid="desktop-sidebar-preferences-card"
    >
      <header>
        <h2>{zh ? "右侧工作台与浏览器" : "Right Workspace & Browser"}</h2>
        <p>
          {zh
            ? "配置聊天和终端中外部网页链接的默认打开方式，以及侧边栏地址栏的默认搜索引擎。"
            : "Configure how external web links open from chat and terminal, and choose the sidebar address bar search engine."}
        </p>
      </header>
      <div className="settings-section-content">
        <div className="settings-row">
          <div>
            <h3>{zh ? "网页链接默认打开方式" : "Default link opening"}</h3>
            <p>
              {zh
                ? "按住 ⌘ / Ctrl 点击或使用右键菜单可随时临时在系统浏览器打开。"
                : "Hold ⌘ / Ctrl while clicking or use the context menu to open in your system browser anytime."}
            </p>
          </div>
          <select
            aria-label={zh ? "网页链接默认打开方式" : "Default link opening"}
            data-testid="sidebar-pref-link-mode"
            className="im-input"
            style={{ width: "auto", minWidth: 188, paddingRight: 28 }}
            disabled={saving}
            value={prefs.link_open_mode}
            onChange={e => void updatePatch({ link_open_mode: e.target.value as DesktopSidebarLinkOpenMode })}
          >
            <option value="sidebar">{zh ? "在右侧工作台打开" : "Open in right sidebar"}</option>
            <option value="external">{zh ? "在系统浏览器打开" : "Open in system browser"}</option>
          </select>
        </div>

        <div className="settings-row">
          <div>
            <h3>{zh ? "地址栏默认搜索引擎" : "Address bar search engine"}</h3>
            <p>
              {zh
                ? "在侧边栏浏览器地址栏输入非网址关键词时使用的搜索引擎。"
                : "Used when typing search keywords instead of a URL into the sidebar browser address bar."}
            </p>
          </div>
          <select
            aria-label={zh ? "地址栏默认搜索引擎" : "Address bar search engine"}
            data-testid="sidebar-pref-search-engine"
            className="im-input"
            style={{ width: "auto", minWidth: 188, paddingRight: 28 }}
            disabled={saving}
            value={prefs.search_engine}
            onChange={e => void updatePatch({ search_engine: e.target.value as DesktopSidebarSearchEngine })}
          >
            {SEARCH_ENGINE_OPTIONS.map(opt => (
              <option key={opt.value} value={opt.value}>
                {zh ? opt.zh : opt.en}
              </option>
            ))}
          </select>
        </div>

        {error && (
          <p role="alert" style={{ color: "var(--im-danger)", fontSize: "0.8125rem", margin: 0 }}>
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
