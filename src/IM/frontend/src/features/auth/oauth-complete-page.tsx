import { useEffect } from "react";
import { useNavigate } from "react-router-dom";

import { isDesktopClient } from "../../desktop/desktop-context";
import { useTranslation } from "../../i18n";
import { AuthApiError } from "./auth-api";
import { AuthPageFrame } from "./auth-page-frame";
import { accountEnabled, useAuthStore } from "./auth-store";
import { completeOAuthExchange } from "./auth-session";
import { safeReturnPath } from "./membership-page";

type OAuthExchangeResult = Awaited<ReturnType<typeof completeOAuthExchange>>;

interface PendingExchange {
  code: string;
  returnTo: string;
  promise: Promise<OAuthExchangeResult>;
}

// Survives <AccountAvatarDirectory key={user?.id}> remounting <RouterProvider> when setSession updates user.id.
let pendingExchange: PendingExchange | null = null;

function beginExchangeOnce(code: string, returnTo: string): PendingExchange {
  if (pendingExchange && pendingExchange.code === code) {
    return pendingExchange;
  }
  const entry: PendingExchange = {
    code,
    returnTo,
    promise: completeOAuthExchange(code),
  };
  pendingExchange = entry;
  return entry;
}

export function resetPendingOAuthExchangeForTest() {
  pendingExchange = null;
}

export function OAuthCompletePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    const hash = window.location.hash.replace(/^#/, "");
    const params = new URLSearchParams(hash);
    const error = params.get("error");
    const code = params.get("code");
    const returnTo = safeReturnPath(params.get("return_to"));

    if (error) {
      pendingExchange = null;
      window.history.replaceState(null, "", window.location.pathname);
      const target = error === "invite_invalid" || error === "invite_code_invalid"
        ? "/join?reason=invalid"
        : error === "invite_required" || error === "invite_code_required" || error === "registration_closed"
          ? "/join" : "/login";
      navigate(target, { replace: true, state: { oauthError: error, from: returnTo } });
      return () => {
        active = false;
      };
    }

    let current: PendingExchange | null = null;
    if (code) {
      // Strip the one-time code from the URL immediately so remounts or reloads cannot replay it.
      window.history.replaceState(null, "", window.location.pathname);
      current = beginExchangeOnce(code, returnTo);
    } else if (pendingExchange) {
      current = pendingExchange;
    }

    if (!current) {
      const existingUser = useAuthStore.getState().user;
      if (existingUser) {
        navigate(accountEnabled(existingUser) ? "/chat" : "/membership", { replace: true });
      } else {
        navigate("/login", { replace: true, state: { oauthError: "oauth_code_invalid", from: returnTo } });
      }
      return () => {
        active = false;
      };
    }

    const activeEntry = current;
    activeEntry.promise
      .then((exchanged) => {
        if (!active) return;
        if (pendingExchange === activeEntry) pendingExchange = null;
        if (!accountEnabled(exchanged.user)) {
          navigate("/membership", { replace: true });
          return;
        }
        const safeNext = safeReturnPath(exchanged.return_to ?? activeEntry.returnTo);
        const bypassOnboarding = safeNext.startsWith("/bind/confirm") || safeNext.startsWith("/chat?openAgent=");
        if (exchanged.is_new_user && !isDesktopClient() && !bypassOnboarding) {
          navigate("/onboarding", { replace: true, state: { from: safeNext } });
          return;
        }
        navigate(safeNext, { replace: true });
      })
      .catch((err) => {
        if (!active) return;
        if (pendingExchange === activeEntry) pendingExchange = null;
        const errorCode = err instanceof AuthApiError && err.code ? err.code : "oauth_code_invalid";
        navigate("/login", { replace: true, state: { oauthError: errorCode, from: activeEntry.returnTo } });
      });

    return () => {
      active = false;
    };
  }, [navigate]);

  return (
    <AuthPageFrame intent="login" title={t("auth.login.title")} subtitle={t("auth.login.subtitle")} footer={null}>
      <p className="crew-account-restoring" role="status">
        {t("auth.oauth.completing")}
      </p>
    </AuthPageFrame>
  );
}
