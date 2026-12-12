import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { identityRequests } from "@nano/product-contracts/im-identity-http";
import { sendImJson } from "../../auth/auth-fetch";
import { currentUser } from "../../auth/member-api";
import { isTeamAdmin, useAuthStore } from "../../auth/auth-store";
import { invalidateAuthConfig } from "../../auth/use-auth-config";
import { useTranslation } from "../../../i18n";

/** Team identity and admission settings shared by hosted and remote team management. */
export function TeamSettingsCard() {
  const { t } = useTranslation();
  const user = useAuthStore(s => s.user);
  const client = useQueryClient();
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const query = useQuery({
    queryKey: ["team", "settings"],
    queryFn: () => sendImJson(identityRequests.teamSettings()),
    enabled: isTeamAdmin(user),
  });
  const save = useMutation({
    mutationFn: (body: { name: string; public_application_enabled: boolean }) => sendImJson(identityRequests.updateTeamSettings(body)),
    onSuccess: async updated => {
      client.setQueryData(["team", "settings"], updated);
      setNameDraft(null);
      setSaved(true);
      invalidateAuthConfig();
      useAuthStore.getState().replaceUser(await currentUser());
      window.dispatchEvent(new Event("crewden:workspaces-updated"));
    },
  });
  if (!isTeamAdmin(user)) return null;
  function submit(event: FormEvent) {
    event.preventDefault();
    const name = (nameDraft ?? query.data?.name ?? "").trim();
    if (!name || !query.data || save.isPending) return;
    save.mutate({ ...query.data, name });
  }
  return <section className="settings-card settings-section team-settings-card">
    <header><h2>{t("teamSettings.title")}</h2></header>
    {query.isLoading && <p role="status">{t("common.loading")}</p>}
    {query.isError && <p role="alert">{t("company.loadFailed")} <button className="im-btn im-btn-muted" onClick={() => void query.refetch()}>{t("common.retry")}</button></p>}
    {query.data && <div className="settings-section-content">
      <form onSubmit={submit} className="settings-row">
        <label className="min-w-0 flex-1" htmlFor="team-name">{t("teamSettings.name")}
          <input id="team-name" className="im-input mt-2 w-full" maxLength={128} required value={nameDraft ?? query.data.name} disabled={save.isPending} onChange={event => {setNameDraft(event.target.value);setSaved(false);}} />
        </label>
        <button className="im-btn im-btn-primary" type="submit" disabled={save.isPending || !(nameDraft ?? query.data.name).trim()}>{t("common.save")}</button>
      </form>
      <details className="team-settings-join"><summary>{t("teamSettings.joinOptions")}</summary>
        <label className="mt-3 flex items-center gap-2"><input type="checkbox" checked={query.data.public_application_enabled} disabled={save.isPending} onChange={event => {setSaved(false);save.mutate({name: query.data!.name, public_application_enabled: event.target.checked});}} />{t("teamSettings.allowApplications")}</label>
        <p>{t("teamSettings.applicationsHint")}</p>
      </details>
      {save.isError && <p role="alert">{t("company.updateFailed")}</p>}
      {saved && <p role="status">{t("teamSettings.saved")}</p>}
    </div>}
  </section>;
}
