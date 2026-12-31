import * as Dialog from "@radix-ui/react-dialog";
import { useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import type { SetupStatus } from "../../onboarding/onboarding-api";
import "../nodes/nodes-page.css";
import "./setup-sheet.css";

const Models = lazy(async () => ({ default: (await import("../models/model-services-panel")).ModelServicesPanel }));
const Engines = lazy(async () => ({ default: (await import("../nodes/node-runtime-settings-section")).NodeRuntimeSettingsSection }));

export interface SetupComputer {
  nodeId: string;
  name: string;
  refresh: () => Promise<unknown>;
}
export type SetupPurpose = "models" | "fallback" | "engines" | "review" | "worker";

interface SetupSheetProps {
  computer: SetupComputer;
  purpose: SetupPurpose;
  onClose: () => void;
  onUse?: (model: string) => void;
  exclude?: string[];
}

/** Keep the calling editor mounted. The service transaction and parent save are independent. */
export function SetupSheet({ computer, purpose, onClose, onUse, exclude }: SetupSheetProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const { nodeId, name } = computer;
  const user = useAuthStore(state => state.user?.id);
  const cache = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [returning, setReturning] = useState(false);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const trigger = useRef(document.activeElement);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const engines = purpose === "engines";
  const heading = engines ? (zh ? "配置引擎" : "Manage engines") : (zh ? "模型服务" : "Model services");
  const locked = busy || returning;
  async function finish(model?: string) {
    if (locked || editing) return;
    setReturning(true);
    setError(false);
    try {
      await computer.refresh();
      if (!mounted.current) return;
      if (model) onUse?.(model);
      onClose();
    } catch {
      setError(true);
    } finally {
      setReturning(false);
    }
  }
  const setup = cache.getQueryData<SetupStatus>(["node-setup", user, nodeId]);
  const models = setup?.models;
  return <Dialog.Root open onOpenChange={open => { if (!open) void finish(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="setup-sheet-dim"/>
      <Dialog.Content ref={setContainer} className="setup-sheet nodes-local-compat" aria-describedby={undefined}
        onSubmit={event => event.stopPropagation()}
        onInteractOutside={event => event.preventDefault()}
        onEscapeKeyDown={event => { if (editing || locked || container?.querySelector('[role="dialog"],[role="listbox"]')) event.preventDefault(); }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          if (trigger.current instanceof HTMLElement) trigger.current.focus({preventScroll:true});
        }}>
        <header className="setup-sheet-header">
          <Dialog.Title>{heading}<small>{name}</small></Dialog.Title>
          {!editing && <button className="im-btn im-btn-muted" type="button" disabled={locked} onClick={() => void finish()}>
            {returning ? (zh ? "刷新中…" : "Refreshing…") : (zh ? "返回" : "Back")}
          </button>}
        </header>
        {error && <p role="alert">{zh ? "未能刷新，请检查电脑连接后重试。" : "Could not refresh. Check the computer and try again."}
          <button type="button" className="setup-action" onClick={onClose}>{zh ? "返回原草稿" : "Return to draft"}</button></p>}
        {saved && !editing && onUse && models && <div className="setup-sheet-use">
          <select className="im-input" aria-label={zh ? "选用模型" : "Use model"} value="" disabled={locked}
            onChange={e => void finish(e.target.value)}>
            <option value="" disabled>{purpose === "fallback" ? (zh ? "选为备用模型…" : "Use as fallback…") : (zh ? "选用模型并返回…" : "Select a model and return…")}</option>
            {models.filter(m => !exclude?.includes(m.model)).map(m => <option key={m.model} value={m.model}>{m.display_name || m.model} · {setup?.services.find(s => s.provider === m.provider)?.display_name ?? m.provider}</option>)}
          </select>
        </div>}
        <Suspense fallback={<p role="status">{zh ? "正在读取…" : "Loading…"}</p>}>
          {engines
            ? <Engines nodeId={nodeId} canManage offline={false} enginesOnly onBusyChange={setBusy}/>
            : <Models embedded node={{node_id:nodeId,node_name:name,alias:null,status:"online"}}
                proxyContainer={container} onEditingChange={setEditing} onConnectionBusy={setBusy} onConnected={() => setSaved(true)}/>}
        </Suspense>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
