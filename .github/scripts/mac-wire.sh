#!/bin/bash
set -euo pipefail
[[ "$1" == true || "$1" == false ]] || exit 2

# Tauri watches this path even when empty. Avoid rebuilding the host for each suite.
mkdir -p apps/desktop/capabilities
pnpm install --frozen-lockfile
pnpm --filter "@nano/node..." --filter "@nano/im-server..." -r --if-present build
npm --prefix src/IM/frontend ci
if [[ "$1" == true ]]; then
  pnpm exec vitest run apps/node/tests/platform-conformance.test.ts
fi

cargo test --manifest-path apps/desktop/Cargo.toml
cargo test --manifest-path apps/desktop/Cargo.toml --test im_auth -- --ignored
CREWDEN_NODE_BIN="$(node -p 'process.execPath')"
export CREWDEN_NODE_BIN
cargo test --manifest-path apps/desktop/Cargo.toml --lib -- --ignored
