import { Minus, Plus, RotateCcw } from "lucide-react";
import { useState } from "react";
import { getDesktopBootContext, isDesktopClient } from "../../../desktop/desktop-context";
import {
  DEFAULT_DISPLAY_ZOOM_PERCENT,
  DISPLAY_ZOOM_STOPS,
  MAX_DISPLAY_ZOOM_PERCENT,
  MIN_DISPLAY_ZOOM_PERCENT,
  setDesktopDisplayZoomPercent,
  triggerDesktopDisplayZoomAction,
  useDesktopDisplayZoomPercent,
} from "../../../desktop/desktop-display-zoom";
import {
  detectSystemLocale,
  getLanguagePreference,
  setLanguagePreference,
  useTranslation,
  type LanguagePreference,
} from "../../../i18n";

/** Settings card hosting interface language (Web & Desktop) and machine-local display zoom (Desktop only). */
export function DisplayPreferencesCard() {
  const { t } = useTranslation();
  const desktop = isDesktopClient();
  const isMac = Boolean(getDesktopBootContext()?.platform?.startsWith("darwin"));
  const [preference, setPreference] = useState<LanguagePreference>(() => getLanguagePreference());
  const systemLocaleLabel = detectSystemLocale() === "zh" ? "简体中文" : "English";
  const zoomPercent = useDesktopDisplayZoomPercent();
  const [savingZoom, setSavingZoom] = useState(false);
  const [zoomError, setZoomError] = useState<string | null>(null);

  const runZoomMutation = async (task: () => Promise<number>) => {
    setSavingZoom(true);
    setZoomError(null);
    try {
      await task();
    } catch {
      setZoomError(t("settings.account.display.zoomSaveError"));
    } finally {
      setSavingZoom(false);
    }
  };

  const stops: number[] = DISPLAY_ZOOM_STOPS.includes(
    zoomPercent as (typeof DISPLAY_ZOOM_STOPS)[number],
  )
    ? [...DISPLAY_ZOOM_STOPS]
    : [...DISPLAY_ZOOM_STOPS, zoomPercent].sort((a, b) => a - b);

  return (
    <section
      className="settings-card settings-section max-sm:!gap-3 max-sm:!p-4"
      data-testid="display-preferences-card"
    >
      <header>
        <h2>{t("settings.account.display.heading")}</h2>
        <p>
          {t(
            desktop
              ? "settings.account.display.subtitleDesktop"
              : "settings.account.display.subtitleWeb",
          )}
        </p>
      </header>
      <div className="settings-section-content">
        <div className="settings-row">
          <div>
            <h3>{t("settings.account.display.language")}</h3>
            <p>{t("settings.account.display.languageHint")}</p>
          </div>
          <select
            aria-label={t("settings.account.display.language")}
            data-testid="display-pref-language"
            className="im-input"
            style={{ width: "auto", minWidth: 168, paddingRight: 28 }}
            value={preference}
            onChange={event => {
              const raw = event.target.value;
              const next: LanguagePreference = raw === "zh" || raw === "en" ? raw : "system";
              setPreference(next);
              setLanguagePreference(next);
            }}
          >
            <option value="system">
              {t("settings.account.display.languageSystem", { current: systemLocaleLabel })}
            </option>
            <option value="zh">简体中文</option>
            <option value="en">English</option>
          </select>
        </div>

        {desktop && (
          <div className="settings-row" data-testid="display-pref-zoom-row">
            <div>
              <h3>{t("settings.account.display.zoom")}</h3>
              <p>
                {t(
                  isMac
                    ? "settings.account.display.zoomHintMac"
                    : "settings.account.display.zoomHintWin",
                )}
              </p>
            </div>
            <div
              data-testid="display-pref-zoom-controls"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                flexWrap: "nowrap",
                flexShrink: 0,
              }}
            >
              <button
                type="button"
                className="im-btn im-btn-muted"
                data-testid="display-zoom-out-btn"
                aria-label={t("settings.account.display.zoomOut")}
                title={t("settings.account.display.zoomOut")}
                disabled={savingZoom || zoomPercent <= MIN_DISPLAY_ZOOM_PERCENT}
                style={{
                  width: 34,
                  height: 34,
                  minHeight: 34,
                  padding: 0,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
                onClick={() => void runZoomMutation(() => triggerDesktopDisplayZoomAction("zoom_out"))}
              >
                <Minus size={14} aria-hidden="true" />
              </button>
              <select
                aria-label={t("settings.account.display.zoomSelect")}
                data-testid="display-zoom-select"
                className="im-input"
                style={{ width: "auto", minWidth: 80, height: 34, paddingTop: 0, paddingBottom: 0, paddingRight: 26 }}
                disabled={savingZoom}
                value={String(zoomPercent)}
                onChange={event => {
                  const next = Number(event.target.value);
                  if (Number.isFinite(next)) {
                    void runZoomMutation(() => setDesktopDisplayZoomPercent(next));
                  }
                }}
              >
                {stops.map(stop => (
                  <option key={stop} value={String(stop)}>
                    {stop}%
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="im-btn im-btn-muted"
                data-testid="display-zoom-in-btn"
                aria-label={t("settings.account.display.zoomIn")}
                title={t("settings.account.display.zoomIn")}
                disabled={savingZoom || zoomPercent >= MAX_DISPLAY_ZOOM_PERCENT}
                style={{
                  width: 34,
                  height: 34,
                  minHeight: 34,
                  padding: 0,
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
                onClick={() => void runZoomMutation(() => triggerDesktopDisplayZoomAction("zoom_in"))}
              >
                <Plus size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="im-btn im-btn-muted"
                data-testid="display-zoom-reset-btn"
                disabled={savingZoom || zoomPercent === DEFAULT_DISPLAY_ZOOM_PERCENT}
                style={{
                  height: 34,
                  minHeight: 34,
                  padding: "0 10px",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  whiteSpace: "nowrap",
                }}
                onClick={() => void runZoomMutation(() => triggerDesktopDisplayZoomAction("zoom_reset"))}
              >
                <RotateCcw size={13} aria-hidden="true" />
                <span>{t("settings.account.display.zoomReset")}</span>
              </button>
            </div>
          </div>
        )}

        {zoomError && (
          <p role="alert" style={{ color: "var(--im-danger)", fontSize: "0.8125rem", margin: 0 }}>
            {zoomError}
          </p>
        )}
      </div>
    </section>
  );
}
