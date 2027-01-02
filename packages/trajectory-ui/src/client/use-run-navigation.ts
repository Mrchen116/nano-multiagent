import { useEffect, useEffectEvent, useMemo, useReducer, useState } from 'react'
import type { TrajectoryRun } from '@nano/product-contracts'
import { verifiedRun } from './navigation-model.ts'

function isTrajectoryRunEqual(left: TrajectoryRun, right: TrajectoryRun): boolean {
  if (Object.is(left, right)) return true
  const leftRecord = left as unknown as Record<string, unknown>
  const rightRecord = right as unknown as Record<string, unknown>
  const leftKeys = Object.keys(leftRecord).filter(key => leftRecord[key] !== undefined)
  const rightKeys = Object.keys(rightRecord).filter(key => rightRecord[key] !== undefined)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every(key => Object.is(leftRecord[key], rightRecord[key]))
}

/**
 * Compare two `TrajectoryRun` lists by value so 2s idle polls do not invalidate layout memoization.
 *
 * Args:
 *   previous: Currently retained run list reference.
 *   next: Freshly polled run list from the viewer bridge.
 *
 * Returns:
 *   True when both lists have identical length, order, and defined field values.
 */
export function areTrajectoryRunsEqual(
  previous: readonly TrajectoryRun[],
  next: readonly TrajectoryRun[],
): boolean {
  if (Object.is(previous, next)) return true
  if (previous.length !== next.length) return false
  for (let index = 0; index < previous.length; index++) {
    const left = previous[index]
    const right = next[index]
    if (left === undefined || right === undefined || !isTrajectoryRunEqual(left, right)) {
      return false
    }
  }
  return true
}

/** Session-scoped, read-only host operations; no transport or execution controls enter the UI. */
export interface TrajectoryNavigation {
  initialRunId?: string
  parentSessionId?: string
  readRuns(signal: AbortSignal): Promise<readonly TrajectoryRun[]>
  firstSeq(): number | undefined
  hasMore(): boolean
  lastSeq(): number | undefined
  loadThrough(seq: number): Promise<unknown>
  isActive(): boolean
  navigate(run: TrajectoryRun): void
}

/** Load the whole session before applying a run selection, including after a resync. */
export function useRunNavigation(navigation: TrajectoryNavigation | undefined, sessionId: string, historyOpen: boolean) {
  const [runs,setRuns] = useState<readonly TrajectoryRun[]>([])
  const [metadataReady,setMetadataReady] = useState(!navigation)
  const [error,setError] = useState('')
  const [loading,setLoading] = useState(false)
  const [loadError,setLoadError] = useState('')
  const [retryCount,retry] = useReducer(value=>value+1,0)
  const initialRunId = navigation?.initialRunId
  const parentSessionId = navigation?.parentSessionId
  const run = useMemo(
    () => verifiedRun(runs, sessionId, initialRunId, parentSessionId),
    [runs, sessionId, initialRunId, parentSessionId],
  )
  // React 19 can render once even for an identical state update. Skip the setters on idle polls.
  const publishRuns = useEffectEvent((next: readonly TrajectoryRun[]) => {
    if (!areTrajectoryRunsEqual(runs, next)) setRuns(next)
    if (!metadataReady) setMetadataReady(true)
    if (error) setError('')
  })
  useEffect(()=>{
    if (!navigation) return
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout>
    const update = async () => {
      if (navigation.isActive()) {
        try {
          const value = await navigation.readRuns(controller.signal)
          if (!controller.signal.aborted) publishRuns(value)
        }
        catch(error) {if(!controller.signal.aborted)setError(error instanceof Error?error.message:String(error))}
      }
      if(!controller.signal.aborted)timer=setTimeout(update,2000)
    }
    void update()
    return ()=>{controller.abort();clearTimeout(timer)}
  },[navigation])
  const missingHistory = Boolean(navigation?.initialRunId && navigation.hasMore())
  useEffect(()=>{
    if (!navigation || !missingHistory) {setLoading(false);setLoadError('');return}
    if (!historyOpen) {setLoading(false);return}
    let gone=false;setLoading(true);setLoadError('')
    // Session paging may resolve on a soft failure: coverage, not resolution, is success.
    void navigation.loadThrough(0).then(()=>{
      if(!gone&&navigation.hasMore())setLoadError('尚未完整加载会话历史，请重试读取。')
    }).catch(error=>{if(!gone)setLoadError(error instanceof Error?error.message:String(error))}).finally(()=>{if(!gone)setLoading(false)})
    return()=>{gone=true}
  },[navigation,missingHistory,historyOpen,retryCount])
  return {runs,run,metadataReady,error,loading,loadError,retry,missingHistory,
    blocked:Boolean(navigation?.initialRunId&&!metadataReady)||missingHistory}
}
