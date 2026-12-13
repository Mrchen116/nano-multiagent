<p align="center">
  <img src="src/IM/frontend/public/og-image.png" alt="Crewden — Agent-Native IM Workspace" width="760" />
</p>

<h1 align="center">Crewden</h1>

<p align="center">
  <strong>Self-hostable Agent-Native IM — humans, Personal Agents, and specialist Digital Colleagues working together.</strong><br />
  <em>Local-first execution on your own machines. Lightweight single-container IM hub powered by Node 24 + SQLite.</em>
</p>

<p align="center">
  <a href="README.md"><strong>English</strong></a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="SPEC.md">Architecture</a> ·
  <a href="CONTRIBUTING.md">Contributing</a> ·
  <a href="LICENSE">MIT License</a>
</p>

---

## Why Crewden?

Most agent tools force an awkward trade-off:
- **Cloud-only agent workspaces** can't touch your local repositories, files, or native developer tools—and require handing over your credentials and workspace data.
- **Single-machine local agents** keep execution private, but can't host a team where humans, each person's Personal Agent (PA), and long-lived specialist agents collaborate across rooms, tasks, and mobile devices.

**Crewden bridges both**:
- **Local-First Execution**: Agents run directly on your Mac, Windows, or Linux machines (with local workspaces, skills, MCP/tools, and optional delegation to local Codex CLI, Claude Code, or Antigravity CLI). Your API keys and workspace files stay on your machine.
- **Shared Agent-Native IM**: A lightweight IM hub coordinates accounts, private vs. team spaces, direct/group chats, progressive task graphs, live Work & Trajectory inspection, and multi-device delivery (Web, macOS/Windows Desktop, iOS, and Feishu/WeChat channels).
- **Zero-Bloat Self-Hosting**: The entire IM hub runs in a **single Node 24 process with built-in `node:sqlite`**—no PostgreSQL, no Redis, no Kafka/RisingWave, no external object store required. Deploy in 60 seconds on a 1 vCPU VPS, NAS, or laptop.

## Core Capabilities

- **Personal Agents (PA) & Digital Colleagues**: Everyone gets a private Personal Agent that remembers preferences and coordinates across chats without leaking private context; teams also run long-lived specialist Global Agents with clear ownership and visibility tiers (`private` / `project` / `team`).
- **Proactive & Parallel Work**: Agents handle multiple concurrent threads, run scheduled jobs and heartbeats, wait for external events, and maintain durable long-term memory with Dreaming consolidation.
- **Observable Execution (Work & Trajectory Viewer)**: Inspect live agent activity, delegated subagents, tool calls, and approvals directly inside the IM without breaking the main conversation flow.
- **Zero-CLI Desktop Onboarding**: Crewden Desktop (macOS Apple Silicon & Windows x64) bundles a managed runtime so teammates can connect to your self-hosted IM, bind their computer, configure model providers, and start chatting without touching a terminal.

## Architecture

```mermaid
flowchart TD
  Web["Web IM / iOS App"] -->|HTTP / WS| IM["Crewden IM Hub (Node 24 + node:sqlite)"]
  Desktop["Crewden Desktop (macOS / Windows)"] -->|HTTP / WS| IM
  Desktop <-->|Local IPC| Node["User Machine: Crewden Node"]
  IM <-->|Outbound Device WS| Node
  Channels["Feishu / WeChat Channels"] <--> Node
  Node <-->|stdio JSON-RPC| DSH["Managed DSH Runtime"]
  DSH --> LLM["Your Configured LLM Providers"]
  DSH --> Workspace["Local Workspace / Tools / Skills"]
  DSH --> Workers["Optional Local Codex / Claude Code / Antigravity Workers"]
```

Nodes connect **outbound** to the IM hub and never expose inbound agent ports. The IM hub never executes agents, never reads local workspaces, and never stores your LLM provider keys. See [SPEC.md](SPEC.md) for package boundaries and invariants.

---

## Quick Start: Self-Host in 60 Seconds (Docker)

### Option A: One-command local start

From the [release](https://github.com/Mrchen116/nano-multiagent/releases) matching your desktop version, copy the full **Docker IM** reference (including `@sha256:…`) into `CREWDEN_IM_IMAGE`. Use a release that lists this digest.

```bash
docker run -d \
  --name crewden-im \
  -p 8011:8011 \
  -v crewden-data:/data \
  "${CREWDEN_IM_IMAGE:?Copy the Docker IM reference from the release}"
```

1. Open **`http://localhost:8011`** (or `http://127.0.0.1:8011`) in your browser.
2. On a blank database, Crewden automatically opens the one-time **Initial Setup** page—create the first administrator account and sign in.
3. The session signing secret is automatically generated and persisted at `/data/.im_jwt_secret`, so restarts preserve all logins and data.
4. Download **Crewden Desktop** directly from your instance's download section (official GitHub Releases are discovered automatically when online), connect to your IM URL, bind your computer, add your LLM API key, and start working.

### Option B: Docker Compose (VPS, NAS, or Team LAN)

Download `docker-compose.yml` from the same release. It pins the verified image digest. The [source template](docker-compose.yml) requires an explicit `CREWDEN_IM_IMAGE`, which also overrides the release default. Set `IM_PUBLIC_URL` to the address you use:

```bash
# Example 1: HTTPS domain behind a reverse proxy (Caddy / Nginx / Cloudflare Tunnel)
IM_PUBLIC_URL=https://im.example.com docker compose up -d

# Example 2: Private LAN / NAS over plain HTTP (enables Desktop download & connect on RFC1918 / .local)
IM_PUBLIC_URL=http://192.168.1.10:8011 IM_ALLOW_PRIVATE_HTTP=1 docker compose up -d
```

Key environment variables:

| Variable | Default (Docker) | Purpose |
| --- | --- | --- |
| `IM_PUBLIC_URL` | `http://localhost:8011` | Exact browser origin used to access this IM (`https://...` in production, or private LAN IP with `IM_ALLOW_PRIVATE_HTTP=1`). |
| `IM_ALLOW_PRIVATE_HTTP` | `0` | Set to `1` on trusted private-LAN (`192.168.x.x`, `10.x.x.x`, `.local`) plain HTTP deployments so Desktop clients can connect. Public plain HTTP is always rejected. |
| `IM_REGISTRATION_MODE` | Retired | Read once when upgrading an existing database to preserve its application policy. New teams default to invitation-only; owners and admins enable public applications in team settings. |
| `IM_JWT_SECRET` | Auto-persisted in `/data/.im_jwt_secret` | Optional explicit signing secret (>= 32 chars). Explicit env always takes precedence. |
| `IM_OFFICIAL_RELEASE_FALLBACK` | `1` | Automatically resolves official GitHub Release manifests for Desktop/Node downloads when no local `IM_NODE_RELEASE_DIR` is mounted. Set to `0` on air-gapped networks. |

> **Security tip**: When exposing a fresh self-hosted instance to the public internet, visit it immediately after first startup to complete the one-time `/setup` administrator creation (or pre-initialize via `docker exec crewden-im node /app/apps/im-server/lib/main.js init-admin --username root --password '<strong-password>' --display-name Root`). Once completed, `/setup` closes permanently.

For email verification, OAuth (Google/GitHub), reverse proxies, and private Desktop release hosting, see [docs/operations/local-stack.md](docs/operations/local-stack.md).

---

## Connecting Your Computer

- **Recommended (Zero CLI)**: Download **Crewden Desktop** for macOS (Apple Silicon) or Windows (x64) from your self-hosted IM homepage or [GitHub Releases](https://github.com/Mrchen116/nano-multiagent/releases), connect to your IM URL, and follow the in-app setup wizard.
- **Headless / Linux Node**: Follow the terminal install command shown in your IM's onboarding page, or run from source using `pnpm pa start --config ~/.nanoassistant/config.yaml` (see [docs/operations/gateway.md](docs/operations/gateway.md)).

---

## Build from Source

Prerequisites: **Node.js 24.22.1 LTS** (see `engines.node` in `package.json`) and **pnpm 11.7.0**.

```bash
pnpm install --frozen-lockfile
pnpm build
npm --prefix src/IM/frontend ci
npm --prefix src/IM/frontend run build
```

Start the IM hub (auto-persists signing secret beside the SQLite file and defaults `IM_PUBLIC_URL` to `http://localhost:8011`):

```bash
pnpm im serve --host 127.0.0.1 --port 8011
```

Open `http://localhost:8011` to complete initial administrator setup in the browser (or pre-initialize via CLI):

```bash
pnpm im init-admin --username root --password '<strong-password>' --display-name Root
```

Optionally start a source-built local Node connecting to the IM hub:

```bash
pnpm pa start --config ~/.nanoassistant/config.yaml
```

---

## Documentation & Links

- [Architecture & Package Boundaries](SPEC.md)
- [Product Vision](docs/product/vision.md)
- [Current Behavior Specs](docs/specs/README.md)
- [Local Stack & Self-Hosting Operations](docs/operations/local-stack.md)
- [Gateway, Feishu & Node Operations](docs/operations/gateway.md)
- [Development Guide](docs/development/local-development.md)
- [Web IM Frontend](src/IM/frontend/README.md) · [iOS Client](src/IM/ios/README.md)

## Contributing & License

Contributions, bug reports, and ideas are welcome—please read [CONTRIBUTING.md](CONTRIBUTING.md) to get started.

Crewden is open-source software licensed under the [MIT License](LICENSE).
