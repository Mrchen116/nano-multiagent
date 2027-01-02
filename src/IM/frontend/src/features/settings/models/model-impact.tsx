import type { ModelService, ServiceModel, SetupStatus } from '../../onboarding/onboarding-api';
import { serializeReasoningEfforts, type ServiceDraft } from './model-service-editor';

type Text = (zh:string,en:string)=>string;
type Choices = Record<string,string>;

/** Compare internal identities. The same upstream ID may appear in multiple services. */
export function modelImpact(data:SetupStatus | undefined, draft:ServiceDraft | null, removing:ModelService | undefined, choices:Choices) {
  const service = removing ?? data?.services.find(s=>s.provider === draft?.provider);
  if (!service || !data?.usage_revision) return null;
  const connectionChanged = draft && (draft.api_key.trim() !== '' ||
    draft.protocol !== service.protocol || draft.base_url.trim() !== (service.base_url ?? ''));
  const retained = (name:string) => draft?.models.find(m=>m.original_name === name);
  const changes = service.models.flatMap(old=>{
    if (!old.name || !old.usage?.length) return [];
    const row = retained(old.name);
    const renamed = row && row.id.trim() !== old.id;
    const capabilitiesChanged = row && (row.max_tokens !== old.max_tokens || row.context_window !== old.context_window ||
      JSON.stringify(row.input) !== JSON.stringify(old.input) ||
      JSON.stringify(serializeReasoningEfforts(row,service.source === 'custom') ?? {}) !== JSON.stringify(old.reasoning_efforts ?? {}));
    if (row && !renamed && !connectionChanged && !capabilitiesChanged) return [];
    const needsTarget = !row && old.usage.some(u=>u.role !== 'system:default' && u.role !== 'system:auto_approval');
    return [{name:old.name,id:old.id,usage:old.usage,row,needsTarget,renamed,connectionChanged}];
  });
  if (!changes.length) return null;
  const targets = data.services.flatMap(s=>s.models.flatMap(model=>{
    if (!model.name) return [];
    const row = s.provider === service.provider ? retained(model.name) : model;
    return row?.id.trim() ? [{name:model.name,label:s.display_name+' · '+row.id.trim()}] : [];
  }));
  const replacements = changes.filter(c=>c.needsTarget).map(({name})=>({from:name,to:choices[name] ?? ''}));
  return {changes,targets,replacements,incomplete:replacements.some(({to})=>!targets.some(t=>t.name === to))};
}

export function ModelUsage({usage,text,change}:{usage:NonNullable<ServiceModel['usage']>;text:Text;change?:string}) {
  const roles: Record<string,string> = {
    main:text('主模型','Primary'), inherited:text('跟随电脑默认','Inherits default'), fallback:text('备用模型','Fallback'),
    worker_default:text('后台默认','Background default'), worker_allowed:text('后台允许范围','Allowed in background'),
    'system:approval':text('指定安全审核','Safety review'), 'system:auto_approval':text('自动安全审核','Automatic safety review'),
    'system:default':text('电脑默认','Computer default'),
  };
  const count = new Set(usage.map(u=>u.agent_id).filter(Boolean)).size;
  const summary = count ? text(count+' 位助手',count+' assistant'+(count === 1 ? '' : 's')) : text('电脑设置','Computer settings');
  return <details className="model-usage">
    <summary>{change && <><b>{change}</b>{' · '}</>}{summary}</summary>
    {usage.map(({agent_id,display_name,role})=><div key={agent_id+role}>{display_name && display_name+' · '}{roles[role] ?? role}</div>)}
  </details>;
}

export function ModelImpact({impact,disabled,text,choose,copy}:{
  impact:NonNullable<ReturnType<typeof modelImpact>>;
  disabled:boolean;
  text:Text;
  choose:(from:string,to:string)=>void;
  copy?:(from:string)=>void;
}) {
  return <section className="model-impact">
    <strong>{text('保存后将同步更新','Changes on save')}</strong>
    {impact.changes.map(({name,id,usage,row,needsTarget,renamed,connectionChanged})=>{
      const change = !row ? text('移除','Remove') : renamed ? row.id.trim() || '…' :
        connectionChanged ? text('更新连接','Update connection') : text('更新模型能力','Update capabilities');
      const target = impact.replacements.find(r=>r.from === name)?.to;
      return <div className="model-impact-item" key={name}>
        <ModelUsage usage={usage} text={text} change={id+' → '+change} />
        {row && renamed && copy && <button type="button" className="model-link" disabled={disabled || !row.id.trim()} onClick={()=>copy(name)}>
          {text('保留原模型，另加一份','Keep original and add a copy')}
        </button>}
        {needsTarget && (impact.targets.length ? <label>
          <span>{text('替换为','Replace with')}</span>
          <select disabled={disabled} aria-label={text('替换 '+id,'Replace '+id)} value={target} onChange={e=>choose(name,e.target.value)}>
            <option value="">{text('选择保留的模型','Choose a retained model')}</option>
            {impact.targets.map(item=><option key={item.name} value={item.name}>{item.label}</option>)}
          </select>
        </label> : <p>{text('请保留此模型，或先添加并保存另一个模型。','Keep this model or add and save another model first.')}</p>)}
      </div>;
    })}
  </section>;
}
