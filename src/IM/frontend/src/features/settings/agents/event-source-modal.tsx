import { useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "../../../i18n";
import type { EventDeliveryMode, EventSourceType, EventSourceView } from "./event-sources-api";

export interface SourceModalState {
  mode: "create" | "edit";
  editing?: EventSourceView;
  sourceType: EventSourceType;
  displayName: string;
  defaultDelivery: EventDeliveryMode;
  overrideDelivery: "" | EventDeliveryMode;
  webhookNote: string;
  command: string;
  argsText: string;
  cwd: string;
  summaryNote: string;
  secretMode: "keep" | "replace";
  secretText: string;
  pollIntervalSeconds: string;
  wakeKeywordsText: string;
  wakeSendersText: string;
  managedArtifact?: {
    runtime: string;
    entry_filename: string;
    artifact_ref?: string;
    artifact_digest: string;
    scope_generation?: number;
  };
}

export interface EventSourceModalProps {
  modal: SourceModalState;
  modalError: string | null;
  saving: boolean;
  gmailOAuthConfigured: boolean;
  pluginProtection?: string;
  gmailProtection?: string;
  onChange: (updater: (prev: SourceModalState | null) => SourceModalState | null) => void;
  onSwitchType: (type: EventSourceType) => void;
  onChatAssist: () => void;
  onSubmit: (state: SourceModalState) => void;
  onClose: () => void;
}

/** Human-first modal for adding or editing event sources with collapsed advanced local script form. */
export function EventSourceModal({
  modal,
  modalError,
  saving,
  gmailOAuthConfigured,
  pluginProtection,
  gmailProtection,
  onChange,
  onSwitchType,
  onChatAssist,
  onSubmit,
  onClose,
}: EventSourceModalProps) {
  const { t } = useTranslation();
  const [advancedOpen, setAdvancedOpen] = useState(
    modal.mode === "edit" && modal.sourceType === "local_plugin",
  );

  const typeBadgeLabel = (type: EventSourceType) => t(`agents.eventSources.type.${type}`);

  const dialog = (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={
        modal.mode === "create"
          ? t("agents.eventSources.modal.createTitle")
          : t("agents.eventSources.modal.editTitle")
      }
      data-testid="event-source-modal"
    >
      <div className="max-h-[90vh] w-full max-w-[560px] overflow-y-auto rounded-2xl border border-[var(--im-border)] bg-white p-6 shadow-xl">
        <div className="flex items-center justify-between gap-3">
          <h3 className="m-0 text-[16px] font-semibold text-slate-900">
            {modal.mode === "create"
              ? t("agents.eventSources.modal.createTitle")
              : t("agents.eventSources.modal.editTitle")}
          </h3>
          <button
            type="button"
            className="text-[13px] font-medium text-[var(--im-action)] hover:underline"
            onClick={onClose}
          >
            {t("agents.eventSources.actions.close")}
          </button>
        </div>

        {modal.mode === "create" ? (
          <>
            <div className="mt-4 flex flex-col gap-2 rounded-xl border border-[var(--im-tint-border)] bg-[var(--im-tint-surface)] p-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-semibold text-slate-900">
                  {t("agents.eventSources.modal.recommendTitle")}
                </div>
                <p className="mt-0.5 mb-0 text-[12px] text-slate-600">
                  {t("agents.eventSources.modal.recommendDesc")}
                </p>
              </div>
              <button
                type="button"
                data-testid="event-source-modal-chat-assist"
                onClick={onChatAssist}
                className="shrink-0 rounded-lg bg-[var(--im-action)] px-3 py-1.5 text-[12px] font-medium text-white transition hover:opacity-95"
              >
                {t("agents.eventSources.chatAssist")}
              </button>
            </div>

            <div
              className="mt-3.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2"
              role="radiogroup"
              aria-label={t("agents.eventSources.modal.typeGroupLabel")}
            >
              {(["gmail", "webhook"] as const).map(type => {
                const selected = modal.sourceType === type;
                return (
                  <button
                    key={type}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-testid={`event-source-type-${type}`}
                    className={`rounded-xl border p-3 text-left transition ${
                      selected
                        ? "border-[var(--im-action)] bg-[var(--im-tint-surface)]"
                        : "border-slate-200 bg-white hover:border-slate-300"
                    }`}
                    onClick={() => {
                      setAdvancedOpen(false);
                      onSwitchType(type);
                    }}
                  >
                    <div className="text-[13px] font-semibold text-slate-900">
                      {t(`agents.eventSources.type.${type}`)}
                    </div>
                    <div className="mt-1 text-[11px] leading-snug text-slate-500">
                      {t(`agents.eventSources.type.${type}Desc`)}
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="mt-3">
              <button
                type="button"
                data-testid="event-source-type-local_plugin"
                aria-expanded={advancedOpen || modal.sourceType === "local_plugin"}
                onClick={() => {
                  const nextOpen = !advancedOpen || modal.sourceType !== "local_plugin";
                  setAdvancedOpen(nextOpen);
                  if (nextOpen) onSwitchType("local_plugin");
                }}
                className="text-[12px] font-medium text-slate-600 hover:text-slate-900"
              >
                {advancedOpen && modal.sourceType === "local_plugin"
                  ? `▾ ${t("agents.eventSources.modal.advancedManualHide")}`
                  : `▸ ${t("agents.eventSources.modal.advancedManualShow")}`}
              </button>
            </div>
          </>
        ) : (
          <div className="mt-3">
            <span className="rounded-md bg-slate-100 px-2.5 py-1 text-[12px] font-medium text-slate-700">
              {t("agents.eventSources.modal.typeLocked", { type: typeBadgeLabel(modal.sourceType) })}
            </span>
          </div>
        )}

        <div className="mt-4 space-y-3.5">
          {modal.mode === "create" && modal.sourceType === "gmail" && !gmailOAuthConfigured ? (
            <div
              role="note"
              className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[12px] text-amber-900"
            >
              {t("agents.eventSources.banner.gmailNotConfigured")}
            </div>
          ) : null}

          <div>
            <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-display-name">
              {t("agents.eventSources.modal.nameLabel")}
            </label>
            <input
              id="es-display-name"
              type="text"
              maxLength={80}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-[13px] text-slate-900"
              value={modal.displayName}
              onChange={e => onChange(prev => (prev ? { ...prev, displayName: e.target.value } : prev))}
            />
          </div>

          {modal.sourceType === "gmail" ? (
            <>
              <div>
                <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-gmail-interval">
                  {t("agents.eventSources.modal.gmailIntervalLabel")}
                </label>
                <input
                  id="es-gmail-interval"
                  type="number"
                  min={15}
                  max={3600}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-[13px] text-slate-900"
                  value={modal.pollIntervalSeconds}
                  onChange={e => onChange(prev => (prev ? { ...prev, pollIntervalSeconds: e.target.value } : prev))}
                />
                <p className="mt-1 mb-0 text-[11px] text-slate-500">
                  {t("agents.eventSources.modal.gmailIntervalHelp")}
                </p>
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-gmail-keywords">
                  {t("agents.eventSources.modal.gmailKeywordsLabel")}
                </label>
                <input
                  id="es-gmail-keywords"
                  type="text"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-[13px] text-slate-900"
                  value={modal.wakeKeywordsText}
                  onChange={e => onChange(prev => (prev ? { ...prev, wakeKeywordsText: e.target.value } : prev))}
                />
                <p className="mt-1 mb-0 text-[11px] text-slate-500">
                  {t("agents.eventSources.modal.gmailKeywordsHelp")}
                </p>
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-gmail-senders">
                  {t("agents.eventSources.modal.gmailSendersLabel")}
                </label>
                <input
                  id="es-gmail-senders"
                  type="text"
                  placeholder={t("agents.eventSources.modal.gmailSendersPlaceholder")}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-[13px] text-slate-900"
                  value={modal.wakeSendersText}
                  onChange={e => onChange(prev => (prev ? { ...prev, wakeSendersText: e.target.value } : prev))}
                />
              </div>
            </>
          ) : null}

          {modal.sourceType === "webhook" ? (
            <>
              <div>
                <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-webhook-delivery">
                  {t("agents.eventSources.modal.webhookDeliveryLabel")}
                </label>
                <select
                  id="es-webhook-delivery"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-[13px] text-slate-900"
                  value={modal.defaultDelivery}
                  onChange={e =>
                    onChange(prev => (prev ? { ...prev, defaultDelivery: e.target.value as EventDeliveryMode } : prev))
                  }
                >
                  <option value="silent_inbox">{t("agents.eventSources.delivery.defaultSilent")}</option>
                  <option value="immediate_wake">{t("agents.eventSources.delivery.defaultWake")}</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-webhook-override">
                  {t("agents.eventSources.delivery.overrideLabel")}
                </label>
                <select
                  id="es-webhook-override"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-[13px] text-slate-900"
                  value={modal.overrideDelivery}
                  onChange={e =>
                    onChange(prev =>
                      prev ? { ...prev, overrideDelivery: e.target.value as "" | EventDeliveryMode } : prev,
                    )
                  }
                >
                  <option value="">{t("agents.eventSources.delivery.overrideNone")}</option>
                  <option value="silent_inbox">{t("agents.eventSources.delivery.overrideSilent")}</option>
                  <option value="immediate_wake">{t("agents.eventSources.delivery.overrideWake")}</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-webhook-note">
                  {t("agents.eventSources.modal.webhookNoteLabel")}
                </label>
                <input
                  id="es-webhook-note"
                  type="text"
                  placeholder={t("agents.eventSources.modal.webhookNotePlaceholder")}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-[13px] text-slate-900"
                  value={modal.webhookNote}
                  onChange={e => onChange(prev => (prev ? { ...prev, webhookNote: e.target.value } : prev))}
                />
              </div>
            </>
          ) : null}

          {modal.sourceType === "local_plugin" && (modal.mode === "edit" || advancedOpen) ? (
            <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
              {modal.mode === "edit" && modal.managedArtifact ? (
                <>
                  <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12px] text-slate-600">
                    <div className="font-medium text-slate-800">
                      {modal.managedArtifact.runtime} {modal.managedArtifact.entry_filename}
                    </div>
                    <div className="mt-0.5 break-all font-mono text-[11px] text-slate-400">
                      SHA-256: {modal.managedArtifact.artifact_digest.slice(0, 16)}…
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-plugin-interval">
                      {t("agents.eventSources.modal.pollIntervalLabel")}
                    </label>
                    <input
                      id="es-plugin-interval"
                      type="number"
                      min={15}
                      max={3600}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-[13px] text-slate-900"
                      value={modal.pollIntervalSeconds}
                      onChange={e => onChange(prev => (prev ? { ...prev, pollIntervalSeconds: e.target.value } : prev))}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-plugin-note">
                      {t("agents.eventSources.modal.webhookNoteLabel")}
                    </label>
                    <input
                      id="es-plugin-note"
                      type="text"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-[13px] text-slate-900"
                      value={modal.summaryNote}
                      onChange={e => onChange(prev => (prev ? { ...prev, summaryNote: e.target.value } : prev))}
                    />
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-plugin-command">
                      {t("agents.eventSources.modal.pluginCommandLabel")}
                    </label>
                    <input
                      id="es-plugin-command"
                      type="text"
                      placeholder={t("agents.eventSources.modal.pluginCommandPlaceholder")}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-[13px] text-slate-900"
                      value={modal.command}
                      onChange={e => onChange(prev => (prev ? { ...prev, command: e.target.value } : prev))}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-plugin-args">
                      {t("agents.eventSources.modal.pluginArgsLabel")}
                    </label>
                    <textarea
                      id="es-plugin-args"
                      rows={2}
                      placeholder="./poll.mjs"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-[12px] text-slate-900"
                      value={modal.argsText}
                      onChange={e => onChange(prev => (prev ? { ...prev, argsText: e.target.value } : prev))}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-plugin-cwd">
                      {t("agents.eventSources.modal.pluginCwdLabel")}
                    </label>
                    <input
                      id="es-plugin-cwd"
                      type="text"
                      placeholder={t("agents.eventSources.modal.pluginCwdPlaceholder")}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-[13px] text-slate-900"
                      value={modal.cwd}
                      onChange={e => onChange(prev => (prev ? { ...prev, cwd: e.target.value } : prev))}
                    />
                  </div>
                </>
              )}
              {modal.mode === "edit" ? (
                <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-3">
                  <span className="block text-[12px] font-semibold text-slate-700">
                    {t("agents.eventSources.modal.secretModeLabel")}
                  </span>
                  <div className="flex flex-wrap gap-4 text-[12px] text-slate-700">
                    <label className="inline-flex items-center gap-1.5">
                      <input
                        type="radio"
                        name="event-source-secret-mode"
                        checked={modal.secretMode === "keep"}
                        onChange={() => onChange(prev => (prev ? { ...prev, secretMode: "keep" } : prev))}
                      />
                      {t("agents.eventSources.modal.secretKeep")}
                    </label>
                    <label className="inline-flex items-center gap-1.5">
                      <input
                        type="radio"
                        name="event-source-secret-mode"
                        checked={modal.secretMode === "replace"}
                        onChange={() => onChange(prev => (prev ? { ...prev, secretMode: "replace" } : prev))}
                      />
                      {t("agents.eventSources.modal.secretReplace")}
                    </label>
                  </div>
                </div>
              ) : null}
              {modal.mode === "create" || modal.secretMode === "replace" ? (
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-plugin-secret">
                    {t("agents.eventSources.modal.secretLabel")}
                  </label>
                  <textarea
                    id="es-plugin-secret"
                    rows={3}
                    placeholder="API_TOKEN=..."
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-[12px] text-slate-900"
                    value={modal.secretText}
                    onChange={e => onChange(prev => (prev ? { ...prev, secretText: e.target.value } : prev))}
                  />
                  {pluginProtection === "legacy" ? (
                    <p className="mt-1 mb-0 text-xs text-slate-600">{t("app.legacyNodeConnection")}</p>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {modal.sourceType === "gmail" && modal.mode === "create" && gmailOAuthConfigured && gmailProtection === "legacy" ? (
            <p className="m-0 text-xs text-slate-600">{t("app.legacyNodeConnection")}</p>
          ) : null}

          {modalError ? (
            <p role="alert" className="m-0 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
              {modalError}
            </p>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              className="rounded-lg border border-[var(--im-border)] bg-white px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50"
              onClick={onClose}
            >
              {t("agents.eventSources.actions.cancel")}
            </button>
            <button
              type="button"
              disabled={saving}
              data-testid="event-source-modal-submit"
              onClick={() => onSubmit(modal)}
              className="rounded-lg bg-[var(--im-action)] px-4 py-2 text-[13px] font-medium text-white transition hover:opacity-95 disabled:opacity-50"
            >
              {saving
                ? t("agents.eventSources.actions.saving")
                : modal.mode === "create" && modal.sourceType === "gmail" && gmailOAuthConfigured
                  ? t("agents.eventSources.actions.saveAndAuthorize")
                  : t("agents.eventSources.actions.save")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(dialog, document.body) : dialog;
}
