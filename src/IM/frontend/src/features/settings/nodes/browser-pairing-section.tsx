import { useCredentialProtection } from '../../node-secrets';
import * as Dialog from "@radix-ui/react-dialog";
import { Check, Chrome, ExternalLink, Monitor, ShieldCheck, X } from "lucide-react";
import type {
  DesktopBrowserActionInput,
  DesktopBrowserActionResponse,
  DesktopBrowserStatus,
  DesktopLocalInspectResponse,
} from "@nano/product-contracts/desktop-local";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { DesktopApiError, manageDesktopLocalBrowser } from "../../../desktop/desktop-api";
import { useDesktopUnsavedForm } from "../../../desktop/use-desktop-unsaved-form";
import { useTranslation } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import { isImeComposing } from "../../chat/ime-guard";
import { manageNodeBrowser, NodeBrowserRequestError } from "../im-settings-api";
import "./browser-pairing-section.css";

function localizeBrowserError(err: unknown, zh: boolean): string {
  const code =
    err instanceof DesktopApiError || err instanceof NodeBrowserRequestError ? err.code : undefined;
  if (code === "invalid_browser_token") {
    return zh
      ? "密钥无效，请从 Playwright 扩展重新复制 Token。"
      : "Invalid key. Copy the token again from the Playwright extension.";
  }
  if (code === "browser_extension_missing") {
    return zh
      ? "请先为所选的 Chrome 个人资料安装或更新 Playwright 扩展。"
      : "Playwright Extension (0.5.0+) is not installed in the selected Chrome profile yet.";
  }
  if (code === "chrome_not_installed") {
    return zh
      ? "未在该电脑检测到 Google Chrome，请先安装 Chrome 158+。"
      : "Google Chrome was not found on this computer. Install Chrome 158+ first.";
  }
  if (code === "invalid_browser_profile") {
    return zh
      ? "请重新选择 Chrome 个人资料。"
      : "Select a Chrome profile again.";
  }
  return zh ? "操作未完成，请检查电脑是否在线后重试。" : "Check that the computer is online and try again.";
}

export interface BrowserPairingSectionProps {
  nodeId?: string;
  computerName?: string;
  online?: boolean;
  disabled?: boolean;
  variant: "desktop-strip" | "drawer" | "agent-callout";
  initialBrowser?: DesktopBrowserStatus;
  localDesktopTransport?: boolean;
  defaultExpanded?: boolean;
}

/** Shared 2-step Daily Chrome guided pairing widget across Crewden Desktop, Web Computer Drawer, and Agent Tool settings. */
export function BrowserPairingSection(props: BrowserPairingSectionProps) {
  if (props.online === false && !props.localDesktopTransport) return null;
  return <BrowserConnection key={props.nodeId} {...props} />;
}

function BrowserConnection({
  nodeId,
  computerName,
  online = true,
  disabled = false,
  variant,
  initialBrowser,
  localDesktopTransport = false,
  defaultExpanded = false,
}: BrowserPairingSectionProps) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const userId = useAuthStore((s) => s.user?.id);
  const client = useQueryClient();
  const fieldId = useId();

  const [setupOpen, setSetupOpen] = useState(Boolean(defaultExpanded) && !disabled);
  const protection=useCredentialProtection(setupOpen && !localDesktopTransport ? nodeId : undefined,'browser');
  const [profile, setProfile] = useState<string>();
  const [action, setAction] = useState<"change" | "disconnect" | null>(null);
  const [browserToken, setBrowserToken] = useState("");
  const [browserError, setBrowserError] = useState<string | null>(null);
  const [waitingExtension, setWaitingExtension] = useState(false);
  const [tokenPageOpened, setTokenPageOpened] = useState(false);
  useDesktopUnsavedForm(Boolean(localDesktopTransport && setupOpen && (browserToken.trim().length > 0 || tokenPageOpened)));
  const tokenInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (disabled) {
      setSetupOpen(false);
    } else if (defaultExpanded) {
      setSetupOpen(true);
    }
  }, [defaultExpanded, disabled]);

  const runAction = (input: DesktopBrowserActionInput): Promise<DesktopBrowserActionResponse> => {
    if (localDesktopTransport) {
      return manageDesktopLocalBrowser(input);
    }
    if (!nodeId) {
      return Promise.reject(new Error("Missing nodeId"));
    }
    return manageNodeBrowser(nodeId, input);
  };

  const remoteStatusQuery = useQuery({
    queryKey: ["node-browser", nodeId],
    queryFn: () => manageNodeBrowser(nodeId!, { action: "status" }).then((r) => r.browser),
    enabled: !localDesktopTransport && Boolean(nodeId) && online,
    retry: false,
    staleTime: 15_000,
  });

  const browser = localDesktopTransport ? initialBrowser : (remoteStatusQuery.data ?? initialBrowser);

  const syncBrowserCache = (nextBrowser: DesktopBrowserStatus) => {
    if (localDesktopTransport) {
      client.setQueryData<DesktopLocalInspectResponse>(
        ["desktop", "local-node", userId],
        (prev) => (prev ? { ...prev, browser: nextBrowser } : prev),
      );
    }
    if (nodeId) {
      client.setQueryData<DesktopBrowserStatus>(["node-browser", nodeId], nextBrowser);
    }
  };

  const browserProfile = profile ?? browser?.paired_profile ?? browser?.selected_profile ?? "Default";
  // Keep Chrome's last-used profile from changing the destination while a key is being copied.
  useEffect(() => {
    if (setupOpen && browser && !profile) setProfile(browserProfile);
  }, [setupOpen, browser, profile, browserProfile]);

  function resetGuide() {
    setBrowserToken("");
    setWaitingExtension(false);
    setTokenPageOpened(false);
    setBrowserError(null);
  }

  function closeDialog() {
    resetGuide();
    setProfile(undefined);
    setAction(null);
    setSetupOpen(false);
  }

  const browserMutation = useMutation({
    mutationFn: (input:DesktopBrowserActionInput) => runAction(input.action==='pair' ? {...input,token:browserToken.trim()} : input),
    onSuccess: (res, vars) => {
      setBrowserError(null);
      syncBrowserCache(res.browser);
      if (vars.action === "open-guide") {
        if (res.opened === "store") {
          setWaitingExtension(true);
          setTokenPageOpened(false);
        } else {
          setWaitingExtension(false);
          setTokenPageOpened(true);
          window.setTimeout(() => tokenInputRef.current?.focus(), 0);
        }
      } else if (vars.action === "pair" || vars.action === "disconnect") {
        closeDialog();
      }
    },
    onError: (err) => setBrowserError(localizeBrowserError(err, zh)),
  });

  const openGuide = browserMutation.mutate;
  useEffect(() => {
    if (!setupOpen || !waitingExtension) return;
    let cancelled = false;
    let timer: number;
    const check = async () => {
      try {
        const res = await runAction({action:"status", profile:browserProfile});
        if (cancelled) return;
        syncBrowserCache(res.browser);
        if (res.browser.extension_installed) {
          setWaitingExtension(false);
          openGuide({action:"open-guide",profile:browserProfile,target:"token"});
          return;
        }
      } catch (err) {
        if (cancelled) return;
        setWaitingExtension(false);
        setBrowserError(localizeBrowserError(err, zh));
        return;
      }
      timer = window.setTimeout(check, 1500);
    };
    timer = window.setTimeout(check, 1500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [browserProfile, localDesktopTransport, nodeId, setupOpen, userId, waitingExtension, openGuide, zh]);

  if (!browser || !browser.supported) return null;

  const selectedInstalled =
    browser.profiles.find((p) => p.profile === browserProfile)?.extension_installed ?? browser.extension_installed;
  const isConnected = browser.state === "paired" || browser.state === "verified";
  const submitPair = () => {
    if (!browserToken.trim() || browserMutation.isPending) return;
    browserMutation.mutate({
      action: "pair",
      profile: browserProfile,
      token: "",
    });
  };

  const containerTestId =
    variant === "desktop-strip"
      ? "desktop-browser-strip"
      : variant === "drawer"
        ? "node-drawer-browser-pairing"
        : "agent-computer-use-browser-callout";

  const setupTestId =
    variant === "desktop-strip"
      ? "desktop-browser-setup"
      : variant === "drawer"
        ? "node-drawer-browser-setup"
        : "agent-browser-setup";

  const pending = browserMutation.isPending;
  const reconnect = browser.state === "reconnect";
  const managing = isConnected && action === null;
  const disconnecting = action === "disconnect";
  const installed = selectedInstalled && !waitingExtension;
  const connect = text("连接 Chrome", "Connect Chrome");
  const status = browser.state === "verified" ? text("已连接", "Connected")
    : browser.state === "paired" ? text("待验证", "Pending verification")
    : reconnect ? text("连接失效", "Connection lost") : text("可选", "Optional");
  const summary = browser.state === "paired"
    ? text("连接已保存，助手首次使用时会自动验证。", "Saved. Your assistant will verify the connection on first use.")
    : isConnected ? text("助手可以使用你已登录的网站。", "Your assistant can use sites you’re signed in to.")
    : reconnect ? text("助手正在使用独立浏览器。重新连接后可使用你已登录的网站。", "Using an isolated browser. Reconnect to use sites you’re signed in to.")
    : text("连接后，助手可以使用你已登录的网站。不连接也能用独立浏览器。", "Connect to use sites you’re signed in to. Otherwise, your assistant uses an isolated browser.");
  const host = computerName || text("这台电脑", "This computer");

  return (
    <Dialog.Root open={setupOpen} onOpenChange={open => {
      if (open) setSetupOpen(true);
      else if (!pending) closeDialog();
    }}>
      <div data-testid={containerTestId} className={`chrome-row ${variant === "desktop-strip" ? "local-browser-strip" : ""}`}>
        <Chrome className="chrome-symbol" size={21} aria-hidden />
        <div className="chrome-copy">
          <div className="chrome-title">
            {text("你的 Chrome", "Your Chrome")}
            <span data-state={browser.state}>{status}</span>
          </div>
          <p>{summary}</p>
        </div>
        <Dialog.Trigger type="button" className="chrome-btn" disabled={disabled}>
          {isConnected ? text("管理", "Manage") : reconnect ? text("重新连接", "Reconnect") : connect}
        </Dialog.Trigger>
      </div>
      <Dialog.Portal>
        <Dialog.Overlay className="chrome-overlay" />
        <Dialog.Content className="chrome-dialog" data-testid={setupTestId}
          onInteractOutside={event => { if (browserToken || pending) event.preventDefault(); }}>
          <header>
            <Dialog.Title>{disconnecting ? text("断开 Chrome 连接？", "Disconnect Chrome?")
              : managing ? text("管理 Chrome 连接", "Manage Chrome connection")
              : isConnected ? text("更换 Chrome 连接", "Change Chrome connection") : connect}</Dialog.Title>
            <Dialog.Close className="chrome-close" disabled={pending} aria-label={text("关闭","Close")}><X size={19}/></Dialog.Close>
          </header>
          <Dialog.Description className="chrome-host">
            <Monitor size={16} aria-hidden />{host}{isConnected && action !== "change" && ` · ${browser.paired_profile ?? browser.selected_profile}`}
          </Dialog.Description>

          {disconnecting ? (
            <p>{text("这台电脑上的所有助手都将无法再使用此连接。它们仍可使用独立浏览器。", "All assistants on this computer will lose access to this connection. They can still use the isolated browser.")}</p>
          ) : (
            <>
              {managing ? <p>{summary}</p> : !browser.chrome_installed ? (
                <p>{text("请先在这台电脑上安装 Chrome 158 或更高版本。", "Install Chrome 158 or later on this computer first.")}</p>
              ) : (
                <>
                  {browser.profiles.length > 1 && (
                    <label className="chrome-field">
                      {text("Chrome 个人资料", "Chrome profile")}
                      <select value={browserProfile} disabled={pending} onChange={event => {
                        resetGuide();
                        setProfile(event.target.value);
                      }}>
                        {browser.profiles.map(item => <option key={item.profile} value={item.profile}>{item.profile}</option>)}
                      </select>
                    </label>
                  )}
                  <div className="chrome-step">
                    {installed ? (
                      <>
                        <span className="chrome-installed"><Check size={15} aria-hidden />{text("已安装 Playwright 扩展", "Playwright extension installed")}</span>
                        <p>{tokenPageOpened
                          ? text("扩展页面已打开。复制 Token，粘贴到下方。", "The extension page is open. Copy the token and paste it below.")
                          : text("从扩展页面复制 Token，粘贴到下方。", "Open the extension page on this computer and copy the token.")}</p>
                      </>
                    ) : (
                      <>
                        <strong>{text("安装 Playwright 扩展", "Install the Playwright extension")}</strong>
                        <p>{waitingExtension
                          ? text("请在 Chrome 中选择「添加至 Chrome」。安装后会自动打开密钥页面。", "Choose “Add to Chrome”. The token page will open after installation.")
                          : text("此扩展让助手能在后台使用你的 Chrome。", "This extension lets your assistant use Chrome in background tabs.")}</p>
                      </>
                    )}
                    <button type="button" className="chrome-btn" disabled={pending} onClick={() => {
                      setBrowserError(null);
                      setWaitingExtension(false);
                      openGuide({action:"open-guide", profile:browserProfile, target:installed ? "token" : "store"});
                    }}>
                      {installed ? tokenPageOpened ? text("重新打开扩展页面", "Reopen extension page") : text("打开扩展页面", "Open extension page")
                        : waitingExtension ? text("重新打开商店", "Reopen store") : text("安装扩展", "Install extension")}
                      <ExternalLink size={14} aria-hidden />
                    </button>
                  </div>
                  {installed && protection === "legacy" && <small className="text-slate-600">{t("app.legacyNodeConnection")}</small>}
                  {installed && <label className="chrome-field" htmlFor={fieldId}>
                    {text("连接密钥","Connection key")}
                    <input ref={tokenInputRef} id={fieldId} type="password" autoComplete="off" spellCheck={false}
                      placeholder={text("粘贴 Token", "Paste token")} value={browserToken} disabled={pending}
                      onKeyDown={event => {
                        if (isImeComposing(event)) return;
                        if (event.key === "Enter") {
                          event.preventDefault();
                          submitPair();
                        }
                      }}
                      onChange={event => { setBrowserToken(event.target.value); setBrowserError(null); }} />
                  </label>}
                  {browser.chrome_running && !browser.chrome_version_ok && <p>{text("升级 Chrome 至 158.0.8127.2 或更高版本，可避免连接时弹出标签页。","Update Chrome to 158.0.8127.2 or later to keep connection tabs in the background.")}</p>}
                </>
              )}
              <div className="chrome-scope">
                <ShieldCheck size={17} aria-hidden />
                <p>{text("授权后，助手可用你的登录身份在后台打开和读取网页、点击、输入和截图。无需登录时也可使用独立浏览器。","Authorized assistants on this computer can open pages in background tabs, read, click, type and take screenshots using your signed-in sessions. They can also use an isolated browser without your sign-ins.")}</p>
              </div>
            </>
          )}
          {browserError && <p role="alert">{browserError}</p>}
          <footer>
            {managing ? (
              <>
                <button type="button" className="chrome-btn danger" onClick={() => setAction("disconnect")}>{text("断开连接","Disconnect")}</button>
                <button type="button" className="chrome-btn" onClick={() => setAction("change")}>{text("更换连接","Change connection")}</button>
              </>
            ) : (
              <>
                <button type="button" className="chrome-btn" disabled={pending} onClick={() => {
                  if (action) { resetGuide(); setProfile(undefined); setAction(null); }
                  else closeDialog();
                }}>{text("取消","Cancel")}</button>
                {disconnecting ? (
                  <button type="button" className="chrome-btn danger" disabled={pending} onClick={() => browserMutation.mutate({action:"disconnect"})}>
                    {text("确认断开","Confirm disconnect")}
                  </button>
                ) : browser.chrome_installed && installed && (
                  <button type="button" className="chrome-btn primary" disabled={pending || !browserToken.trim()} onClick={submitPair}>
                    {pending && browserMutation.variables.action === "pair" ? text("连接中…","Connecting…") : text("连接","Connect")}
                  </button>
                )}
              </>
            )}
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
