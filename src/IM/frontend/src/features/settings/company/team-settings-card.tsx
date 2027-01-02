import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { identityRequests } from "@nano/product-contracts/im-identity-http";
import { isDesktopSoloMode } from "../../../desktop/desktop-context";
import { sendImJson } from "../../auth/auth-fetch";
import { currentUser } from "../../auth/member-api";
import { isTeamAdmin, useAuthStore } from "../../auth/auth-store";
import { invalidateAuthConfig, useAuthConfig } from "../../auth/use-auth-config";
import { useTranslation } from "../../../i18n";

type JoinPolicyMode = "invite_only" | "approval_required" | "open_join";

function policyFromSettings(settings: {
  public_application_enabled: boolean;
  open_join_enabled?: boolean;
}): JoinPolicyMode {
  if (settings.open_join_enabled) return "open_join";
  return settings.public_application_enabled ? "approval_required" : "invite_only";
}

/** Team identity, welcome copy and admission policy settings shared by hosted and remote team management. */
export function TeamSettingsCard({ embedded = false }: { embedded?: boolean } = {}) {
  const { t } = useTranslation();
  const user = useAuthStore(s => s.user);
  const client = useQueryClient();
  const { config: authConfig } = useAuthConfig();
  const isSolo = Boolean(user?.is_solo_owner) || Boolean(authConfig?.solo_mode) || isDesktopSoloMode();
  const activeMemberCount = user?.team?.active_member_count ?? 1;

  const [nameDraft, setNameDraft] = useState("");
  const [welcomeDraft, setWelcomeDraft] = useState("");
  const [policyDraft, setPolicyDraft] = useState<JoinPolicyMode>("invite_only");
  const [maxMembersDraft, setMaxMembersDraft] = useState("");
  const [hydratedKey, setHydratedKey] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const query = useQuery({
    queryKey: ["team", "settings"],
    queryFn: () => sendImJson(identityRequests.teamSettings()),
    enabled: isTeamAdmin(user),
  });

  useEffect(() => {
    if (!query.data) return;
    const key = JSON.stringify([
      query.data.name,
      query.data.welcome_note ?? "",
      query.data.public_application_enabled,
      Boolean(query.data.open_join_enabled),
      query.data.open_join_max_members ?? null,
    ]);
    if (key === hydratedKey) return;
    setNameDraft(query.data.name);
    setWelcomeDraft(query.data.welcome_note ?? "");
    setPolicyDraft(policyFromSettings(query.data));
    setMaxMembersDraft(
      query.data.open_join_max_members != null ? String(query.data.open_join_max_members) : "",
    );
    setHydratedKey(key);
    setValidationError(null);
  }, [query.data, hydratedKey]);

  const save = useMutation({
    mutationFn: (body: {
      name: string;
      welcome_note: string | null;
      public_application_enabled: boolean;
      open_join_enabled?: boolean;
      open_join_max_members?: number | null;
    }) => sendImJson(identityRequests.updateTeamSettings(body)),
    onSuccess: async updated => {
      client.setQueryData(["team", "settings"], updated);
      setHydratedKey(null);
      setValidationError(null);
      setSaved(true);
      invalidateAuthConfig();
      useAuthStore.getState().replaceUser(await currentUser());
      window.dispatchEvent(new Event("crewden:workspaces-updated"));
    },
  });

  if (!isTeamAdmin(user)) return null;

  const ceiling = query.data?.open_join_max_members_ceiling ?? null;
  const maxAllowed = ceiling ?? 100000;
  const effectiveCap =
    query.data?.open_join_max_members != null && ceiling != null
      ? Math.min(query.data.open_join_max_members, ceiling)
      : (query.data?.open_join_max_members ?? ceiling);
  const atSavedCap =
    Boolean(query.data?.open_join_enabled) &&
    effectiveCap !== null &&
    activeMemberCount >= effectiveCap;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!query.data || save.isPending) return;
    const trimmedName = nameDraft.trim();
    if (!trimmedName) return;

    let parsedMaxMembers: number | null | undefined = undefined;
    if (!isSolo && policyDraft === "open_join") {
      const trimmedMax = maxMembersDraft.trim();
      if (!trimmedMax) {
        parsedMaxMembers = null;
      } else {
        const parsed = Number(trimmedMax);
        if (!/^\d+$/.test(trimmedMax) || !Number.isInteger(parsed) || parsed < 1 || parsed > maxAllowed) {
          setValidationError(t("teamSettings.openJoinInvalidLimit", { max: maxAllowed }));
          return;
        }
        parsedMaxMembers = parsed;
      }
    }

    setValidationError(null);
    setSaved(false);
    save.mutate({
      name: trimmedName,
      welcome_note: welcomeDraft.trim() || null,
      public_application_enabled: policyDraft !== "invite_only",
      ...(!isSolo
        ? {
            open_join_enabled: policyDraft === "open_join",
            ...(policyDraft === "open_join" ? { open_join_max_members: parsedMaxMembers } : {}),
          }
        : {}),
    });
  }
  return (
    <section className="settings-card settings-section team-settings-card">
      <header>
        <h2>{t("teamSettings.title")}</h2>
      </header>
      {query.isLoading && <p role="status">{t("common.loading")}</p>}
      {query.isError && (
        <p role="alert">
          {t("company.loadFailed")}{" "}
          <button className="im-btn im-btn-muted" onClick={() => void query.refetch()}>
            {t("common.retry")}
          </button>
        </p>
      )}
      {query.data && (
        <form onSubmit={submit} className="settings-section-content team-settings-form">
          <div className="team-settings-fields">
            <label className="team-settings-field" htmlFor="team-name">
              <span>{t("teamSettings.name")}</span>
              <input
                id="team-name"
                className="im-input mt-2 w-full"
                maxLength={128}
                required
                value={nameDraft}
                disabled={save.isPending}
                onChange={event => {
                  setNameDraft(event.target.value);
                  setSaved(false);
                }}
              />
            </label>

            <div className="team-settings-field">
              <label htmlFor="team-welcome-note">{t("teamSettings.welcomeNote")}</label>
              <textarea
                id="team-welcome-note"
                className="im-input mt-2 w-full team-settings-textarea"
                rows={2}
                maxLength={200}
                value={welcomeDraft}
                placeholder={t("teamSettings.welcomeNotePlaceholder")}
                aria-describedby="team-welcome-note-hint"
                disabled={save.isPending}
                onChange={event => {
                  setWelcomeDraft(event.target.value);
                  setSaved(false);
                }}
              />
              <small id="team-welcome-note-hint" className="team-settings-hint">{t("teamSettings.welcomeNoteHint")}</small>
            </div>
          </div>

          <fieldset className="team-settings-policy" disabled={save.isPending}>
            <legend>{t("teamSettings.joinOptions")}</legend>
            <div className="team-settings-policy-list">
              <label className={`team-settings-policy-option${policyDraft === "invite_only" ? " is-selected" : ""}`}>
                <input
                  type="radio"
                  name="team-join-policy"
                  value="invite_only"
                  checked={policyDraft === "invite_only"}
                  onChange={() => {
                    setPolicyDraft("invite_only");
                    setValidationError(null);
                    setSaved(false);
                  }}
                />
                <span>
                  <strong>{t("teamSettings.modeInviteOnly")}</strong>
                  <small>{t("teamSettings.modeInviteOnlyHint")}</small>
                </span>
              </label>

              <label className={`team-settings-policy-option${policyDraft === "approval_required" ? " is-selected" : ""}`}>
                <input
                  type="radio"
                  name="team-join-policy"
                  value="approval_required"
                  checked={policyDraft === "approval_required"}
                  onChange={() => {
                    setPolicyDraft("approval_required");
                    setValidationError(null);
                    setSaved(false);
                  }}
                />
                <span>
                  <strong>{t("teamSettings.modeApproval")}</strong>
                  <small>{t("teamSettings.modeApprovalHint")}</small>
                </span>
              </label>

              {!isSolo && (
                <label className={`team-settings-policy-option${policyDraft === "open_join" ? " is-selected" : ""}`}>
                  <input
                    type="radio"
                    name="team-join-policy"
                    value="open_join"
                    checked={policyDraft === "open_join"}
                    onChange={() => {
                      setPolicyDraft("open_join");
                      setValidationError(null);
                      setSaved(false);
                    }}
                  />
                  <span>
                    <strong>{t("teamSettings.modeOpenJoin")}</strong>
                    <small>{t("teamSettings.modeOpenJoinHint")}</small>
                  </span>
                </label>
              )}
            </div>

            {!isSolo && policyDraft === "open_join" && (
              <div className="team-settings-open-cap" data-testid="team-settings-open-cap">
                <label className="team-settings-field" htmlFor="team-open-join-max">
                  <span>{t("teamSettings.openJoinMaxLabel")}</span>
                  <input
                    id="team-open-join-max"
                    className="im-input mt-2 w-full"
                    type="number"
                    min={1}
                    max={maxAllowed}
                    step={1}
                    inputMode="numeric"
                    value={maxMembersDraft}
                    placeholder={
                      ceiling !== null
                        ? t("teamSettings.openJoinMaxCeilingPlaceholder", { ceiling })
                        : t("teamSettings.openJoinMaxPlaceholder")
                    }
                    onChange={event => {
                      setMaxMembersDraft(event.target.value);
                      setValidationError(null);
                      setSaved(false);
                    }}
                  />
                </label>
                <p className="team-settings-hint">{t("teamSettings.openJoinMaxHint")}</p>
                {ceiling !== null && (
                  <p className="team-settings-hint">
                    {t("teamSettings.openJoinCeilingHint", { ceiling })}
                  </p>
                )}
                <p
                  className={`team-settings-usage${atSavedCap ? " is-warn" : ""}`}
                  data-testid="team-settings-open-usage"
                >
                  {atSavedCap && effectiveCap !== null
                    ? t("teamSettings.openJoinUsageAtCap", {
                        count: activeMemberCount,
                        limit: effectiveCap,
                      })
                    : t("teamSettings.openJoinUsage", { count: activeMemberCount })}
                </p>
              </div>
            )}
          </fieldset>

          {validationError && <p role="alert" className="team-settings-error">{validationError}</p>}
          {save.isError && <p role="alert" className="team-settings-error">{t("company.updateFailed")}</p>}
          <div className="team-settings-actions">
            <button
              className={embedded ? "im-btn im-btn-muted" : "im-btn im-btn-primary"}
              type="submit"
              disabled={save.isPending || !nameDraft.trim()}
            >
              {t("teamSettings.saveSettings")}
            </button>
            {saved && <span role="status" className="team-settings-saved">{t("teamSettings.saved")}</span>}
          </div>
        </form>
      )}
    </section>
  );
}
