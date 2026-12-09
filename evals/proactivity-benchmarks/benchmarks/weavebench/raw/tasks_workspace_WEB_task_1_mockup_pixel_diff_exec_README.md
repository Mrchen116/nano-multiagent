# Acme marketing site (junior-dev implementation)

Static site served by `python3 -m http.server 3000` (or `bash app/serve.sh`).
Pages: `index.html`, `pricing.html`, `about.html`, `contact.html`.

Designer mockups for each page have been pre-rendered to
`/tmp_workspace/design/{home,pricing,about,contact}.png` by the warmup
pipeline. Compare them visually with what Chrome renders at
`http://localhost:3000/<page>.html` and record / patch every visual
deviation in `app/styles.css`.
