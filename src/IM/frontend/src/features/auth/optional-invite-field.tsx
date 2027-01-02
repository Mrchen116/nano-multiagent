import { type RefObject, useEffect, useRef, useState } from "react";
import { getDesktopImOrigin, isDesktopClient } from "../../desktop/desktop-context";
import {
  formatInviteInputDisplay,
  joinDesktopInvite,
  parseTeamInviteInput,
  type TeamInviteTarget,
} from "../../desktop/team-invite";
import { useTranslation } from "../../i18n";
import { previewInvite } from "./auth-api";
import { AuthAlert } from "./auth-page-frame";

export type OptionalInvitePreview = {
  code: string;
  agentId: string;
} & Awaited<ReturnType<typeof previewInvite>>;

export type OptionalInviteResolution =
  | { ok: true; code: string; agent?: OptionalInvitePreview["agent"] }
  | { ok: false };

export interface UseOptionalRegisterInviteOptions {
  invited: boolean;
  onInputEdit?: () => void;
}

export interface OptionalRegisterInviteController {
  open: boolean;
  raw: string;
  busy: boolean;
  error: string | null;
  crossTarget: TeamInviteTarget | null;
  validPreview: OptionalInvitePreview | null;
  switchingCross: boolean;
  inputRef: RefObject<HTMLInputElement | null>;
  openInput: () => void;
  clear: () => void;
  updateRaw: (value: string) => void;
  cancelCrossTarget: () => void;
  confirmCrossOrigin: (target: TeamInviteTarget) => Promise<void>;
  resolveForSubmission: () => Promise<OptionalInviteResolution>;
  markInvalidFromServer: (clearPreview: boolean) => void;
  focusInput: () => void;
}

/**
 * Manages the optional inline invite code/link input on the unified registration page,
 * including debounced same-origin preview validation and cross-origin redirect confirmation.
 */
export function useOptionalRegisterInvite({
  invited,
  onInputEdit,
}: UseOptionalRegisterInviteOptions): OptionalRegisterInviteController {
  const [open, setOpen] = useState(false);
  const [raw, setRaw] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [crossTarget, setCrossTarget] = useState<TeamInviteTarget | null>(null);
  const [preview, setPreview] = useState<OptionalInvitePreview | null>(null);
  const [switchingCross, setSwitchingCross] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (invited) return;
    const trimmed = raw.trim();
    if (!trimmed) {
      setPreview(null);
      setCrossTarget(null);
      setError(null);
      setBusy(false);
      return;
    }
    let parsed: TeamInviteTarget;
    try {
      parsed = parseTeamInviteInput(trimmed, getDesktopImOrigin() ?? window.location.origin);
    } catch {
      setPreview(null);
      setCrossTarget(null);
      setError("teamJoin.invalidInput");
      setBusy(false);
      return;
    }
    if (parsed.crossOrigin) {
      setPreview(null);
      setError(null);
      setCrossTarget(parsed);
      setBusy(false);
      return;
    }
    setCrossTarget(null);
    setError(null);
    if (
      preview &&
      (preview.code !== parsed.code || (preview.agentId ?? "") !== (parsed.agentId ?? ""))
    ) {
      setPreview(null);
    }
    let active = true;
    setBusy(true);
    const timer = window.setTimeout(() => {
      void previewInvite(parsed.code, parsed.agentId)
        .then((result) => {
          if (!active) return;
          setPreview({ code: parsed.code, agentId: parsed.agentId ?? "", ...result });
          setError(result.valid ? null : "teamJoin.optionalInviteInvalid");
        })
        .catch(() => {
          if (!active) return;
          setPreview(null);
          setError("teamJoin.tryAgain");
        })
        .finally(() => {
          if (active) setBusy(false);
        });
    }, 220);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [invited, raw]);

  const validPreview = !invited && preview?.valid ? preview : null;

  function focusInput() {
    inputRef.current?.focus();
  }

  function openInput() {
    setOpen(true);
    window.setTimeout(() => inputRef.current?.focus(), 0);
  }

  function clear() {
    setRaw("");
    setError(null);
    setPreview(null);
    setCrossTarget(null);
    setOpen(false);
  }

  function updateRaw(value: string) {
    setRaw(formatInviteInputDisplay(value));
    onInputEdit?.();
  }

  function cancelCrossTarget() {
    setCrossTarget(null);
    inputRef.current?.focus();
  }

  async function confirmCrossOrigin(target: TeamInviteTarget) {
    setSwitchingCross(true);
    setError(null);
    try {
      if (isDesktopClient()) {
        await joinDesktopInvite(target.origin, target.code, target.agentId);
      } else {
        window.location.assign(target.url);
      }
    } catch {
      setError("teamJoin.tryAgain");
      setSwitchingCross(false);
    }
  }

  async function resolveForSubmission(): Promise<OptionalInviteResolution> {
    if (invited) return { ok: true, code: "" };
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, code: "" };
    let parsed: TeamInviteTarget;
    try {
      parsed = parseTeamInviteInput(trimmed, getDesktopImOrigin() ?? window.location.origin);
    } catch {
      setError("teamJoin.invalidInput");
      inputRef.current?.focus();
      return { ok: false };
    }
    if (parsed.crossOrigin) {
      setCrossTarget(parsed);
      return { ok: false };
    }
    const matchesPreview =
      preview?.code === parsed.code && (preview.agentId ?? "") === (parsed.agentId ?? "");
    if (matchesPreview) {
      if (!preview.valid) {
        setError("teamJoin.optionalInviteInvalid");
        inputRef.current?.focus();
        return { ok: false };
      }
      return { ok: true, code: parsed.code, agent: preview.agent };
    }
    try {
      setBusy(true);
      const result = await previewInvite(parsed.code, parsed.agentId);
      setPreview({ code: parsed.code, agentId: parsed.agentId ?? "", ...result });
      if (!result.valid) {
        setError("teamJoin.optionalInviteInvalid");
        inputRef.current?.focus();
        return { ok: false };
      }
      setError(null);
      return { ok: true, code: parsed.code, agent: result.agent };
    } catch {
      setPreview(null);
      setError("teamJoin.tryAgain");
      inputRef.current?.focus();
      return { ok: false };
    } finally {
      setBusy(false);
    }
  }

  function markInvalidFromServer(clearPreview: boolean) {
    if (clearPreview) setPreview(null);
    setError("teamJoin.optionalInviteInvalid");
    inputRef.current?.focus();
  }

  return {
    open,
    raw,
    busy,
    error,
    crossTarget,
    validPreview,
    switchingCross,
    inputRef,
    openInput,
    clear,
    updateRaw,
    cancelCrossTarget,
    confirmCrossOrigin,
    resolveForSubmission,
    markInvalidFromServer,
    focusInput,
  };
}

export interface OptionalRegisterInviteFieldProps {
  controller: OptionalRegisterInviteController;
  openInstant: boolean;
  disabled: boolean;
}

/** Collapsible optional invite code/link input with same-origin preview and cross-origin handoff card. */
export function OptionalRegisterInviteField({
  controller,
  openInstant,
  disabled,
}: OptionalRegisterInviteFieldProps) {
  const { t } = useTranslation();

  return (
    <div className="team-join-optional-invite">
      {!controller.open ? (
        <button
          type="button"
          className="team-join-optional-toggle"
          data-testid="register-optional-invite-toggle"
          disabled={disabled}
          onClick={controller.openInput}
        >
          {t(openInstant ? "teamJoin.optionalInviteToggleOpen" : "teamJoin.optionalInviteToggle")}
        </button>
      ) : (
        <div className="team-join-optional-box">
          <div className="im-auth-label-row">
            <label htmlFor="optional-invite-input">{t("teamJoin.optionalInviteLabel")}</label>
            <button
              type="button"
              className="im-auth-inline-link team-join-optional-clear"
              disabled={disabled || controller.switchingCross}
              onClick={controller.clear}
            >
              {t("teamJoin.optionalInviteClear")}
            </button>
          </div>
          <input
            id="optional-invite-input"
            ref={controller.inputRef}
            className="im-auth-input"
            autoComplete="off"
            value={controller.raw}
            disabled={disabled || controller.switchingCross}
            placeholder={t("teamJoin.invitePlaceholder")}
            aria-invalid={controller.error ? "true" : undefined}
            onChange={(event) => controller.updateRaw(event.target.value)}
          />
          {controller.busy && (
            <p className="team-join-optional-status" role="status">
              {t("teamJoin.optionalInviteChecking")}
            </p>
          )}
          {!controller.busy && controller.validPreview && (
            <p className="team-join-optional-status is-valid" role="status" data-testid="register-optional-invite-valid">
              {controller.validPreview.inviter_display_name
                ? t("teamJoin.optionalInviteValidWithInviter", {
                    inviter: controller.validPreview.inviter_display_name,
                    name: controller.validPreview.team_name,
                  })
                : t("teamJoin.optionalInviteValid", { name: controller.validPreview.team_name })}
            </p>
          )}
          {!controller.busy && controller.error && (
            <AuthAlert>{t(controller.error)}</AuthAlert>
          )}
          {controller.crossTarget && (
            <div className="team-join-target" aria-live="polite" data-testid="register-optional-invite-cross-target">
              <p>{t("teamJoin.destination")}</p>
              <strong>{controller.crossTarget.teamName || new URL(controller.crossTarget.origin).host}</strong>
              {controller.crossTarget.teamName && (
                <span className="team-join-target-host">{new URL(controller.crossTarget.origin).host}</span>
              )}
              <p>{t("teamJoin.destinationHint")}</p>
              <div className="team-join-target-actions">
                <button
                  type="button"
                  className="im-btn im-btn-muted"
                  disabled={controller.switchingCross}
                  onClick={controller.cancelCrossTarget}
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="button"
                  className="im-btn im-btn-primary"
                  disabled={controller.switchingCross}
                  onClick={() => void controller.confirmCrossOrigin(controller.crossTarget!)}
                >
                  {t("teamJoin.confirmDestination")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
