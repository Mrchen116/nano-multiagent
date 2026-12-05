import { AvatarIdentities } from "../features/chat/components/avatar";
import { clearAvatarBlobStore, resetFailedAvatarBlobs } from "../features/chat/components/avatar-blob-store";
import { contactAvatarActor, listContacts } from "../features/chat/contacts-api";
import type { Actor } from "../features/chat/chat-types";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { PropsWithChildren, useEffect, useMemo, useState } from "react";
import { openDesktopExternal } from "../desktop/desktop-api";
import { desktopScopedKey, isDesktopClient, syncDesktopDocumentAttribute } from "../desktop/desktop-context";
import { DesktopServerSwitchModal } from "../desktop/desktop-server-switch-modal";
import { useMobileViewport } from "../hooks/use-mobile-viewport";
import { accountEnabled, useAuthStore } from "../features/auth/auth-store";
import { clearCachedProfile } from "../features/auth/cached-profile";
import { forgetChatListCache } from "../features/chat/chat-list-cache";

import {
  clearDesktopComposerDraftStorage,
  forgetComposerUser,
} from "../features/chat/components/composer-draft-store";
import { forgetInteractionBackground } from '../features/chat/interaction-background';

function AccountAvatarDirectory({ children }: PropsWithChildren) {
  const user = useAuthStore(state => state.user);
  const actors = useMemo(() => {
    const rows: Actor[] = [];
    if (user) {
      rows.push({
        type: "user",
        id: user.id,
        user_id: user.id,
        display_name: user.display_name || user.username,
        ...(user.avatar_version !== undefined ? { avatar_version: user.avatar_version } : {}),
      });
    }
    return rows;
  }, [user]);
  return <AvatarIdentities key={user?.id ?? ""} actors={actors} source="contacts">{children}</AvatarIdentities>;
}

/** Register the full directory only on surfaces that resolve otherwise unlabelled actors. */
export function ContactAvatarSource() {
  const user = useAuthStore(state => state.user);
  const hasAccessToken = useAuthStore(state => Boolean(state.accessToken));
  const contacts = useQuery({
    queryKey: ["contacts", user?.id],
    queryFn: ({signal}) => listContacts("", undefined, signal),
    enabled: Boolean(user && hasAccessToken && accountEnabled(user)),
  });
  const actors = useMemo(() => (contacts.data ?? []).map(contactAvatarActor), [contacts.data]);
  return <AvatarIdentities actors={actors} source="contacts">{null}</AvatarIdentities>;
}

export function AppProviders({ children }: PropsWithChildren) {
  useMobileViewport();
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 5_000,
            retry: false
          }
        }
      })
  );

  useEffect(() => {
    let previousUserId = useAuthStore.getState().user?.id ?? null;
    let previousMembership = useAuthStore.getState().user?.membership_status;
    let previousSessionMode = useAuthStore.getState().sessionMode;
    return useAuthStore.subscribe((state) => {
      const nextUserId = state.user?.id ?? null;
      const switchedAccount = previousUserId !== null && nextUserId !== null && previousUserId !== nextUserId;
      const disabledAccount = previousUserId !== null && nextUserId === previousUserId && !accountEnabled(state.user);
      const membershipChanged = previousUserId !== null && previousMembership !== state.user?.membership_status;
      if (previousUserId !== null && (previousUserId !== nextUserId || disabledAccount || membershipChanged)) {
        clearAvatarBlobStore();
        queryClient.clear();
        forgetComposerUser(previousUserId);
        void forgetInteractionBackground(previousUserId).catch(() => {});
        window.sessionStorage.removeItem(desktopScopedKey(`im:user_stream_cursor:${previousUserId}`));
        if (switchedAccount) {
          void forgetChatListCache(previousUserId);
        } else if (disabledAccount) {
          clearCachedProfile();
          void forgetChatListCache(previousUserId);
        }
      } else if (nextUserId === null) {
        clearAvatarBlobStore();
        clearDesktopComposerDraftStorage();
      } else if (
        previousUserId === nextUserId &&
        previousSessionMode === "offline_cached" &&
        state.sessionMode === "online"
      ) {
        // Reconcile any active secondary-page queries and failed avatars once an offline-cached shell reconnects.
        resetFailedAvatarBlobs();
        void queryClient.invalidateQueries({predicate:query => query.queryKey[0] !== "desktop-read-text"});
      }
      previousUserId = nextUserId;
      previousMembership = state.user?.membership_status;
      previousSessionMode = state.sessionMode;
    });
  }, [queryClient]);

  useEffect(() => {
    syncDesktopDocumentAttribute();
    if (!isDesktopClient()) return;
    const onDocClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      const rawHref = anchor.getAttribute("href") ?? "";
      if (!/^https?:\/\//i.test(rawHref)) return;
      try {
        const parsed = new URL(rawHref, window.location.href);
        if (parsed.origin !== window.location.origin) {
          event.preventDefault();
          void openDesktopExternal(parsed.href).catch(() => {});
        }
      } catch {
        // Ignore malformed URLs.
      }
    };
    document.addEventListener("click", onDocClick);
    return () => document.removeEventListener("click", onDocClick);
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <AccountAvatarDirectory>
        {children}
        <DesktopServerSwitchModal />
      </AccountAvatarDirectory>
    </QueryClientProvider>
  );
}
