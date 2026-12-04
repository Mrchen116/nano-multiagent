import { createBrowserRouter, Link, Navigate, RouteObject, useMatch, useRouteError } from "react-router-dom";
import {lazy, Suspense, useEffect, useState} from 'react';

import { App } from "./App";
import { BindConfirmPage } from "../features/chat/bind-confirm-page";
import { LoginPage } from "../features/auth/login-page";
import { RegisterPage } from "../features/auth/register-page";
import { ForgotPasswordPage } from "../features/auth/forgot-password-page";
import { ResetPasswordPage } from "../features/auth/reset-password-page";
import { OAuthCompletePage } from "../features/auth/oauth-complete-page";
import { MembershipPage } from "../features/auth/membership-page";
import { RequireAuth } from "../features/auth/require-auth";
import { MePage } from "../features/me/me-page";
import { PeopleDirectoryPage } from "../features/people/people-directory-page";
import { AgentsListPage } from "../features/settings/agents/agents-list-page";
import { SettingsPageShell } from "../features/settings/settings-page-shell";
import { PublicHomePage } from '../features/home/public-home-page';
import { DesktopRouteAttentionLayout } from "../desktop/use-desktop-unsaved-form";
import { useIsMobile } from "../hooks/use-is-mobile";
import { useTranslation } from "../i18n";

// Agent pages should not download the chat editor and task graph renderer.
const AgentCreatePage = lazy(() => import("../features/settings/agents/agent-create-page").then(m => ({default: m.AgentCreatePage})));
const AgentProfilePage = lazy(() => import("../features/settings/agents/agent-profile-page").then(m => ({default: m.AgentProfilePage})));
const NodesPage = lazy(() => import("../features/settings/nodes/nodes-page").then(m => ({default: m.NodesPage})));
const CompanyMembersPage = lazy(() => import("../features/settings/company/company-members-page").then(m => ({default: m.CompanyMembersPage})));
const PoliciesPage = lazy(() => import("../features/settings/policies/policies-page").then(m => ({default: m.PoliciesPage})));
const AccountPage = lazy(() => import("../features/settings/account/account-page").then(m => ({default: m.AccountPage})));
const ModelsPage=lazy(()=>import('../features/settings/models/models-page').then(m=>({default:m.ModelsPage})));
const OnboardingPage=lazy(()=>import('../features/onboarding/onboarding-page').then(m=>({default:m.OnboardingPage})));
const TaskGraphsPage=lazy(()=>import('../features/tasks/task-graphs-page').then(m=>({default:m.TaskGraphsPage})));
type ChatPage = typeof import('../features/chat/chat-workspace-page').ChatWorkspacePage;
let loadedChatPage: ChatPage | undefined;
let chatModuleRead: Promise<ChatPage> | undefined;

/** Start evaluating the route while the authenticated shell mounts. */
export function preloadChatRoute() {
  // The Vite import also waits for route styles; the shell and the mounted route share that wait.
  return chatModuleRead ??= import('../features/chat/chat-workspace-page').then(module => {
    loadedChatPage = module.ChatWorkspacePage;
    return loadedChatPage;
  });
}

function ChatEntry() {
  const [Page, setPage] = useState<ChatPage | undefined>(() => loadedChatPage);
  const [error, setError] = useState<Error>();
  useEffect(() => {
    if (Page) return;
    let mounted = true;
    // Show the route as soon as its module is ready, without a Suspense reveal delay.
    preloadChatRoute().then(component => { if (mounted) setPage(() => component); },
      cause => { if (mounted) setError(cause); });
    return () => { mounted = false; };
  }, [Page]);
  if (error) throw error;
  return Page ? <Page /> : null;
}

function SettingsLoading() {
  const {t} = useTranslation();
  return <p role="status">{t('common.loading')}</p>;
}

function SettingsImportError() {
  const error = useRouteError();
  const {t} = useTranslation();
  if (!(error instanceof Error) || !/dynamically imported module|module script|loading chunk|preload css/i.test(error.message)) throw error;
  return <section role="alert"><p>{t('settings.pageLoadFailed')}</p>
    <button type="button" className="tasks-button" onClick={() => window.location.reload()}>{t('settings.reloadPage')}</button>
  </section>;
}


function browserLacksLookbehind() {
  try {
    // A string keeps the probe parseable on browsers that lack lookbehind.
    new RegExp("(?<=a)b");
    return false;
  } catch {
    return true;
  }
}

function ChatRouteError() {
  const error = useRouteError();
  const isMobile = useIsMobile();
  const conversationMatch = useMatch("/chat/:conversationId");
  const { t } = useTranslation();
  if (!(error instanceof SyntaxError) || !/invalid group specifier name/i.test(error.message) || !browserLacksLookbehind()) {
    throw error;
  }

  return (
    <section role="alert" className="mx-auto flex w-full max-w-md flex-col gap-3 px-6 py-12 text-center">
      <h1 className="text-lg font-semibold">{t("chat.browserVersion.title")}</h1>
      <p className="text-sm text-im-text-muted">{t("chat.browserVersion.description")}</p>
      {isMobile && conversationMatch && (
        <Link to="/chat" className="im-btn im-btn-muted mx-auto">{t("chat.browserVersion.backToChats")}</Link>
      )}
    </section>
  );
}

export const appRoutes: RouteObject[] = [
  {
    element: <DesktopRouteAttentionLayout />,
    children: [
  { path: "/", element: <PublicHomePage restoreSession /> },
  { path: "/about", element: <PublicHomePage /> },
  { path: "/onboarding", element: <RequireAuth><Suspense fallback={null}><OnboardingPage /></Suspense></RequireAuth> },
  { path: "/bind/confirm", element: <RequireAuth><BindConfirmPage /></RequireAuth> },
  { path: "/membership", element: <MembershipPage /> },
  { path: "/login", element: <LoginPage /> },
  { path: "/register", element: <RegisterPage /> },
  { path: "/forgot-password", element: <ForgotPasswordPage /> },
  { path: "/reset-password", element: <ResetPasswordPage /> },
  { path: "/auth/oauth/complete", element: <OAuthCompletePage /> },
  {
    element: (
      <RequireAuth>
        <App />
      </RequireAuth>
    ),
    children: [
      { path: "chat", element: <ChatEntry />, errorElement: <ChatRouteError /> },
      { path: "chat/:conversationId", element: <ChatEntry />, errorElement: <ChatRouteError /> },
      { path: "people", element: <PeopleDirectoryPage /> },
      { path: "me", element: <MePage /> },
      { path: "tasks", element: <Suspense fallback={null}><TaskGraphsPage /></Suspense> },
      { path: "tasks/:graphId", element: <Suspense fallback={null}><TaskGraphsPage /></Suspense> },
      {
        path: "settings",
        element: <SettingsPageShell />,
        children: [
          {
            index: true,
            element: <Navigate to="/settings/agents" replace />
          },
          {
            path: "agents",
            children: [
              {
                index: true,
                element: <AgentsListPage />
              },
              {
                path: "new",
                element: <Suspense fallback={<SettingsLoading />}><AgentCreatePage /></Suspense>,
                errorElement: <SettingsImportError />
              },
              {
                path: ":agentId",
                element: <Suspense fallback={<SettingsLoading />}><AgentProfilePage /></Suspense>,
                errorElement: <SettingsImportError />
              }
            ]
          },
          {
            path: "nodes",
            children: [
              {
                index: true,
                element: <Suspense fallback={<SettingsLoading />}><NodesPage /></Suspense>,
                errorElement: <SettingsImportError />
              },
              {
                path: ":nodeId/agents/new",
                element: <Suspense fallback={<SettingsLoading />}><AgentCreatePage /></Suspense>,
                errorElement: <SettingsImportError />
              }
            ]
          },
          { path: "models", element: <Suspense fallback={null}><ModelsPage /></Suspense> },
          { path: "company", element: <Suspense fallback={<SettingsLoading />}><CompanyMembersPage /></Suspense>,
          errorElement: <SettingsImportError /> },
          {
            path: "policies",
            element: <Suspense fallback={<SettingsLoading />}><PoliciesPage /></Suspense>,
            errorElement: <SettingsImportError />
          },
          {
            path: "account",
            element: <Suspense fallback={<SettingsLoading />}><AccountPage /></Suspense>,
            errorElement: <SettingsImportError />
          }
        ]
      }
    ]
  }
    ]
  }
];

export const router = createBrowserRouter(appRoutes);
