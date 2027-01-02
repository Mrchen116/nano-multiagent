import * as Dialog from "@radix-ui/react-dialog";
import { useIsMobile } from "../../../hooks/use-is-mobile";
import { useTranslation } from "../../../i18n";
import type { AgentConfig, CapabilitySnapshot } from "./im-agent-config-api";
import type { SignatureIntent } from "./agent-signature-field";
import { runtimeLabel } from "./runtime-verification";
import { runtimeDisplayName } from "./worker-policy-field";

/** Compare the two editable versions without exposing wire keys or changing the draft. */
export function AgentSettingsComparison({ latest, draft, capabilities, disabled, onDiscard }: {
  latest: AgentConfig;
  draft: AgentConfig & {signatureIntent?: SignatureIntent};
  capabilities: CapabilitySnapshot;
  disabled: boolean;
  onDiscard: () => void;
}) {
  const mobile = useIsMobile();
  const { i18n, t } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const none = zh ? "无" : "None";
  const inherit = zh ? "跟随默认" : "Use default";
  const rows: [string, string, string][] = [];
  function compare(label: string, value: (config: AgentConfig) => string | null | undefined) {
    const current = value(latest) || none;
    const proposed = value(draft) || none;
    if (current !== proposed) rows.push([label, current, proposed]);
  }
  compare(zh ? "名称" : "Name", c => c.display_name);
  if (draft.signatureIntent || draft.signature_source || latest.signature_source) {
    compare(zh ? "个性签名" : "Signature", c => {
      const intent = c === draft ? draft.signatureIntent : undefined;
      if (intent?.mode === "manual") return intent.text;
      if ((intent?.mode ?? c.signature_source) === "auto") return zh ? "自动更新" : "Automatic updates";
      return c.signature;
    });
  } else {
    compare(zh ? "描述" : "Description", c => c.description);
  }
  compare(zh ? "主引擎与模型" : "Engine and model", c => {
    const label = runtimeLabel(c, capabilities.main_runtimes ?? capabilities.worker_runtimes, capabilities.platform_default_model);
    return c.default_model ? label : label + (zh ? "（跟随默认）" : " (Follow default)");
  });
  compare(zh ? "推理强度" : "Reasoning effort", c => c.reasoning_effort || inherit);
  compare(zh ? "备用模型" : "Fallback models", c => c.model_fallbacks.join(" → "));
  compare(zh ? "权限模式" : "Permission mode", c => c.runtime_mode || c.effective_runtime_mode_label || inherit);
  compare(t("agents.form.behavior.scope"), c =>
    t(`agents.form.behavior.${c.collaboration_scope === "owner_only" ? "ownerOnly" : c.collaboration_scope}`));
  compare(zh ? "执行架构" : "Execution mode", c => c.execution_mode === "native" ? "Native" : "Super");
  compare(zh ? "后台执行引擎" : "Background engines", c => {
    const policy = c.worker_policy;
    if (!policy) return inherit;
    return policy.allowed_runtimes.map(id => {
      const model = policy.runtime_models?.[id];
      const name = runtimeDisplayName(id, zh, capabilities.worker_runtimes);
      const preferred = policy.default_runtime === id ? (zh ? "首选" : "Preferred") : "";
      return [name, preferred, model?.default_model, model?.reasoning_effort, model?.allowed_models?.join(", ")].filter(Boolean).join(" · ");
    }).join("\n");
  });
  compare(zh ? "巡检时间" : "Heartbeat schedule", c => {
    const hours = c.heartbeat?.active_hours;
    return [c.heartbeat?.every, hours?.start, hours?.end, hours?.timezone].filter(Boolean).join(" · ");
  });
  for (const key of new Set([...Object.keys(latest.features ?? {}), ...Object.keys(draft.features ?? {})])) {
    const feature = capabilities.features?.find(f => f.key === key);
    compare(feature ? t(feature.label_i18n, key) : key, c =>
      c.features?.[key] == null ? inherit : c.features[key] ? (zh ? "已开启" : "On") : (zh ? "已关闭" : "Off"));
  }
  // Show only differing permissions. Identical long lists hide the choice that matters.
  for (const field of ["tool_allowlist", "skills"] as const) {
    for (const name of new Set([...latest[field], ...draft[field]])) {
      compare(name, c => (field === "skills" ? !c.skills.includes(name) : c.tool_allowlist.includes(name))
        ? (zh ? "已启用" : "Enabled") : (zh ? "已停用" : "Disabled"));
    }
  }

  return (
    <Dialog.Root>
      <Dialog.Trigger className="im-btn im-btn-muted">{zh ? "查看最新设置" : "View latest settings"}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className={mobile ? "chat-modal-bottom-sheet" : "chat-modal-backdrop"}>
          <Dialog.Content className="chat-modal">
            <header className="chat-modal-header">
              <Dialog.Title>{zh ? "核对设置" : "Review settings"}</Dialog.Title>
              <Dialog.Description>{zh ? "放弃草稿后，将载入最新设置。" : "Discarding your draft loads the latest settings."}</Dialog.Description>
            </header>
            <div className="chat-modal-body">
              <div className="grid grid-cols-2 gap-4 text-xs text-[var(--im-text-muted)]">
                <span>{zh ? "最新设置" : "Latest settings"}</span>
                <span>{zh ? "你的草稿" : "Your draft"}</span>
              </div>
              {rows.map(([label, current, proposed]) => (
                <section key={label} className="border-t border-[var(--im-border)] py-2 text-sm [overflow-wrap:anywhere]">
                  <h3 className="mb-1 text-xs font-medium text-[var(--im-text-muted)]">{label}</h3>
                  <div className="grid grid-cols-2 gap-4 whitespace-pre-wrap">
                    <span>{current}</span><span>{proposed}</span>
                  </div>
                </section>
              ))}
              {!rows.length && <p>{zh ? "可编辑的设置内容相同。" : "Editable settings match."}</p>}
            </div>
            <footer className="chat-modal-footer">
              <Dialog.Close className="chat-modal-btn-ghost" disabled={disabled} onClick={onDiscard}>
                {zh ? "放弃草稿并载入" : "Discard draft and load"}
              </Dialog.Close>
              <Dialog.Close className="chat-modal-btn-primary">{zh ? "保留草稿" : "Keep draft"}</Dialog.Close>
            </footer>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
