import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Eye, EyeOff, KeyRound, Lock, ShieldAlert, Terminal } from "lucide-react";
import type { ChatCredentialRequest } from "@nano/product-contracts";
import { useTranslation } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import {
  isTrustedCredentialOrigin,
  sealCredentialHandoffEnvelope,
} from "../credential-handoff-crypto";
import {
  cancelCredentialRequest,
  CredentialRequestHttpError,
  submitCredentialRequest,
} from "../credential-requests-api";

export interface CredentialRequestCardProps {
  request: ChatCredentialRequest;
  readOnly?: boolean;
  /** Optional override for origin trust testing. */
  trustedOrigin?: boolean;
  /** Optional callback to sync authoritative terminal state into parent message store. */
  onConverged?: (updated: ChatCredentialRequest) => void;
}

/**
 * Consumer-agnostic protected in-chat credential handoff card (Web & Desktop).
 *
 * Security & UX invariants:
 * - Displays requester identity, full non-truncating target confirmation (`target_display`),
 *   and honest tiered privacy notice (`privacy_notice_kind`) in plain user language.
 * - Never exposes internal `consumer_id` / `credential_slot` / `delivery_mode` jargon.
 * - Enforces `window.isSecureContext` on Web (plain remote HTTP hard-blocks submission).
 * - Seals fields client-side to the target node's X25519 key with 6-field AAD.
 * - Preserves input during submission & on 422/network error (with explicit "Clear & refill");
 *   immediately zeroes memory state on terminal status, 409 convergence, or unmount.
 * - Never writes to `interaction_drafts`, `localStorage`, or chat message payloads.
 */
export function CredentialRequestCard({
  request,
  readOnly = false,
  trustedOrigin: trustedOriginOverride,
  onConverged,
}: CredentialRequestCardProps) {
  const { t } = useTranslation();
  const currentUser = useAuthStore(state => state.user);
  const [resolvedOverride, setResolvedOverride] = useState<ChatCredentialRequest | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<"submit" | "cancel" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const valuesRef = useRef<Record<string, string>>({});

  const effective = request.status !== "pending" ? request : (resolvedOverride ?? request);
  const trustedOrigin = trustedOriginOverride ?? isTrustedCredentialOrigin();
  const isPending = effective.status === "pending";
  const privacyKind = effective.privacy_notice_kind ?? (effective.delivery_mode === "cli" ? "controlled_cli" : effective.delivery_mode === "ssh" ? "ssh_local" : "host_only");
  const isControlledCli = privacyKind === "controlled_cli";

  const localMaybeExpired = useMemo(() => {
    if (!isPending) return false;
    const exp = Date.parse(effective.expires_at);
    return Number.isFinite(exp) && nowTick >= exp;
  }, [effective.expires_at, isPending, nowTick]);

  const clearInputs = useCallback(() => {
    for (const k of Object.keys(valuesRef.current)) {
      valuesRef.current[k] = "";
    }
    valuesRef.current = {};
    setValues({});
    setRevealed({});
  }, []);

  // Immediately clear sensitive inputs and stale retry errors on terminal state transition or unmount.
  useEffect(() => {
    if (!isPending) {
      clearInputs();
      setError(null);
    }
  }, [clearInputs, isPending]);

  useEffect(() => {
    return () => {
      clearInputs();
    };
  }, [clearInputs]);

  // Periodically evaluate local expiry hint while pending.
  useEffect(() => {
    if (!isPending) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [isPending]);

  const badge =
    effective.status === "verified"
      ? { text: t("credentialRequest.statusVerified"), className: "bg-emerald-50 text-emerald-700" }
      : effective.status === "cancelled"
        ? { text: t("credentialRequest.statusCancelled"), className: "bg-slate-100 text-slate-600" }
        : effective.status === "expired"
          ? { text: t("credentialRequest.statusExpired"), className: "bg-amber-50 text-amber-700" }
          : busy === "submit"
            ? { text: t("credentialRequest.submitting"), className: "bg-blue-50 text-blue-700" }
            : { text: t("credentialRequest.statusPending"), className: "bg-blue-50 text-blue-700" };

  const allRequiredFieldsFilled = effective.fields.every(field =>
    field.required === false || (values[field.key] ?? "").trim().length > 0,
  );
  const hasAnyInput = effective.fields.some(field => (values[field.key] ?? "").length > 0);

  const privacyNoticeText =
    privacyKind === "controlled_cli"
      ? t("credentialRequest.privacyControlledCli")
      : privacyKind === "ssh_local"
        ? t("credentialRequest.privacySshLocal")
        : t("credentialRequest.privacyHostOnly");

  const applyAuthoritative = useCallback(
    (next: ChatCredentialRequest) => {
      setResolvedOverride(next);
      onConverged?.(next);
      if (next.status !== "pending") {
        clearInputs();
      }
    },
    [clearInputs, onConverged],
  );

  const handleFieldChange = (key: string, nextValue: string) => {
    valuesRef.current = { ...valuesRef.current, [key]: nextValue };
    setValues(prev => ({ ...prev, [key]: nextValue }));
  };

  const handleSubmit = async () => {
    if (!trustedOrigin || readOnly || !isPending || busy !== null) return;
    if (!allRequiredFieldsFilled) {
      setError(t("credentialRequest.errorMissingFields"));
      return;
    }
    if (currentUser?.owner_id && currentUser.owner_id !== effective.owner_id) {
      setError(t("credentialRequest.errorOwnerMismatch"));
      return;
    }

    setBusy("submit");
    setError(null);
    try {
      const cleanValues: Record<string, string> = {};
      for (const field of effective.fields) {
        const trimmed = (values[field.key] ?? "").trim();
        if (trimmed || field.required !== false) {
          cleanValues[field.key] = trimmed;
        }
      }
      const envelope = sealCredentialHandoffEnvelope(
        effective.credential_public_key,
        cleanValues,
        {
          owner_id: effective.owner_id,
          node_id: effective.node_id,
          agent_id: effective.agent_id,
          consumer_id: effective.consumer_id,
          credential_slot: effective.credential_slot,
          request_id: effective.request_id,
        },
      );
      for (const k of Object.keys(cleanValues)) cleanValues[k] = "";

      const result = await submitCredentialRequest(effective.request_id, {
        credential_key_id: effective.credential_key_id,
        envelope,
      });
      applyAuthoritative(result.credential_request);
    } catch (err) {
      if (err instanceof CredentialRequestHttpError) {
        if (err.credentialRequest) {
          applyAuthoritative(err.credentialRequest);
        }
        if (err.status === 409 && err.credentialRequest && err.credentialRequest.status !== "pending") {
          setError(null);
        } else {
          setError(err.message);
        }
      } else {
        setError(err instanceof Error ? err.message : t("credentialRequest.errorNetwork"));
      }
    } finally {
      setBusy(null);
    }
  };

  const handleCancel = async () => {
    if (readOnly || !isPending || busy !== null) return;
    setBusy("cancel");
    setError(null);
    try {
      const result = await cancelCredentialRequest(effective.request_id);
      applyAuthoritative(result.credential_request);
    } catch (err) {
      if (err instanceof CredentialRequestHttpError) {
        if (err.credentialRequest) {
          applyAuthoritative(err.credentialRequest);
        }
        if (err.status === 409 && err.credentialRequest && err.credentialRequest.status !== "pending") {
          setError(null);
        } else {
          setError(err.message);
        }
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      data-testid={`credential-request-card-${effective.request_id}`}
      className="mt-2.5 w-full max-w-[480px] rounded-2xl border border-[var(--im-border)] bg-white p-4 shadow-xs"
    >
      {/* 1. Top bar: requester identity + title + status badge */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
            <KeyRound className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            {effective.requester_display_name ? (
              <div
                data-testid="credential-requester-name"
                className="text-[11px] font-medium text-slate-500"
              >
                {t("credentialRequest.requesterLabel", { name: effective.requester_display_name })}
              </div>
            ) : null}
            <div className="break-words text-[14px] font-semibold text-slate-900">
              {effective.title}
            </div>
          </div>
        </div>
        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badge.className}`}>
          {badge.text}
        </span>
      </div>

      {effective.description ? (
        <p className="mt-2.5 mb-0 text-[12px] leading-relaxed text-slate-600">
          {effective.description}
        </p>
      ) : null}

      {/* 2. Target confirmation block: full wrapping, NEVER single-line ellipsis truncation */}
      {effective.target_display ? (
        <div
          data-testid="credential-target-display"
          className="mt-2.5 rounded-lg border border-slate-200/80 bg-slate-50/90 px-3 py-2"
        >
          <div className="text-[11px] font-medium text-slate-500">
            {t("credentialRequest.targetLabel")}
          </div>
          <div className="mt-0.5 break-all whitespace-pre-wrap font-mono text-[12px] leading-snug text-slate-800">
            {effective.target_display}
          </div>
        </div>
      ) : null}

      {effective.official_url && /^https?:\/\//i.test(effective.official_url) ? (
        <div className="mt-2">
          <a
            href={effective.official_url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[12px] font-medium text-[var(--im-accent)] hover:underline"
          >
            {t("credentialRequest.officialGuideLink")}
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      ) : null}

      {isPending && !trustedOrigin ? (
        <div
          role="alert"
          data-testid="credential-insecure-origin-banner"
          className="mt-3 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-[12px] leading-relaxed text-rose-800"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
          <span>{t("credentialRequest.insecureOriginWarning")}</span>
        </div>
      ) : null}

      {isPending && localMaybeExpired ? (
        <p
          role="status"
          data-testid="credential-local-expiry-hint"
          className="mt-2.5 mb-0 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-900"
        >
          {t("credentialRequest.localMaybeExpiredHint")}
        </p>
      ) : null}

      {/* 3. Tiered plain-language privacy boundary notice */}
      {isPending && trustedOrigin ? (
        <p
          data-testid="credential-security-note"
          data-privacy-kind={privacyKind}
          className={
            isControlledCli
              ? "mt-3 mb-0 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/90 px-3 py-2 text-[11px] leading-relaxed text-amber-900"
              : "mt-3 mb-0 flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-600"
          }
        >
          {isControlledCli ? (
            <Terminal className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" aria-hidden="true" />
          ) : (
            <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />
          )}
          <span>{privacyNoticeText}</span>
        </p>
      ) : null}

      {/* 4. Protected input fields & actions */}
      {isPending ? (
        <div className="mt-3 space-y-2.5">
          {effective.fields.map(field => {
            const isRevealed = Boolean(revealed[field.key]);
            const inputType = field.secret && !isRevealed ? "password" : "text";
            const inputId = `cred-${effective.request_id}-${field.key}`;
            return (
              <div key={field.key} className="space-y-1">
                <label
                  htmlFor={inputId}
                  className="block text-[12px] font-medium text-slate-700"
                >
                  {field.label}
                </label>
                <div className="relative flex items-center">
                  <input
                    id={inputId}
                    type={inputType}
                    value={values[field.key] ?? ""}
                    onChange={e => handleFieldChange(field.key, e.target.value)}
                    placeholder={field.placeholder ?? ""}
                    disabled={readOnly || !trustedOrigin || busy !== null}
                    autoComplete={field.secret ? "new-password" : "off"}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    data-1p-ignore="true"
                    data-lpignore="true"
                    data-testid={`credential-input-${field.key}`}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 pr-9 font-mono text-[12px] text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-[var(--im-accent)] focus:outline-none disabled:bg-slate-50 disabled:text-slate-400"
                  />
                  {field.secret ? (
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={isRevealed ? t("credentialRequest.hideSecret") : t("credentialRequest.showSecret")}
                      disabled={readOnly || !trustedOrigin || busy !== null}
                      onClick={() => setRevealed(prev => ({ ...prev, [field.key]: !prev[field.key] }))}
                      className="absolute right-2 rounded p-1 text-slate-400 hover:text-slate-600 disabled:opacity-40"
                    >
                      {isRevealed ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {error ? (
        <p
          role="alert"
          data-testid="credential-error-alert"
          className="mt-2.5 mb-0 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700"
        >
          {error}
        </p>
      ) : null}

      {isPending ? (
        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={readOnly || !trustedOrigin || busy !== null || !allRequiredFieldsFilled}
            data-testid={`credential-submit-${effective.request_id}`}
            onClick={() => void handleSubmit()}
            className="rounded-lg bg-[var(--im-accent)] px-3.5 py-1.5 text-[12px] font-medium text-white transition hover:opacity-95 disabled:opacity-50"
          >
            {busy === "submit"
              ? t("credentialRequest.submitting")
              : isControlledCli
                ? t("credentialRequest.submitSave")
                : t("credentialRequest.submit")}
          </button>
          <button
            type="button"
            disabled={readOnly || busy !== null}
            data-testid={`credential-cancel-${effective.request_id}`}
            onClick={() => void handleCancel()}
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {busy === "cancel" ? t("credentialRequest.cancelling") : t("credentialRequest.cancel")}
          </button>
          {error && hasAnyInput ? (
            <button
              type="button"
              disabled={busy !== null}
              data-testid={`credential-clear-${effective.request_id}`}
              onClick={() => {
                clearInputs();
                setError(null);
              }}
              className="rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-700"
            >
              {t("credentialRequest.clearAndRefill")}
            </button>
          ) : null}
        </div>
      ) : (
        <p className="mt-3 mb-0 text-[12px] text-slate-500">
          {effective.status === "verified"
            ? t("credentialRequest.terminalVerifiedNote")
            : effective.status === "cancelled"
              ? t("credentialRequest.terminalCancelledNote")
              : t("credentialRequest.terminalExpiredNote")}
        </p>
      )}
    </div>
  );
}
