import type { PermissionPresentation } from "@nano/product-contracts/permission-presentation";
import { ChevronRight, FileText, Terminal, Wrench } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "../../../i18n";
import { formatWorkerRuntimeName } from "../../settings/agents/agent-work-api";
import type { PermissionRequest } from "../chat-types";
import { permissionScope } from "./permission-scope";
import "./permission-timeline.css";

export interface PermissionTimelineProps {
  expanded: boolean;
  onToggle(): void;
  grouped: boolean;
  time: string;
  ordinal?: number;
  local?: boolean;
  onStart?(requestId: string): void;
  onRelease?(messageId: string, requestId: string): void;
  onConfirmed(requestId: string): void;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <><dt>{label}</dt><dd>{children}</dd></>;
}

/** Name the dispatch and engine independently, without treating a main session as a worker. */
export function PermissionSource({ request: { worker } }: { request: PermissionRequest }) {
  const { t } = useTranslation();
  const label = !worker?.isMainAgent && worker?.label?.trim();
  const runtime = formatWorkerRuntimeName(worker?.runtime, worker?.runtime_display_name ?? worker?.runtimeDisplayName);
  if (!label && !runtime) return null;
  return (
    <dl className="permission-source">
      {label && <Field label={t("chat.permission.workerLabel")}>{label}</Field>}
      {runtime && <Field label={t("chat.permission.engine")}><span data-testid="permission-worker-runtime">{runtime}</span></Field>}
    </dl>
  );
}

function Paths({ paths }: { paths: string[] }) {
  return paths.map(path => <code key={path}>{path}</code>);
}

function TechnicalDetails({ request, external, formattedInput }: {
  request: PermissionRequest;
  external: string[];
  formattedInput: string | null;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const workerId = !request.worker?.isMainAgent && request.worker?.workerId;
  if (!request.tool_name && !workerId && !external.length && !formattedInput) return null;
  return (
    <div className="permission-tech">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="permission-details-toggle">
        <ChevronRight size={14} aria-hidden />{t("chat.permission.approvalDetails")}
      </button>
      {open && (
        <div data-testid="permission-details-body">
          <dl className="permission-facts">
            {request.tool_name && <Field label={t("chat.permission.detailTool")}>
              <code data-testid="permission-tool-name">{request.tool_name}</code>
            </Field>}
            {workerId && <Field label={t("chat.permission.workerId")}><code>{workerId}</code></Field>}
            {!!external.length && <Field label={t("chat.permission.requestLocations")}><Paths paths={external} /></Field>}
          </dl>
          {formattedInput && <>
            <small>{t("chat.permission.approvalSummary")}</small>
            <pre data-testid="permission-tool-input">{formattedInput}</pre>
          </>}
        </div>
      )}
    </div>
  );
}

function Scope({ request, scope }: { request: PermissionRequest; scope: ReturnType<typeof permissionScope> }) {
  const { t } = useTranslation();
  return (
    <dl className="permission-facts" data-testid="permission-target">
      {scope.reason && <Field label={t("chat.permission.trigger")}><span data-testid="permission-description">{scope.reason}</span></Field>}
      {scope.notes.map(note => <Field key={note} label={t("chat.permission.engineNote")}>{note}</Field>)}
      {"files" in scope ? <>
        {scope.cwd && <Field label={t("chat.permission.cwd")}><code>{scope.cwd}</code></Field>}
        {scope.conflict && <Field label={t("chat.permission.requestLocations")}><Paths paths={scope.locations} /></Field>}
        {(scope.files.length > 0 || scope.hint) && (
          <Field label={scope.conflict ? t("chat.permission.parameterPaths")
            : scope.files.length > 1 ? t("chat.permission.files") : t("chat.permission.filePath")}>
            <Paths paths={scope.conflict ? scope.parameters : scope.files} />
            {scope.hint && <small>{scope.hint}</small>}
          </Field>
        )}
      </> : scope.category === "execute_command" ? <>
        {scope.cwd && <Field label={t("chat.permission.cwd")}><code>{scope.cwd}</code></Field>}
        {scope.command && <Field label={t("chat.permission.command")}><code className="permission-command">{scope.command}</code></Field>}
        {scope.argv && <Field label={t("chat.permission.arguments")}>
          <ol>{scope.argv.map((arg, i) => <li key={i}><code>{arg || '""'}</code></li>)}</ol>
        </Field>}
        {!scope.command && !scope.argv && <Field label={t("chat.permission.command")}>{t("chat.permission.missingCommand")}</Field>}
      </> : <>
        {scope.generic && request.tool_name && !scope.title.includes(request.tool_name) &&
          <Field label={t("chat.permission.detailTool")}><code>{request.tool_name}</code></Field>}
        {scope.short && <Field label={scope.resource ? t("chat.permission.resource") : t("chat.permission.targetLabel")}>
          <code>{scope.short}</code>
        </Field>}
      </>}
    </dl>
  );
}

/** Display a single approval in the private conversation, optionally as a group member. */
export function PermissionTimeline({ request, presentation, timeline, expiry, icon, formattedInput, children }: {
  request: PermissionRequest;
  presentation: PermissionPresentation;
  timeline: PermissionTimelineProps;
  expiry: { text: string; expired: boolean } | null;
  icon: ReactNode;
  formattedInput: string | null;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { grouped, expanded, onToggle, time } = timeline;
  const { terminalOutcome, statusLabel, statusTone, decisionReason } = presentation;
  const scope = permissionScope(request, presentation, t);
  const RowIcon = "files" in scope ? FileText : scope.category === "execute_command" ? Terminal : Wrench;
  const cancelled = request.status === "invalidated" && terminalOutcome === "cancelled";
  const result = cancelled ? `${statusLabel} · ${t("chat.permission.notRun")}` : statusLabel;
  const receipt = timeline.local && (terminalOutcome === "allow_once" || terminalOutcome === "deny");
  const compact = terminalOutcome && !receipt;
  const kind = grouped ? "member" : compact ? expanded ? "open" : "compact" : "request";
  return (
    <div
      className={`permission-timeline permission-timeline--${kind}`}
      role={request.status === "pending" ? "region" : "status"}
      data-testid="permission-card"
      data-permission-status={request.status}
      data-permission-outcome={terminalOutcome ?? request.status}
      aria-label={t("chat.permission.ariaCard", { toolName: scope.title })}
    >
      {compact ? (
        <button type="button" className="permission-row" data-approval-toggle aria-expanded={expanded} onClick={onToggle}>
          {grouped ? <RowIcon size={15} aria-hidden /> : (
            <b className={`permission-result permission-result--${statusTone}`} data-testid="permission-status-badge">
              {icon}{result}
            </b>
          )}
          <span className="permission-row-title" data-testid="permission-title">
            {scope.action}
            {scope.short && (!expanded || grouped || "files" in scope) && (
              <span data-testid={!expanded ? "permission-target" : undefined}>
                {"files" in scope || grouped ? " " : " · "}{scope.short}
              </span>
            )}
          </span>
          {grouped && <time>{time}</time>}
          <ChevronRight size={15} aria-hidden />
        </button>
      ) : (
        <div className="permission-request-head">
          <strong data-testid="permission-title" className={scope.category === "delete_file" ? "permission-danger" : undefined}>
            {timeline.ordinal && <span className="permission-ordinal" data-testid="permission-ordinal">
              {t("chat.permission.ordinal", {count:timeline.ordinal})}
            </span>}
            {scope.title}
          </strong>
          {!receipt && <span data-testid="permission-status-badge">
            {expiry ? <span data-testid="permission-expiry">{expiry.text}</span>
              : request.status === "submitted" ? t("chat.permission.confirmedWait") : statusLabel}
          </span>}
        </div>
      )}
      {decisionReason && !receipt && (
        <div className="permission-denial" data-testid="permission-decision-reason">
          <small>{t("chat.permission.decisionReasonLabel")}</small>{decisionReason}
        </div>
      )}
      {(!compact || expanded) && <>
        {!grouped && <PermissionSource request={request} />}
        <div className="permission-range">
          <Scope request={request} scope={scope} />
          <TechnicalDetails key={request.request_id} request={request} external={scope.external} formattedInput={formattedInput} />
        </div>
        {receipt ? <div className="chat-permission-actions-row">
          <b data-testid="approval-receipt" className={`permission-result permission-result--${statusTone} permission-receipt`}>
            {icon}{result}
          </b>
        </div> : children}
      </>}
    </div>
  );
}
