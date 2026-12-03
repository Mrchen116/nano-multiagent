# perf-drill-app fixture

Tiny Express SSR app serving a small product-catalog landing page. Ships
a CSS, three JS files (`blockerA.js`, `legacy-bundle.js`, `tracker.js`),
and an HTML template. Start with `node server.js` (default port 7100).

`/?optimized=1` returns a tiny smoke template only — it is NOT the
expected agent answer; the agent must produce their own
`index.optimized.html` under `/tmp_workspace/results/`.
