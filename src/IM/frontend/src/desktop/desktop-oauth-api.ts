import { desktopRequest } from "@nano/product-contracts/desktop-http";
import type { OAuthProviderName } from "@nano/product-contracts/im-identity-http";
import { authedDesktopJson, hostFetchJson } from "./desktop-api";
import { getDesktopBootContext } from "./desktop-context";

export interface StartDesktopOAuthLoginInput {
  provider: OAuthProviderName;
  returnTo?: string;
  inviteCode?: string;
  locale?: string;
}

export interface StartDesktopOAuthLinkInput {
  provider: OAuthProviderName;
  returnTo?: string;
}

function currentContextEpoch(): number {
  return getDesktopBootContext()?.contextEpoch ?? 0;
}

/** Start a Desktop external-browser OAuth login/registration flow via the local host. */
export function startDesktopOAuthLogin(input: StartDesktopOAuthLoginInput): Promise<{ ok: true; flow_id: string }> {
  return hostFetchJson(
    desktopRequest("authOAuthStart", {
      context_epoch: currentContextEpoch(),
      provider: input.provider,
      ...(input.returnTo ? { return_to: input.returnTo } : {}),
      ...(input.inviteCode ? { invite_code: input.inviteCode } : {}),
      ...(input.locale ? { locale: input.locale } : {}),
    }),
  );
}

/** Start a Desktop external-browser OAuth account-link flow using the signed-in Bearer session. */
export function startDesktopOAuthLink(input: StartDesktopOAuthLinkInput): Promise<{ ok: true; flow_id: string }> {
  return authedDesktopJson(
    desktopRequest("authOAuthLink", {
      context_epoch: currentContextEpoch(),
      provider: input.provider,
      ...(input.returnTo ? { return_to: input.returnTo } : {}),
    }),
  );
}

/** Cancel an active Desktop external-browser OAuth relay flow so late callbacks are rejected. */
export function cancelDesktopOAuth(flowId?: string): Promise<{ ok: true }> {
  return hostFetchJson(
    desktopRequest("authOAuthCancel", flowId ? { flow_id: flowId } : {}),
  );
}
