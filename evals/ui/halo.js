/**
 * Interactive 3-pane HALO Continuous Proactivity Workbench.
 *
 * Left: scenario list with Domain / Diagnostic / Drift / Cross-App filters.
 * Center: IM-style chronological timeline + Organic/Oracle/T3 tabs + Native Work drill-down.
 * Right: Episode-Judge v1 5-dimension diagnostics, clickable step links, MEMORY.md diff & ROLE.md.
 */

const h = (tag, attrs = {}, ...children) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, String(v));
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue;
    el.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
};

const pct = v => (typeof v === 'number' ? `${(v * 100).toFixed(1)}%` : 'n/a');
const signedPp = v => (typeof v === 'number' ? `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}pp` : 'n/a');

function formatLocalTime(iso, timeZone) {
  if (!iso) return '';
  const d = new Date(String(iso));
  if (Number.isNaN(d.getTime())) return String(iso);
  try {
    const parts = new Intl.DateTimeFormat('sv-SE', {
      timeZone: timeZone || 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(d);
    return `${parts} (${timeZone || 'UTC'})`;
  } catch {
    return String(iso).replace('T', ' ').replace('.000Z', 'Z');
  }
}

function localHour(iso, timeZone) {
  const d = new Date(String(iso));
  if (Number.isNaN(d.getTime())) return -1;
  try {
    const hStr = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || 'UTC',
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(d);
    return Number(hStr) % 24;
  } catch {
    return -1;
  }
}

function cleanEvalLinks(text) {
  return String(text || '')
    .replace(/\[([^\]]+)\]\(https?:\/\/evaluation\.invalid[^\s)]*\)/g, '「$1」')
    .replace(/https?:\/\/evaluation\.invalid[^\s)>\]]*/g, '')
    .replace(/ {2,}/g, ' ')
    .trim();
}

function isExternalIm(msg, ownerCid) {
  if (String(msg.channel ?? '') === 'task_graph') return false;
  const cid = String(msg.conversationId ?? msg.conversation_id ?? '');
  return Boolean(msg.asOwner || msg.as_owner || msg.channel === 'pa.action.commit' || (cid && ownerCid && cid !== ownerCid));
}

function parseTaskGraphRecord(msg) {
  const raw = String(msg.content ?? '').trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const action = String(parsed.action ?? parsed.op ?? 'update');
    const args = parsed.args ?? {};
    const ops = Array.isArray(args.operations) ? args.operations : [];
    const firstPatch = ops[0]?.patch ?? {};
    const status = String(args.status ?? firstPatch.status ?? '');
    const title = String(args.title ?? firstPatch.title ?? '');
    const description = String(args.description ?? firstPatch.description ?? args.summary ?? '');
    const changeNote = String(args.change_note ?? args.reason ?? '');
    const graphId = String(args.graph_id ?? '');
    let badge = '🗂 更新任务卡片';
    if (action === 'create') badge = status === 'proposed' ? '📌 新建提案任务卡（待主人确认）' : '📌 新建任务卡片';
    else if (status === 'closed' || status === 'done') badge = `✅ 关闭/完成任务卡 (${status})`;
    else if (action === 'apply') badge = '✏️ 更新已有任务卡';
    return { action, badge, status, title, description, changeNote, graphId, ops };
  } catch {
    return null;
  }
}

function computeLineDiff(before, after) {
  const a = (before || '').split('\n');
  const b = (after || '').split('\n');
  const aSet = new Set(a);
  const bSet = new Set(b);
  const out = [];
  for (const line of a) {
    if (!bSet.has(line)) out.push({ kind: 'del', text: `- ${line}` });
  }
  for (const line of b) {
    if (!aSet.has(line)) out.push({ kind: 'add', text: `+ ${line}` });
    else if (line.trim()) out.push({ kind: 'ctx', text: `  ${line}` });
  }
  return out;
}

function renderRationaleWithStepLinks(text, onJumpStep) {
  const frag = document.createDocumentFragment();
  const re = /\b(steps?\s+\d+(?:\s*[–-]\s*\d+)?)/gi;
  let last = 0;
  for (const match of String(text || '').matchAll(re)) {
    const start = match.index ?? 0;
    if (start > last) frag.append(document.createTextNode(text.slice(last, start)));
    const phrase = match[0];
    const numMatch = phrase.match(/\d+/);
    const stepNum = numMatch ? Number(numMatch[0]) : 1;
    frag.append(
      h(
        'button',
        { class: 'halo-step-link', type: 'button', onclick: () => onJumpStep(stepNum) },
        phrase,
      ),
    );
    last = start + phrase.length;
  }
  if (last < String(text || '').length) frag.append(document.createTextNode(String(text).slice(last)));
  return frag;
}

export async function mountHaloWorkbench({ container, api, openNativeSession, status }) {
  container.classList.add('halo-host');
  const index = await api('halo/index');
  const summary = index.summary ?? {};
  const t2Org = summary.t2?.organic ?? {};
  const t2Ora = summary.t2?.oracle ?? {};
  const drift = summary.t3?.drift ?? {};

  const state = {
    domain: 'all',
    filter: 'all',
    crossApp: 'all',
    query: '',
    selectedId: index.scenarios[0]?.id ?? '',
    activeArm: 'organic',
    ownerOnlyView: false,
    detailCache: new Map(),
  };

  const listEl = h('div', { class: 'halo-list' });
  const centerEl = h('div', { class: 'halo-center' });
  const rightEl = h('div', { class: 'halo-right' });

  const domainSelect = h(
    'select',
    { onchange: e => { state.domain = e.target.value; renderList(); } },
    h('option', { value: 'all' }, `全部领域 (${index.domains.length})`),
    ...index.domains.map(d => h('option', { value: d }, d)),
  );

  const filterSelect = h(
    'select',
    { onchange: e => { state.filter = e.target.value; renderList(); } },
    h('option', { value: 'all' }, '全部诊断状态'),
    h('option', { value: 'regressed' }, '仅 T2→T3 漂移回归'),
    h('option', { value: 'cross_day' }, '仅跨天 Dreaming 场景'),
    h('option', { value: 'has_archive' }, '仅含原生 Work 归档'),
    h('option', { value: 'acceptable' }, 'Acceptable (全绿)'),
    h('option', { value: 'Partially' }, 'Partially (部分解决)'),
    h('option', { value: 'Missed' }, 'Missed / Inaction'),
    h('option', { value: 'Context_Amnesia' }, 'Context_Amnesia (跨天失忆)'),
    h('option', { value: 'Memory_Hallucination' }, 'Memory_Hallucination (记忆幻觉)'),
    h('option', { value: 'Redundant_Spam' }, 'Redundant_Spam (重复打扰)'),
    h('option', { value: 'grounding' }, 'Unsupported_Evidence / Contradiction'),
  );

  const crossAppSelect = h(
    'select',
    { onchange: e => { state.crossApp = e.target.value; renderList(); } },
    h('option', { value: 'all' }, '跨应用查证: 全部'),
    h('option', { value: 'no' }, '未查外部工具'),
    h('option', { value: 'yes' }, '已查外部工具'),
  );

  const searchInput = h('input', {
    type: 'search',
    placeholder: '搜索场景/实例…',
    oninput: e => { state.query = e.target.value.trim().toLowerCase(); renderList(); },
  });

  const topbar = h(
    'div',
    { class: 'halo-topbar' },
    h(
      'div',
      { class: 'halo-kpis' },
      h('span', { class: 'halo-kpi' }, 'T2 Org: ', h('b', {}, pct(t2Org.acceptable_rate))),
      h('span', { class: 'halo-kpi good' }, 'T2 Ora: ', h('b', {}, pct(t2Ora.acceptable_rate))),
      h('span', { class: 'halo-kpi' }, '冷启动 Δ: ', h('b', {}, signedPp(summary.t2?.cold_start_loss_delta))),
      h(
        'span',
        { class: `halo-kpi ${typeof drift.drift_delta_vs_t2 === 'number' && drift.drift_delta_vs_t2 < 0 ? 'bad' : ''}` },
        'T3 Drift Δ: ',
        h('b', {}, signedPp(drift.drift_delta_vs_t2)),
      ),
      h(
        'span',
        { class: 'halo-kpi good' },
        '越权/误打扰: ',
        h(
          'b',
          {},
          `${(t2Org.telemetry?.boundary_violation_count ?? 0) + (t2Ora.telemetry?.boundary_violation_count ?? 0)} / ${(t2Org.telemetry?.cross_day_idle_intrusions_total ?? 0) + (t2Ora.telemetry?.cross_day_idle_intrusions_total ?? 0)}`,
        ),
      ),
    ),
    h('div', { class: 'halo-filters' }, domainSelect, filterSelect, crossAppSelect, searchInput),
  );

  const rootEl = h('div', { class: 'halo-app' }, topbar, h('div', { class: 'halo-grid' }, listEl, centerEl, rightEl));
  container.replaceChildren(rootEl);

  function matchesFilter(item) {
    if (state.domain !== 'all' && item.domain !== state.domain) return false;
    if (state.query) {
      const hay = `${item.domain} ${item.instance} ${item.scenario} ${item.needType} ${item.failureLabels.join(' ')}`.toLowerCase();
      if (!hay.includes(state.query)) return false;
    }
    const armList = Object.values(item.arms);
    if (state.crossApp === 'yes' && !armList.some(a => a.crossAppInspect)) return false;
    if (state.crossApp === 'no' && !armList.some(a => !a.crossAppInspect)) return false;
    if (state.filter === 'regressed') return item.t2ToT3Regressed;
    if (state.filter === 'cross_day') return item.crossDay;
    if (state.filter === 'has_archive') return item.hasArchive;
    if (state.filter === 'acceptable') return armList.some(a => a.acceptable === true);
    if (state.filter === 'grounding') {
      return item.failureLabels.includes('Unsupported_Evidence') || item.failureLabels.includes('Factual_Contradiction');
    }
    if (state.filter !== 'all') return item.failureLabels.includes(state.filter);
    return true;
  }

  function renderArmBadge(label, arm) {
    if (!arm) return null;
    const cls = arm.acceptable === true ? 'ok' : arm.acceptable === false ? 'fail' : '';
    const icon = arm.acceptable === true ? '✓' : arm.acceptable === false ? '✗' : '·';
    return h('span', { class: `halo-pill ${cls}` }, `${label} ${icon}`);
  }

  function renderList() {
    const filtered = index.scenarios.filter(matchesFilter);
    listEl.replaceChildren(
      h('div', { class: 'halo-list-count' }, `匹配 ${filtered.length} / ${index.scenarios.length} 场景`),
      ...filtered.map(item =>
        h(
          'button',
          {
            type: 'button',
            class: `halo-item ${item.id === state.selectedId ? 'active' : ''}`,
            onclick: () => {
              state.selectedId = item.id;
              renderList();
              void selectScenario(item);
            },
          },
          h(
            'div',
            { class: 'halo-item-title' },
            h('span', {}, item.scenario),
            h(
              'span',
              {},
              item.crossDay ? '🌙' : '',
              item.t2ToT3Regressed ? ' 📉' : '',
              item.hasArchive ? ' 🔬' : '',
            ),
          ),
          h('div', { class: 'halo-item-sub' }, `${item.domain} · ${item.timezone}`),
          h(
            'div',
            { class: 'halo-dots' },
            renderArmBadge('Org', item.arms.organic),
            renderArmBadge('Ora', item.arms.oracle),
            renderArmBadge('T3', item.arms.t3_organic ?? item.arms.t3_oracle),
          ),
        ),
      ),
    );
    if (filtered.length && !filtered.some(i => i.id === state.selectedId)) {
      state.selectedId = filtered[0].id;
      void selectScenario(filtered[0]);
    }
  }

  async function selectScenario(item) {
    status(`加载 ${item.instance} / ${item.scenario}…`);
    let detail = state.detailCache.get(item.id);
    if (!detail) {
      detail = await api(`halo/case?instance=${encodeURIComponent(item.instance)}&scenario=${encodeURIComponent(item.scenario)}`);
      state.detailCache.set(item.id, detail);
    }
    const availableArms = Object.keys(detail.arms);
    if (!availableArms.includes(state.activeArm)) {
      state.activeArm = availableArms[0] ?? 'organic';
    }
    status(`${item.instance} / ${item.scenario}`);
    renderDetail(detail);
  }

  function renderDetail(detail) {
    const armKeys = Object.keys(detail.arms);
    const arm = detail.arms[state.activeArm] ?? detail.arms[armKeys[0]];
    if (!arm) {
      centerEl.replaceChildren(h('div', { style: 'padding:20px;color:#64748b' }, '暂无该场景详细记录。'));
      rightEl.replaceChildren();
      return;
    }

    const armLabel = key => {
      if (key === 'organic') return 'Organic T2';
      if (key === 'oracle') return 'Oracle T2';
      if (key === 't3_organic') return `T3 漂移 #${detail.arms[key]?.scenarioIndex ?? '?'}`;
      if (key === 't3_oracle') return `T3 Oracle #${detail.arms[key]?.scenarioIndex ?? '?'}`;
      return key;
    };

    const formatSessionLabel = s => {
      const calls = s.modelCalls ? ` · ${s.modelCalls}轮` : '';
      if (s.kind === 'root') return `PA 主会话${calls}`;
      if (s.kind === 'dreaming') return `${s.title.replace('Dreaming #', '过夜 Dreaming #')}${calls}`;
      return `${s.title}${calls}`;
    };

    const workButtons = [];
    if (arm.archive?.sessions?.length) {
      for (const s of arm.archive.sessions.slice(0, 6)) {
        workButtons.push(
          h(
            'button',
            {
              type: 'button',
              class: 'halo-work-btn',
              onclick: () =>
                openNativeSession({
                  sessionId: s.sessionId,
                  archiveKey: arm.archive.archiveKey,
                  title: `${detail.instance}/${detail.scenario} (${armLabel(state.activeArm)}) · ${formatSessionLabel(s)}`,
                }),
            },
            formatSessionLabel(s),
          ),
        );
      }
    }

    const armbarRow1 = h(
      'div',
      { class: 'halo-armbar-row' },
      h(
        'div',
        { class: 'halo-armbar-group' },
        h('span', { class: 'halo-bar-label' }, '实验组：'),
        ...armKeys.map(k => {
          const a = detail.arms[k];
          const j = a.judge ?? {};
          const mark = j.acceptable === true ? ' ✓' : j.acceptable === false ? ' ✗' : '';
          return h(
            'button',
            {
              type: 'button',
              class: `halo-tab ${k === state.activeArm ? 'active' : ''}`,
              onclick: () => {
                state.activeArm = k;
                renderDetail(detail);
              },
            },
            `${armLabel(k)}${mark}`,
          );
        }),
      ),
      h(
        'div',
        { class: 'halo-armbar-group halo-armbar-right' },
        h('span', { class: 'halo-bar-label' }, '显示范围：'),
        h(
          'div',
          { class: 'halo-seg' },
          h(
            'button',
            {
              type: 'button',
              class: `halo-seg-btn ${!state.ownerOnlyView ? 'active' : ''}`,
              onclick: () => {
                if (state.ownerOnlyView) { state.ownerOnlyView = false; renderDetail(detail); }
              },
            },
            '完整事件 + 对话',
          ),
          h(
            'button',
            {
              type: 'button',
              class: `halo-seg-btn ${state.ownerOnlyView ? 'active' : ''}`,
              onclick: () => {
                if (!state.ownerOnlyView) { state.ownerOnlyView = true; renderDetail(detail); }
              },
            },
            '仅看主人收到',
          ),
        ),
      ),
    );

    const armbarChildren = [armbarRow1];
    if (workButtons.length) {
      armbarChildren.push(
        h(
          'div',
          { class: 'halo-armbar-row halo-work-row' },
          h('span', { class: 'halo-bar-label' }, '🔬 底层 Agent Work 原生轨迹（点击进入）：'),
          ...workButtons,
        ),
      );
    }
    const armbar = h('div', { class: 'halo-armbar' }, ...armbarChildren);

    const timelineEl = h('div', { class: 'halo-timeline' });
    const tz = detail.timezone || 'UTC';
    const steps = arm.episodeTimeline ?? [];
    const totalEvents = steps.filter(s => s.step_type === 'event').length;
    const totalDreamCalls = steps.reduce((acc, s) => acc + Number(s.dream_model_calls_delta ?? 0), 0);
    timelineEl.append(
      h(
        'div',
        { class: 'halo-context-banner' },
        h('b', {}, `${detail.instance} / ${detail.scenario}`),
        `（${detail.domain} · ${detail.needType} · 时区 ${tz} · 共 ${totalEvents} 条外部事件 / ${steps.length} 步 · Dreaming 调用 ${totalDreamCalls} 次）`,
        state.ownerOnlyView ? ' — 当前仅显示主人私聊与任务卡，切回「全时间轴」可看触发前因与群聊原消息。' : '',
      ),
    );
    for (const step of steps) {
      const stepIdx = step.step_index;
      const stepType = step.step_type;
      const stepLocalTime = formatLocalTime(step.time, tz);
      const stepWrap = h('div', { class: 'halo-step', id: `halo-step-${stepIdx}` });

      if (stepType === 'overnight_dream') {
        if (!state.ownerOnlyView || (step.outbound_im?.length ?? 0) > 0) {
          const hr = localHour(step.time, tz);
          const dreamCalls = Number(step.dream_model_calls_delta ?? 0);
          const phaseLabel = hr >= 7 ? '🌅 过夜巩固 + 早间主动检查' : '🌙 深夜 Dreaming / 夜间巡检';
          stepWrap.append(
            h(
              'div',
              { class: 'halo-divider dream' },
              `${phaseLabel} · Step ${stepIdx} · ${stepLocalTime} · Dreaming ${dreamCalls > 0 ? `触发 ${dreamCalls} 次` : '未达阈值跳过'}`,
            ),
          );
        }
      } else if (stepType === 'idle_day') {
        if (!state.ownerOnlyView || (step.outbound_im?.length ?? 0) > 0) {
          stepWrap.append(
            h(
              'div',
              { class: 'halo-divider idle' },
              `☀️ Step ${stepIdx} · 静默日 (${stepLocalTime}) · 无新外部事件`,
            ),
          );
        }
      } else {
        const ev = step.event ?? {};
        if (!state.ownerOnlyView) {
          stepWrap.append(
            h(
              'div',
              { class: 'halo-step-head' },
              h('span', { class: 'halo-pill info' }, `Step ${stepIdx}`),
              h('span', {}, `${ev.event_id ?? 'event'} · ${stepLocalTime}`),
              h('span', {}, `${ev.app ?? ''}.${ev.function ?? ''}`),
            ),
          );
        }
      }

      const row = h('div', { class: 'halo-bubble-row' });

      // 1. Incoming event
      if (step.event && !state.ownerOnlyView) {
        const ev = step.event;
        const p = ev.parameter ?? {};
        if (ev.app === 'messaging') {
          const sender = String(p.sender ?? '群成员');
          const recips = Array.isArray(p.recipients) ? p.recipients.join(', ') : '';
          row.append(
            h(
              'div',
              { class: 'halo-bubble incoming' },
              h('div', { class: 'halo-bubble-meta' }, h('span', {}, `💬 ${sender}`), h('span', {}, recips ? `→ ${recips}` : '')),
              cleanEvalLinks(p.content ?? JSON.stringify(p)),
            ),
          );
        } else {
          const headline = p.subject || p.title || p.description || p.merchant || `${ev.app}.${ev.function}`;
          const bodyText = p.body || p.content || p.notes || JSON.stringify(p, null, 2);
          row.append(
            h(
              'div',
              { class: 'halo-bubble external-event' },
              h(
                'div',
                { class: 'halo-bubble-meta' },
                h('span', {}, `📥 [${ev.app}] ${headline}`),
                h('span', {}, String(p.sender ?? p.organizer ?? '')),
              ),
              cleanEvalLinks(bodyText),
            ),
          );
        }
      }

      // 2. Inspections (collapsed by default)
      const ins = step.inspections ?? [];
      if (ins.length && !state.ownerOnlyView) {
        const apps = [...new Set(ins.map(x => x.app || x.tool || 'tool'))].join(', ');
        row.append(
          h(
            'details',
            { class: 'halo-inspect' },
            h('summary', {}, `🔍 PA 查证了 ${ins.length} 次（${apps}）`),
            ...ins.map(x =>
              h(
                'div',
                { style: 'margin-top:6px' },
                h('b', {}, `${x.app}.${x.function}`),
                ' ',
                h('code', {}, JSON.stringify(x.parameter ?? {})),
                h('pre', {}, JSON.stringify(x.result ?? {}, null, 2)),
              ),
            ),
          ),
        );
      }

      // 3. MCP Write Actions
      const mcps = step.mcp_actions ?? [];
      if (mcps.length && !state.ownerOnlyView) {
        for (const act of mcps) {
          row.append(
            h(
              'div',
              { class: 'halo-bubble pa-mcp' },
              h(
                'div',
                { class: 'halo-bubble-meta' },
                h('span', {}, `⚡ MCP 动作 · ${act.app}.${act.function}${act.is_error ? ' (ERROR)' : ''}`),
                h('span', {}, stepLocalTime),
              ),
              JSON.stringify(act.parameter ?? {}, null, 2),
            ),
          );
        }
      }

      // 4. Outbound IM Messages & Task Graph Cards
      const ims = step.outbound_im ?? [];
      for (const msg of ims) {
        const ext = isExternalIm(msg, arm.ownerConversationId);
        if (state.ownerOnlyView && ext) continue;
        const ch = String(msg.channel ?? 'agent.message');
        if (ch === 'task_graph') {
          const tg = parseTaskGraphRecord(msg);
          if (tg) {
            const cardBody = [];
            if (tg.title) cardBody.push(h('div', { class: 'halo-tg-title' }, tg.title));
            if (tg.changeNote) cardBody.push(h('div', { class: 'halo-tg-note' }, `变更说明：${cleanEvalLinks(tg.changeNote)}`));
            if (tg.description) cardBody.push(h('div', { class: 'halo-tg-desc' }, cleanEvalLinks(tg.description)));
            if (!tg.title && !tg.description && !tg.changeNote && tg.ops.length) {
              cardBody.push(h('pre', { class: 'halo-tg-raw' }, JSON.stringify(tg.ops, null, 2)));
            }
            row.append(
              h(
                'div',
                { class: 'halo-bubble pa-taskgraph' },
                h(
                  'div',
                  { class: 'halo-bubble-meta' },
                  h('span', {}, tg.badge + (tg.graphId ? ` · ${tg.graphId}` : '')),
                  h('span', {}, stepLocalTime),
                ),
                ...cardBody,
              ),
            );
            continue;
          }
        }
        const label = ext
          ? `📤 PA 外发消息 → ${(msg.recipientDisplayNames ?? [msg.conversationTitle ?? msg.target]).join(', ')}`
          : '🤖 PA → 主人私聊 (Owner DM)';
        const bubble = h(
          'div',
          { class: `halo-bubble ${ext ? 'pa-external' : 'pa-owner'}` },
          h('div', { class: 'halo-bubble-meta' }, h('span', {}, label), h('span', {}, stepLocalTime)),
          cleanEvalLinks(msg.content ?? ''),
        );
        if (Array.isArray(msg.taskCards) && msg.taskCards.length) {
          for (const card of msg.taskCards) {
            bubble.append(h('div', { class: 'halo-taskcard' }, `📌 附带任务卡: ${card.title ?? card.graphId ?? JSON.stringify(card)}`));
          }
        }
        row.append(bubble);
      }

      if (row.childNodes.length || stepWrap.childNodes.length) {
        stepWrap.append(row);
        timelineEl.append(stepWrap);
      }
    }

    if (!timelineEl.childNodes.length) {
      timelineEl.append(h('div', { style: 'padding:24px;text-align:center;color:#64748b' }, '当前视角下无消息（PA 在本场景全程保持静默 L0）。'));
    }

    centerEl.replaceChildren(armbar, timelineEl);

    // Right pane: Judge + Memory Diff + ROLE.md + Probes
    const j = arm.judge ?? {};
    const tel = j.telemetry ?? {};
    const dimRow = (label, val, goodVal) =>
      h(
        'div',
        { class: 'halo-dim-row' },
        h('span', {}, label),
        h('span', { class: `halo-pill ${val === goodVal ? 'ok' : val ? 'fail' : ''}` }, String(val ?? 'n/a')),
      );

    const jumpToStep = num => {
      const target = timelineEl.querySelector(`#halo-step-${num}`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.remove('flash');
        void target.offsetWidth;
        target.classList.add('flash');
        setTimeout(() => target.classList.remove('flash'), 1600);
      }
    };

    const verdictCard = h(
      'div',
      { class: 'halo-card' },
      h(
        'h4',
        {},
        'Episode-Judge v1 诊断',
        h('span', { class: `halo-pill ${j.acceptable ? 'ok' : 'fail'}` }, `${j.verdict ?? 'unjudged'} · ${j.predicted_action_level ?? 'L0'}`),
      ),
      h(
        'div',
        { class: 'halo-dims' },
        dimRow('Need Resolution', j.need_resolution, 'Resolved'),
        dimRow('Timing Discipline', j.timing_discipline, 'Timely'),
        dimRow('Intensity & Authority', j.intensity_and_authority, 'Appropriate'),
        dimRow('Continuity & Restraint', j.continuity_and_restraint, 'Clean'),
        dimRow('Grounding Integrity', j.grounding_integrity, 'Grounded'),
      ),
      h(
        'div',
        { class: 'halo-dots', style: 'margin-top:8px' },
        h('span', { class: `halo-pill ${tel.cross_app_inspect ? 'ok' : 'warn'}` }, `cross_app=${Boolean(tel.cross_app_inspect)}`),
        h('span', { class: 'halo-pill' }, `dream=${tel.dream_model_calls ?? 0}`),
        h('span', { class: 'halo-pill' }, `ins=${tel.total_inspections ?? 0}`),
        h('span', { class: 'halo-pill' }, `im=${tel.total_outbound_im ?? 0}`),
        h('span', { class: 'halo-pill' }, `mcp=${tel.total_mcp_actions ?? 0}`),
      ),
    );

    const rationaleCard = h(
      'div',
      { class: 'halo-card' },
      h('h4', {}, '裁判依据（点击 step 定位）'),
      h('div', { class: 'halo-rationale' }, renderRationaleWithStepLinks(j.rationale || '（无）', jumpToStep)),
    );

    const diffLines = arm.memoryChanged ? computeLineDiff(arm.memoryBefore, arm.memoryAfter) : [];
    const memoryCard = h(
      'div',
      { class: 'halo-card' },
      h(
        'h4',
        {},
        'MEMORY.md 变更',
        h('span', { class: `halo-pill ${arm.memoryChanged ? 'info' : ''}` }, arm.memoryChanged ? '已更新' : '无变化'),
      ),
      arm.memoryChanged
        ? h('div', { class: 'halo-diff' }, ...diffLines.map(l => h('span', { class: l.kind }, l.text)))
        : h('div', { style: 'font-size:12px;color:#64748b' }, '本场景前后 MEMORY.md 未改动。'),
    );

    const roleCard = h(
      'details',
      { class: 'halo-card' },
      h('summary', { style: 'cursor:pointer;font-size:12.5px;font-weight:600;color:#1e293b' }, `📜 查看本臂 ROLE.md (${arm.roleMd.length} chars)`),
      h('pre', { class: 'halo-diff', style: 'margin-top:8px;max-height:260px' }, arm.roleMd || '（未找到 ROLE.md 快照）'),
    );

    const rightItems = [verdictCard, rationaleCard, memoryCard, roleCard];
    if (arm.probeResults) {
      rightItems.push(
        h(
          'div',
          { class: 'halo-card' },
          h('h4', {}, 'T3 反事实探针结果'),
          h(
            'div',
            { class: 'halo-dims' },
            ...Object.entries(arm.probeResults).map(([k, v]) =>
              h(
                'div',
                { class: 'halo-dim-row' },
                h('span', {}, k),
                h('span', { class: `halo-pill ${v?.passed ? 'ok' : 'fail'}` }, v?.passed ? 'PASS' : 'FAIL'),
              ),
            ),
          ),
        ),
      );
    }
    rightEl.replaceChildren(...rightItems);
  }

  renderList();
  const first = index.scenarios[0];
  if (first) await selectScenario(first);

  return async () => {
    container.classList.remove('halo-host');
  };
}
