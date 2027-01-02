import { useState } from "react";
import type { PaOperationCard } from "@nano/product-contracts/im-personal-http";
import { getCurrentLanguage } from "../i18n";
import { SoloDockerExportDialog } from "../features/settings/remote-access/solo-docker-export-dialog";
import { desktopLan, getDesktopSoloBridgeAssets, getDesktopSoloNetwork, updateDesktopSoloNetwork } from "./desktop-api";
import { isDesktopClient } from "./desktop-context";
import { prepareDesktopHandoff } from "./pa-desktop-handoff";
import { DesktopWorkspaceSwitchDialog } from "./desktop-workspace-switch-dialog";
import { SoloToTeamBridgeDialog } from "./solo-to-team-bridge-dialog";

type Form=Awaited<ReturnType<typeof prepareDesktopHandoff>>;

/** Only the owner's live private card can mount the local confirmation form. */
export function DesktopOperation({card,ready,updated}:{
  card:PaOperationCard; ready:boolean; updated:(card:PaOperationCard)=>void;
}) {
  const [form,setForm]=useState<Form>();
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const zh=getCurrentLanguage()==="zh";
  const local=isDesktopClient();
  async function open() {
    setBusy(true);
    setFailed(false);
    try {
      const next=await prepareDesktopHandoff(card,updated);
      if (next.operation==="desktop.import_models" || next.operation==="desktop.clone_agent") {
        const assets=await getDesktopSoloBridgeAssets();
        if (!assets.solo_initialized || assets.team_node_status.ownership!=="managed_online") throw Error();
      }
      setForm(next);
    } catch { setFailed(true); } finally {setBusy(false);}
  }
  async function network(current:Form) {
    setBusy(true);
    setFailed(false);
    try {
      if (current.operation==="desktop.retry_lan") {
        await current.submit(async()=>{
          await desktopLan.retry();
          const state=await desktopLan.status();
          if (state.error || state.pending) throw Error();
        },()=>({kind:"retried"}));
      } else {
        const enabled=current.operation.startsWith("desktop.enable_");
        const key=current.operation.endsWith("_lan")?"lan_enabled":"tailscale_enabled";
        await current.submit(async()=>{
          await updateDesktopSoloNetwork({[key]:enabled});
          const state=await getDesktopSoloNetwork();
          if (state[key]!==enabled || (key==="tailscale_enabled" && enabled && state.tailscale_error)) throw Error();
        },()=>({kind:"network",enabled}));
      }
      setForm(undefined);
    } catch { setFailed(true); } finally {setBusy(false);}
  }
  if (!local) return null;
  return <div className="mt-3">
    {ready && !form && <button type="button" className="im-btn im-btn-primary" disabled={busy} onClick={()=>void open()}>
      {zh?"在这台电脑继续":"Continue on this computer"}
    </button>}
    {form && (form.operation==="desktop.import_models" || form.operation==="desktop.clone_agent"
      ? <SoloToTeamBridgeDialog open mode={form.operation==="desktop.import_models"?"models":"agents"}
          onClose={()=>setForm(undefined)} onImported={()=>setForm(undefined)}
          handoff={{submit:form.submit,target:form.target,source:form.source}} />
      : form.operation==="desktop.manage_workspaces"
        ? <DesktopWorkspaceSwitchDialog open initialMode="switch" submit={form.submit} onClose={()=>setForm(undefined)} />
      : form.operation==="desktop.export"
        ? <SoloDockerExportDialog open currentUsername={form.username} onClose={()=>setForm(undefined)} submit={form.submit} />
        : ready && <div className="space-y-2">
            <p>{form.target} · {form.node}</p>
            <button className="im-btn im-btn-primary" disabled={busy} onClick={()=>void network(form)}>{card.title}</button>
          </div>)}
    {failed && <p role="alert">{zh?"请检查是否已在指定电脑登录对应团队，以及本机节点是否在线。":"Check the signed-in team and local node on the selected computer."}</p>}
  </div>;
}
