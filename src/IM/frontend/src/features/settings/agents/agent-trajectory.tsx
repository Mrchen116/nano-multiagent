import {bindViewerPort, sendViewerResponse} from './trajectory-frame-port';
import {postViewerHost, viewerFrameMessage, viewerInitialCatalog} from '@nano/product-contracts/window-bridge';
import {trajectoryHttp} from '@nano/product-contracts/im-trajectory-http';
import { desktopQueryPath, desktopRequest } from '@nano/product-contracts/desktop-http';
import { readHttpError } from "../../auth/http-error";
import { AgentExecutionDeletedError, workerRuntimeNames } from "./agent-work-api";
import type { WorkerRuntime } from "./im-agent-config-api";
import { useCallback, useEffect, useRef, useState } from 'react';
import { isDesktopClient } from '../../../desktop/desktop-context';
import { authFetch } from '../../auth/auth-fetch';
import { takePageRead } from '../../auth/page-bootstrap';
import { withBase } from '../../auth/auth-api';
import { useAuthStore } from '../../auth/auth-store';
import { tr } from './agent-work-text';

type Positions = Record<string, { top: number; firstSeq?: number; rowKey?: string; detailTab?: string }>;
interface NavigationTarget { sessionId: string; runId?: string; parentSessionId?: string; label?: string }
class TrajectoryUnsupportedError extends Error {
  constructor(readonly runtime: string | null, readonly runtimeLabel: string | null, message: string) {
    super(message);
  }
}

interface TrajectoryProps { agentId: string; sessionId: string | null; rootSessionId?: string | null; unsupportedRuntime?: string | null; unsupportedRuntimeLabel?: string | null; initialTitle?: string; positions: Positions; onBack(): void; onActiveSessionChange?(sessionId: string, label?: string): void }

function UnsupportedTrajectoryCard({ runtime, runtimeDisplayName, detail, onBack }: { runtime?: string | null; runtimeDisplayName?: string | null; detail?: string | null; onBack(): void }) {
  const runtimeLabel = runtimeDisplayName?.trim()
    || (runtime && runtime in workerRuntimeNames ? workerRuntimeNames[runtime as WorkerRuntime] : runtime?.startsWith("acp:") ? runtime.slice(4) : runtime);
  return (
    <div
      className="im-work-state"
      data-testid="trajectory-unsupported-state"
      role="status"
      style={{
        display: "flex",
        justifyContent: "center",
        alignItems: "center",
        padding: "32px 20px",
      }}
    >
      <div
        style={{
          maxWidth: 460,
          width: "100%",
          padding: "24px 24px 20px",
          borderRadius: 12,
          border: "1px solid var(--im-border, rgba(0, 0, 0, 0.1))",
          background: "var(--im-surface-subtle, rgba(0, 0, 0, 0.02))",
          textAlign: "left",
        }}
      >
        <p style={{ margin: "0 0 8px", fontSize: 15, fontWeight: 600, color: "var(--im-text-primary, inherit)" }}>
          {runtimeLabel
            ? tr(`当前执行由本机外部引擎（${runtimeLabel}）运行，不支持原生轨迹视图`)
            : tr("当前执行由本机外部引擎运行，不支持原生轨迹视图")}
        </p>
        <p style={{ margin: "0 0 16px", fontSize: 13, lineHeight: 1.6, color: "var(--im-text-secondary, rgba(0, 0, 0, 0.65))" }}>
          {detail || tr("可在「工作记录」完整回看每轮唤醒、工具活动摘要与派工关系；若此前曾使用内置引擎，历史内置引擎会话仍可查看原生轨迹。")}
        </p>
        <button type="button" className="im-settings-action" onClick={onBack}>
          {tr("返回工作记录")}
        </button>
      </div>
    </div>
  );
}

/** Identity changes destroy every retained frame, including hidden ancestors. */
export function AgentTrajectory(props: TrajectoryProps) {
  const revision = useAuthStore(state => state.revision);
  const userId = useAuthStore(state => state.user?.id);
  if (!userId) return null;
  if (props.unsupportedRuntime) {
    return <UnsupportedTrajectoryCard runtime={props.unsupportedRuntime} runtimeDisplayName={props.unsupportedRuntimeLabel} onBack={props.onBack} />;
  }
  if (!props.sessionId) return <div className="im-work-state">{tr('暂无可查看的执行')} <button onClick={props.onBack}>{tr('返回工作记录')}</button></div>;
  return <TrajectoryStack key={`${userId}:${revision}:${props.agentId}:${props.rootSessionId}:${props.sessionId}`} {...props} sessionId={props.sessionId} />;
}

function TrajectoryStack({ agentId, sessionId, initialTitle, positions, onBack, onActiveSessionChange }: TrajectoryProps & { sessionId: string }) {
  const [frames, setFrames] = useState<NavigationTarget[]>([{ sessionId, label: initialTitle ?? '当前执行' }]);
  const activeTarget = frames.at(-1)!;
  useEffect(() => { onActiveSessionChange?.(activeTarget.sessionId, activeTarget.label); }, [activeTarget, onActiveSessionChange]);
  const [revoked, setRevoked] = useState(false);
  const invalidate = useCallback(() => setRevoked(true), []);
  const navigate = useCallback((from: NavigationTarget, target: NavigationTarget) => {
    setFrames(current => current.at(-1) === from ? [...current, target] : current);
  }, []);
  if (revoked) return <div className="im-work-state" role="alert">访问资格已失效，轨迹内容已清除 <button onClick={onBack}>返回工作记录</button></div>;
  return <div className="im-native-stack">
    {frames.length > 1 && <div className="im-trajectory-path"><button aria-label="返回发起点" onClick={() => setFrames(current => current.slice(0, -1))}>← 返回发起点</button><nav aria-label="执行来源">{frames.map((item, index) => <span key={index}>{index > 0 && <i aria-hidden="true">›</i>}{(index === 0 ? initialTitle || item.label : item.label) || '子执行'}</span>)}</nav></div>}
    {frames.map((target, index) => <div className="im-trajectory-layer" hidden={index !== frames.length - 1} key={`${index}:${target.sessionId}:${target.runId ?? ''}`}>
      <TrajectoryFrame agentId={agentId} target={target} active={index === frames.length - 1} positions={positions} onBack={onBack} onNavigate={navigate} onRevoked={invalidate} />
    </div>)}
  </div>;
}

/** The parent owns IM credentials; each opaque frame gets only its fixed read channel. */
function TrajectoryFrame({ agentId, target, active, positions, onBack, onNavigate, onRevoked }: {
  agentId: string; target: NavigationTarget; active: boolean; positions: Positions; onBack(): void;
  onNavigate(from: NavigationTarget, target: NavigationTarget): void; onRevoked(): void;
}) {
  const sessionId = target.sessionId;
  const frame = useRef<HTMLIFrameElement>(null);
  const revision = useAuthStore(state => state.revision);
  const userId = useAuthStore(state => state.user?.id);
  const [attempt, setAttempt] = useState(0);
  const automaticRetries = useRef(0);
  const [state, setState] = useState('loading');
  const [message, setMessage] = useState('正在连接节点并读取原生轨迹…');
  const [unsupported, setUnsupported] = useState<{ runtime: string | null; runtimeLabel: string | null; detail: string } | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => { if (frame.current?.contentWindow) postViewerHost(frame.current.contentWindow, {type:'viewer-visibility', active}); }, [active]);
  useEffect(() => {
    if (!sessionId || !userId) return;
    let disposed = false, socket: WebSocket | undefined, port: MessagePort | undefined;
    let iframeReady = false, version: string | undefined, initialized = false, localDirect = false;
    let initialCatalog: typeof viewerInitialCatalog._output | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const positionKey = `${userId}:${revision}:${sessionId}:${target.runId ?? "session"}`;
    const requests = new Set<string>();
    setState('loading'); setMessage('正在连接节点并读取原生轨迹…');
    const readyStatusMessage = () => localDirect ? '本机直读 · 实时更新 · 只读' : '已连接 · 实时更新 · 只读';
    const initialize = () => {
      if (disposed || initialized || !iframeReady || !version || socket?.readyState !== WebSocket.OPEN || !frame.current?.contentWindow) return;
      initialized = true;
      if (localDirect) { setState('ready'); setMessage(readyStatusMessage()); }
      const channel = new MessageChannel(); port = channel.port1;
      bindViewerPort(port, () => socket?.readyState === WebSocket.OPEN, request => {
        requests.add(request.requestId);
        socket!.send(JSON.stringify(request));
      });
      postViewerHost(frame.current.contentWindow, { type: 'nano-trajectory-init', sessionId, targetRunId: target.runId, parentSessionId: target.parentSessionId, active: activeRef.current, version, initialCatalog, language: 'zh', theme: 'light', position: positions[positionKey], assetBase: new URL(withBase(trajectoryHttp.assets.base), location.href).href }, [channel.port2]);
    };
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || disposed) return;
      const parsed = viewerFrameMessage.safeParse(event.data);
      if (!parsed.success) return;
      const data = parsed.data;
      if (data.type === 'viewer-position' && Number.isFinite(data.top)) positions[positionKey] = { top: data.top, firstSeq: data.firstSeq, rowKey: data.rowKey ?? undefined, detailTab: data.detailTab };
      if (data.type === 'nano-trajectory-ready') { iframeReady = true; initialize(); }
      if (data.type === 'viewer-navigate' && initialized && activeRef.current) {
        const run = data.run;
        if (run && typeof run.runId === 'string' && typeof run.sessionId === 'string' && run.parentSessionId === sessionId && run.sessionId !== sessionId) {
          onNavigate(target, { runId: run.runId, sessionId: run.sessionId, parentSessionId: sessionId, label: typeof run.label === 'string' ? run.label : '子执行' });
        }
      }
      if (data.type === 'viewer-status' && socket?.readyState === WebSocket.OPEN) {
        setState(data.state);
        setMessage(data.state === 'ready' ? readyStatusMessage() : data.message || '更新已中断，当前为已加载记录');
      }
    };
    window.addEventListener('message', receive);
    void (async () => {
      let url: URL | undefined;
      if (isDesktopClient()) {
        const prepare = desktopRequest('trajectoryPrepare', { agent_id: agentId, session_id: sessionId });
        const localRes = await authFetch(prepare.path, prepare.init);
        if (localRes.status === 409) {
          const error = await readHttpError(localRes);
          if (error.code === "trajectory_unsupported_for_runtime") {
            throw new TrajectoryUnsupportedError(error.runtime, error.runtimeDisplayName, error.detail);
          }
        }
        if (localRes.status === 410) {
          const error = await readHttpError(localRes);
          if (error.code === "agent_execution_deleted" || error.detail === "agent_execution_deleted") throw new AgentExecutionDeletedError();
        }
        if (localRes.status === 403) {
          const error = await readHttpError(localRes);
          throw new Error(error.detail || '无权访问该执行轨迹');
        }
        if (localRes.ok) {
          const desktopPrepared = prepare.response.parse(await localRes.json());
          if (desktopPrepared.mode === 'local') {
            localDirect = true;
            url = new URL(desktopQueryPath("trajectorySocket", {ticket:desktopPrepared.ticket, agent_id:agentId, session_id:sessionId}), location.href);
            url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
          }
        }
      }
      if (!url) {
        const op = trajectoryHttp.prepare.request({params:{agent_id:agentId},body:{session_id:sessionId}});
        const path = op.path;
        const cached = takePageRead(`${path}?session_id=${encodeURIComponent(sessionId)}`, useAuthStore.getState().accessToken);
        let prepared = cached ? op.decode(await cached.json()) : undefined;
        if (!prepared || !(prepared.expires_at > Date.now())) {
          const response = await authFetch(path, op.init);
          if (response.status === 409) {
            const error = await readHttpError(response);
            if (error.code === "trajectory_unsupported_for_runtime") {
              throw new TrajectoryUnsupportedError(error.runtime, error.runtimeDisplayName, error.detail);
            }
          }
          if (response.status === 410) {
            const error = await readHttpError(response);
            if (error.code === "agent_execution_deleted" || error.detail === "agent_execution_deleted") throw new AgentExecutionDeletedError();
          }
          if (!response.ok) throw new Error(`无法建立轨迹连接 (${response.status})`);
          prepared = op.decode(await response.json());
        }
        const { ticket } = prepared;
        if (disposed) return;
        url = trajectoryHttp.browser.socketUrl(location.href, {ticket,agent_id:agentId,session_id:sessionId},withBase);
      }
      if (disposed) return;
      socket = new WebSocket(url);
      socket.onmessage = event => {
        if (disposed) return;
        const value = JSON.parse(event.data);
        if (value.type === 'ready') { version = value.version; initialCatalog = viewerInitialCatalog.safeParse(value.initialCatalog).data; initialize(); }
        else if (value.type === 'failed') { setState('error'); setMessage(value.message); }
        else {
          if (value.type !== 'trajectory-fragment' || value.final) requests.delete(value.requestId);
          if (port) sendViewerResponse(port,value);
        }
      };
      socket.onclose = event => {
        if (disposed) return;
        initialCatalog = undefined; version = undefined;
        if (port) for (const requestId of requests) sendViewerResponse(port,{ type: 'error', requestId, code: 'trajectory_disconnected', message: event.reason || '更新已中断' });
        requests.clear();
        if (event.code === 1013 && !initialized) {
          // A fresh observer can recover a transient preparation failure without user action.
          // Bound retries because reconnecting cannot repair a persistently stalled runtime.
          if (automaticRetries.current < 2) {
            automaticRetries.current++;
            setState('retrying'); setMessage('正在自动恢复轨迹读取…');
            retryTimer = setTimeout(() => setAttempt(value => value + 1), 1000);
          } else {
            setState('error'); setMessage('自动重试后仍无法读取轨迹，请稍后重试');
          }
        } else if (event.code === 1008 && initialized) { onRevoked(); }
        else { setState(initialized ? 'interrupted' : 'error'); setMessage(previous => event.reason || (initialized ? '更新已中断，当前为已加载记录' : previous)); }
      };
      socket.onerror = () => { if (!disposed) { setState(initialized ? 'interrupted' : 'error'); setMessage('节点连接失败，可返回工作记录或重试'); } };
    })().catch(error => {
      if (disposed) return;
      if (error instanceof TrajectoryUnsupportedError) {
        setUnsupported({ runtime: error.runtime, runtimeLabel: error.runtimeLabel, detail: error.message });
        setState('unsupported');
        return;
      }
      setState('error');
      setMessage(error.message);
    });
    return () => { disposed = true; clearTimeout(retryTimer); window.removeEventListener('message', receive); port?.close(); socket?.close(); };
  }, [agentId, sessionId, revision, userId, attempt, positions, target, onNavigate, onRevoked]);

  if (!sessionId) return <div className="im-work-state">{tr('暂无可查看的执行')} <button onClick={onBack}>{tr('返回工作记录')}</button></div>;
  if (state === 'unsupported') return <UnsupportedTrajectoryCard runtime={unsupported?.runtime} runtimeDisplayName={unsupported?.runtimeLabel} detail={unsupported?.detail} onBack={onBack} />;
  return <div className="im-native-trajectory">
    <div className="im-native-status" role="status"><span>{message}</span>{['error', 'interrupted'].includes(state) && <><button onClick={() => { automaticRetries.current = 0; setAttempt(value => value + 1); }}>{tr('重新读取')}</button><button onClick={onBack}>{tr('返回工作记录')}</button></>}</div>
    <iframe hidden={state === 'error' || state === 'retrying'} key={`${sessionId}:${revision}:${attempt}`} ref={frame} title="DSH 原生执行轨迹" src={withBase(trajectoryHttp.assets.base)} sandbox="allow-scripts" />
  </div>;
}
