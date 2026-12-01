import { useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "../../../i18n";

export interface WebhookTokenModalProps {
  displayName: string;
  endpoint: string;
  token: string;
  rotated?: boolean;
  onClose: () => void;
}

/** Shared one-time Webhook token reveal dialog used in both Agent Settings and Chat confirmation. */
export function WebhookTokenModal({
  displayName,
  endpoint,
  token,
  rotated = false,
  onClose,
}: WebhookTokenModalProps) {
  const { t } = useTranslation();
  const [copiedField, setCopiedField] = useState<"url" | "token" | "curl" | null>(null);

  const curlSnippet = `curl -X POST "${endpoint}" \\\n  -H "Authorization: Bearer ${token}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"title":"Test event","summary":"External webhook test","delivery":"immediate_wake"}'`;

  const copyText = async (field: "url" | "token" | "curl", text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(prev => (prev === field ? null : prev)), 2000);
    } catch {
      /* clipboard may be unavailable in non-secure test contexts */
    }
  };

  const title = rotated
    ? t("agents.eventSources.tokenModal.rotatedTitle")
    : t("agents.eventSources.tokenModal.createdTitle");

  const content = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid="webhook-token-modal"
    >
      <div className="w-full max-w-[540px] rounded-2xl border border-[var(--im-border)] bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="m-0 text-[16px] font-semibold text-slate-900">{title}</h3>
            <p className="mt-1 mb-0 text-[13px] text-slate-500">{displayName}</p>
          </div>
          <button
            type="button"
            className="text-[13px] font-medium text-[var(--im-accent)] hover:underline"
            onClick={onClose}
          >
            {t("agents.eventSources.actions.close")}
          </button>
        </div>

        <div
          role="note"
          className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[12px] text-amber-900"
        >
          {t("agents.eventSources.tokenModal.warning")}
        </div>

        <div className="mt-4 space-y-3">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[12px] font-semibold text-slate-700">
                {t("agents.eventSources.tokenModal.endpointLabel")}
              </span>
              <button
                type="button"
                className="text-[12px] font-medium text-[var(--im-accent)] hover:underline"
                onClick={() => void copyText("url", endpoint)}
              >
                {copiedField === "url"
                  ? t("agents.eventSources.actions.copied")
                  : t("agents.eventSources.tokenModal.copyUrl")}
              </button>
            </div>
            <code
              data-testid="webhook-modal-endpoint"
              className="block break-all rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[12px] text-slate-800"
            >
              {endpoint}
            </code>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[12px] font-semibold text-slate-700">
                {t("agents.eventSources.tokenModal.tokenLabel")}
              </span>
              <button
                type="button"
                className="text-[12px] font-medium text-[var(--im-accent)] hover:underline"
                onClick={() => void copyText("token", token)}
              >
                {copiedField === "token"
                  ? t("agents.eventSources.actions.copied")
                  : t("agents.eventSources.tokenModal.copyToken")}
              </button>
            </div>
            <code
              data-testid="webhook-modal-token"
              className="block break-all rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[12px] text-slate-900"
            >
              {token}
            </code>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[12px] font-semibold text-slate-700">
                {t("agents.eventSources.tokenModal.curlLabel")}
              </span>
              <button
                type="button"
                className="text-[12px] font-medium text-[var(--im-accent)] hover:underline"
                onClick={() => void copyText("curl", curlSnippet)}
              >
                {copiedField === "curl"
                  ? t("agents.eventSources.actions.copied")
                  : t("agents.eventSources.tokenModal.copyCurl")}
              </button>
            </div>
            <pre className="m-0 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] leading-relaxed text-slate-700">
              {curlSnippet}
            </pre>
          </div>
        </div>

        <div className="mt-5 flex justify-end">
          <button
            type="button"
            className="rounded-lg bg-[var(--im-accent)] px-4 py-2 text-[13px] font-medium text-white hover:opacity-95"
            onClick={onClose}
          >
            {t("agents.eventSources.tokenModal.done")}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(content, document.body) : content;
}
