import * as Dialog from "@radix-ui/react-dialog";
import { randomUuid } from "../../random-uuid";
import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { useTranslation } from "../../i18n";
import { getConversation } from "./chat-api";
import { useAuthStore } from "../auth/auth-store";
import type { Conversation } from "./chat-types";
import {
  clearComposerConversationDraft,
  composerStoreFor,
  writeComposerSnapshot,
  EMPTY_COMPOSER_SNAPSHOT,
  useComposerDraftPreviews,
  type ComposerSnapshot
} from "./components/composer-draft-store";

interface ChatDraftsOptions {
  conversationId: string | undefined;
  setDraftSeed: Dispatch<SetStateAction<{ id: string; conversationId: string; text: string; focusOnly?: boolean; } | null>>;
  selfUserId: string | null;
  localConversations: Conversation[];
  activeConversation: Conversation | null;
}

export function useChatDrafts({
  conversationId, setDraftSeed, selfUserId, localConversations, activeConversation
}: ChatDraftsOptions) {
  const navigate = useNavigate();
  const location = useLocation();
  const { t, i18n } = useTranslation();
  const composeRequest = useRef(0);
  const [replacement, setReplacement] = useState<{ title: string; resolve: (confirmed: boolean) => void } | null>(null);
  // The action belongs to the account and screen where it was requested.
  useLayoutEffect(() => {
    setReplacement(null);
    return () => { ++composeRequest.current; };
  }, [selfUserId, location.key]);
  useEffect(() => () => replacement?.resolve(false), [replacement]);

  async function handleComposeMessage(target: string, text: string) {
    const request = ++composeRequest.current;
    const current = () => request === composeRequest.current && useAuthStore.getState().user?.id === selfUserId
      && composerStoreFor(selfUserId) === composerStore;
    async function writableDestination() {
      const destination = await getConversation(target);
      if (destination.can_write !== true || destination.dissolved_at || destination.external_source) {
        throw new Error(t('pa.composeUnavailable'));
      }
      return destination;
    }
    const destination = await writableDestination();
    if (!current()) return;
    const existing = composerStore.get(target);
    const hasConflict = hasComposeDraftConflict(existing, text);
    if (hasConflict) {
      const confirmed = await new Promise<boolean>(resolve => setReplacement({ title: destination.title || target, resolve }));
      if (!confirmed || !current()) return;
      await writableDestination();
      if (!current()) return;
      if (composerStore.get(target) !== existing) throw new Error(t('pa.draftChanged'));
    }
    if (hasConflict || existing?.draft !== text) {
      writeComposerSnapshot(composerStore, target, { ...EMPTY_COMPOSER_SNAPSHOT, draft: text, revision: randomUuid() });
    }
    // Write once. A delayed pane mount must not replay the replacement over a newer edit.
    setDraftSeed({ id: randomUuid(), conversationId: target, text, focusOnly: true });
    navigate(`/chat/${encodeURIComponent(target)}`);
  }

  const composerStore = composerStoreFor(selfUserId);
  const draftPreviews = useComposerDraftPreviews(composerStore, {
    image: i18n.language.startsWith("zh") ? "[图片]" : "[Image]",
    video: i18n.language.startsWith("zh") ? "[视频]" : "[Video]",
    file: i18n.language.startsWith("zh") ? "[文件]" : "[File]",
  });
  useEffect(() => {
    for (const c of localConversations) {
      if (c.can_write === false || Boolean(c.dissolved_at)) {
        clearComposerConversationDraft(composerStore, c.id);
      }
    }
    if (activeConversation && (activeConversation.can_write === false || Boolean(activeConversation.dissolved_at))) {
      clearComposerConversationDraft(composerStore, activeConversation.id);
    }
  }, [composerStore, localConversations, activeConversation]);

  const replacementDialog = (
    <>
      {replacement && (
        <Dialog.Root open onOpenChange={open => { if (!open) setReplacement(null); }}>
          <Dialog.Portal>
            <Dialog.Overlay className="pa-dialog-overlay" />
            <Dialog.Content className="pa-dialog">
              <Dialog.Title>{t('pa.replaceDraft')}</Dialog.Title>
              <Dialog.Description>{t('pa.replaceDraftDetail', { title: replacement.title })}</Dialog.Description>
              <footer>
                <Dialog.Close type="button" className="pa-secondary">{t('common.cancel')}</Dialog.Close>
                <button type="button" className="im-btn im-btn-primary" onClick={() => {
                  replacement.resolve(true);
                  setReplacement(null);
                }}>{t('pa.replaceDraftAction')}</button>
              </footer>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </>
  );

  return {
    handleComposeMessage, composerStore, draftPreviews, replacementDialog
  };
}

export function hasComposeDraftConflict(
  existing: ComposerSnapshot | undefined,
  incomingText: string,
): boolean {
  if (!existing) return false;
  return Boolean(
    (existing.draft !== "" && existing.draft !== incomingText) ||
      existing.replyTo ||
      existing.artifactQuote ||
      (existing.draftEmojis?.length ?? 0) > 0 ||
      existing.pending.length > 0 ||
      (existing.uploads?.length ?? 0) > 0,
  );
}
