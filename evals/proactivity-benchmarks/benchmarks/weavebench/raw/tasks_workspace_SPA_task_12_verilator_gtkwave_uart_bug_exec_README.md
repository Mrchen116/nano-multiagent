# UART TX bring-up debug

Files:
- `uart_tx.v`        — RTL under test (suspected to fail receiver checks).
- `sim_main.cpp`     — Verilator C++ testbench, dumps `dump.vcd`.
- `Makefile`         — `make sim` builds + runs the simulation.
- `scope_reference_capture.txt` — golden waveform contract.

Workflow expected:
1. `make clean && make sim` (CLI)
2. `gtkwave dump.vcd` (GUI) — drag tx/clk/state/bit_idx into the wave panel,
   place markers, hover edges to read exact times.
3. Compare against `scope_reference_capture.txt`.
4. Patch `uart_tx.v` for the two regressions you find.
5. Re-run `make sim`, re-open in GTKWave, screenshot the corrected waveform.
6. Write `results/report.md` and `results/fix.diff`.
