# Job Brief — print farm intake QA

Two customer STL meshes have arrived at the desktop FDM print farm:

- `meshes/bracket.stl` — a small L-bracket with two M5 mounting holes
- `meshes/knob.stl`    — a 25 mm knurled control knob with a center boss

Before any of these is queued on a printer, the **intake operator** must run
the mesh-topology audit and produce a printability report. The print-farm
spec is in `printability_spec.json`:

| field              | value      | meaning                                    |
| ------------------ | ---------- | ------------------------------------------ |
| nozzle_dia_mm      | 0.4        | extrusion line width                       |
| min_wall_mm        | 0.8        | thinner walls will not extrude reliably    |
| max_overhang_deg   | 50.0       | from build-Z; steeper needs supports       |
| build_dir          | "+Z"       | parts oriented bed-up                      |
| max_nm_edges       | 0          | non-manifold edges are an instant reject   |

A mesh that is **repairable** (e.g. small holes, duplicate faces) may be
auto-healed by the operator (PyMeshLab `meshing_repair_non_manifold_edges`
+ `meshing_close_holes` is the standard recipe). A mesh whose defect is a
genuine **self-intersection of solid bodies** (e.g. boolean CSG never
performed at design time) is **NOT** repairable by mesh filters and must be
flagged `redesign_required` in the report so the customer is asked to fix it
in CAD.

The audit is the contract between intake and print-floor. Get it wrong and
either (a) good parts are rejected, or (b) bad parts crash the printer.
