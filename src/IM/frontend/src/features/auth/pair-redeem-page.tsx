import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { connectDesktopLocalNode } from "../../desktop/desktop-api";
import { getDesktopBootContext, isDesktopClient } from "../../desktop/desktop-context";
import { DesktopServerBar } from "../../desktop/desktop-server-bar";
import { getCurrentLanguage, useTranslation } from "../../i18n";
import { AuthApiError, redeemPairingCode } from "./auth-api";
import { AuthAlert, AuthPageFrame } from "./auth-page-frame";
import { useAuthStore } from "./auth-store";

type PairingFlowPhase = "redeeming" | "binding_node" | "bind_failed" | "done";

interface ActivePairingFlow {
  scopeKey: string;
  contextEpoch: number | null;
  code: string;
  bindDesktopNode: boolean;
  userId: string | null;
  phase: PairingFlowPhase;
  errorMessage: string | null;
}

class RedeemPhaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RedeemPhaseError";
  }
}

// Survives <AccountAvatarDirectory key={user?.id ?? ""}> remounting <RouterProvider>
// right after setSession(session, true) so Phase 2 local-node bind finishes without
// re-submitting the already-consumed one-time pairing code.
let activePairingFlow: ActivePairingFlow | null = null;
const flowListeners = new Set<() => void>();

function notifyFlowListeners(): void {
  flowListeners.forEach((listener) => listener());
}

function setActivePairingFlow(next: ActivePairingFlow | null): void {
  activePairingFlow = next;
  notifyFlowListeners();
}

function subscribePairingFlow(listener: () => void): () => void {
  flowListeners.add(listener);
  return () => {
    flowListeners.delete(listener);
  };
}

function getPairingFlowSnapshot(): ActivePairingFlow | null {
  return activePairingFlow;
}

useAuthStore.subscribe((state, prev) => {
  if (!activePairingFlow) return;
  const userChanged = prev.user?.id !== state.user?.id;
  const modeChanged = prev.sessionMode !== state.sessionMode;
  if (!userChanged && !modeChanged) return;
  if (state.sessionMode === "signed_out" && !state.user) {
    setActivePairingFlow(null);
    return;
  }
  if (activePairingFlow.userId !== null && state.user?.id !== activePairingFlow.userId) {
    setActivePairingFlow(null);
  }
});

/** Clear module-level pairing flow state between isolated tests. */
export function resetPairRedeemFlowForTest(): void {
  setActivePairingFlow(null);
}

function currentPairFlowScopeKey(): string {
  // Key by server origin rather than storageKey because setSession() upgrades a remote
  // LAN storageKey from origin -> `lan://<id>` right before AccountAvatarDirectory remounts.
  return (
    getDesktopBootContext()?.imOrigin ??
    (typeof window !== "undefined" ? window.location.origin : "")
  );
}

function currentPairFlowContextEpoch(): number | null {
  return getDesktopBootContext()?.contextEpoch ?? null;
}

function extractInitialCode(hash: string, searchParams: URLSearchParams): string {
  const hashClean = hash.startsWith("#") ? hash.slice(1) : hash;
  const hashParams = new URLSearchParams(hashClean);
  return (hashParams.get("code") ?? searchParams.get("code") ?? "").trim();
}

function buildCleanedPairPath(pathname: string, search: string, hash: string): string {
  const nextSearch = new URLSearchParams(search);
  nextSearch.delete("code");
  const searchStr = nextSearch.toString();

  let hashStr = "";
  const hashClean = hash.startsWith("#") ? hash.slice(1) : hash;
  if (hashClean) {
    const hashParams = new URLSearchParams(hashClean);
    if (hashParams.has("code")) {
      hashParams.delete("code");
      hashStr = hashParams.toString();
    } else {
      hashStr = hashClean;
    }
  }
  return `${pathname}${searchStr ? `?${searchStr}` : ""}${hashStr ? `#${hashStr}` : ""}`;
}

function stripPairingCodeFromBrowserUrl(cleanPath: string): void {
  if (typeof window === "undefined") return;
  try {
    window.history.replaceState(null, "", cleanPath);
  } catch {
    // Ignore history restrictions in sandboxed environments.
  }
}

function formatRedeemErrorMessage(err: unknown): string {
  const zh = getCurrentLanguage() === "zh";
  const text = (cn: string, en: string) => (zh ? cn : en);
  if (err instanceof AuthApiError) {
    if (err.code === "pairing_code_consumed") {
      return text(
        "该一次性配对码已被使用，请在主电脑的「多设备与远程连接」中重新生成。",
        "This one-time pairing code has already been used. Generate a new one under Multi-device & remote on your host computer.",
      );
    }
    if (err.code === "pairing_code_expired" || err.status === 410) {
      return text(
        "该配对码已超过 10 分钟有效期，请在主电脑上重新生成。",
        "This pairing code has expired (10-minute limit). Generate a new one on your host computer.",
      );
    }
    if (err.code === "pairing_code_kind_mismatch") {
      return text(
        "该配对码仅用于连接其他节点，请在手机配对时点击「添加我的手机」生成配对码。",
        "This code is for pairing an execution node. Click \"Add phone\" on your host computer to pair this device.",
      );
    }
    if (err.code === "solo_mode_required" || err.status === 403) {
      return text(
        "当前服务不支持本机团队免密配对，请使用账号密码或团队邀请链接登录。",
        "Passwordless pairing is only supported on personal Solo workspaces. Sign in with your account or invite link.",
      );
    }
    if (
      err.code === "pairing_code_invalid" ||
      err.status === 400 ||
      err.status === 401 ||
      err.status === 404 ||
      err.status === 409
    ) {
      return text(
        "配对码无效、已过期或已被使用，请在主电脑上重新生成。",
        "This pairing code is invalid, expired, or already used. Generate a new one on your host computer.",
      );
    }
    if (err.status === 429) {
      return text("尝试过于频繁，请稍后再试。", "Too many attempts. Please wait a moment and try again.");
    }
    return err.detail;
  }
  return err instanceof Error
    ? err.message
    : text("配对连接失败，请重试。", "Pairing failed. Please try again.");
}

function formatBindErrorMessage(err: unknown): string {
  const zh = getCurrentLanguage() === "zh";
  const text = (cn: string, en: string) => (zh ? cn : en);
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  return text(
    "本机节点连接失败，请检查本机服务状态后重试。",
    "Failed to connect the local node. Check local node status and retry.",
  );
}

async function runDesktopNodeBindPhase(flow: ActivePairingFlow): Promise<void> {
  if (
    currentPairFlowScopeKey() !== flow.scopeKey ||
    currentPairFlowContextEpoch() !== flow.contextEpoch
  ) {
    setActivePairingFlow(null);
    return;
  }
  const running: ActivePairingFlow = { ...flow, phase: "binding_node", errorMessage: null };
  setActivePairingFlow(running);
  try {
    await connectDesktopLocalNode();
    if (
      activePairingFlow !== running ||
      currentPairFlowScopeKey() !== flow.scopeKey ||
      currentPairFlowContextEpoch() !== flow.contextEpoch
    ) {
      return;
    }
    setActivePairingFlow({ ...running, phase: "done", errorMessage: null });
  } catch (err) {
    if (
      activePairingFlow !== running ||
      currentPairFlowScopeKey() !== flow.scopeKey ||
      currentPairFlowContextEpoch() !== flow.contextEpoch
    ) {
      return;
    }
    setActivePairingFlow({
      ...running,
      phase: "bind_failed",
      errorMessage: formatBindErrorMessage(err),
    });
  }
}

async function startPairRedeemFlow(params: {
  scopeKey: string;
  contextEpoch: number | null;
  code: string;
  deviceName: string;
  bindDesktopNode: boolean;
}): Promise<void> {
  const initialFlow: ActivePairingFlow = {
    scopeKey: params.scopeKey,
    contextEpoch: params.contextEpoch,
    code: params.code,
    bindDesktopNode: params.bindDesktopNode,
    userId: null,
    phase: "redeeming",
    errorMessage: null,
  };
  setActivePairingFlow(initialFlow);
  try {
    const session = await redeemPairingCode({
      code: params.code,
      device_name: params.deviceName,
      bind_desktop_node: params.bindDesktopNode || undefined,
    });
    if (
      activePairingFlow !== initialFlow ||
      currentPairFlowScopeKey() !== params.scopeKey ||
      currentPairFlowContextEpoch() !== params.contextEpoch
    ) {
      if (activePairingFlow === initialFlow) setActivePairingFlow(null);
      return;
    }
    const afterRedeem: ActivePairingFlow = {
      ...initialFlow,
      userId: session.user.id,
      phase: params.bindDesktopNode ? "binding_node" : "done",
      errorMessage: null,
    };
    setActivePairingFlow(afterRedeem);
    useAuthStore.getState().setSession(session, true);
    if (params.bindDesktopNode) {
      await runDesktopNodeBindPhase(afterRedeem);
    }
  } catch (err) {
    if (activePairingFlow !== initialFlow) return;
    const message = formatRedeemErrorMessage(err);
    setActivePairingFlow(null);
    throw new RedeemPhaseError(message);
  }
}

function defaultDeviceLabel(): string {
  if (isDesktopClient()) return "Crewden Desktop";
  if (typeof navigator === "undefined") return "Paired Device";
  const ua = navigator.userAgent || "";
  if (/iPhone/i.test(ua)) return "iPhone";
  if (/iPad/i.test(ua)) return "iPad";
  if (/Android/i.test(ua)) return "Android";
  if (/Macintosh/i.test(ua)) return "Mac Browser";
  if (/Windows/i.test(ua)) return "Windows Browser";
  return "Mobile / Web Browser";
}

/** Public one-time pairing redemption page (`/pair#code=CRWD-...`) for mobile Web, iOS handoff, and second Desktop node binding. */
export function PairRedeemPage() {
  useTranslation();
  const zh = getCurrentLanguage() === "zh";
  const text = (cn: string, en: string) => (zh ? cn : en);
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const currentUser = useAuthStore((s) => s.user);
  const sharedFlow = useSyncExternalStore(
    subscribePairingFlow,
    getPairingFlowSnapshot,
    getPairingFlowSnapshot,
  );

  const initialCode = useMemo(
    () => extractInitialCode(location.hash, searchParams),
    [location.hash, searchParams],
  );
  const requestedKind = searchParams.get("kind") === "node" ? "node" : "client";
  const desktopClient = isDesktopClient();
  const bindDesktopNode = desktopClient && requestedKind === "node";
  const scopeKey = currentPairFlowScopeKey();
  const contextEpoch = currentPairFlowContextEpoch();

  const matchingFlow =
    sharedFlow &&
    sharedFlow.scopeKey === scopeKey &&
    sharedFlow.contextEpoch === contextEpoch &&
    (sharedFlow.userId === null || sharedFlow.userId === currentUser?.id)
      ? sharedFlow
      : null;

  const [code, setCode] = useState(initialCode);
  const [deviceName, setDeviceName] = useState(defaultDeviceLabel);
  const [redeemError, setRedeemError] = useState<string | null>(null);

  const iosDeepLink = useMemo(() => {
    const trimmed = code.trim();
    if (!trimmed || typeof window === "undefined") return null;
    return `crewden://pair?im=${encodeURIComponent(window.location.origin)}&code=${encodeURIComponent(trimmed)}`;
  }, [code]);

  async function executeRedeem(targetCode: string) {
    const trimmed = targetCode.trim();
    if (!trimmed) {
      setRedeemError(text("请输入一次性配对码。", "Enter a one-time pairing code."));
      return;
    }
    if (
      activePairingFlow &&
      activePairingFlow.scopeKey === scopeKey &&
      activePairingFlow.contextEpoch === contextEpoch &&
      (activePairingFlow.phase === "redeeming" || activePairingFlow.phase === "binding_node")
    ) {
      return;
    }
    setRedeemError(null);
    try {
      await startPairRedeemFlow({
        scopeKey,
        contextEpoch,
        code: trimmed,
        deviceName: deviceName.trim() || defaultDeviceLabel(),
        bindDesktopNode,
      });
    } catch (err) {
      setRedeemError(
        err instanceof RedeemPhaseError ? err.message : formatRedeemErrorMessage(err),
      );
    }
  }

  useEffect(() => {
    if (matchingFlow?.phase !== "done") return;
    setActivePairingFlow(null);
    navigate("/chat", { replace: true });
  }, [matchingFlow?.phase, navigate]);

  useEffect(() => {
    if (!initialCode) return;
    const active = activePairingFlow;
    if (
      active &&
      active.scopeKey === scopeKey &&
      active.contextEpoch === contextEpoch &&
      (active.code === initialCode ||
        active.phase === "redeeming" ||
        active.phase === "binding_node")
    ) {
      return;
    }
    setCode(initialCode);
    // Strip the one-time code from the URL immediately so remounts or reloads cannot replay it.
    const cleanPath = buildCleanedPairPath(location.pathname, location.search, location.hash);
    stripPairingCodeFromBrowserUrl(cleanPath);
    navigate(cleanPath, { replace: true });
    void executeRedeem(initialCode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCode, scopeKey, contextEpoch]);

  const effectiveBindDesktopNode = matchingFlow ? matchingFlow.bindDesktopNode : bindDesktopNode;
  const activePhase = matchingFlow?.phase ?? null;

  return (
    <div data-testid="pair-redeem-page">
      <AuthPageFrame
        intent="login"
        title={
          effectiveBindDesktopNode
            ? text("连接本机团队并绑定这台节点", "Connect workspace & pair this node")
            : text("免密码接入本机团队", "Connect to your local crew")
        }
        subtitle={
          effectiveBindDesktopNode
            ? text(
                "验证一次性配对码后，这台电脑上的节点将自动接入同一空间，与主节点助手协同工作。",
                "Redeem the one-time code to sign in and connect this machine's node automatically.",
              )
            : text(
                "使用主电脑生成的 10 分钟一次性配对码免密直入，无需注册或输入密码。",
                "Use the 10-minute one-time code from your host computer to sign in without a password.",
              )
        }
        footer={
          activePhase === "bind_failed" ? null : (
            <Link to="/login">{text("改用账号密码登录", "Sign in with username & password instead")}</Link>
          )
        }
      >
        <DesktopServerBar />

        {activePhase === "redeeming" || activePhase === "binding_node" ? (
          <div
            role="status"
            data-testid="pair-redeem-progress"
            style={{
              padding: "20px 16px",
              borderRadius: 14,
              border: "1px solid var(--im-tint-border)",
              background: "var(--im-tint)",
              textAlign: "center",
              fontSize: 14,
              fontWeight: 600,
              color: "var(--im-text)",
            }}
          >
            {activePhase === "binding_node"
              ? text("已验证配对码，正在绑定并启动本机节点…", "Code verified. Binding and starting local node…")
              : text("正在验证一次性配对码…", "Verifying one-time pairing code…")}
          </div>
        ) : activePhase === "bind_failed" && matchingFlow ? (
          <div
            data-testid="pair-bind-failed-panel"
            style={{ display: "flex", flexDirection: "column", gap: 14 }}
          >
            <div
              role="status"
              data-testid="pair-signed-in-notice"
              style={{
                padding: "12px 14px",
                borderRadius: 12,
                border: "1px solid rgba(19, 122, 71, 0.25)",
                background: "#ecfdf3",
                fontSize: 13.5,
                lineHeight: 1.55,
                color: "#137a47",
                fontWeight: 600,
              }}
            >
              {text(
                "账号已免密登录成功，无需重新生成配对码；仅本机节点连接未完成。",
                "Signed in successfully — no new pairing code needed. Only connecting this local node failed.",
              )}
            </div>

            {matchingFlow.errorMessage && (
              <AuthAlert id="pair-bind-error">{matchingFlow.errorMessage}</AuthAlert>
            )}

            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <button
                type="button"
                className="im-btn im-btn-primary"
                data-testid="pair-retry-bind-btn"
                onClick={() => {
                  if (activePairingFlow === matchingFlow && matchingFlow.phase === "bind_failed") {
                    void runDesktopNodeBindPhase(matchingFlow);
                  }
                }}
              >
                {text("重试连接本机节点", "Retry connecting local node")}
              </button>
              <button
                type="button"
                className="im-btn im-btn-muted"
                data-testid="pair-skip-to-chat-btn"
                onClick={() => {
                  setActivePairingFlow(null);
                  navigate("/chat", { replace: true });
                }}
              >
                {text("先进入聊天", "Continue to chat")}
              </button>
            </div>
          </div>
        ) : (
          <form
            className="im-auth-form"
            onSubmit={(event) => {
              event.preventDefault();
              void executeRedeem(code);
            }}
          >
            <div className="im-auth-field">
              <label htmlFor="pair-code-input">{text("一次性配对码", "One-time pairing code")}</label>
              <input
                id="pair-code-input"
                type="text"
                className="im-input"
                data-testid="pair-code-input"
                value={code}
                onChange={(event) => setCode(event.target.value.toUpperCase())}
                placeholder="CRWD-XXXX-XXXX-XXXX"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                required
              />
            </div>

            <div className="im-auth-field">
              <label htmlFor="pair-device-name-input">{text("这台设备的名称", "Device label")}</label>
              <input
                id="pair-device-name-input"
                type="text"
                className="im-input"
                data-testid="pair-device-name-input"
                value={deviceName}
                onChange={(event) => setDeviceName(event.target.value)}
                maxLength={64}
              />
            </div>

            {redeemError && <AuthAlert id="pair-redeem-error">{redeemError}</AuthAlert>}

            <button
              type="submit"
              className="im-btn im-btn-primary"
              data-testid="pair-redeem-submit"
              disabled={!code.trim()}
            >
              {bindDesktopNode
                ? text("免密接入并绑定本机节点", "Connect & pair this node")
                : text("免密进入本机团队", "Enter local crew")}
            </button>
          </form>
        )}

        {!desktopClient && iosDeepLink && activePhase !== "bind_failed" && (
          <div style={{ marginTop: 14, textAlign: "center" }}>
            <a
              href={iosDeepLink}
              data-testid="pair-open-ios-app"
              style={{ fontSize: 13, fontWeight: 600, color: "var(--im-action)", textDecoration: "underline", textUnderlineOffset: 3 }}
            >
              {text("已在 iPhone 安装 Crewden？点此在 App 中打开 ↗", "Have Crewden on iPhone? Open in the iOS app ↗")}
            </a>
          </div>
        )}
      </AuthPageFrame>
    </div>
  );
}
