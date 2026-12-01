import type { MouseEvent } from "react";

type ProposalAction = "approve" | "stash" | "close";
type ProposalOperation =
  | { op: "approve_task"; node_id: string }
  | { op: "update_task"; node_id: string; patch: { status: "backlog" | "closed" } };

const buttonClasses = {
  pill: {
    approve: "tasks-pill-btn tasks-pill-btn--primary",
    stash: "tasks-pill-btn tasks-pill-btn--stash",
    close: "tasks-pill-btn tasks-pill-btn--ghost",
  },
  sprout: {
    approve: "tasks-sprout-btn tasks-sprout-btn--primary",
    stash: "tasks-sprout-btn",
    close: "tasks-sprout-btn",
  },
  chat: {
    approve: "tasks-pill-btn tasks-pill-btn--primary tasks-pill-btn--sm",
    stash: "tasks-pill-btn tasks-pill-btn--sm",
    close: "tasks-pill-btn tasks-pill-btn--ghost tasks-pill-btn--sm",
  },
};

interface Props {
  nodeId: string;
  disabled: boolean;
  prereqBlocked: boolean;
  t(key: string): string;
  appearance?: keyof typeof buttonClasses;
  closeLabel?: "tasks.focus.closeAction" | "tasks.focus.dismissProposal";
  onAction(operation: ProposalOperation, action: ProposalAction, event: MouseEvent<HTMLButtonElement>): void;
}

/** Present the three decisions on a task proposal, in their keyboard navigation order. */
export function TaskProposalActions({
  nodeId, disabled, prereqBlocked, t, appearance = "pill", closeLabel = "tasks.focus.closeAction", onAction,
}: Props) {
  const classes = buttonClasses[appearance];
  return (
    <>
      <button
        type="button"
        className={classes.approve}
        disabled={disabled}
        onClick={event => onAction({ op: "approve_task", node_id: nodeId }, "approve", event)}
      >
        {t(prereqBlocked ? "tasks.focus.approveQueue" : "tasks.focus.approveStart")}
      </button>
      <button
        type="button"
        className={classes.stash}
        disabled={disabled}
        onClick={event => onAction({ op: "update_task", node_id: nodeId, patch: { status: "backlog" } }, "stash", event)}
      >
        {t("tasks.focus.stashAction")}
      </button>
      <button
        type="button"
        className={classes.close}
        disabled={disabled}
        onClick={event => onAction({ op: "update_task", node_id: nodeId, patch: { status: "closed" } }, "close", event)}
      >
        {t(closeLabel)}
      </button>
    </>
  );
}
