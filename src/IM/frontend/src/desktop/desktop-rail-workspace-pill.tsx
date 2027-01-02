import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useAuthStore } from "../features/auth/auth-store";
import { subscribeUserStream } from "../realtime/user-stream";
import { useTranslation } from "../i18n";
import { getDesktopWorkspaces, type DesktopWorkspaceItem } from "./desktop-api";
import {
  getDesktopImOrigin,
  getDesktopStorageKey,
  subscribeDesktopBootContext,
  isDesktopClient,
  isDesktopSoloMode,
} from "./desktop-context";
import { DesktopWorkspaceSwitchDialog } from "./desktop-workspace-switch-dialog";
import "./desktop.css";

function shortOriginLabel(origin: string | null): string {
  if (!origin) return "Team";
  try {
    return new URL(origin).hostname;
  } catch {
    return origin;
  }
}

/** Compact workspace capsule mounted right below the Crewden logo in `.im-shell-rail` on Desktop. */
export function DesktopRailWorkspacePill() {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const desktop = isDesktopClient();
  const soloMode = isDesktopSoloMode();
  const workspace = useSyncExternalStore(subscribeDesktopBootContext, getDesktopStorageKey);
  const userId = useAuthStore(s => s.accessToken && s.user?.id);
  const [admission, setAdmission] = useState<{ userId: string; workspace: string } | null>(null);
  useEffect(() => {
    if (!desktop) return;
    return subscribeUserStream({
      onEvent: () => undefined,
      onAdmission: (userId, workspace) => setAdmission(userId && workspace ? { userId, workspace } : null),
    });
  }, [desktop]);
  const teamName = useAuthStore(s => s.user?.team?.name);
  const [open, setOpen] = useState(false);
  const [activeItem, setActiveItem] = useState<DesktopWorkspaceItem | null>(null);

  const refresh = useCallback(async () => {
    if (!desktop) return;
    try {
      const snap = await getDesktopWorkspaces();
      const found =
        snap.items.find((item) => item.is_active) ??
        snap.items.find((item) => item.storage_key === snap.active_storage_key) ??
        null;
      setActiveItem(found);
    } catch {
      // Keep fallback label when /desktop/v1/workspaces is not mocked in unit tests.
    }
  }, [desktop]);

  useEffect(() => {
    if (!desktop) return;
    void refresh();
    const onUpdated = () => {
      void refresh();
    };
    window.addEventListener("crewden:workspaces-updated", onUpdated);
    return () => {
      window.removeEventListener("crewden:workspaces-updated", onUpdated);
    };
  }, [desktop, refresh]);

  if (!desktop) return null;

  const fallbackLabel = soloMode
    ? text("本机团队", "Local crew")
    : shortOriginLabel(getDesktopImOrigin());
  const label = teamName || (activeItem?.storage_key === workspace && activeItem.team_name) || fallbackLabel;
  const online = admission !== null && admission.workspace === workspace && admission.userId === userId;
  const status = online ? text("团队已连接", "Crew connected") : text("团队未连接", "Crew disconnected");

  return (
    <>
      <button
        type="button"
        className="desktop-rail-workspace-pill"
        data-testid="desktop-rail-workspace-switcher"
        title={status + " · " + (
          soloMode
            ? text("当前：本机团队（点击切换或加入团队）", "Local crew — click to switch")
            : `${label} (${getDesktopImOrigin() ?? ""})`
        )}
        aria-label={`${label} · ${status} · ${text("切换团队", "Switch crew")}`}
        onClick={() => setOpen(true)}
      >
        <span
          className={`desktop-status-dot${online ? " online" : ""}`}
          aria-hidden="true"
        />
        <span className="desktop-rail-workspace-pill-text">{label}</span>
        <svg
          className="desktop-rail-workspace-pill-chevron"
          width="10"
          height="10"
          viewBox="0 0 12 12"
          fill="none"
          aria-hidden="true"
          focusable="false"
        >
          <path
            d="M3 4.5L6 7.5L9 4.5"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      <DesktopWorkspaceSwitchDialog open={open} initialMode="switch" onClose={() => setOpen(false)} />
    </>
  );
}
