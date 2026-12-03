# idb-acme-todo fixture

Tiny Express + Dexie Todo single-page app. Static server hosts an HTML
shell + Dexie + a `seed.js` that bulk-puts a small dataset into
IndexedDB `AcmeTodoDB` v3 on first visit, plus an `app.js` view layer
that renders three sections (hot list via `[projectId+priority]` index,
all-todos table, health pre-block).

Start: `node server.js` (port 7110). Dexie min build is fetched once at
warmup time from the official jsdelivr CDN.
