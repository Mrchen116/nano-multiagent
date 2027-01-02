# Nano trajectory UI

`@nano/trajectory-ui` is the Nano-maintained source fork of
`@deepseek-ai/dsh-client-ui-trajectory@0.4.0-rc.2`. It preserves the upstream
trajectory table, timeline, inspector, styles and event projection code.

The initial import copies all 39 source files without modification from upstream
commit `5badb15009ae1756c3afe0ae0cef1faafc290ccc`.
[upstream.json](upstream.json) records the current source commit and the
SHA-256 values of all 41 published source files. The [MIT license](LICENSE), including the DeepSeek copyright notice,
is retained and embedded in the generated client bundle.

This package is a browser UI fork. Its Host entry has no behavior. Session,
Conversation, Slots, Renderer and shared UI dependencies remain official,
version-pinned public packages. The fork imports the ordinary record types,
layout, search, timeline calculations and event definitions from the pinned
trajectory package's public source exports, alongside the locale dictionaries,
unchanged CSS modules, toolbar and selected tool-result watcher. The navigation projection owns records with
child launches. The request-header definition and snapshot builder retain the
identity of contributions hidden by history paging. The published modules'
relative dependencies must also come from the pinned package. The provenance
hashes and dependency contract check this boundary on updates.
See [SPEC.md](../../SPEC.md) for the architecture.

## Build and integration status

```sh
pnpm --filter @nano/trajectory-ui typecheck
pnpm --filter @nano/trajectory-ui build
```

`lib/client.js` registers `@nano/trajectory-ui` with the DSH browser module loader.
It keeps React, UI primitives and service registries external so their runtime
identities are shared with the containing viewer. Package-local CSS is compiled
and injected with the bundle. `lib/` is generated and not committed.

The viewer mounts this package as its only trajectory view. `apply(ctx, {navigation})`
accepts session-scoped read/navigation operations. The native ledger renders launch
entries, scopes a local snapshot to the chosen execution, and controls its existing
timeline and inspector. Switching to session history keeps the same components.
No second record renderer, inspector or runtime loop is introduced.

CSS module identifiers remain descriptive because this bundle and its host are
built independently; independently shortened class names would collide.

## Editing the customized browser sources

Nano keeps unified diffs in `patches/`. A workspace install, package build or
package typecheck reconstructs all six customized files (table, timeline,
timeline CSS, main view, request-header definition and snapshot builder) in
`src/client/generated/`. Nano execution controls live in
`src/client/run-scope.tsx`. All six inputs come from pinned public exports. Each input must match its recorded SHA-256 and patch coordinates.
Edit a generated file, then record its diff from the package directory:

```sh
node materialize-fork.mjs --record TrajectoryTable.tsx
```

Repeat for each edited file, review the changes in `patches/` and commit them.
The build reports unrecorded edits. If a branch switch changes a diff while its
generated file has local edits, save those edits outside the generated directory,
remove that generated file, rebuild and reapply the edits to the new version.

## Validation and maintenance

The initial source import passed typecheck and an independent build. The native
bundle probe can mount either the official bundle or this local bundle:

```sh
NANO_TRAJECTORY_FORK=1 pnpm exec vitest run --config packages/dsh-trajectory-viewer/probes/vitest.config.mjs
```

These React/JSDOM probes cover the built viewer boot, history loading,
image extension registration, tool focus, nested calls and manual timeline
selection. Browser acceptance additionally requires the sandboxed viewer.
The original feasibility probe documents the public upstream slot limitations;
Nano additions use this fork's explicit navigation face. Behavioral tests run with
`pnpm exec vitest run packages/trajectory-ui/tests`.

The [original upstream test sources](tests/upstream/README.md) document the
initial fork's behavior. Port affected cases into the Nano test suite as behavior
changes and verify the resulting viewer.

Future upstream synchronization is deliberate: select a source commit, inspect
its UI and dependency changes, then update the baseline and affected tests.
Updating DSH runtime packages does not automatically overwrite this fork.

The materialized-node history prepend fix and its acceptance record are archived in
[bugfix-712](../../docs/changes/archive/bugfix-712-trajectory-history-prepend/acceptance.md).
