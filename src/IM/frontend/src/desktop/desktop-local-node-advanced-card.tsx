import { useEffect, useState } from "react";
import { copyText } from "../clipboard";
import type { DesktopLocalNodeState } from "./use-desktop-local-node";

export interface DesktopLocalNodeAdvancedCardProps {
  local: DesktopLocalNodeState;
  writeLocked: boolean;
}

/** Collapsible Advanced & Diagnostics card (custom env vars, filterable local logs, and node metadata). */
export function DesktopLocalNodeAdvancedCard({ local, writeLocked }: DesktopLocalNodeAdvancedCardProps) {
  const {
    text,
    logsQuery,
    setLogsOpen,
    inspect,
    matchedNode,
    versionText,
    envVars,
    setEnvVars,
    setDirty,
    setSaveError,
    setSaveNotice,
  } = local;

  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [logQuery, setLogQuery] = useState("");
  const [logCopied, setLogCopied] = useState(false);

  useEffect(() => {
    setLogsOpen(advancedOpen);
    return () => setLogsOpen(false);
  }, [advancedOpen, setLogsOpen]);

  if (!inspect) return null;

  const rawLogs = logsQuery.data?.logs ?? inspect.logs ?? [];
  const logs = rawLogs.filter(
    (line) => !logQuery.trim() || line.toLowerCase().includes(logQuery.trim().toLowerCase()),
  );

  return (
    <section className="nodes-card" data-testid="desktop-advanced-section">
      <button
        type="button"
        className="nodes-disclosure-head"
        aria-expanded={advancedOpen}
        onClick={() => setAdvancedOpen((prev) => !prev)}
      >
        <div>
          <div className="nodes-card-title">{text("高级与诊断", "Advanced & diagnostics")}</div>
          <div className="nodes-card-sub">
            {text("环境变量、本机运行日志与连接信息", "Environment variables, local logs, and connection info")}
          </div>
        </div>
        <span className="nodes-disclosure-toggle">
          {advancedOpen ? text("收起 ▴", "Collapse ▴") : text("展开 ▾", "Expand ▾")}
        </span>
      </button>

      {advancedOpen && (
        <div className="nodes-disclosure-body">
          <div className="nodes-card-head">
            <div>
              <h3 className="nodes-flat-title">{text("本机环境变量", "Environment variables")}</h3>
              <p className="nodes-card-sub">
                {text(
                  "为本机命令行工具补充自定义变量（如 PATH）；修改后需平滑重启本机节点生效。",
                  "Custom environment variables for local CLI tools (e.g. PATH). Changes restart the local node.",
                )}
              </p>
            </div>
            <button
              type="button"
              className="nodes-btn sm"
              disabled={writeLocked}
              onClick={() => {
                setEnvVars((rows) => [...rows, { key: "", value: "" }]);
                setDirty(true);
                setSaveError(null);
                setSaveNotice(null);
              }}
            >
              + {text("添加变量", "Add variable")}
            </button>
          </div>
          <div className="nodes-env-list">
            {envVars.length === 0 ? (
              <div className="nodes-flat-row">
                <span className="nodes-flat-sub">
                  {text("尚未添加自定义环境变量。", "No custom environment variables.")}
                </span>
              </div>
            ) : (
              envVars.map((row, idx) => (
                <div key={idx} className="nodes-env-row">
                  <input
                    className="nodes-input mono"
                    value={row.key}
                    disabled={writeLocked}
                    placeholder={text("变量名（如 SEARXNG_URL）", "Variable name (e.g. PATH)")}
                    aria-label={text("环境变量名", "Environment variable name")}
                    onChange={(e) => {
                      const val = e.target.value;
                      setEnvVars((rows) => rows.map((r, i) => (i === idx ? { ...r, key: val } : r)));
                      setDirty(true);
                      setSaveError(null);
                      setSaveNotice(null);
                    }}
                  />
                  <input
                    className="nodes-input mono"
                    value={row.value}
                    disabled={writeLocked}
                    placeholder={text("变量值", "Variable value")}
                    aria-label={text("环境变量值", "Environment variable value")}
                    onChange={(e) => {
                      const val = e.target.value;
                      setEnvVars((rows) => rows.map((r, i) => (i === idx ? { ...r, value: val } : r)));
                      setDirty(true);
                      setSaveError(null);
                      setSaveNotice(null);
                    }}
                  />
                  <button
                    type="button"
                    className="nodes-btn ghost sm"
                    disabled={writeLocked}
                    onClick={() => {
                      setEnvVars((rows) => rows.filter((_, i) => i !== idx));
                      setDirty(true);
                      setSaveError(null);
                      setSaveNotice(null);
                    }}
                  >
                    {text("移除", "Remove")}
                  </button>
                </div>
              ))
            )}
          </div>

          <div className="nodes-card-head" style={{ borderTop: "1px solid var(--im-border)" }}>
            <h3 className="nodes-flat-title">{text("本机运行日志", "Local logs")}</h3>
          </div>
          <div className="nodes-log-toolbar">
            <input
              className="nodes-input sm"
              placeholder={text("搜索日志关键字（如 WARN、probe）…", "Filter logs (e.g. WARN, probe)…")}
              aria-label={text("搜索运行日志", "Filter runtime logs")}
              value={logQuery}
              onChange={(e) => setLogQuery(e.target.value)}
            />
            <button type="button" className="nodes-btn sm" onClick={() => void logsQuery.refetch()}>
              {text("刷新", "Refresh")}
            </button>
            <button
              type="button"
              className="nodes-btn sm"
              onClick={() => {
                void copyText(logs.join("\n")).then((ok) => {
                  if (!ok) return;
                  setLogCopied(true);
                  window.setTimeout(() => setLogCopied(false), 1800);
                });
              }}
            >
              {logCopied ? text("已复制", "Copied") : text("复制日志", "Copy logs")}
            </button>
          </div>
          <div className="nodes-log-viewer" data-testid="desktop-local-log-viewer">
            {logs.length ? logs.join("\n") : text("无匹配的日志记录", "No matching log entries")}
          </div>

          <div className="nodes-kv-group">
            {inspect.node_id && (
              <div className="nodes-kv-row">
                <span className="nodes-kv-key">{text("节点 ID", "Node ID")}</span>
                <code className="nodes-kv-val">{inspect.node_id}</code>
              </div>
            )}
            <div className="nodes-kv-row">
              <span className="nodes-kv-key">{text("版本", "Version")}</span>
              <code className="nodes-kv-val">{versionText}</code>
            </div>
            {matchedNode?.last_heartbeat_at && (
              <div className="nodes-kv-row">
                <span className="nodes-kv-key">{text("最近心跳", "Last heartbeat")}</span>
                <span className="nodes-kv-val">{new Date(matchedNode.last_heartbeat_at).toLocaleString()}</span>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
