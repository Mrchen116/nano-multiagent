import { SetupSheet, type SetupPurpose } from "../settings/agents/setup-sheet";
import { consumerRuntimeDisplayName } from "../settings/nodes/node-runtime-status";
import type { MainAgentRuntime } from "../settings/agents/im-agent-config-api";
import { ExecutionModeField, superWorkerRequirement, type ExecutionMode } from "../settings/agents/execution-mode-field";
import { runtimeLabel, RuntimeFeedback, useRuntimeVerification } from "../settings/agents/runtime-verification";
import type { RuntimeVerification } from "../settings/agents/im-agent-config-api";
import { useAssistantModel } from './assistant-model';
import { useAuthStore } from '../auth/auth-store';
import { setupNode } from '../onboarding/onboarding-api';
import { pendingMainRuntime, PersonalAgentPrivacyNote } from './personal-agent-privacy-note';
import { randomUuid } from "../../random-uuid";
import { AvatarPicker, avatarVariantFor } from "../chat/components/avatar-picker";
import * as Dialog from '@radix-ui/react-dialog';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useSoloWorkspaceState } from '../../desktop/solo-mode';
import { getCurrentLanguage, useTranslation } from '../../i18n';
import { createPersonalAgent, type PersonalAgentState } from './personal-agent-api';
import './personal-agent.css';

export function PersonalAgentDialog({state, nodes, onClose, onCreated}: {
  state: PersonalAgentState;
  nodes: {node_id: string; node_name: string; status: string}[];
  onClose(): void;
  onCreated(conversationId: string): void;
}) {
  useTranslation();
  const zh = getCurrentLanguage() === 'zh', text = (cn:string,en:string) => zh ? cn : en;
  const cache = useQueryClient();
  const { isSoloPersonalOnly: soloMode } = useSoloWorkspaceState();
  const [name,setName] = useState(state.binding?.display_name ?? text('小助理','My assistant'));
  const [nodeId,setNodeId] = useState(nodes.find(n=>n.status==='online')?.node_id ?? nodes[0]?.node_id ?? '');
  const resolvedNodeId = nodeId && nodes.some(n=>n.node_id===nodeId)
    ? nodeId
    : (nodes.find(n=>n.status==='online')?.node_id ?? nodes[0]?.node_id ?? '');
  const [executionMode, setExecutionMode] = useState<ExecutionMode>("native");
  const [scope,setScope] = useState<'team' | 'owner_only'>(soloMode ? 'owner_only' : (state.binding?.collaboration_scope ?? state.creation?.collaboration_scope ?? 'team'));
  const userId = useAuthStore(s => s.user?.id);
  const target = state.binding?.node_id ?? resolvedNodeId;
  const pendingRuntime = pendingMainRuntime(state);
  const setup = useQuery({
    queryKey:['node-setup', userId, target],
    queryFn:()=>setupNode(target,{action:'status'}),
    enabled:!!target && !pendingRuntime && (!state.binding || !!state.creation),
    refetchInterval:query=>query.state.data && !query.state.data.main_runtimes && !query.state.data.models.length ? 2000 : false,
    retry:false,
  });
  const api = useAssistantModel(target, setup.isError ? undefined : setup.data);
  const [sheet, setSheet] = useState<SetupPurpose>();
  const [choice, setChoice] = useState<{node:string; runtime:MainAgentRuntime}>();
  const choose = (runtime:MainAgentRuntime) => setChoice({node:resolvedNodeId,runtime});
  const runtime = pendingRuntime ?? (choice?.node === resolvedNodeId ? choice.runtime : api.runtime);
  const external = (setup.data?.main_runtimes ?? []).filter(item => item.runtime !== 'dsh' && item.ready_for_main);
  const model = runtime === 'dsh' ? api.model : null;
  function manage(purpose:SetupPurpose) {
    if (runtime) choose(runtime);
    setSheet(purpose);
  }
  const online = nodes.some(node => node.node_id === resolvedNodeId && node.status === 'online');
  const probingEngines = online && setup.isSuccess && !setup.data.main_runtimes && !runtime;
  const ready = online && setup.isSuccess && (runtime === 'dsh' ? !!model : external.some(item => item.runtime === runtime));
  const createKey = useRef(randomUuid());
  const [avatar,setAvatar] = useState(() => avatarVariantFor(createKey.current));
  const refresh = () => cache.invalidateQueries({queryKey:['personal-agent']});
  const finish = async (result: PersonalAgentState) => {
    await Promise.all([refresh(),cache.invalidateQueries({queryKey:['chat']}),cache.invalidateQueries({queryKey:['contacts']}),cache.invalidateQueries({queryKey:['public-agents']})]);
    if(result.binding && result.binding.status !== 'pending' && !result.creation) onCreated(result.binding.conversation_id);
  };
  const candidate = {main_runtime:runtime, default_model:model};
  const check = useRuntimeVerification(resolvedNodeId, JSON.stringify([name,scope,executionMode,avatar,state.binding?.binding_id,runtime,model,setup.data?.revision]));
  const create = useMutation({onSettled:()=>check.cancel(),mutationFn:(runtime_verification:RuntimeVerification)=>createPersonalAgent({runtime_verification,request_key:createKey.current,node_id:resolvedNodeId,
    ...candidate,execution_mode:executionMode,display_name:name.trim(),avatar_variant:avatar,collaboration_scope:soloMode ? 'owner_only' : scope}),onSuccess:finish,onError:refresh});
  const recover = useMutation({mutationFn:()=>createPersonalAgent({request_key:state.creation!.request_key,node_id:state.binding!.node_id,display_name:state.binding!.display_name,collaboration_scope:state.creation?.collaboration_scope ?? state.binding?.collaboration_scope}),onSuccess:finish,onError:refresh});
  const errorCode = ((create.error ?? recover.error) as {code?:string} | null)?.code;
  const engineUnavailable = errorCode === 'main_runtime_unavailable';
  const engineHelp = <p className="pa-error" role="alert">
    {text('这台电脑还没有就绪的引擎，请登录电脑上的引擎或', 'Sign in to an engine on this computer or ')}
    <Link to={target ? `/settings/models?node=${encodeURIComponent(target)}` : "/settings/models"}
      onClick={e=>{if(online && !state.binding){e.preventDefault();manage("models");}}}>{text('连接模型服务','connect a model service')}</Link>
  </p>;
  return <Dialog.Root open onOpenChange={open=>{if(!open)onClose();}}><Dialog.Portal><Dialog.Overlay className="pa-dialog-overlay"/><Dialog.Content className="pa-dialog" aria-describedby={!state.binding ? "pa-create-access-notice" : undefined}><Dialog.Title>{state.binding ? text('个人助手','Personal assistant') : text('创建个人助手','Create personal assistant')}</Dialog.Title>

    {!state.binding ? <form onSubmit={e=>{e.preventDefault();recover.reset(); if (ready && !create.isPending && !check.busy) {create.reset(); void check.start(candidate, create.mutate);}}}>
      <label>{text('名字','Name')}<input value={name} onChange={e=>setName(e.target.value)} maxLength={80} required/></label>{!name.trim()&&<p className="pa-error" role="status">{text('请填写助手名字。','Enter a name for your assistant.')}</p>}
      <AvatarPicker personal value={avatar} onChange={setAvatar} disabled={create.isPending} />
      {nodes.length > 1 && <label>{text('工作节点','Node')}<select value={resolvedNodeId} onChange={e=>setNodeId(e.target.value)}>{nodes.map(n=><option key={n.node_id} value={n.node_id}>{n.node_name}{n.status!=='online'?text(' · 离线',' · Offline'):''}</option>)}</select></label>}
      {online && setup.isSuccess && !probingEngines && <>
        {external.length > 0 && <label>{text('执行引擎','Execution engine')}
          <select value={runtime ?? ''} onChange={event=>choose(event.target.value as MainAgentRuntime)}>
            {!!setup.data.models.length && <option value="dsh">{consumerRuntimeDisplayName("dsh",zh)}</option>}
            {external.map(item=><option key={item.runtime} value={item.runtime}>{consumerRuntimeDisplayName(item.runtime,zh,item.display_name)}</option>)}
          </select>
        </label>}
        {model && <label>{text('模型','Model')}<span>{api.field}</span></label>}
        <div className="setup-actions">
          {ready && !engineUnavailable && <button className="setup-action" type="button" disabled={check.busy || create.isPending} onClick={()=>manage("models")}>{text("连接模型服务","Connect a model service")}</button>}
          <button className="setup-action" type="button" disabled={check.busy || create.isPending} onClick={()=>manage("engines")}>{text("配置引擎","Manage engines")}</button>
        </div>
        {sheet && <SetupSheet key={resolvedNodeId} purpose={sheet} onClose={()=>setSheet(undefined)}
          computer={{nodeId:resolvedNodeId,name:nodes.find(n=>n.node_id===resolvedNodeId)?.node_name ?? resolvedNodeId,refresh:()=>setup.refetch({throwOnError:true})}}
          onUse={sheet === "models" ? value=>{choose("dsh");api.select(value);} : undefined}/>}
      </>}
      <ExecutionModeField quickSetup value={executionMode} onChange={mode => {
        if (errorCode === 'invalid_worker_policy') create.reset();
        setExecutionMode(mode);
      }} disabled={create.isPending}/>
      {!soloMode && <div className="pa-scope-field">
        <span className="pa-scope-label">{text('协作范围','Collaboration scope')}</span>
        <div className="pa-scope-segment" role="group" aria-label={text('协作范围','Collaboration scope')}>
          {(['team','owner_only'] as const).map(option => <button key={option} type="button" aria-pressed={scope===option} disabled={create.isPending} onClick={()=>setScope(option)}>
            {option==='team' ? text('团队公开','Team public') : text('私有（仅自己与名下助手）','Private (you & your assistants)')}
          </button>)}
        </div>
        <p className="pa-scope-help">{scope==='owner_only'
          ? text('对团队同事隐藏且不对外收发消息；仍可静默查看你允许的聊天并向你汇报。','Hidden from teammates and never messages externally; still silently observes chats you allow.')
          : text('团队同事可发现并发起协作；创建后随时可在设置中改为私有。','Visible to teammates for collaboration; you can switch to Private anytime in settings.')}</p>
      </div>}
      {target && <PersonalAgentPrivacyNote runtime={runtime} privateScope={soloMode || scope==='owner_only'} soloMode={soloMode} guardrail={setup.data?.guardrail} nodeId={target} returnTo="/chat" onConfigureGuardrailApi={() => manage("review")} onSwitchToPrivate={!create.isPending ? () => setScope('owner_only') : undefined} />}
      <p id="pa-create-access-notice">{text('助手可按需查询你有权查看的已参与聊天。相关资料会由你配置的模型处理。你随时可以排除某个聊天；PA 看过不代表你已读。','Your assistant can look up conversations you participated in and can still access. Your configured model processes relevant information. You can exclude a chat anytime. Assistant activity does not mark messages read for you.')}</p>
      {!nodes.length && <p><Link to="/onboarding">{text('先连接工作节点和模型','Connect a node and model first')}</Link></p>}
      {resolvedNodeId && !online && <p role="status">{text('电脑离线，请先连接或改选其他电脑。','This computer is offline. Reconnect it or choose another computer.')}</p>}
      {online && (setup.isPending || probingEngines) && <p role="status">{text('正在读取可用引擎…','Checking available engines…')}</p>}
      {online && setup.isError && <p className="pa-error" role="alert">{text('无法读取可用引擎。','Could not load available engines. ')}
        <button type="button" onClick={()=>void setup.refetch()}>{text('重试','Retry')}</button>
      </p>}
      {ready && !create.isError && <RuntimeFeedback check={check} onRepair={() => manage(runtime === "dsh" ? "models" : "engines")} intent="create" target={runtimeLabel(candidate,setup.data?.main_runtimes)}/>}
      {recover.isError && !engineUnavailable && <p className="pa-error" role="alert">{text('助手未能完成设置。请确认工作节点在线，再重新创建。','Setup failed. Check that your node is online, then create your assistant again.')}</p>}
      {engineUnavailable || (online && setup.isSuccess && !probingEngines && !ready) ? engineHelp : create.isError && <p className="pa-error" role="alert">{errorCode === 'invalid_worker_policy' ? superWorkerRequirement(zh) : text('尚未确认创建成功。内容已保留，请重试。','Creation has not been confirmed. Your input is preserved; retry.')}</p>}
      <footer><Dialog.Close className="pa-secondary" type="button">{text('稍后','Later')}</Dialog.Close><button className="im-btn im-btn-primary" disabled={!name.trim()||!ready||check.busy||create.isPending}>{create.isPending?text('正在创建…','Creating…'):text('创建个人助手','Create personal assistant')}</button></footer>
    </form> : <>
      {state.binding.status!=='active'&&<p role="status">{text('助手尚未准备完成，创建信息已保留。','Your assistant is not ready; its setup is saved.')}</p>}
      {state.creation && <PersonalAgentPrivacyNote runtime={runtime}
        privateScope={soloMode || (state.creation.collaboration_scope ?? state.binding.collaboration_scope) === 'owner_only'}
        soloMode={soloMode}
        guardrail={setup.data?.guardrail}
        nodeId={target}
        returnTo="/chat" />}
      {engineUnavailable ? engineHelp : recover.isError&&<p className="pa-error" role="alert">{text('操作尚未保存成功，请重试。','The change was not saved. Please retry.')}</p>}
      <footer><Dialog.Close className="pa-secondary" type="button">{state.creation?text('稍后','Later'):text('完成','Done')}</Dialog.Close>{state.creation&&<button className="im-btn im-btn-primary" type="button" disabled={recover.isPending} onClick={()=>recover.mutate()}>{recover.isPending?text('正在准备…','Preparing…'):text('重新准备','Retry setup')}</button>}</footer>
    </>}
  </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
