import type { TrajectoryNavigation, useRunNavigation } from './use-run-navigation.ts'
import { runTitle, stateText } from './navigation-model.ts'
import css from './views.module.css'

interface RunScopeProps {
  navigation: TrajectoryNavigation
  state: ReturnType<typeof useRunNavigation>
  openError?: { message?: string } | null
  hasIndexes: boolean
  autoFocus: boolean
  locate: (end: boolean) => void
  refocus: () => void
}

/** Show the selected execution, including missing history and retry controls. */
export function RunScope({ navigation, state, openError, hasIndexes, autoFocus, locate, refocus }: RunScopeProps) {
  const { run } = state
  return <>
    {(run || navigation.initialRunId) && <div className={css.scope} aria-label="本次执行范围">
      <div className={css.scopeTitle}>
        <strong>{run ? runTitle(run) : '本次执行'}</strong>
        {run && <>
          <span>{state.error ? '上次：' : ''}{stateText[run.state]}</span>
          <span>{run.provider === 'fork' ? 'fork · 继承父级上下文' : '普通子 Agent'}</span>
        </>}
      </div>
      {run && <>
        <div className={css.scopeActions}>
          <span>本次范围　#{run.startSeq ?? '未知'} → {run.endSeq === undefined ? '终点未知' : `#${run.endSeq}`}</span>
          <button disabled={state.blocked || !hasIndexes} onClick={() => locate(false)}>定位起点</button>
          <button disabled={state.blocked || run.endSeq === undefined || !hasIndexes} onClick={() => locate(true)}>定位终点</button>
          {!autoFocus && <button onClick={refocus}>聚焦本次范围</button>}
        </div>
        {run.endSeq === undefined && <small>
          {run.state === 'running' ? '仍在运行；' : '结束边界未知；'}开放尾端仅表示最后已知记录 #{navigation.lastSeq() ?? '未知'}。
        </small>}
      </>}
      {navigation.initialRunId && !state.metadataReady && <span role="status">正在核对本次执行关系…</span>}
    </div>}
    {state.error && <div className={css.notice} role="alert">运行信息更新中断：{state.error}。以下状态停留在上次读取。</div>}
    {state.metadataReady && navigation.initialRunId && (!run || run.startSeq === undefined) &&
      <div className={css.notice}>本次关系或起点未记录，展示已知会话历史，不推断范围。</div>}
    {(state.loadError || openError) && <div className={css.notice} role="alert">
      历史读取中断：{state.loadError || openError?.message}
      {state.missingHistory &&
        <button data-retry-range onClick={state.retry} disabled={state.loading}>重新读取完整历史</button>}
    </div>}
    {state.blocked && <div className={css.notice} role="status">正在读取完整会话轨迹…</div>}
  </>
}
