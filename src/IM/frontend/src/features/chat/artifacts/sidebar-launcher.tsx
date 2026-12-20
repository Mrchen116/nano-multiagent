import { Activity, ChevronRight, FileText, Globe, Terminal } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "../../../i18n";
import type { SidebarWorkCandidate } from "./artifact-types";

export interface SidebarLauncherProps {
  /** Readable Agent Work entries for the active conversation; disabled when empty. */
  workCandidates: SidebarWorkCandidate[];
  onOpenBrowser(): void;
  onOpenTerminal(): void;
  onOpenFiles(): void;
  onOpenWork(candidate: SidebarWorkCandidate): void;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("input, textarea, select, [contenteditable='true'], [contenteditable='']")) {
    return true;
  }
  return false;
}

/**
 * Centered Desktop right-workspace launcher ("打开面板") listing all parallel
 * sidebar capabilities with single-key shortcuts (`B`, `T`, `F`, `W`).
 */
export function SidebarLauncher({
  workCandidates,
  onOpenBrowser,
  onOpenTerminal,
  onOpenFiles,
  onOpenWork,
}: SidebarLauncherProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [showWorkPicker, setShowWorkPicker] = useState(false);

  const hasWork = workCandidates.length > 0;

  const triggerWork = () => {
    if (!hasWork) return;
    if (workCandidates.length === 1) {
      onOpenWork(workCandidates[0]!);
    } else {
      setShowWorkPicker(prev => !prev);
    }
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isEditableElement(event.target)
      ) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "b") {
        event.preventDefault();
        onOpenBrowser();
      } else if (key === "t") {
        event.preventDefault();
        onOpenTerminal();
      } else if (key === "f") {
        event.preventDefault();
        onOpenFiles();
      } else if (key === "w" && hasWork) {
        event.preventDefault();
        if (workCandidates.length === 1) {
          onOpenWork(workCandidates[0]!);
        } else {
          setShowWorkPicker(prev => !prev);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasWork, onOpenBrowser, onOpenFiles, onOpenTerminal, onOpenWork, workCandidates]);

  return (
    <div className="sidebar-launcher" data-testid="sidebar-launcher" tabIndex={-1}>
      <div className="sidebar-launcher-card">
        <h2 className="sidebar-launcher-title">{zh ? "打开面板" : "Open Panel"}</h2>
        <div className="sidebar-launcher-list" role="menu" aria-label={zh ? "打开面板" : "Open Panel"}>
          <button
            type="button"
            role="menuitem"
            className="sidebar-launcher-row"
            data-testid="sidebar-launcher-browser"
            onClick={onOpenBrowser}
          >
            <span className="sidebar-launcher-icon" aria-hidden="true">
              <Globe size={16} strokeWidth={1.85} />
            </span>
            <span className="sidebar-launcher-name">{zh ? "浏览器" : "Browser"}</span>
            <kbd className="sidebar-launcher-kbd">B</kbd>
          </button>

          <button
            type="button"
            role="menuitem"
            className="sidebar-launcher-row"
            data-testid="sidebar-launcher-terminal"
            onClick={onOpenTerminal}
          >
            <span className="sidebar-launcher-icon" aria-hidden="true">
              <Terminal size={16} strokeWidth={1.85} />
            </span>
            <span className="sidebar-launcher-name">{zh ? "终端" : "Terminal"}</span>
            <kbd className="sidebar-launcher-kbd">T</kbd>
          </button>

          <button
            type="button"
            role="menuitem"
            className="sidebar-launcher-row"
            data-testid="sidebar-launcher-files"
            onClick={onOpenFiles}
          >
            <span className="sidebar-launcher-icon" aria-hidden="true">
              <FileText size={16} strokeWidth={1.85} />
            </span>
            <span className="sidebar-launcher-name">{zh ? "文件" : "Files"}</span>
            <kbd className="sidebar-launcher-kbd">F</kbd>
          </button>

          <button
            type="button"
            role="menuitem"
            className={`sidebar-launcher-row${!hasWork ? " is-disabled" : ""}`}
            data-testid="sidebar-launcher-work"
            disabled={!hasWork}
            title={
              !hasWork
                ? zh
                  ? "当前会话没有可查看工作记录的助手"
                  : "No readable Agent work in this conversation"
                : undefined
            }
            onClick={triggerWork}
          >
            <span className="sidebar-launcher-icon" aria-hidden="true">
              <Activity size={16} strokeWidth={1.85} />
            </span>
            <span className="sidebar-launcher-name">{zh ? "工作记录" : "Agent Work"}</span>
            {workCandidates.length > 1 && (
              <ChevronRight
                size={13}
                className={`sidebar-launcher-chevron${showWorkPicker ? " is-open" : ""}`}
                aria-hidden="true"
              />
            )}
            <kbd className="sidebar-launcher-kbd">W</kbd>
          </button>

          {showWorkPicker && workCandidates.length > 1 && (
            <div className="sidebar-launcher-sublist" data-testid="sidebar-launcher-work-picker">
              {workCandidates.map(candidate => (
                <button
                  key={candidate.agentId}
                  type="button"
                  className="sidebar-launcher-subitem"
                  onClick={() => onOpenWork(candidate)}
                >
                  <Activity size={13} strokeWidth={2} aria-hidden="true" />
                  <span>{candidate.agentName}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
