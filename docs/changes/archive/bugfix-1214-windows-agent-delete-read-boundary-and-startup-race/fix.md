# bugfix-1214: Windows Agent Delete Handle Leaks, Conversation Switch Read Boundary, IPv6 CSP, and Agent Creation Lifecycle Race

## Problem Summary

Live Windows Chromium E2E (`windows-critical-journeys.mjs`) identified 4 deterministic real-user defects:

1. **BUG-E01 [P0 — Windows permanent Agent deletion blocker]**:
   - Permanently deleting a warmed-up Agent failed deterministically on Windows NTFS with `EPERM: operation not permitted, rename '...\node\agents\<agentId>' -> '...\node\agents\.nano-delete-home-<uuid>'`.
   - Root cause: inside the shared ordinary DSH host process, disabling/purging an Agent did not release handles rooted under `node/agents/<agentId>`:
     - `DocumentMemory.libraries` kept `MemoryDocuments` open (holding a recursive `fs.watch` on `<agentHome>/memory`) until full DSH shutdown.
     - `NanoRuntime` never unregistered the deleted Agent's `ctx.agentPresets` registrations, leaving `PresetScope` mounted.
     - `WorkspaceExtensions.owners` kept `WorkspaceOwner` open (holding `host.hmr.watchConfig` watchers on `<agentHome>/plugins/package.json` and `cordis.patch.yml`) until full DSH shutdown.
2. **BUG-E02 [P1 — Cross-conversation 400 `/read`]**:
   - Switching conversations posted `POST /im/v1/conversations/<newId>/read` with a `last_read_message_id` from the previous conversation, returning HTTP 400 `{"detail":"message not found"}`.
   - Root cause: during the 1-frame React transition before `useChatHistory`'s reset effect ran, `ChatWorkspacePage` passed `streamState.readThroughMessageId` without guarding `streamState.conversation_id === displayConversation.id`, and `useMessageReadBoundary` did not filter out messages belonging to another `conversation_id` or reset `lastReadRef` on `conversationId` change.
3. **BUG-E03 [P2 — Invalid IPv6 literal in CSP `connect-src`]**:
   - `apps/im-server/src/server.ts` injected `ws://[::1]:<port>` into `Content-Security-Policy: connect-src`, producing a Chromium/WebView2 `console.error` on every page load (`contains an invalid source: 'ws://[::1]:<port>'`) because CSP Level 3 `host-source` syntax rejects bracketed IPv6 literals while `'self'` already covers same-origin IPv6 WebSockets.
4. **BUG-E04 [P1 — Agent creation `agent_disabled` startup race]**:
   - Creating a new Agent logged `Error: agent_disabled` in Node stderr (`runtime-partitions.ts:125`) and could fail immediate post-creation messages before `im-server`'s asynchronous `agent.lifecycle.apply` arrived, because `store.lifecycle.snapshot(newAgentId)` was `undefined` during `configuration.apply` and right after `agent.create` returned.

## Changes

- **BUG-E01**:
  - `packages/dsh-integration/src/knowledge/document-memory.ts`: added `DocumentMemory.closeAgent(agentId)` to close and remove an Agent's `MemoryDocuments` watcher.
  - `packages/dsh-integration/src/knowledge/runtime.ts`: closed the Agent's `DocumentMemory` in `KnowledgeRuntime.stopAgent(agentId)`.
  - `packages/dsh-integration/src/workspace-tools.ts`: added `WorkspaceExtensions.disposeAgent(agentId, agentHome)` to detach mounts and close `WorkspaceOwner` (including its `hmr.watchConfig` watchers) when no other Agent mounts remain, and made `WorkspaceOwner.close()` resilient to a prior failed chain item.
  - `packages/dsh-integration/src/agent-config.ts`: added `ConfigurationScopes.disposeAgent(agentId, agentHome)` forwarding to `WorkspaceExtensions.disposeAgent`.
  - `packages/dsh-integration/src/index.ts`: keyed `unregisterPresets` by `agentId`; during `agent.deletion.purge`, unregister all presets for `agentId`, close `DocumentMemory`, and dispose `WorkspaceExtensions` for the Agent's home.
  - `apps/node/src/agent-lifecycle-host.ts`: pass `agentHome` in `agent.deletion.purge`.
- **BUG-E02**:
  - `src/IM/frontend/src/features/chat/chat-workspace-page.tsx`: guard `directReadThroughId` with `streamState.conversation_id === displayConversation.id`.
  - `src/IM/frontend/src/features/chat/components/use-message-read-boundary.ts`: scope candidate resolution and watermark comparison to messages matching the active `conversationId`, suppress read reporting on stale foreign-conversation frames, and reset `lastReadRef` on `conversationId` change.
- **BUG-E03**:
  - `apps/im-server/src/server.ts`: omit bracketed IPv6 literals from CSP `connect-src` via `addCspConnectHost` while keeping `'self'`, `ws://localhost:<port>`, and `ws://127.0.0.1:<port>` (and preserving `http://[::1]:<port>` in `allowedBrowserOrigins`).
  - `apps/im-server/tests/selfhost-bootstrap.test.ts` & `apps/im-server/tests/windows-sqlite-and-loopback.test.ts`: updated CSP assertions to verify `'self'`, `ws://localhost`, `ws://127.0.0.1`, and absence of `[::1]`.
- **BUG-E04**:
  - `apps/node/src/agent-lifecycle.ts`: added `NodeAgentLifecycle.seedCreated(agentId)` to persist the initial `{ desired: 'enabled', revision: 1, observed: 'enabling' }` snapshot only when no snapshot exists yet (never overriding existing/disabled state or bypassing `synchronized`).
  - `apps/node/src/agent-configuration-service.ts` & `apps/node/src/main.ts`: seed initial lifecycle state before `configuration.apply` for newly created Agents.

## Verification

Platform-Parity-Exempt: BUG-E02 is a Web/Desktop shared React read-boundary hook race (iOS has its own native ChatVisibleReceiptTracker); BUG-E03 is an IM Server HTTP CSP header fix for Chromium/WebView2 IPv6 literals with no native Desktop or iOS code changes.

- `pnpm build` & `npm --prefix src/IM/frontend run build`: PASS
- `pnpm typecheck`: PASS
- `pnpm inventory:contracts`: PASS (0 errors)
- `python scripts/check_source_size.py`: PASS (0 blocking)
- Backend Vitest (7 files, 36 tests): PASS, including new `packages/dsh-integration/tests/agent-deletion-windows-handles.test.ts` (real live ordinary DSH host + document memory + skills + workspace plugins -> disable -> purge -> first-try NTFS `rename` of both Agent Home and workspace while sibling agent stays live) and `apps/node/tests/agent-create-lifecycle-race.test.ts`.
- Frontend Vitest (6 files, 168 tests): PASS, including new `src/IM/frontend/src/features/chat/components/read-boundary-switch.test.tsx`.
- Live Windows Chromium E2E (`windows-critical-journeys.mjs` against `.worktrees/bugfix-1214`): **8/8 PASS** (including Journey 7 Permanent Agent Deletion + Journey 8 Restart Recovery), with **0** `400 /read`, **0** `ws://[::1]` CSP console errors, **0** `agent_disabled` errors, and **0** `serverStderr` errors.
