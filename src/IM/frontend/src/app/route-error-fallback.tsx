import { isRouteErrorResponse, Link, useLocation, useRouteError } from "react-router-dom";

import { useTranslation } from "../i18n";
import { clearStaleChunkReloadMark, isStaleChunkError } from "./lazy-chunk-recovery";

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
 *   An accessible alert view with reload and navigation recovery actions.
 */
export function AppRouteError({ onReload }: AppRouteErrorProps = {}) {
  const error = useRouteError();
  const { pathname } = useLocation();
  const { t } = useTranslation();
  const chunkError = isStaleChunkError(error);
  const detail = chunkError ? null : extractUnexpectedDetail(error);
  const showBackToChats = pathname !== "/chat";

  const handleReload = () => {
    clearStaleChunkReloadMark();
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
      <p className="text-sm text-im-text-muted">
        {chunkError ? t("app.routeError.chunkDescription") : t("app.routeError.description")}
      </p>
      {detail && <p className="text-xs text-im-text-muted break-words">{detail}</p>}
      <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
        <button type="button" className="im-btn im-btn-primary" onClick={handleReload}>
          {t("app.routeError.reload")}
        </button>
        {showBackToChats && (
          <Link to="/chat" className="im-btn im-btn-muted">
            {t("app.routeError.backToChats")}
          </Link>
        )}
      </div>
    </section>
  );
}
