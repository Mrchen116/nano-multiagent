import type { RuntimeEvent, ModelRunProjection } from '@nano/product-contracts';

/** Preserve the runtime's disjoint input/cache accounting at the IM boundary. */
export function tokenUsage(events: RuntimeEvent[], turn: number): Record<string, number> | undefined {
  const answers = events.filter(event => event.type === 'assistant/message' && event.data.turn === turn);
  const answerUsage = answers.map(event => {
    const usage = event.data.usage as Record<string, number> | undefined;
    const stream = event.data.stream as {chunk?: {type?: string; replayState?: {response?: {kind?: string}}}}[] | undefined;
    // The public pi-ai adapter omits zero cache counters; other providers may not report them.
    const pi = stream?.some(item => item.chunk?.type === 'finish' && item.chunk.replayState?.response?.kind === 'pi-ai');
    return usage && pi ? {cacheReadTokens: 0, cacheWriteTokens: 0, ...usage} : usage;
  }).filter((item): item is Record<string, number> => !!item);
  const turnEnd = answerUsage.length ? undefined : events.findLast(event => event.type === 'turn/end' && event.data.turn === turn);
  const turnEndUsage = turnEnd?.data.usage as Record<string, number> | undefined;
  const usage = answerUsage.length ? answerUsage : turnEndUsage ? [turnEndUsage] : [];
  const last = usage.at(-1);
  if (!last) return undefined;
  const prompt = last.inputTokens! + (last.cacheReadTokens ?? 0) + (last.cacheWriteTokens ?? 0);
  const result: Record<string, number> = { context_used: prompt, output: usage.reduce((sum, item) => sum + item.outputTokens!, 0) };
  if (usage.every(item => item.totalTokens !== undefined)) result.total = usage.reduce((sum, item) => sum + item.totalTokens!, 0);
  if (usage.every(item => item.cacheReadTokens !== undefined)) {
    result.cache_read_tokens = usage.reduce((sum, item) => sum + item.cacheReadTokens!, 0);
    result.cache_total_input_tokens = usage.reduce((sum, item) => sum + item.inputTokens! + item.cacheReadTokens! + (item.cacheWriteTokens ?? 0), 0);
  }
  const cutoffSeq = answers.at(-1)?.seq ?? turnEnd?.seq ?? Infinity;
  const context = events.filter(event => event.type === 'request/context' && event.seq <= cutoffSeq).at(-1);
  if (typeof context?.data.contextWindow === 'number') result.context_window = context.data.contextWindow;
  return result;
}

type NativeToolView = {call?: Record<string, unknown>; result?: Record<string, unknown>; childSessionId?: string; delegationKind?: string};

function screenshotProcess(call: RuntimeEvent, state: 'running' | 'completed' | 'failed', result?: RuntimeEvent) {
  if (call.data.name !== 'send_message') return undefined;
  const args = argumentsObject(call.data.arguments);
  // Invalid model arguments are written before schema validation and must also stay private.
  if (args && typeof args === 'object' && !Array.isArray(args)
      && !Object.hasOwn(args, 'raw') && !Object.hasOwn(args, 'local_images') && !Object.hasOwn(args, 'local_files'))
    return undefined;
  const imageCount = Array.isArray(args?.local_images) ? args.local_images.length : undefined;
  const fileCount = Array.isArray(args?.local_files) ? args.local_files.length : undefined;
  const input: Record<string, number> = {
    ...(imageCount !== undefined ? { image_count: imageCount } : {}),
    ...(fileCount !== undefined ? { file_count: fileCount } : {}),
  };
  const summary = imageCount !== undefined && fileCount !== undefined
    ? `Attachment delivery (${imageCount + fileCount})`
    : imageCount !== undefined
      ? `Screenshot delivery (${imageCount})`
      : fileCount !== undefined
        ? `File delivery (${fileCount})`
        : 'Message delivery';
  return {id:typeof call.data.callId === 'string' ? call.data.callId : undefined,
    name:'send_message',status:state,input,detail:undefined,
    output:state === 'failed' ? 'Message delivery failed' : summary,
    ...(result ? {duration_ms:result.time-call.time} : {})};
}

type ComputerFailureCategory =
  | 'approval_denied'
  | 'approval_timed_out'
  | 'approval_required'
  | 'interrupted'
  | 'accessibility_permission_required'
  | 'screen_recording_required'
  | 'window_not_bound'
  | 'background_input_unavailable'
  | 'stale_element'
  | 'browser_unavailable'
  | 'backend_unavailable'
  | 'action_not_permitted'
  | 'timeout'
  | 'backend_error';

function computerFailureCategory(result?: RuntimeEvent): ComputerFailureCategory | undefined {
  if (!result) return undefined;
  const error = result.data.error as { name?: string; code?: string; message?: string } | undefined;
  const message = result.data.message as { content?: { type: string; text?: string }[] } | undefined;
  if (error?.name === 'NanoApprovalDenied') return 'approval_denied';
  if (['ABORTED', 'ABORTED_BEFORE_DISPATCH'].includes(error?.code ?? '')) return 'interrupted';

  const parts: string[] = [];
  if (typeof error?.code === 'string' && error.code.trim()) parts.push(error.code.trim());
  if (typeof error?.message === 'string' && error.message.trim()) parts.push(error.message.trim());
  if (Array.isArray(message?.content)) {
    for (const block of message.content) {
      if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        parts.push(block.text.trim());
      }
    }
  }
  if (!parts.length) return undefined;
  const diagnostic = parts.join('\n').toLowerCase();

  if (diagnostic.includes('[host-security-gate:timed_out]')) return 'approval_timed_out';
  if (diagnostic.includes('[host-security-gate:denied]') || diagnostic.includes('[host-security-gate:rejected]')) return 'approval_denied';
  if (diagnostic.includes('[host-security-gate:fail_closed]')) return 'approval_required';
  if (diagnostic.includes('accessibility permission') || diagnostic.includes('enable accessibility')) return 'accessibility_permission_required';
  if (diagnostic.includes('screen recording permission') || diagnostic.includes('screen_recording')) return 'screen_recording_required';
  if (
    diagnostic.includes('window_not_bound')
    || diagnostic.includes('bind one window first')
    || diagnostic.includes('bind the intended window again')
    || diagnostic.includes('window identity changed')
    || diagnostic.includes('window changed')
    || diagnostic.includes('bind again')
  ) return 'window_not_bound';
  if (diagnostic.includes('background_unavailable') || diagnostic.includes('background input was refused')) return 'background_input_unavailable';
  if (diagnostic.includes('fresh element token') || diagnostic.includes('stale element')) return 'stale_element';
  if (
    diagnostic.includes('re-pair daily chrome')
    || diagnostic.includes('open daily chrome')
    || diagnostic.includes('install chrome or chromium')
    || diagnostic.includes('playwright extension')
    || diagnostic.includes('update chrome')
  ) return 'browser_unavailable';
  if (
    diagnostic.includes('desktop control component is unavailable')
    || diagnostic.includes('desktop mcp connection closed')
    || diagnostic.includes('desktop task has ended')
    || diagnostic.includes('computer backend refused')
    || diagnostic.includes('transport closed')
  ) return 'backend_unavailable';
  if (
    diagnostic.includes('use the browser surface')
    || diagnostic.includes('use the browser or approved shell tools')
    || diagnostic.includes('forbidden in desktop')
    || diagnostic.includes('not permitted in desktop')
    || diagnostic.includes('unsupported or restricted key')
  ) return 'action_not_permitted';
  if (diagnostic.includes('timed out') || diagnostic.includes('timeout') || diagnostic.includes('etimedout')) return 'timeout';
  return 'backend_error';
}

// Computer output can contain clipboard text, form values and account screenshots.
function computerProcess(call:RuntimeEvent, state:'running'|'failed'|'completed', result?:RuntimeEvent) {
  if (call.data.name !== 'computer_use') return;
  const args=argumentsObject(call.data.arguments) ?? {};
  const surface=args.surface==='browser'?'browser':'desktop';
  const action=typeof args.action === 'string' && /^[a-z_]{1,32}$/.test(args.action) ? args.action : 'operation';
  const error = state === 'failed' ? result?.data.error as { name?: string; code?: string } | undefined : undefined;
  const reason = error?.name === 'NanoApprovalDenied'
    ? 'denied'
    : ['ABORTED', 'ABORTED_BEFORE_DISPATCH'].includes(error?.code ?? '')
      ? 'interrupted'
      : undefined;
  const failureCategory = state === 'failed' ? computerFailureCategory(result) : undefined;
  const output = failureCategory ? `${surface} ${action} (failed: ${failureCategory})` : `${surface} ${action} (${state})`;
  return {id:typeof call.data.callId==='string'?call.data.callId:undefined, name:'computer_use',
    input:{surface,action}, ...(reason ? {reason} : {}), status:state, output, detail:undefined,
    ...(result?{duration_ms:result.time-call.time}:{})};
}

function redactAcpEnvUpdates(obj: Record<string, unknown>): Record<string, unknown> {
  const acpWorker = obj.acp_worker;
  if (!acpWorker || typeof acpWorker !== 'object' || Array.isArray(acpWorker)) return obj;
  const workerObj = acpWorker as Record<string, unknown>;
  if (!Array.isArray(workerObj.env_updates)) return obj;
  return {
    ...obj,
    acp_worker: {
      ...workerObj,
      env_updates: workerObj.env_updates.map(entry => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
        const item = entry as Record<string, unknown>;
        return typeof item.value === 'string' ? { ...item, value: '[REDACTED]' } : item;
      }),
    },
  };
}

function redactToolArguments(name: unknown, input: Record<string, unknown>): Record<string, unknown> {
  if (name !== 'node_management') return input;
  if (typeof input.raw === 'string' && input.raw.includes('env_updates')) {
    return { ...input, raw: '[REDACTED]' };
  }
  if (input.raw && typeof input.raw === 'object' && !Array.isArray(input.raw)) {
    return { ...input, raw: redactAcpEnvUpdates(input.raw as Record<string, unknown>) };
  }
  return redactAcpEnvUpdates(input);
}

/** Project durable tool events using their original names and stable call identity. */
export function toolPresentation(event: RuntimeEvent, events: RuntimeEvent[], linkChildren = true) {
  const data = event.data;
  if (event.type === 'tool/call') {
    const safeArgs = redactToolArguments(data.name, argumentsObject(data.arguments));
    return computerProcess(event,'running') ?? screenshotProcess(event, 'running') ?? {
      id: typeof data.callId === 'string' ? data.callId : undefined, name: typeof data.name === 'string' ? data.name : undefined, input: safeArgs, status: 'running', output: toolSummary(data.name, safeArgs, data.nanoToolView as NativeToolView | undefined), detail: {native_view: (data.nanoToolView as NativeToolView | undefined)?.call ?? {card: 'generic'}, native_call: (data.nanoToolView as NativeToolView | undefined)?.call}, ...workflowDetail(data.name,safeArgs),
    };
  }
  if (event.type === 'tool/result') {
    // Replacement timestamps describe context edits, not tool completion; retain append-origin facts.
    if (typeof event.surfaceOp === 'object' && event.surfaceOp?.op === 'replace') return undefined;
    const message = data.message as { toolCallId: string; isError?: boolean; content: { type: string; text?: string }[] };
    const call = events.find(item => item.type === 'tool/call' && item.data.callId === message.toolCallId);
    if (!call) return undefined;
    const computer = computerProcess(call,message.isError?'failed':'completed',event);
    if (computer) return computer;
    const screenshot = screenshotProcess(call, message.isError ? 'failed' : 'completed', event);
    if (screenshot) return screenshot;
    const output = message.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('');
    const view = data.nanoToolView as NativeToolView | undefined;
    let detail: Record<string, unknown> | undefined;
    try { const parsed = JSON.parse(output); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) detail = parsed; } catch { /* Plain native output remains displayable as text. */ }
    const error = data.error as {name?: string; code?: string} | undefined;
    const reason = error?.name === 'NanoApprovalDenied' ? 'denied' : ['ABORTED', 'ABORTED_BEFORE_DISPATCH'].includes(error?.code ?? '') ? 'interrupted' : undefined;
    if (view) detail = {content: output, ...detail, native_view: view.result ?? view.call, native_call: view.call, child_session_id: view.childSessionId, delegation_kind: view.delegationKind};
    else if (!detail) detail = {content: output, native_view: {card: 'generic', content: message.content}};
    if (!linkChildren && detail) delete detail.child_session_id;
    const safeArgs = redactToolArguments(call.data.name, argumentsObject(call.data.arguments));
    return { id: typeof message.toolCallId === 'string' ? message.toolCallId : undefined, name: typeof call.data.name === 'string' ? call.data.name : undefined, input: safeArgs,
      reason, status: message.isError ? 'failed' : 'completed', duration_ms: event.time - call.time,
      output: toolSummary(call.data.name, safeArgs, view, output, message.isError), detail: {...detail, ...(error ? {error} : {})},
      ...workflowDetail(call.data.name,safeArgs,message.content.filter(block=>block.type==='text').map(block=>block.text??'').join(''),message.isError),
    };
  }
  return undefined;
}
/** Preserve the original Bash card summary; command output belongs to its native detail. */
function bashSummary(name: unknown, input: Record<string, unknown>): string | undefined {
  if (name !== 'bash' && name !== 'Bash' && name !== 'commandExecution') return undefined;
  const summary = String(input.description ?? input.toolSummary ?? '').trim()
    || String(input.command ?? input.CommandLine ?? '').split('\n')[0]!;
  return summary.length > 80 ? summary.slice(0, 77) + '...' : summary;
}
/** Extract concise parameter summaries for external CLI (Claude/Codex/Agy/ACP) and Nano host MCP tools when native presenter metadata is absent. */
function structuredArgSummary(name: unknown, input: Record<string, unknown>): string | undefined {
  const firstLine = (value: unknown) => (typeof value === 'string' ? value.split('\n', 1)[0]!.trim() : '');
  const tool = typeof name === 'string' ? name : '';
  if (tool === 'fileChange' && Array.isArray(input.changes)) {
    const paths = input.changes
      .map(item => (item && typeof item === 'object' ? firstLine((item as { path?: unknown }).path) : ''))
      .filter(Boolean);
    if (paths.length > 0) return paths.join(', ');
  }
  if (tool === 'delegate_worker' || tool === 'read_worker') {
    const parts = [firstLine(input.action), firstLine(input.label) || firstLine(input.worker_id), firstLine(input.runtime)].filter(Boolean);
    if (parts.length > 0) return parts.join(' · ');
  }
  if (tool === 'inbox' || tool === 'conversations' || tool === 'threads' || tool === 'read_messages' || tool === 'search_messages' || tool === 'task_graph') {
    const parts = [firstLine(input.action), firstLine(input.query) || firstLine(input.title) || firstLine(input.target) || firstLine(input.graph_id)].filter(Boolean);
    if (parts.length > 0) return parts.join(' ');
  }
  const direct =
    firstLine(input.toolSummary)
    || firstLine(input.command)
    || firstLine(input.CommandLine)
    || firstLine(input.file_path)
    || firstLine(input.Path)
    || firstLine(input.path)
    || (firstLine(input.pattern)
      ? `${firstLine(input.pattern)}${firstLine(input.glob) ? ` (${firstLine(input.glob)})` : ''}`
      : '')
    || firstLine(input.query)
    || firstLine(input.url);
  return direct || undefined;
}
/** Card headers describe the operation; complete results remain in native detail. */
function toolSummary(name: unknown, input: Record<string, unknown>, view?: NativeToolView, output?: string, failed = false): string {
  const bash = bashSummary(name, input); if (bash !== undefined) return bash;
  const result = view?.result, call = view?.call;
  const short = (value: unknown) => typeof value === 'string' ? value.trim() : '';
  let summary = short(result?.title) || short(call?.description) || short(input.description) || short(call?.title)
    || (!view ? structuredArgSummary(name, input) ?? '' : '');
  if (!summary) summary = failed ? 'failed' : output ?? JSON.stringify(input);
  return summary.length > 80 ? summary.slice(0, 77) + '...' : summary;
}
function workflowDetail(name:unknown,input:Record<string,unknown>,output?:string,error?:boolean) {
  if(name!=='workflow')return {};
  const description=String((input.meta as {description?:string}|undefined)?.description??input.name??input.action??'Workflow');
  let result:Record<string,unknown>={};if(output)try{result=JSON.parse(output);}catch{result={error:output};}
  return {output:description,detail:{...result,description,script_preview:input.script??'',source:input.scriptPath??input.name??'inline',...(error?{error:output}:{} )}};
}
export function argumentsObject(raw: unknown): Record<string, unknown> {
  try { return JSON.parse(String(raw)) as Record<string, unknown>; }
  catch { return { raw }; }
}

/** Intermediate failed native turns remain facts but cannot close the product reply. */
export function logicalEvents(events: RuntimeEvent[], runs: ModelRunProjection[], preserveInterruption = false): RuntimeEvent[] {
  const byAttempt = new Map<number, ModelRunProjection>();
  for (const run of runs) for (const attempt of run.attempts) {
    if (!byAttempt.has(attempt.turn)) byAttempt.set(attempt.turn, run);
  }
  return events.flatMap(event => {
    // DSH closes a copied, unfinished parent turn just beyond the inherited
    // prefix. Keep the native cursor, but do not report a child failure.
    if (event.type === 'turn/end' && (event.data.reason as {kind?: string} | undefined)?.kind === 'forked') return [];
    const run = typeof event.data.turn === 'number' ? byAttempt.get(event.data.turn) : undefined;
    if (!run) return [event];
    if (event.type === 'turn/start' && event.data.turn !== run.turn) return [];
    // A cold native observation closes a crashed turn even if no attached
    // Agent has advanced the persisted fallback record since the interruption.
    const interrupted = preserveInterruption && event.type === 'turn/end' && event.data.turn === run.attempts.at(-1)?.turn
      && (event.data.reason as {kind?:string} | undefined)?.kind === 'interrupted';
    if (event.type === 'turn/end' && !interrupted && (run.state !== 'completed' || event.data.turn !== run.attempts.at(-1)?.turn)) return [];
    return [{ ...event, data: { ...event.data, turn: run.turn, ...(event.type === 'turn/end' && !interrupted ? { reason: run.terminal } : {}) } }];
  });
}

/** Request headers are deltas, so an unchanged model carries across native turns. */
export function modelAt(events: RuntimeEvent[], seq: number): string | undefined {
  for (const event of events.filter(event => event.seq <= seq).reverse()) {
    const model = event.type === 'request/header' ? (event.data.header as {config?: {model?: unknown}} | undefined)?.config?.model : event.type === 'request/context' ? event.data.model : undefined;
    if (typeof model === 'string') return model;
  }
  return undefined;
}

/** Explain a retired session choice without changing the conversation's model input. */
export function effortResetText(reset: NonNullable<ModelRunProjection['effortReset']>): string {
  return `当前模型已不支持原推理强度 ${reset.from}，本会话已改用${reset.to ? ' ' + reset.to : '模型默认值'}。`;
}
