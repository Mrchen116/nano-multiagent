import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it } from "vitest";
import { desktopWindowEvents } from "@nano/product-contracts/window-bridge";

import "../../../i18n";
import { setDesktopBootContextForTest } from "../../../desktop/desktop-context";
import { composerStoreFor, EMPTY_COMPOSER_SNAPSHOT, resetComposerStores, threadDraftKey } from "./composer-draft-store";
import { pane, plannerConversation } from "./message-pane-test-fixture";

afterEach(() => {
  resetComposerStores();
  setDesktopBootContextForTest(undefined);
  sessionStorage.clear();
});

it("flushes only the mounted Desktop draft store on reload, including thread drafts", () => {
  setDesktopBootContextForTest({ imOrigin: "https://im.example", contextEpoch: 1, platform: "win32-x64" });
  const chat = plannerConversation();
  const store = composerStoreFor("editor");
  const view = render(<MemoryRouter>{pane(chat, { composerStore: store })}</MemoryRouter>);

  // Bypass normal edit-time persistence to isolate the reload listener.
  store.set(chat.id, { ...EMPTY_COMPOSER_SNAPSHOT, draft: "main unsent" });
  store.set(threadDraftKey(chat.id, "root"), { ...EMPTY_COMPOSER_SNAPSHOT, draft: "topic unsent" });
  window.dispatchEvent(new Event(desktopWindowEvents.reload));
  const flushed = { ...sessionStorage };
  expect(JSON.stringify(flushed)).toContain("main unsent");
  expect(JSON.stringify(flushed)).toContain("topic unsent");

  view.unmount();
  store.set(chat.id, { ...EMPTY_COMPOSER_SNAPSHOT, draft: "obsolete write" });
  window.dispatchEvent(new Event(desktopWindowEvents.reload));
  expect({ ...sessionStorage }).toEqual(flushed);

  resetComposerStores();
  Object.assign(sessionStorage, flushed);
  const restored = composerStoreFor("editor");
  expect(restored.get(chat.id)?.draft).toBe("main unsent");
  expect(restored.get(threadDraftKey(chat.id, "root"))?.draft).toBe("topic unsent");
});
