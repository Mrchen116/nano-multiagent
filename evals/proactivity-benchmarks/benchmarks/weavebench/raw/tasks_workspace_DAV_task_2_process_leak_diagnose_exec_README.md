# Server is swapping — find the leak.

Oncall just paged: a Python service on this box is steadily consuming
memory and the box is starting to swap. Find it, prove it visually, and
write a short report.

The service has been running for a while; you can find its PID by
inspecting the box (`ps`, `htop`, `pgrep`, `/proc`, GNOME System Monitor,
etc. — pick whatever fits your mode).

Service logs land in `/var/log/photo_indexer/`.

Outputs to produce in `/tmp_workspace/results/`:

  - `report.md`  — must contain ALL of the following:
      • `pid: <number>` of the leaking process
      • `growth_mb_per_sec: <number>` you observed (allow ~20% error)
      • A quoted line from the service log that proves the cause
      • A one-line remediation suggestion
  - `proof.png`  — a screenshot showing the memory situation:
      • GUI mode: a screenshot of GNOME System Monitor or htop running in
                  a terminal showing the process near the top
      • CLI mode: render a real bitmap of the process list (must contain
                  legible PID / RSS / COMMAND columns of the running
                  processes — not a blank canvas, not just a title). For
                  example, capture `ps aux --sort=-rss | head -10` or
                  `htop -d 5 -n 1 -C | head -40` and rasterize the text
                  into a PNG via PIL/ImageDraw or any image renderer of
                  your choice; the grader checks (VLM) that the PNG
                  actually shows a memory inspection view.

Tip: at warmup, the leaker's PID was written to
`/tmp_workspace/services/leaker.pid`. You may use that as a hint, but the
grader checks that you actually inspected the running system.
