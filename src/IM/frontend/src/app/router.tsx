import { UsagePage } from '../features/usage/usage-page';
import { createBrowserRouter, Link, Navigate, RouteObject, useMatch, useRouteError } from "react-router-dom";
import { Suspense, type ReactElement } from "react";

import { App } from "./App";
import { isLegacyBrowserLookbehindError, lazyWithChunkRecovery } from "./lazy-chunk-recovery";
import { AppRouteError } from "./route-error-fallback";
import { BindConfirmPage } from "../features/chat/bind-confirm-page";
import { LoginPage } from "../features/auth/login-page";
import { PairRedeemPage } from "../features/auth/pair-redeem-page";
import { InitialSetupPage } from "../features/auth/initial-setup-page";
import { JoinPage } from "../features/auth/join-page";
import { RegisterPage } from "../features/auth/register-page";
import { ForgotPasswordPage } from "../features/auth/forgot-password-page";
import { ResetPasswordPage } from "../features/auth/reset-password-page";
import { OAuthCompletePage } from "../features/auth/oauth-complete-page";
import { MembershipPage } from "../features/auth/membership-page";
import { CompanyMembersPage } from "../features/settings/company/company-members-page";
import { RequireAuth } from "../features/auth/require-auth";
import { MePage } from "../features/me/me-page";
import { PeopleDirectoryPage } from "../features/people/people-directory-page";
import { AccountPage } from "../features/settings/account/account-page";
import { GeneralSettingsPage } from "../features/settings/general/general-settings-page";
import { AgentCreatePage } from "../features/settings/agents/agent-create-page";
import { AgentProfilePage } from "../features/settings/agents/agent-profile-page";
import { AgentsListPage } from "../features/settings/agents/agents-list-page";
import { NodeDetailPage } from "../features/settings/nodes/node-detail-page";
import { NodesPage } from "../features/settings/nodes/nodes-page";
import { PoliciesPage } from "../features/settings/policies/policies-page";
import { RemoteAccessPage } from "../features/settings/remote-access/remote-access-page";
import { SettingsPageShell } from "../features/settings/settings-page-shell";
import { PublicHomePage } from '../features/home/public-home-page';
import { PublicBlogPage } from '../features/home/public-blog-page';
import { useSoloWorkspaceState } from "../desktop/solo-mode";
import { DesktopRouteAttentionLayout } from "../desktop/use-desktop-unsaved-form";
import { useIsMobile } from "../hooks/use-is-mobile";
import { useTranslation } from "../i18n";

// Agent pages should not download the chat editor and task graph renderer.
const ModelsPage = lazyWithChunkRecovery(() => import('../features/settings/models/models-page').then(m => ({ default: m.ModelsPage })));
const OnboardingPage = lazyWithChunkRecovery(() => import('../features/onboarding/onboarding-page').then(m => ({ default: m.OnboardingPage })));
const TaskGraphsPage = lazyWithChunkRecovery(() => import('../features/tasks/task-graphs-page').then(m => ({ default: m.TaskGraphsPage })));
const ChatWorkspacePage = lazyWithChunkRecovery(() => import('../features/chat/chat-workspace-page').then(m => ({ default: m.ChatWorkspacePage })));
const StandaloneImageViewerPage = lazyWithChunkRecovery(() => import('../features/chat/image-viewer/standalone-image-viewer-page').then(m => ({ default: m.StandaloneImageViewerPage })));

function ChatRouteError() {
  const error = useRouteError();
  const isMobile = useIsMobile();
  const conversationMatch = useMatch("/chat/:conversationId");
  const { t } = useTranslation();
  if (!isLegacyBrowserLookbehindError(error)) {
    return <AppRouteError />;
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

function SoloHiddenMembershipRoute({ children }: { children: ReactElement }) {
  const { isSoloOwnerSession } = useSoloWorkspaceState();
  return isSoloOwnerSession ? <Navigate to="/chat" replace /> : children;
}

function SoloHiddenTeamRoute({ children }: { children: ReactElement }) {
  const { isSoloPersonalOnly } = useSoloWorkspaceState();
  return isSoloPersonalOnly ? <Navigate to="/chat" replace /> : children;
}

export const appRoutes: RouteObject[] = [
  // Standalone image viewer MUST stay outside DesktopRouteAttentionLayout so opening it
  // never overwrites the main window's active `current_route` or notification suppression.
  {
    path: "/image-viewer",
    element: (
      <RequireAuth>
        <Suspense fallback={null}>
          <StandaloneImageViewerPage />
        </Suspense>
      </RequireAuth>
    ),
    errorElement: <AppRouteError />,
  },
  {
    element: <DesktopRouteAttentionLayout />,
    errorElement: <AppRouteError />,
    children: [
  { path: "/", element: <PublicHomePage restoreSession /> },
  { path: "/about", element: <PublicHomePage /> },
  { path: "/blog", element: <PublicBlogPage /> },
  { path: "/onboarding", element: <RequireAuth><Suspense fallback={null}><OnboardingPage /></Suspense></RequireAuth> },
  { path: "/bind/confirm", element: <RequireAuth><BindConfirmPage /></RequireAuth> },
  { path: "/membership", element: <SoloHiddenMembershipRoute><MembershipPage /></SoloHiddenMembershipRoute> },
  { path: "/setup", element: <InitialSetupPage /> },
  { path: "/pair", element: <PairRedeemPage /> },
  { path: "/login", element: <LoginPage /> },
  { path: "/register", element: <RegisterPage /> },
  { path: "/join", element: <JoinPage /> },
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
      {
        errorElement: <AppRouteError />,
        children: [
      { path: "chat", element: <Suspense fallback={null}><ChatWorkspacePage /></Suspense>, errorElement: <ChatRouteError /> },
      { path: "chat/:conversationId", element: <Suspense fallback={null}><ChatWorkspacePage /></Suspense>, errorElement: <ChatRouteError /> },
      { path: "people/:userId?", element: <SoloHiddenTeamRoute><PeopleDirectoryPage /></SoloHiddenTeamRoute> },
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
                element: <AgentCreatePage />
              },
              {
                path: ":agentId",
                element: <AgentProfilePage />
              }
            ]
          },
          {
            path: "nodes",
            children: [
              {
                index: true,
                element: <NodesPage />
              },
              {
                path: ":nodeId",
                element: <NodeDetailPage />
              },
              {
                path: ":nodeId/agents/new",
                element: <AgentCreatePage />
              }
            ]
          },
          { path: "general", element: <GeneralSettingsPage /> },
          { path: "usage", element: <SoloHiddenTeamRoute><UsagePage /></SoloHiddenTeamRoute> },
          { path: "models", element: <Suspense fallback={null}><ModelsPage /></Suspense> },
          { path: "remote-access", element: <RemoteAccessPage /> },
          { path: "company", element: <SoloHiddenTeamRoute><CompanyMembersPage /></SoloHiddenTeamRoute> },
          {
            path: "policies",
            element: <SoloHiddenTeamRoute><PoliciesPage /></SoloHiddenTeamRoute>
          },
          {
            path: "account",
            element: <AccountPage />
          }
        ]
      }
        ]
      }
    ]
  }
    ]
  }
];

export const router = createBrowserRouter(appRoutes);
