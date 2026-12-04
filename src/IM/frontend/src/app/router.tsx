import { createBrowserRouter, Link, Navigate, RouteObject, useMatch, useRouteError } from "react-router-dom";
import {lazy, Suspense} from 'react';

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
const ModelsPage=lazy(()=>import('../features/settings/models/models-page').then(m=>({default:m.ModelsPage})));
const OnboardingPage=lazy(()=>import('../features/onboarding/onboarding-page').then(m=>({default:m.OnboardingPage})));
const TaskGraphsPage=lazy(()=>import('../features/tasks/task-graphs-page').then(m=>({default:m.TaskGraphsPage})));
const ChatWorkspacePage=lazy(()=>import('../features/chat/chat-workspace-page').then(m=>({default:m.ChatWorkspacePage})));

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
      { path: "chat", element: <Suspense fallback={null}><ChatWorkspacePage /></Suspense>, errorElement: <ChatRouteError /> },
      { path: "chat/:conversationId", element: <Suspense fallback={null}><ChatWorkspacePage /></Suspense>, errorElement: <ChatRouteError /> },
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
                lazy: async () => ({Component: (await import("../features/settings/agents/agent-create-page")).AgentCreatePage})
              },
              {
                path: ":agentId",
                lazy: async () => ({Component: (await import("../features/settings/agents/agent-profile-page")).AgentProfilePage})
              }
            ]
          },
          {
            path: "nodes",
            children: [
              {
                index: true,
                lazy: async () => ({Component: (await import("../features/settings/nodes/nodes-page")).NodesPage})
              },
              {
                path: ":nodeId/agents/new",
                lazy: async () => ({Component: (await import("../features/settings/agents/agent-create-page")).AgentCreatePage})
              }
            ]
          },
          { path: "models", element: <Suspense fallback={null}><ModelsPage /></Suspense> },
          { path: "company", lazy: async () => ({Component: (await import("../features/settings/company/company-members-page")).CompanyMembersPage}) },
          {
            path: "policies",
            lazy: async () => ({Component: (await import("../features/settings/policies/policies-page")).PoliciesPage})
          },
          {
            path: "account",
            lazy: async () => ({Component: (await import("../features/settings/account/account-page")).AccountPage})
          }
        ]
      }
    ]
  }
    ]
  }
];

export const router = createBrowserRouter(appRoutes);
