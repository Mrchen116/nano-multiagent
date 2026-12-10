# Contributing to Crewden

Thank you for your interest in Crewden! We welcome bug reports, feature discussions, documentation improvements, and pull requests.

## Ways to Contribute

- **Report bugs & share ideas**: Open a GitHub Issue with reproduction steps, environment details (OS, Node/Docker version), and expected vs. actual behavior.
- **Improve docs & translations**: Fix typos, clarify self-hosting guides, or help keep [README.md](README.md) and [README.zh-CN.md](README.zh-CN.md) in sync.
- **Submit code changes**: Pick an open issue or discuss non-trivial changes first so your design aligns with the repository architecture.

## Architecture Boundaries

Before changing code, please read [SPEC.md](SPEC.md) for the package ownership and dependency boundaries:

- `apps/im-server`: Lightweight IM hub (Node 24 + built-in `node:sqlite`, Fastify, WebSocket). Depends only on `packages/product-contracts`.
- `apps/node`: Local user-machine runtime manager & CLI. Connects outbound to IM and supervises the execution runtime via `@nano/dsh-integration/client`.
- `apps/desktop`: Tauri v2 native desktop host (macOS & Windows).
- `packages/personal-assistant`, `packages/channels`, `packages/dsh-integration`, `packages/product-contracts`: Core product routing, external channels, runtime integration, and shared contracts.
- `src/IM/frontend`: React/TypeScript Web IM client; `src/IM/ios`: SwiftUI iOS client.

These boundaries are enforced automatically by CI (`tests/contract/test_runtime_dependency_contract.py`).

## Local Development Setup

Prerequisites:
- **Node.js 24.22.1 LTS** (see `engines.node` in `package.json`)
- **pnpm 11.7.0** (`corepack enable && corepack prepare pnpm@11.7.0 --activate`)
- **Python 3.11+** (for contract tests and doc integrity checks)
- **Rust / Cargo** (only if modifying `apps/desktop`)

Install and build:

```bash
pnpm install --frozen-lockfile
pnpm build
npm --prefix src/IM/frontend ci
npm --prefix src/IM/frontend run build
```

Run checks before opening a PR:

```bash
pnpm typecheck
pnpm test
npm --prefix src/IM/frontend test
pnpm check:client-contracts
pnpm inventory:contracts
./scripts/docs-check
```

For full local setup and isolated E2E instructions, see [docs/development/local-development.md](docs/development/local-development.md).

## Pull Request Process

1. Branch from `develop` (or the current target branch documented in [docs/development/change-workflow.md](docs/development/change-workflow.md)).
2. Keep pull requests focused and include unit/integration tests for behavioral changes.
3. If you touch shared HTTP/client contracts (`packages/product-contracts`), regenerate derived files (`pnpm exec tsx scripts/generate-client-contracts.ts && pnpm exec tsx scripts/generate-desktop-http.ts`) and ensure `pnpm check:client-contracts` passes.
4. For very small code fixes (at most 2 non-doc files, <= 30 changed lines, no new feature files, not touching `packages/product-contracts`), include `No-Unit-Reason: <concrete reason>` in the PR description. Larger feature/behavior PRs follow [docs/development/change-workflow.md](docs/development/change-workflow.md).
5. Fill out the pull request template clearly describing what changed and how it was verified.

## Security

Please do not report security vulnerabilities in public issues. Contact the maintainer privately through GitHub Security Advisories or repository contact channels.

## License

By contributing to Crewden, you agree that your contributions will be licensed under the [MIT License](LICENSE).
