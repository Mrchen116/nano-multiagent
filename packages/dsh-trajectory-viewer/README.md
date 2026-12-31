# Native DSH trajectory viewer

This isolated browser composition mounts `@nano/trajectory-ui`, the Nano-maintained
source fork of the DSH trajectory UI. Its table, timeline and inspectors provide
one view with launch actions and execution scope. Official Connection, Typert,
generated Remote, Session Controller, Conversation, Session and Attachment plugins
use the unmodified registration bundles from `0.4.0-rc.2`.
Native events, assistant chunks, projections and attachment results cross the
carrier unchanged. The build embeds its non-secret module manifest and preloads
only static entry dependencies and registration bundles; component initialization
overlaps the parent's authenticated connection setup. The viewer supplies a narrow read/navigation face to the local
UI package and does not implement its own record renderer.

`pnpm --filter @nano/dsh-trajectory-viewer build` creates `dist/`. Serve that
directory at `/trajectory/` with CORS allowed for the opaque iframe origin,
including JavaScript, CSS, JSON and fonts. The builder copies published
registration bundles, chunks and font assets without modification. The public
DSH loader resolves each bundle from an ordinary static path. The renderer
installs module styles from the same registry. React 19, React DOM, Cordis,
the client store and Zod are shared only within the viewer. The Session reference
retains the `conversation` facet so the registry projects events into rows.

The host creates an iframe with `sandbox="allow-scripts"`. After receiving
`nano-trajectory-ready` from that iframe, it transfers one MessagePort with
`nano-trajectory-init`, `sessionId`, `version` and `assetBase`. The viewer accepts
initialization only from its parent. `transport.ts` carries the `call`, `open`,
`next` and `abort` protocol from `product-contracts/src/window-bridge.ts`. The parent
owns authentication, target authorization and observation lifetime; no owner
token or Gateway URL is passed into the iframe.

Only session list/page/projections/attachment and `trajectory/runs` calls, plus
control/follow and `toolResults/watch` streams can leave the viewer. The
transport maps DSH's `session/events` history read to the existing `session/page`
wire method, preserving the cursor and records. The native `$events` readiness
handshake stays local. The root mounts the single native-derived trajectory slot.
Workspace navigation, uploads and configuration writes have explicit read-only faces.
Official conversation UI preferences use an iframe-local, ephemeral Storage object because an opaque
sandbox cannot access origin localStorage. This does not grant same-origin
access or persist preferences.

A ready capability may include its scoped initial Session catalog. The transport
uses it once for an empty catalog read, within five seconds; later reads and new
generations use ordinary RPC. Oversized catalogs retain that normal route.

Each observation stream requests its first bounded batch with open, then pulls
one bounded parent batch after its buffered frames have been consumed. Older
carriers that return only a stream handle retain the separate first pull. `generation_changed` requests an official Connection
reconnect; Session Controller rebuilds the window in a new generation. Leaving
unmounts React, releases the Session reference and Cordis fiber, aborts read
streams and closes the port. A read-stream abort never invokes Agent cancel.

The host retains ancestor frames during child navigation. Each child rereads its
run identity through its own fixed observer before choosing an inclusive seq
range. Hidden ancestors pause metadata polling, retain reading state, and are
released together on identity changes or authorization loss. The same native components switch between the chosen execution and session history;
manual selections remain under the reader's control.

Validation:

- `pnpm exec vitest run packages/dsh-trajectory-viewer/tests/transport.test.ts packages/trajectory-ui/tests`
- `pnpm --filter @nano/dsh-trajectory-viewer typecheck`
- `pnpm --filter @nano/trajectory-ui build && pnpm --filter @nano/dsh-trajectory-viewer build`
- `NANO_TRAJECTORY_FORK=1 pnpm exec vitest run --config packages/dsh-trajectory-viewer/probes/vitest.config.mjs`

The boot probe loads the built viewer and checks visible rows and pagination
over a MessageChannel. The transport tests cover mutation refusal, unchanged
RPC payload/results,
bounded pull ordering, read cancellation, local readiness and native-generation
recovery. Browser acceptance must additionally exercise the sandboxed final
bundle through the host and a real Gateway; fixture data establishes component
and carrier compatibility only.
