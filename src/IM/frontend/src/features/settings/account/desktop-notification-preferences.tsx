import { useState } from "react";
import type { DesktopNotificationPopupMode } from "../../../desktop/desktop-api";
import { isDesktopClient } from "../../../desktop/desktop-context";
import {
  isDesktopNotificationPreferencesUnsupportedError,
  setDesktopNotificationPopupMode,
  supportsDesktopNotificationPreferences,
  useDesktopNotificationPopupMode,
} from "../../../desktop/desktop-notification-preferences";
import { useTranslation } from "../../../i18n";

const POPUP_MODES: readonly DesktopNotificationPopupMode[] = ["all", "important", "none"];

/** Desktop-only Settings card controlling machine-local OS notification popups vs status-bar-only alerts. */
export function DesktopNotificationPreferencesCard() {
  const { t } = useTranslation();
  const desktop = isDesktopClient();
  const mode = useDesktopNotificationPopupMode();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unsupportedShell, setUnsupportedShell] = useState(false);

  if (!desktop) return null;

  const supported = supportsDesktopNotificationPreferences() && !unsupportedShell;

  const handleSelect = async (next: DesktopNotificationPopupMode) => {
    if (!supported || saving || next === mode) return;
    setSaving(true);
    setError(null);
    try {
      await setDesktopNotificationPopupMode(next);
    } catch (err) {
      if (isDesktopNotificationPreferencesUnsupportedError(err)) {
        setUnsupportedShell(true);
      } else {
        setError(t("settings.account.notifications.saveError"));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <section
      className="settings-card settings-section max-sm:!gap-3 max-sm:!p-4"
      data-testid="desktop-notification-preferences-card"
    >
      <header>
        <h2>{t("settings.account.notifications.heading")}</h2>
        <p>{t("settings.account.notifications.subtitle")}</p>
      </header>
      <div className="settings-section-content">
        {!supported ? (
          <p
            className="settings-muted"
            data-testid="desktop-notification-upgrade-hint"
            style={{
              margin: 0,
              padding: "12px 14px",
              borderRadius: 10,
              background: "var(--im-surface-2)",
            }}
          >
            {t("settings.account.notifications.upgradeHint")}
          </p>
        ) : (
          <>
            <div
              role="radiogroup"
              aria-label={t("settings.account.notifications.heading")}
              data-testid="desktop-notification-mode-group"
              style={{ display: "flex", flexDirection: "column", gap: 8 }}
            >
              {POPUP_MODES.map(option => {
                const selected = mode === option;
                return (
                  <label
                    key={option}
                    data-testid={`desktop-notification-option-${option}`}
                    style={{
                      display: "flex",
                      alignItems: "flex-start",
                      gap: 10,
                      padding: "10px 12px",
                      borderRadius: 10,
                      border: `1px solid ${selected ? "var(--im-tint-border)" : "var(--im-border)"}`,
                      background: selected ? "var(--im-tint-surface)" : "transparent",
                      cursor: saving ? "wait" : "pointer",
                      opacity: saving ? 0.72 : 1,
                    }}
                  >
                    <input
                      type="radio"
                      name="desktop-notification-popup-mode"
                      value={option}
                      checked={selected}
                      disabled={saving}
                      onChange={() => void handleSelect(option)}
                      style={{ marginTop: 3, accentColor: "var(--im-action)" }}
                    />
                    <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      <strong style={{ fontSize: 13.5, fontWeight: 600, color: "var(--im-text)" }}>
                        {t(`settings.account.notifications.modes.${option}.label`)}
                      </strong>
                      <span style={{ fontSize: 12.5, lineHeight: 1.45, color: "var(--im-text-muted)" }}>
                        {t(`settings.account.notifications.modes.${option}.description`)}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>

            <p
              className="settings-muted"
              style={{ margin: "10px 0 0", fontSize: 12 }}
              data-testid="desktop-notification-os-hint"
            >
              {t("settings.account.notifications.osHint")}
            </p>
          </>
        )}

        {error && (
          <p
            className="settings-error-text"
            role="alert"
            style={{ margin: "8px 0 0", fontSize: "0.8125rem" }}
            data-testid="desktop-notification-error"
          >
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
