import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { desktopActions, desktopProofInput, personalHttp, type DesktopReceipt, type PaOperationCard } from "@nano/product-contracts/im-personal-http";
import { sendImJson } from "../features/auth/auth-fetch";
import { useAuthStore } from "../features/auth/auth-store";
import { getCurrentLanguage } from "../i18n";
import { getDesktopBootContext } from "./desktop-context";
import { getDesktopWorkspaces, inspectDesktopLocalNode, localInspectionScope, STATUS_ONLY_LOCAL_INSPECT_OPTIONS } from "./desktop-api";

export type DesktopSubmit = <T>(run: () => Promise<T>, receipt: (result:T) => DesktopReceipt, workspace?:{key:string;keep:boolean|null}) => Promise<T>;
export const desktopDigest = (value:string) => bytesToHex(sha256(utf8ToBytes(value)));

const contextChanged = () => new Error(getCurrentLanguage() === "zh"
  ? "电脑、团队或登录账号已变化，请重新核对。" : "Computer, team or account changed. Review this request again.");

/** Bind the open form to the signed-in desktop and send only the receipt fields after the local action. */
export async function prepareDesktopHandoff(card:PaOperationCard, completed:(card:PaOperationCard)=>void) {
  const operation=desktopActions.find(name=>name===card.action);
  const owner=useAuthStore.getState().user;
  const boot=getDesktopBootContext();
  const scope=localInspectionScope();
  if (!operation || !owner || !boot || card.status!=="needs_owner") throw contextChanged();
  const [local, teams]=await Promise.all([inspectDesktopLocalNode(STATUS_ONLY_LOCAL_INSPECT_OPTIONS),getDesktopWorkspaces()]);
  const target=teams.items.find(team=>team.is_active && team.storage_key===teams.active_storage_key);
  const source=teams.items.find(team=>team.mode==="solo");
  const importing=operation==="desktop.import_models" || operation==="desktop.clone_agent";
  const generation=local.desktop_proxy_generation;
  if (!target || !generation || !local.node_id || !local.desktop_managed || !local.connected ||
      local.owner_id!==owner.owner_id || local.ownership!=="managed_online" || scope!==localInspectionScope() ||
      (boot.storageKey && target.storage_key!==boot.storageKey) || (operation!=="desktop.manage_workspaces" && (importing ? !source || target.mode==="solo"
        : target.mode!=="solo" || owner.team_role!=="owner"))) throw contextChanged();
  const node_id=local.node_id;
  const params={operation_ref:card.operation_ref};
  const mac=(text:string)=>bytesToHex(hmac(sha256,utf8ToBytes(generation),utf8ToBytes(text)));
  const submit:DesktopSubmit=async(run,receipt,workspace)=>{
    const base={operation,node_id,context_epoch:boot.contextEpoch,
      ...(workspace?{workspace:{tag:mac("workspace:"+workspace.key),keep:workspace.keep}}:{})};
    const proof=(revision:number,ticket?:string)=>mac(
      desktopProofInput(card.operation_ref,{...base,revision},ticket?desktopDigest(ticket):""));
    const now=await inspectDesktopLocalNode(STATUS_ONLY_LOCAL_INSPECT_OPTIONS);
    if (scope!==localInspectionScope() || now.desktop_proxy_generation!==generation || now.node_id!==local.node_id ||
        now.owner_id!==owner.owner_id || !now.connected) throw contextChanged();
    const {ticket,revision}=await sendImJson(personalHttp.claimDesktopOperation.request({
      params,body:{...base,revision:card.revision,proof:proof(card.revision)},
    }));
    if (scope!==localInspectionScope()) throw contextChanged();
    let outcome:DesktopReceipt={kind:"unconfirmed"};
    try {
      const result=await run();
      outcome=receipt(result);
      return result;
    } finally {
      if (scope!==localInspectionScope()) throw contextChanged();
      const updated=await sendImJson(personalHttp.finishDesktopOperation.request({
        params,body:{...base,revision,ticket,proof:proof(revision,ticket),receipt:outcome},
      }));
      if (scope===localInspectionScope()) completed(updated);
    }
  };
  return {submit,node:local.node_name,source:source?.team_name,target:target.team_name,operation,username:owner.username};
}
