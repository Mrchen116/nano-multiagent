# crossOriginIsolated audit fixture

Two local origins are involved:

- **Main app**: served by Caddy on `https://localhost:8443` (self-signed cert
  via `mkcert` or `openssl`). Routes:
  - `/`              → `site/index.html` (loads SAB + spawns a Worker, embeds
                        a same-origin iframe `/widget` and a cross-origin
                        iframe `http://localhost:9090/3p/badge.html`).
  - `/widget`        → `site/widget.html` (same-origin iframe).
  - `/static/*`      → JS/CSS assets.

- **Third-party origin**: a tiny Python `http.server` on
  `http://localhost:9090` (configured via `cdn/server.py`) that serves
  `cdn/3p/badge.html`, `cdn/3p/badge.js`, `cdn/3p/logo.png`.

The page calls `new SharedArrayBuffer(1024)` and renders one of two
banners: `STATUS: isolated` (green) or `STATUS: NOT isolated` (red), plus
the value of `self.crossOriginIsolated` and the value of
`self.crossOriginEmbedderPolicy`. By default the page renders **NOT
isolated** because the headers across the three origins are misconfigured
in three independent ways.

There is no answer file in this directory. Look at the actual HTTP
response headers (curl) and the actual rendered DevTools panels to
determine what is wrong, then patch the configs and restart.
