import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "../i18n";

type CopyAttempt = { key: string; value: string; status: "pending" | "copied" | "failed" };

/** Show the result of the most recent request while its source is still active. */
export function useClipboardWrite() {
  const [attempt, setAttempt] = useState<CopyAttempt | null>(null);
  const reset = useCallback(() => setAttempt(null), []);

  async function copyText(key: string, value: string) {
    const request: CopyAttempt = { key, value, status: "pending" };
    setAttempt(request);
    try {
      await navigator.clipboard.writeText(value);
      setAttempt(current => current === request ? { ...request, status: "copied" } : current);
    } catch {
      setAttempt(current => current === request ? { ...request, status: "failed" } : current);
    }
  }

  useEffect(() => {
    if (attempt?.status !== "copied") return;
    const timer = window.setTimeout(() => setAttempt(current => current === attempt ? null : current), 1800);
    return () => window.clearTimeout(timer);
  }, [attempt]);

  return {
    copyText,
    copiedKey: attempt?.status === "copied" ? attempt.key : null,
    failed: attempt?.status === "failed" ? attempt : null,
    reset,
  };
}

/** Keep the exact value available even when the browser denies clipboard access. */
export function ManualCopy({ value }: { value: string }) {
  const { t } = useTranslation();
  return (
    <label role="alert" style={{ display: "grid", gap: 4, width: "100%", fontSize: 13 }}>
      {t("common.manualCopy")}
      <input className="im-input" readOnly value={value} onFocus={event => event.currentTarget.select()} />
    </label>
  );
}
