import { useCallback, useEffect, useState } from "react";
import { authFetch } from "../../auth/auth-fetch";

export type ProtectedImageLoadState = "loading" | "ready" | "error" | "revoked";

export interface UseProtectedOriginalImageResult {
  status: ProtectedImageLoadState;
  blobUrl: string | null;
  retry: () => void;
  markDecodeError: () => void;
}

/**
 * Load a protected original image via `authFetch` into an ephemeral `blob:` URL.
 *
 * Strictly distinguishes access revocation (`401`/`403`/`404`) from transient
 * load/offline failures (`503`/5xx/network/decode error) so callers can retry
 * temporary glitches while immediately clearing revoked images.
 */
export function useProtectedOriginalImage(
  url: string | null,
  enabled: boolean,
  onRevoked?: () => void,
): UseProtectedOriginalImageResult {
  const [status, setStatus] = useState<ProtectedImageLoadState>(enabled && url ? "loading" : "revoked");
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  const markDecodeError = useCallback(() => {
    setStatus("error");
  }, []);

  useEffect(() => {
    if (!enabled || !url) {
      setBlobUrl(null);
      setStatus("revoked");
      return;
    }
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setBlobUrl(null);
    setStatus("loading");

    void (async () => {
      try {
        const response = await authFetch(url, {
          signal: controller.signal,
          cache: "no-store",
          redirect: "error",
          priority: "high",
        });
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          setStatus("revoked");
          onRevoked?.();
          return;
        }
        if (!response.ok) {
          setStatus("error");
          return;
        }
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
        setStatus("ready");
      } catch {
        if (!controller.signal.aborted) {
          setStatus("error");
        }
      }
    })();

    return () => {
      controller.abort();
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [url, enabled, attempt, onRevoked]);

  return { status, blobUrl, retry, markDecodeError };
}
