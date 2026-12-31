import { DEVICE_BINDING_ERROR_CODES, deviceHttp } from '@nano/product-contracts/im-device-http';
import { readWireError } from '@nano/product-contracts/im-http-error';
import { Avatar } from "./components/avatar";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuthStore } from "../auth/auth-store";
import { authFetch } from "../auth/auth-fetch";

import { AlertCircle, ArrowRight, Check, LoaderCircle, Monitor, ShieldCheck } from "lucide-react";
import { NanoBrand } from "../../app/shell/nano-brand";
import { ProductHeader } from "../home/product-header";
import "./bind-confirm.css";
import { useTranslation } from "../../i18n";
import { useSoloWorkspaceState } from "../../desktop/solo-mode";
import { bindingTargetKey } from "../onboarding/binding-target";

class BindRequestError extends Error {
  status?: number;
  code?: string;
  detail?: string;
  constructor(message: string, status?: number, code?: string, detail?: string) {
    super(message);
    this.name = "BindRequestError";
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

function isAccountMismatchError(error: unknown): boolean {
  if (!(error instanceof BindRequestError) || error.status !== 409) return false;
  if (error.code) return error.code === DEVICE_BINDING_ERROR_CODES.accountLocked;
  return /receiving account already fixed/i.test(error.detail ?? "");
}

function isAlreadyCommittedCancelError(error: unknown): boolean {
  if (!(error instanceof BindRequestError) || error.status !== 409) return false;
  if (error.code) return error.code === DEVICE_BINDING_ERROR_CODES.alreadyCommitted;
  return /binding cannot be cancelled|binding already committed/i.test(error.detail ?? "");
}

function isExplicitInvalidLinkError(error: unknown): boolean {
  if (!(error instanceof BindRequestError) || error.status === undefined) return false;
  if (error.status === 409) {
    if (error.code) {
      return error.code !== DEVICE_BINDING_ERROR_CODES.alreadyCommitted;
    }
    return !isAlreadyCommittedCancelError(error);
  }
  return error.status === 400 || error.status === 403 || error.status === 404 || error.status === 410;
}

async function readBindWireError(response: Response): Promise<{ code?: string; detail?: string }> {
  try {
    const payload: unknown = await response.json();
    const parsed = readWireError(payload);
    if (parsed) {
      return {
        code: typeof parsed.code === "string" && parsed.code.trim() ? parsed.code.trim() : undefined,
        detail: typeof parsed.message === "string" && parsed.message.trim() ? parsed.message.trim() : undefined,
      };
    }
  } catch {
    // Response may not contain JSON body.
  }
  return {};
}

export function BindConfirmPage() {
  const { t } = useTranslation();
  const { isSoloInstance } = useSoloWorkspaceState();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [token] = useState(() => new URLSearchParams(location.hash.slice(1)).get("token") ?? "");
  const user = useAuthStore((state) => state.user);
  async function request<T>(binding: {path:string; init:RequestInit; decode:(value:unknown)=>T}) {
    const response = await authFetch(binding.path, binding.init);
    if (!response.ok) {
      const { code, detail } = await readBindWireError(response);
      throw new BindRequestError(t("company.bind.error"), response.status, code, detail);
    }
    return binding.decode(await response.json());
  }
  const body = {browser_token:token};
  const preview = useQuery({
    queryKey:["device-binding",token],
    queryFn:()=>request(deviceHttp.inspect.request({body})),
    enabled:!!token,
    retry:false,
    refetchInterval:(query)=>{
      if (query.state.error && isExplicitInvalidLinkError(query.state.error)) return false;
      return query.state.data?.state === "awaiting_local_confirmation" ? 2000 : false;
    },
  });
  const accept = useMutation({
    mutationFn:()=>request(deviceHttp.accept.request({body})),
    onSuccess:()=>{void preview.refetch();},
    onError:(err)=>{
      if (isExplicitInvalidLinkError(err)) void preview.refetch();
    },
  });
  const cancel = useMutation({
    mutationFn:()=>request(deviceHttp.decline.request({body})),
    onSuccess:()=>navigate("/chat"),
    onError:(err)=>{
      if (isAlreadyCommittedCancelError(err) || isExplicitInvalidLinkError(err)) {
        void preview.refetch();
      }
    },
  });
  const binding = preview.data;
  const accepted = binding?.state === "awaiting_local_confirmation" || accept.isSuccess;
  const committed = binding?.state === "committed";
  useEffect(() => {
    if (!committed) return;
    if (user?.membership_status === "active" && binding.node_id) localStorage.setItem(bindingTargetKey(user.id), binding.node_id);
    void queryClient.invalidateQueries();
  }, [committed, binding?.node_id, user?.id, user?.membership_status === "active", queryClient]);
  const accountName = user?.display_name || user?.username || "";
  const terminalError =
    (preview.error && (!binding || isExplicitInvalidLinkError(preview.error)) ? preview.error : null) ||
    (cancel.error && isExplicitInvalidLinkError(cancel.error) ? cancel.error : null) ||
    (accept.error && isExplicitInvalidLinkError(accept.error) ? accept.error : null);
  const linkUnavailable = !token || (!committed && Boolean(terminalError));
  const accountMismatch = isAccountMismatchError(terminalError);
  const pollError = Boolean(binding && !committed && preview.error && !linkUnavailable);
  const actionError = !committed && !linkUnavailable ? (accept.error || cancel.error) : null;
  const showSwitchAccount = (!accepted && !committed) || accountMismatch;
  const phase = committed ? "connected" : linkUnavailable ? "error" : accepted ? "connecting" : "confirm";
  const machineLabel = binding?.node_name || (linkUnavailable ? t("onboarding.bindUnavailableNode") : t("onboarding.bindLoading"));
  return (
    <div className="bind-screen product-entry">
      <ProductHeader page="setup" accountName={accountName} />
      <main className={`bind-layout is-${phase}`}>
        <aside className="bind-scene">
          <div className="bind-scene-copy"><h2>{t("onboarding.bindWorkspace")}</h2><p>{t("onboarding.bindSceneDetail")}</p></div>
          <div className="bind-computer" aria-hidden="true">
            <div className="bind-computer-display"><i className="bind-computer-camera" /><div className="bind-computer-desktop">
              <div className="bind-desktop-sidebar"><span /><i /><i /><i /></div>
              <div className="bind-desktop-window"><NanoBrand /><div className="bind-window-message"><i /><span /><span /></div><div className="bind-window-reply"><Check /><span /></div></div>
            </div></div>
            <div className="bind-computer-base"><i /></div>
            <span className="bind-computer-badge">{committed ? <Check /> : linkUnavailable ? <AlertCircle /> : <Monitor />}</span>
          </div>
          <div className="bind-machine"><span>{linkUnavailable ? t("onboarding.bindUnavailableLabel") : t("onboarding.bindComputer")}</span><strong>{machineLabel}</strong></div>
          <div className="bind-scene-foot"><ShieldCheck aria-hidden="true" /><span>{t("onboarding.bindSceneFoot")}</span></div>
        </aside>
        <section className="bind-panel" aria-labelledby="bind-title">
          <div className="bind-phase-label"><span />{t(committed ? "onboarding.bindConnectedLabel" : linkUnavailable ? "onboarding.bindUnavailablePhase" : accepted ? "onboarding.bindConnectingLabel" : "onboarding.bindConfirmLabel")}</div>
          <h1 id="bind-title">{t(committed ? "onboarding.bindConnectedTitle" : accepted && !linkUnavailable ? "onboarding.bindConnectingTitle" : binding?.is_transfer ? "company.bind.title" : "onboarding.bindTitle")}</h1>
          <p className="bind-description">{binding?.is_transfer ? t("onboarding.transferHistory") : t(committed ? "onboarding.bindConnectedNote" : accepted && !linkUnavailable ? "onboarding.bindWaitingNote" : isSoloInstance ? "onboarding.bindDescription" : "onboarding.bindDescriptionTeam")}</p>
          <div className="bind-account"><Avatar id={user?.id ?? ""} size={40} /><div><small>{t(binding?.is_transfer ? "company.bind.account" : "onboarding.bindAccount")}</small><strong>{accountName}</strong></div>
            {showSwitchAccount && <Link to="/login" state={{ signOut: true, from: location.pathname + location.hash }}>{t("company.bind.switch")}</Link>}
          </div>
          {binding?.agents && binding.agents.length > 0 && <p className="bind-agents">{t("shell.tabs.agents")}: {binding.agents.join(", ")}</p>}
          {!linkUnavailable && (
            <ol className="bind-progress" aria-label={t("onboarding.bindProgress")}>
              <li className={accepted || committed ? "is-done" : "is-current"}><span aria-hidden="true">{accepted || committed ? <Check /> : "1"}</span><div><strong>{t("onboarding.bindAccountCheck")}</strong><small>{t(accepted || committed ? "onboarding.bindAccountDone" : "onboarding.bindAccountHint")}</small></div></li>
              <li className={committed ? "is-done" : accepted ? "is-current" : ""}><span aria-hidden="true">{committed ? <Check /> : accepted ? <LoaderCircle className="bind-spinner" /> : "2"}</span><div><strong>{t("onboarding.bindComputerCheck")}</strong><small role={accepted && !committed ? "status" : undefined}>{t(committed ? "onboarding.bindComputerDone" : accepted ? binding?.is_transfer ? "company.bind.localConfirm" : "onboarding.bindWaiting" : "onboarding.bindComputerHint")}</small></div></li>
            </ol>
          )}
          {!token && (
            <div className="bind-error" role="alert">
              <p>{t("company.bind.missing")}</p>
              <p className="bind-error-recovery">{t(showSwitchAccount ? "onboarding.bindRecoveryHint" : "onboarding.bindRecoveryHintNoSwitch")}</p>
            </div>
          )}
          {token && linkUnavailable && terminalError && (
            <div className="bind-error" role="alert">
              <p>{accountMismatch ? t("onboarding.bindAccountMismatch") : terminalError.message}</p>
              {!accountMismatch && (
                <p className="bind-error-recovery">{t(showSwitchAccount ? "onboarding.bindRecoveryHint" : "onboarding.bindRecoveryHintNoSwitch")}</p>
              )}
            </div>
          )}
          {pollError && (
            <div className="bind-error bind-error-transient" role="alert" data-testid="bind-poll-error">
              <p>{t("onboarding.bindPollError")}</p>
              <button
                type="button"
                className="bind-retry"
                disabled={preview.isFetching}
                onClick={() => void preview.refetch()}
              >
                {preview.isFetching ? t("onboarding.bindRechecking") : t("onboarding.bindRetryCheck")}
              </button>
            </div>
          )}
          {actionError && (
            <div className="bind-error" role="alert">
              <p>{actionError.message}</p>
            </div>
          )}
          <div className="bind-actions">
            {!accepted && !committed && <button type="button" className="bind-primary" disabled={!binding || linkUnavailable || accept.isPending} onClick={() => accept.mutate()}>{accept.isPending ? <LoaderCircle className="bind-spinner" aria-hidden="true" /> : null}{accept.isPending ? t("company.bind.accepting") : t(binding?.is_transfer ? "company.bind.accept" : "onboarding.bindAccept")}<ArrowRight aria-hidden="true" /></button>}
            {committed ? <><p className="bind-complete" role="status"><Check aria-hidden="true" />{t(binding?.is_transfer ? "company.bind.complete" : "onboarding.bindComplete")}</p><Link to={user?.membership_status === "active" ? "/onboarding" : "/chat"} className="bind-primary">{user?.membership_status === "active" ? t("onboarding.bindNext") : t("company.bind.chat")}<ArrowRight aria-hidden="true" /></Link></> : linkUnavailable ? <div className="bind-recovery-links"><Link to="/onboarding" className="bind-cancel">{t("onboarding.bindGoOnboarding")}</Link><Link to="/chat" className="bind-cancel">{t("onboarding.bindBackHome")}</Link></div> : <button type="button" className="bind-cancel" disabled={!binding || cancel.isPending} onClick={() => cancel.mutate()}>{t("company.cancel")}</button>}
          </div>
        </section>
      </main>
    </div>
  );
}
