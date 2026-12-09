# GT references for GAM_task_1_game_ui_bug

- `window_metrics.example.json` — 结构示例，4 个 sample，对应 Prompt 要求的 4 个分辨率（`1024x768 / 1280x800 / 1366x768 / 1920x1080`），含 `target_wxh / menu_actual_size / xdotool_geometry / wm_decoration_height` 必备字段，供 grader 对账时参考。
- 真实参考 annotated 截图需人工在目标 VM 中跑一次后回填（grader 不强依赖该文件，只校验产出物结构）。
