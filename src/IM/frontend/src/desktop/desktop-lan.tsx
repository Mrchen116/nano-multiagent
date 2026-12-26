import {createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode} from "react";
import {createPortal} from "react-dom";
import {useQuery} from "@tanstack/react-query";
import {ChevronRight, Monitor, Network, X} from "lucide-react";
import {useTranslation} from "../i18n";
import {copyText} from "../clipboard";
import {useAuthStore} from "../features/auth/auth-store";
import {retryOfflineSessionNow} from "../features/auth/auth-session";
import {retryUserStreamNow} from "../realtime/user-stream";
import {DesktopApiError, desktopLan} from "./desktop-api";
import {getDesktopBootContext, getDesktopStorageKey, updateDesktopBootContext} from "./desktop-context";
import {isLanStorageKey, isPrivateLanOrigin, parseLanAddress} from "./lan-address";
import "../features/chat/components/join-requests-entry.css";
import "./desktop-lan.css";

type Status = Awaited<ReturnType<typeof desktopLan.status>>;
type Mode = "sidebar" | "settings" | "offline" | "workspace";
type Trigger = {button: HTMLButtonElement; mode: Mode};
const Lan = createContext<{status: Status; trigger?: Trigger; toggle: (source: Trigger) => void} | null>(null);

function useText() {
  const {i18n} = useTranslation();
  return (zh: string, en: string) => i18n.language.startsWith("zh") ? zh : en;
}

/** Share a local-only status query and one editable panel across the active workspace. */
export function LanProvider({children}: {children: ReactNode}) {
  const boot = getDesktopBootContext();
  const key = getDesktopStorageKey();
  const user = useAuthStore(s => s.user);
  const solo = key === "solo://local";
  const lanEligible =
    solo ||
    isLanStorageKey(key) ||
    (boot?.workspaceMode === "remote" && isPrivateLanOrigin(boot.imOrigin));
  const query = useQuery({
    queryKey: ["desktop-lan", key, user?.id], queryFn: () => desktopLan.status(),
    enabled: lanEligible, retry: false,
    refetchInterval: solo ? 5000 : false,
  });
  const [trigger, setTrigger] = useState<Trigger>();
  const [draft, setDraft] = useState("");
  const [nodeError, setNodeError] = useState("");
  const status = query.data;
  useLayoutEffect(() => {
    setTrigger(undefined);
    setDraft("");
    setNodeError("");
  }, [key, user?.id]);
  useLayoutEffect(() => setTrigger(undefined), [status?.version, status?.role, status?.current_origin]);
  const toggle = (source: Trigger) => setTrigger(old => old?.button === source.button ? undefined : source);
  return <Lan.Provider value={status && status.role !== "none" ? {status, trigger, toggle} : null}>
    {children}
    {nodeError && <div role="alert" className="im-stream-notice">{nodeError}
      <button className="im-stream-notice-action" onClick={()=>setNodeError("")}>×</button></div>}
    {trigger && status && key && <Panel {...{trigger, status, draft, setDraft, setNodeError}}
      team={user?.team?.name} storageKey={key} close={()=>setTrigger(undefined)}
      refresh={()=>void query.refetch()} />}
  </Lan.Provider>;
}

/** Render the role-specific entry without depending on admission request counts. */
export function LanEntry({mode, onOpen}: {mode: Mode; onOpen?: () => void}) {
  const lan = useContext(Lan);
  const text = useText();
  if (!lan) return null;
  const {status, toggle, trigger} = lan;
  const owner = status.role === "owner";
  if ((mode === "sidebar" || mode === "settings") !== owner) return null;
  const props = {
    type: "button" as const, "aria-expanded": trigger?.mode === mode,
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      toggle({button: event.currentTarget, mode});
      onOpen?.();
    },
  };
  if (mode === "sidebar") return status.pending && status.current_origin && !status.error ?
    <div className="join-req-entry"><button {...props} className="join-req-btn">
      <span className="join-req-icon"><Network size={16}/></span>
      <span className="join-req-label">{text("团队连接地址已变化","Crew address changed")}</span>
      <ChevronRight size={16}/>
    </button></div> : null;
  return <>
    {mode === "offline" && <span>{text("收到管理员发来的新地址？","Received a new address from your admin?")}</span>}
    <button {...props} className="im-stream-notice-action">
      {owner ? text("查看局域网地址与通知","View LAN address and notice") : text("更新连接地址","Update connection address")}
    </button>
  </>;
}

type PanelProps = {
  trigger: Trigger; status: Status; draft: string; setDraft: (value: string) => void;
  storageKey: string; team?: string; close: () => void; refresh: () => void; setNodeError: (message: string) => void;
};
function Panel({trigger, status, draft, setDraft, team, storageKey, close, refresh, setNodeError}: PanelProps) {
  const text = useText();
  const panel = useRef<HTMLDivElement>(null);
  const active = useRef(true);
  const [busy, setBusy] = useState<"working" | "committing" | null>(null);
  const [error, setError] = useState("");
  const [forceReason, setForceReason] = useState<"busy" | "unresponsive" | null>(null);
  const [copied, setCopied] = useState(false);
  const owner = status.role === "owner";
  const name = team || text("当前团队","Current crew");
  const changed = status.pending;
  const title = owner ? changed ? text("团队连接地址已变化","Crew address changed") : text("局域网访问","LAN access")
    : text("更新连接地址","Update connection address");

  useLayoutEffect(() => {
    const el = panel.current!;
    active.current = true;
    const {button, mode} = trigger;
    const position = () => {
      const sidebar = document.querySelector(".chat-sidebar")?.getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      const bar = document.querySelector(".im-stream-notice")?.getBoundingClientRect();
      const top = (bar?.bottom ?? 8) + 8;
      const anchored = mode === "sidebar" || mode === "settings";
      const width = mode === "sidebar" ? rect.width : sidebar ? sidebar.width - 16 : 380;
      el.style.width = Math.min(380,width || 380) + "px";
      el.style.maxHeight = Math.min(520,innerHeight-top-16) + "px";
      el.style.left = Math.max(8,Math.min(anchored ? rect.left : (sidebar?.left ?? 8)+8, innerWidth-el.offsetWidth-16))+"px";
      el.style.top = Math.max(top, Math.min(anchored ? rect.bottom+8 : top, innerHeight-el.offsetHeight-16))+"px";
    };
    const outside = (e: PointerEvent) => {
      if (!el.contains(e.target as Node) && !button.contains(e.target as Node)) close();
    };
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") {e.stopPropagation(); close();} };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(el);
    window.addEventListener("resize", position);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    el.querySelector("button")?.focus({preventScroll:true});
    return () => {
      active.current = false;
      observer.disconnect();
      window.removeEventListener("resize", position);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [trigger]);

  async function run(action: "notice" | "acknowledge" | "retry" | "update" | "force_update") {
    setBusy("working");
    setError("");
    if (action !== "force_update") setForceReason(null);
    setCopied(false);
    try {
      if (action === "notice") {
        const notice = await desktopLan.notice(status.version);
        if (!active.current) return;
        const ok = await copyText(notice.text);
        if (!ok) throw new Error(text("无法复制通知，请重试。", "Could not copy the notice. Please try again."));
        setCopied(true);
      } else if (action === "acknowledge") {
        await desktopLan.acknowledge(status.version);
        if (active.current) close();
      } else if (action === "retry") {
        await desktopLan.retry();
      } else {
        const force = action === "force_update";
        const origin = parseLanAddress(draft);
        if (!origin) throw new Error(text("请粘贴一个包含端口的内网地址或完整通知。","Paste one private IPv4 address with its port, or the entire notice."));
        const {ticket} = await desktopLan.verify(storageKey, origin);
        if (!active.current || getDesktopStorageKey() !== storageKey) return;
        setBusy("committing");
        const result = force
          ? await desktopLan.commit(storageKey, ticket, true)
          : await desktopLan.commit(storageKey, ticket);
        if (getDesktopStorageKey() !== storageKey) return;
        updateDesktopBootContext({imOrigin:origin, lastRemoteImOrigin:origin, contextEpoch:result.context_epoch});
        window.dispatchEvent(new Event("crewden:workspaces-updated"));
        retryOfflineSessionNow();
        retryUserStreamNow();
        setNodeError(result.node_error ?? "");
        setForceReason(null);
        setDraft("");
        close();
      }
    } catch (e) {
      if (e instanceof DesktopApiError) {
        if (e.code === "lan_move_node_busy") {
          setForceReason("busy");
          setError(text(
            "本机设备正在运行任务或更新。你可以等待完成后重试，或强制停止当前任务并更新连接地址。",
            "This computer is running a task or update. Wait for it to finish, or force stop it and update the connection address.",
          ));
          return;
        }
        if (e.code === "lan_move_node_unresponsive") {
          setForceReason("unresponsive");
          setError(text(
            "本机设备暂时无响应，无法确认是否有任务在运行。你可以稍后重试，或强制停止并更新连接地址。",
            "This computer is not responding, so Crewden cannot confirm whether it is idle. Retry later, or force stop it and update the connection address.",
          ));
          return;
        }
        if (e.code === "lan_move_foreign_owner") {
          setForceReason(null);
          setError(text(
            "本机设备归属于其他账号，无法更新此设备的连接地址。",
            "This computer belongs to another account and cannot be relocated from here.",
          ));
          return;
        }
      }
      setForceReason(null);
      setError(e instanceof Error ? e.message : text("操作失败，请重试。","Please try again."));
    } finally {
      setBusy(null);
      if (active.current || action === "acknowledge" || action === "update" || action === "force_update") refresh();
    }
  }

  return createPortal(<div ref={panel} className="join-req-panel lan-panel" role="dialog" aria-label={title}>
    <header className="join-req-panel-head"><h2>{title}</h2>
      <button className="join-req-close" aria-label={text("关闭","Close")} onClick={close}><X size={16}/></button>
    </header>
    {owner ? <>
      <p>{changed ? text(`「${name}」运行在这台电脑上。电脑的内网地址变了，成员可能连不上团队。`,`${name} runs on this computer. Its LAN address changed, so members may be unable to connect.`)
        : text(`其他成员通过这个内网地址连接这台电脑上的「${name}」。`,`Members use this LAN address to connect to ${name} on this computer.`)}</p>
      <div className="lan-address">
        {changed && <>{text("原地址","Previous address")}<code>{status.previous_origin}</code></>}
        {text("当前地址","Current address")}<code>{status.current_origin || text("暂不可用","Unavailable")}</code>
      </div>
      {status.error ? <p role="alert">{status.error}</p> : <p>{text("请通过其他内网渠道把通知发给已有成员，方便他们用新地址重新连接。","Forward the notice to existing members through another internal channel so they can reconnect.")}</p>}
      <div className="lan-actions">
        {status.error ? <button disabled={!!busy} onClick={()=>run("retry")}>{text("重试","Retry")}</button> : <>
          <button className="join-req-approve" disabled={!!busy || !status.current_origin} onClick={()=>run("notice")}>{text("复制通知","Copy notice")}</button>
          {changed && <button disabled={!!busy || !status.current_origin} onClick={()=>run("acknowledge")}>{text("我已通知成员","Members notified")}</button>}
        </>}
      </div>
      {copied && <p role="status">{text("已复制，尚未发送。请自行转发给成员。","Copied, not sent. Please forward it to members.")}</p>}
      {error && <p role="alert">{error}</p>}
    </> : <>
      <p>{text("连接地址用来找到运行团队服务的电脑。","The address locates your crew’s computer. ")}
        <b>{text("只有收到管理员发来的新地址，才需要更新。","Update only when your admin sends a new address. ")}</b>
        {text("没收到时，可以等待重连或联系管理员。","Otherwise, wait for reconnection or contact your admin.")}</p>
      <div className="lan-address"><Monitor size={22}/><div><b>{name}</b> · {text("当前地址","Current address")}<code>{status.current_origin}</code></div></div>
      <label htmlFor="lan-target">{text("管理员提供的新地址","New address from your admin")}</label>
      <input id="lan-target" autoComplete="off" spellCheck={false} disabled={!!busy} value={draft}
        placeholder={text("可直接粘贴整段通知","Paste the entire notice")}
        onChange={e=>{const value=e.target.value;setDraft(/\s/.test(value) ? parseLanAddress(value) ?? value : value);setError("");setForceReason(null);}}/>
      {error && <p role="alert">{error}</p>}
      {forceReason && <div className="lan-force-confirm" role="group" aria-label={text("强制更新连接地址确认","Confirm force address update")}>
        <p>{forceReason === "busy"
          ? text("强制停止会中断本机设备正在运行的任务，然后立即切换到新地址。", "Force stopping will interrupt running tasks on this computer and switch to the new address right away.")
          : text("强制停止会重启本机设备并立即切换到新地址；若后台有任务运行将被中断。", "Force stopping will restart this computer’s node and switch to the new address right away; any running task will be interrupted.")}</p>
        <div className="lan-actions">
          <button type="button" disabled={!!busy} onClick={()=>{setForceReason(null);setError("");}}>
            {text("取消","Cancel")}
          </button>
          <button type="button" className="join-req-approve" disabled={!!busy || !draft.trim()} onClick={()=>run("force_update")}>
            {busy==="committing" ? text("正在强制更新…","Force updating…") : text("强制停止并更新地址","Force stop and update address")}
          </button>
        </div>
      </div>}
      {!forceReason && status.node_running && <p>{text("更新会重启本机节点。有任务运行时，请等任务完成后重试。","Updating restarts the local node. Wait for running tasks to finish.")}</p>}
      {!forceReason && <p>{text("应用会先确认这是原团队，再更新连接。聊天记录和草稿都会保留。","We’ll verify this is the same crew before updating. Chats and drafts stay intact.")}</p>}
      {!forceReason && <div className="lan-actions">
        <button onClick={close} disabled={busy==="committing"}>{text("取消","Cancel")}</button>
        <button className="join-req-approve" disabled={!!busy || !draft.trim()} onClick={()=>run("update")}>
          {busy==="working" ? text("正在验证…","Verifying…") : busy ? text("正在更新…","Updating…") : text("验证并更新","Verify and update")}
        </button>
      </div>}
    </>}
  </div>,document.body);
}
