import { isRouteErrorResponse, Link, useLocation, useRouteError } from "react-router-dom";

import { useAuthStore } from "../features/auth/auth-store";
import { useTranslation } from "../i18n";
import { isStaleChunkError, recordStaleChunkReloadMark } from "./lazy-chunk-recovery";

export interface AppRouteErrorProps {
  /** Optional reload handler override for deterministic testing. */
  onReload?: () => void;
}

function extractUnexpectedDetail(error: unknown): string | null {
  if (isRouteErrorResponse(error)) {
    const statusText = error.statusText?.trim();
    return statusText ? `${error.status} ${statusText}` : String(error.status);
  }
  if (error instanceof Error) {
    const message = error.message.trim();
    return message || null;
  }
  return null;
}

/**
 * Render a localized, user-facing route error fallback instead of React Router's developer screen.
 *
 * Args:
 *   props: Optional reload override for testing.
 * Returns:
 *   An accessible alert view with reload and context-aware navigation recovery actions.
 */
export function AppRouteError({ onReload }: AppRouteErrorProps = {}) {
  const error = useRouteError();
  const { pathname } = useLocation();
  const isAuthenticated = useAuthStore((state) => Boolean(state.accessToken && state.user));
  const { t } = useTranslation();
  const chunkError = isStaleChunkError(error);
  const detail = chunkError ? null : extractUnexpectedDetail(error);

  const secondaryAction = isAuthenticated
    ? pathname !== "/chat"
      ? { to: "/chat", label: t("app.routeError.backToChats") }
      : null
    : pathname !== "/"
      ? { to: "/", label: t("app.routeError.backToHome") }
      : null;

  const description = chunkError
    ? t("app.routeError.chunkDescription")
    : secondaryAction
      ? isAuthenticated
        ? t("app.routeError.descriptionWithChats")
        : t("app.routeError.descriptionWithHome")
      : t("app.routeError.descriptionReloadOnly");

  const handleReload = () => {
    // Keep/refresh the guard timestamp so a manual retry during a persistent outage reloads once.
    recordStaleChunkReloadMark();
    if (onReload) {
      onReload();
      return;
    }
    window.location.reload();
  };

  return (
    <section
      role="alert"
      className="mx-auto flex w-full max-w-md flex-col gap-3 px-6 py-12 text-center"
    >
      <h1 className="text-lg font-semibold">
        {chunkError ? t("app.routeError.chunkTitle") : t("app.routeError.title")}
      </h1>
      <p className="text-sm text-im-text-muted">{description}</p>
      <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
        <button type="button" className="im-btn im-btn-primary" onClick={handleReload}>
          {t("app.routeError.reload")}
        </button>
        {secondaryAction && (
          <Link to={secondaryAction.to} className="im-btn im-btn-muted">
            {secondaryAction.label}
          </Link>
        )}
      </div>
      {detail && (
        <details className="mt-2 text-left text-xs text-im-text-muted">
          <summary className="cursor-pointer text-center">{t("app.routeError.details")}</summary>
          <p className="mt-1 break-words rounded border border-im-border/60 px-3 py-2">{detail}</p>
        </details>
      )}
    </section>
  );
}
