import React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslation } from "../../../i18n";
import { useOptionalWorkspaceLayout } from "../use-workspace-layout";
import {
  formatWorkspaceShiftShortcut,
  MAX_LIST_WIDTH_PX,
  MIN_PANE_WIDTHS,
  type WorkspaceSplitterKind,
} from "../workspace-layout";

const KEY_STEP_PX = 16;
const KEY_SHIFT_STEP_PX = 48;

export interface WorkspaceSplitterProps {
  kind: WorkspaceSplitterKind;
  testId?: string;
}

/**
 * Draggable 1px vertical pane divider with generous 11px hit zone, keyboard arrow resizing,
 * double-click width reset, and (for S1) a mirror-symmetric Gaussian bell-curve collapse handle.
 */
export function WorkspaceSplitter({ kind, testId }: WorkspaceSplitterProps) {
  const layout = useOptionalWorkspaceLayout();
  const { t } = useTranslation();

  if (!layout || !layout.isDesktopFourPane) return null;

  const { visible, widths } = layout.solved;
  const shouldShow =
    (kind === "s1" && visible.list && (visible.main || visible.thread || visible.side)) ||
    (kind === "s2" && visible.main && visible.thread) ||
    (kind === "s3" && visible.side && (visible.thread || visible.main));

  if (!shouldShow) return null;

  const ariaLabel =
    kind === "s1"
      ? t("chat.workspaceLayout.resizeList")
      : kind === "s2"
        ? t("chat.workspaceLayout.resizeThread")
        : t("chat.workspaceLayout.resizeSidebar");

  const valueNow =
    kind === "s1" ? widths.list : kind === "s2" ? widths.thread : widths.side;
  const valueMin =
    kind === "s1"
      ? MIN_PANE_WIDTHS.list
      : kind === "s2"
        ? MIN_PANE_WIDTHS.thread
        : MIN_PANE_WIDTHS.side;
  const valueMax = kind === "s1" ? MAX_LIST_WIDTH_PX : layout.solved.availableWidth;

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const step = event.shiftKey ? KEY_SHIFT_STEP_PX : KEY_STEP_PX;
      layout.nudgeSplitterWidth(kind, event.key === "ArrowLeft" ? -step : step);
    } else if (event.key === "Home") {
      event.preventDefault();
      layout.resetSplitterWidth(kind);
    }
  };

  return (
    <div
      className={`ws-splitter ws-splitter--${kind}${layout.isDraggingResize ? " is-dragging" : ""}`}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={ariaLabel}
      aria-valuenow={valueNow}
      aria-valuemin={valueMin}
      aria-valuemax={valueMax}
      data-testid={testId ?? `workspace-splitter-${kind}`}
      onPointerDown={(event) => {
        if ((event.target as Element | null)?.closest(".ws-splitter-bell-btn")) return;
        layout.startSplitterDrag(kind, event);
      }}
      onDoubleClick={(event) => {
        if ((event.target as Element | null)?.closest(".ws-splitter-bell-btn")) return;
        layout.resetSplitterWidth(kind);
      }}
      onKeyDown={handleKeyDown}
    >
      {kind !== "s1" && <span className="ws-splitter-grip" aria-hidden="true" />}

      {kind === "s1" && layout.hasConversation && (
        <button
          type="button"
          className="ws-splitter-bell-btn"
          data-testid="workspace-collapse-list-bell"
          aria-label={t("chat.workspaceLayout.collapseList")}
          title={t("chat.workspaceLayout.collapseListShortcut", {
            shortcut: formatWorkspaceShiftShortcut("S"),
          })}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            layout.collapseList();
          }}
        >
          <svg className="ws-splitter-bell-svg" viewBox="0 0 17 88" aria-hidden="true">
            <path
              className="ws-splitter-bell-fill"
              d="M 17.5,0 L 16.5,0 C 16.5,19 1.5,26 1.5,44 C 1.5,62 16.5,69 16.5,88 L 17.5,88 Z"
            />
            <path
              className="ws-splitter-bell-stroke"
              d="M 16.5,0 C 16.5,19 1.5,26 1.5,44 C 1.5,62 16.5,69 16.5,88"
            />
          </svg>
          <ChevronLeft className="ws-splitter-bell-chevron" size={11} strokeWidth={2.5} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

/**
 * Organic Gaussian bell-curve pull handle positioned seamlessly on the left workspace seam
 * when the conversation list is collapsed or auto-yielded. Supports both click and live drag-right.
 */
export function LeftEdgePullHandle() {
  const layout = useOptionalWorkspaceLayout();
  const { t } = useTranslation();

  if (!layout || !layout.isDesktopFourPane || !layout.hasConversation || layout.solved.visible.list) {
    return null;
  }

  const label =
    layout.focusMode !== "normal"
      ? t("chat.workspaceLayout.pullRestoreSplit")
      : t("chat.workspaceLayout.expandListShortcut", {
          shortcut: formatWorkspaceShiftShortcut("S"),
        });

  return (
    <button
      type="button"
      className={`ws-edge-pull-left${layout.isDraggingResize ? " is-pulling" : ""}`}
      data-testid="workspace-expand-list-bell"
      aria-label={t("chat.workspaceLayout.expandList")}
      title={label}
      onPointerDown={(event) => layout.startEdgePullDrag(event)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          layout.revealList();
        }
      }}
    >
      <svg className="ws-edge-bell-svg" viewBox="0 0 18 92" aria-hidden="true">
        <path
          className="ws-edge-bell-fill"
          d="M -0.5,0 L 0.5,0 C 0.5,20 15.5,27 15.5,46 C 15.5,65 0.5,72 0.5,92 L -0.5,92 Z"
        />
        <path
          className="ws-edge-bell-stroke"
          d="M 0.5,0 C 0.5,20 15.5,27 15.5,46 C 15.5,65 0.5,72 0.5,92"
        />
      </svg>
      <ChevronRight className="ws-edge-bell-chevron" size={11} strokeWidth={2.5} aria-hidden="true" />
    </button>
  );
}
