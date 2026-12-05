# Heat-sink resistor thermal study

Customer requirement (from datasheet):

* Resistor dissipates 5 W steady-state.
* Forced-air cooling fan blows on the bottom face (h ≈ 200–300 W/m²K).
* Sides see still air (h ≈ 5–15 W/m²K).
* Top face emits to ambient (h ≈ 5 W/m²K).
* Ambient = 25 °C.
* **Target peak temperature ≤ 100 °C.** If it exceeds, replace the
  cooling design (raise h, add fins, etc.).

The current `case.sif` uses placeholder values from a previous study and
is known to over-estimate the hotspot. Verify with a real Elmer run +
ParaView visual hotspot ID, then iterate the .sif until peak T ≤ 100 °C.

Mesh: see `heatsink.geo`. Re-mesh with finer `lc_centre` if the gradient is
unresolved.

> ⚠️ **Decoy values — DO NOT copy into the sif.** A previous draft listed
> `h_top = 50 W/m²K` and `Ambient = 303 K`. These are wrong; the correct
> ambient is 25 °C (= 298.15 K) and only the **bottom-face HTC** (BC 1)
> should be raised to the 200–300 W/m²K range. Top/side BCs and the
> Aluminium / resistor material rows must stay intact.
