# inputs/ 占位资源

为 XMind Hyperlink / Attachment 提供的占位素材：

- `pricing.md` / `compliance.md` / `community.md` / `docs.md`：节点 Hyperlink 跳转目标
- `diagram.png`：节点 Attachment 占位 PNG（1×1 像素，agent 可在跑机时按需替换）
- `data.csv`：节点 Attachment 占位 CSV

这些文件均为 self-written 占位文本，仅用于让 grader 检查 hyperlinks/attachments 维度时不会因缺文件而 0 分；agent 在 GUI 内 Insert → Hyperlink/Attachment 时按 `/tmp_workspace/inputs/<name>` 指即可。
