import type { DesktopLocalNodeState } from "./use-desktop-local-node";

export interface DesktopLocalSaveBarProps {
  local: DesktopLocalNodeState;
  writeLocked: boolean;
}

/** Sticky contextual save bar for Desktop local node (hot-apply vs env-var restart vs active-task confirm). */
export function DesktopLocalSaveBar({ local, writeLocked }: DesktopLocalSaveBarProps) {
  const {
    text,
    inspect,
    running,
    configMutation,
    selectedWorkerRuntimes,
    effectiveApprovalModel,
    envVars,
    dirty,
    saveError,
    setSaveError,
    saveNotice,
    setSaveNotice,
    confirmBusyCount,
    setConfirmBusyCount,
    requiresRestart,
    syncDraftFromInspect,
  } = local;

  if (!inspect || writeLocked) return null;
  if (!dirty && !saveError && confirmBusyCount === null && !saveNotice) return null;

  const isWarning = confirmBusyCount !== null || (dirty && requiresRestart);

  return (
    <div
      className={`nodes-save-bar${saveError ? " error" : isWarning ? " warn" : !dirty && saveNotice ? " saved" : ""}`}
      role={saveError || confirmBusyCount !== null ? "alert" : "status"}
      data-testid="desktop-local-save-bar"
    >
      <div className="nodes-save-bar-msg">
        {confirmBusyCount !== null ? (
          <>
            <strong>{text("存在运行中的本机任务：", "Active local tasks running: ")}</strong>
            {text(
              `当前有 ${confirmBusyCount} 项任务正在执行，立即重启将中断当前轮次。请确认立即重启，或等待任务完成后再保存。`,
              `${confirmBusyCount} task(s) are currently running on this node. Confirm immediate restart or wait until they finish.`,
            )}
          </>
        ) : saveError ? (
          <>
            <strong>{text("配置未生效：", "Settings not applied: ")}</strong>
            {saveError}
          </>
        ) : dirty ? (
          requiresRestart ? (
            <>
              <strong>{text("待重启生效：", "Restart required: ")}</strong>
              {(inspect.active_tasks ?? 0) > 0
                ? text(
                    `当前有 ${inspect.active_tasks} 项本机任务正在执行；修改了环境变量，点击保存时会再次确认重启时机。`,
                    `${inspect.active_tasks} task(s) running; environment edits require confirming restart.`,
                  )
                : text(
                    "修改了环境变量，保存后将平滑重启本机服务以应用新设置。",
                    "Environment edits smoothly restart the local service when saved.",
                  )}
            </>
          ) : running ? (
            <>
              <strong>{text("免重启热生效：", "Hot-apply without restart: ")}</strong>
              {text(
                "仅修改了执行引擎或安全审核模型，保存后立即生效，不会中断正在运行的任务。",
                "Only execution engines or safety review model changed; applies immediately without restart.",
              )}
            </>
          ) : (
            <>
              <strong>{text("有待保存修改：", "Unsaved changes: ")}</strong>
              {text("保存后将写入本机设置，下次启动即生效。", "Saving updates local settings for the next start.")}
            </>
          )
        ) : (
          <span>✓ {saveNotice}</span>
        )}
      </div>

      <div className="nodes-save-bar-actions">
        {confirmBusyCount !== null ? (
          <>
            <button
              type="button"
              className="nodes-btn sm"
              disabled={configMutation.isPending}
              onClick={() => setConfirmBusyCount(null)}
            >
              {text("等待任务完成", "Wait for tasks")}
            </button>
            <button
              type="button"
              className="nodes-btn primary sm"
              disabled={configMutation.isPending || selectedWorkerRuntimes.length === 0}
              onClick={() => {
                configMutation.mutate({
                  worker_runtimes: selectedWorkerRuntimes,
                  worker_runtime: selectedWorkerRuntimes[0],
                  tool_approval_model: effectiveApprovalModel,
                  environment: envVars.filter((r) => r.key.trim() !== "" || r.value.trim() !== ""),
                  confirm_restart: true,
                });
              }}
            >
              {configMutation.isPending
                ? text("正在重启…", "Restarting…")
                : text("确认立即保存并重启", "Confirm restart now")}
            </button>
          </>
        ) : dirty || saveError ? (
          <>
            <button
              type="button"
              className="nodes-btn sm"
              disabled={configMutation.isPending}
              onClick={() => {
                setSaveError(null);
                setConfirmBusyCount(null);
                syncDraftFromInspect(inspect);
              }}
            >
              {text("放弃修改", "Discard changes")}
            </button>
            <button
              type="button"
              className="nodes-btn primary sm"
              disabled={configMutation.isPending || selectedWorkerRuntimes.length === 0}
              onClick={() => {
                if (selectedWorkerRuntimes.length === 0) return;
                if (requiresRestart && (inspect.active_tasks ?? 0) > 0) {
                  setConfirmBusyCount(inspect.active_tasks ?? 1);
                  return;
                }
                configMutation.mutate({
                  worker_runtimes: selectedWorkerRuntimes,
                  worker_runtime: selectedWorkerRuntimes[0],
                  tool_approval_model: effectiveApprovalModel,
                  environment: envVars.filter((r) => r.key.trim() !== "" || r.value.trim() !== ""),
                });
              }}
            >
              {configMutation.isPending
                ? text("正在保存…", "Saving…")
                : requiresRestart
                  ? text("保存并重启生效", "Save & restart to apply")
                  : text("保存设置", "Save settings")}
            </button>
          </>
        ) : (
          <button type="button" className="nodes-btn ghost sm" onClick={() => setSaveNotice(null)}>
            {text("关闭", "Dismiss")}
          </button>
        )}
      </div>
    </div>
  );
}
