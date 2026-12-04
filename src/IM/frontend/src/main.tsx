import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router-dom";

import { AppProviders } from "./app/providers";
import { preloadChatRoute, router } from "./app/router";
import "./styles/global.css";
import {readPageBootstrap} from './features/auth/page-bootstrap';
import {adoptPageSession} from './features/auth/auth-session';
import {accountEnabled} from './features/auth/auth-store';

const bootstrap = readPageBootstrap();
if (bootstrap && adoptPageSession(bootstrap.session) && accountEnabled(bootstrap.session.user)) {
  const path = window.location.pathname;
  if (path === '/' || path === '/chat' || path.startsWith('/chat/')) {
    void preloadChatRoute().catch(() => {}); // ChatEntry presents route import errors.
    if (path === '/') void router.navigate('/chat', {replace:true});
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppProviders>
      <RouterProvider router={router} />
    </AppProviders>
  </StrictMode>
);
