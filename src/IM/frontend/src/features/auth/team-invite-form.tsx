import { useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { getDesktopImOrigin, isDesktopClient } from "../../desktop/desktop-context";
import { joinDesktopInvite, parseTeamInviteInput } from "../../desktop/team-invite";
import { useTranslation } from "../../i18n";
import { AuthApiError } from "./auth-api";
import { AuthAlert } from "./auth-page-frame";
import "./team-join.css";

/** Accept an invitation with an explicit destination confirmation before changing crews. */
export function TeamInviteForm({
  redeem,
  defaultExpanded = false,
}: {
  redeem?: (code: string) => Promise<void>;
  defaultExpanded?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [input, setInput] = useState("");
  const [target, setTarget] = useState<ReturnType<typeof parseTeamInviteInput> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function proceed(parsed: ReturnType<typeof parseTeamInviteInput>) {
    setBusy(true);setError(null);
    try {
      const agentSuffix = parsed.agentId ? `&agent=${encodeURIComponent(parsed.agentId)}` : "";
      if (redeem) await redeem(parsed.code);
      else if (isDesktopClient() && parsed.crossOrigin) await joinDesktopInvite(parsed.origin, parsed.code, parsed.agentId);
      else if (parsed.crossOrigin) window.location.assign(parsed.url);
      else navigate(`/register?invite=${encodeURIComponent(parsed.code)}${agentSuffix}`);
    } catch (err) {
      setError(err instanceof AuthApiError && ["invite_invalid", "invite_code_invalid"].includes(err.code ?? "") ? "teamJoin.invalidInvite" : "teamJoin.tryAgain");
    } finally { setBusy(false); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError(null);
    try {
      const parsed = parseTeamInviteInput(input, getDesktopImOrigin() ?? window.location.origin);
      if (redeem && parsed.crossOrigin) {setError("teamJoin.sameTeamRequired");return;}
      if (parsed.crossOrigin) setTarget(parsed);
      else void proceed(parsed);
    } catch {setError("teamJoin.invalidInput");inputRef.current?.focus();}
  }
  if (!expanded) return <button type="button" className="team-join-paste-trigger" onClick={() => setExpanded(true)}>{t("teamJoin.pasteInvite")}</button>;
  return <form className="team-join-paste" onSubmit={submit}>
    <label htmlFor="team-invite-input">{t("teamJoin.inviteLink")}</label>
    <input id="team-invite-input" ref={inputRef} autoFocus autoComplete="off" className="im-auth-input" value={input} disabled={busy} placeholder={t("teamJoin.invitePlaceholder")} onChange={event => {setInput(event.target.value);setTarget(null);setError(null);}} />
    {error && <AuthAlert>{t(error)}</AuthAlert>}
    {target ? <div className="team-join-target" aria-live="polite">
      <p>{t("teamJoin.destination")}</p>
      <strong>{target.teamName || new URL(target.origin).host}</strong>
      {target.teamName && <span className="team-join-target-host">{new URL(target.origin).host}</span>}
      <p>{t("teamJoin.destinationHint")}</p>
      <div className="team-join-target-actions">
        <button type="button" className="im-btn im-btn-muted" disabled={busy} onClick={() => {setTarget(null);inputRef.current?.focus();}}>{t("common.cancel")}</button>
        <button type="button" className="im-btn im-btn-primary" disabled={busy} onClick={() => void proceed(target)}>{t("teamJoin.confirmDestination")}</button>
      </div>
    </div> : <button type="submit" className="im-auth-submit" disabled={busy}>{t(busy ? "teamJoin.joining" : "teamJoin.join")}</button>}
  </form>;
}
