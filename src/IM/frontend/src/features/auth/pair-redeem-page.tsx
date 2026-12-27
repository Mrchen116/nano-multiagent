import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { connectDesktopLocalNode } from "../../desktop/desktop-api";
import { isDesktopClient } from "../../desktop/desktop-context";
import { DesktopServerBar } from "../../desktop/desktop-server-bar";
import { getCurrentLanguage, useTranslation } from "../../i18n";
import { AuthApiError, redeemPairingCode } from "./auth-api";
import { AuthAlert, AuthPageFrame } from "./auth-page-frame";
import { useAuthStore } from "./auth-store";

function extractInitialCode(hash: string, searchParams: URLSearchParams): string {
  const hashClean = hash.startsWith("#") ? hash.slice(1) : hash;
  const hashParams = new URLSearchParams(hashClean);
  return (hashParams.get("code") ?? searchParams.get("code") ?? "").trim();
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

  const initialCode = useMemo(
    () => extractInitialCode(location.hash, searchParams),
    [location.hash, searchParams],
  );
  const requestedKind = searchParams.get("kind") === "node" ? "node" : "client";
  const desktopClient = isDesktopClient();
  const bindDesktopNode = desktopClient && requestedKind === "node";

  const [code, setCode] = useState(initialCode);
  const [deviceName, setDeviceName] = useState(defaultDeviceLabel);
  const [status, setStatus] = useState<"idle" | "redeeming" | "binding_node" | "done" | "error">(
    initialCode ? "redeeming" : "idle",
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const autoTriggeredRef = useRef(false);

  const iosDeepLink = useMemo(() => {
    const trimmed = code.trim();
    if (!trimmed || typeof window === "undefined") return null;
    return `crewden://pair?im=${encodeURIComponent(window.location.origin)}&code=${encodeURIComponent(trimmed)}`;
  }, [code]);

  async function executeRedeem(targetCode: string) {
    const trimmed = targetCode.trim();
    if (!trimmed) {
      setStatus("error");
      setErrorMessage(text("请输入一次性配对码。", "Enter a one-time pairing code."));
      return;
    }
    setStatus("redeeming");
    setErrorMessage(null);
    try {
      const session = await redeemPairingCode({
        code: trimmed,
        device_name: deviceName.trim() || defaultDeviceLabel(),
        bind_desktop_node: bindDesktopNode || undefined,
      });
      useAuthStore.getState().setSession(session, true);
      if (bindDesktopNode) {
        setStatus("binding_node");
        await connectDesktopLocalNode();
      }
      setStatus("done");
      navigate("/chat", { replace: true });
    } catch (err) {
      setStatus("error");
      if (err instanceof AuthApiError) {
        if (err.code === "pairing_code_consumed") {
          setErrorMessage(
            text(
              "该一次性配对码已被使用，请在主电脑的「多设备与远程连接」中重新生成。",
              "This one-time pairing code has already been used. Generate a new one under Multi-device & remote on your host computer.",
            ),
          );
        } else if (err.code === "pairing_code_expired" || err.status === 410) {
          setErrorMessage(
            text(
              "该配对码已超过 10 分钟有效期，请在主电脑上重新生成。",
              "This pairing code has expired (10-minute limit). Generate a new one on your host computer.",
            ),
          );
        } else if (err.code === "pairing_code_kind_mismatch") {
          setErrorMessage(
            text(
              "该配对码仅用于连接其他节点，请在手机配对时点击「添加我的手机」生成配对码。",
              "This code is for pairing an execution node. Click \"Add phone\" on your host computer to pair this device.",
            ),
          );
        } else if (err.code === "solo_mode_required" || err.status === 403) {
          setErrorMessage(
            text(
              "当前服务不支持本机团队免密配对，请使用账号密码或团队邀请链接登录。",
              "Passwordless pairing is only supported on personal Solo workspaces. Sign in with your account or invite link.",
            ),
          );
        } else if (
          err.code === "pairing_code_invalid" ||
          err.status === 400 ||
          err.status === 401 ||
          err.status === 404 ||
          err.status === 409
        ) {
          setErrorMessage(
            text(
              "配对码无效、已过期或已被使用，请在主电脑上重新生成。",
              "This pairing code is invalid, expired, or already used. Generate a new one on your host computer.",
            ),
          );
        } else if (err.status === 429) {
          setErrorMessage(
            text("尝试过于频繁，请稍后再试。", "Too many attempts. Please wait a moment and try again."),
          );
        } else {
          setErrorMessage(err.detail);
        }
      } else {
        setErrorMessage(
          err instanceof Error
            ? err.message
            : text("配对连接失败，请重试。", "Pairing failed. Please try again."),
        );
      }
    }
  }

  useEffect(() => {
    if (!initialCode || autoTriggeredRef.current) return;
    autoTriggeredRef.current = true;
    void executeRedeem(initialCode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCode]);

  return (
    <div data-testid="pair-redeem-page">
      <AuthPageFrame
        intent="login"
        title={
          bindDesktopNode
            ? text("连接本机团队并绑定这台节点", "Connect workspace & pair this node")
            : text("免密码接入本机团队", "Connect to your local crew")
        }
        subtitle={
          bindDesktopNode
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
          <Link to="/login">{text("改用账号密码登录", "Sign in with username & password instead")}</Link>
        }
      >
        <DesktopServerBar />

        {status === "redeeming" || status === "binding_node" ? (
          <div
            role="status"
            data-testid="pair-redeem-progress"
            style={{
              padding: "20px 16px",
              borderRadius: 14,
              border: "1.5px solid rgba(91, 77, 245, 0.25)",
              background: "rgba(91, 77, 245, 0.05)",
              textAlign: "center",
              fontSize: 14,
              fontWeight: 600,
              color: "#3b30a8",
            }}
          >
            {status === "binding_node"
              ? text("已验证配对码，正在绑定并启动本机节点…", "Code verified. Binding and starting local node…")
              : text("正在验证一次性配对码…", "Verifying one-time pairing code…")}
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

            {errorMessage && <AuthAlert id="pair-redeem-error">{errorMessage}</AuthAlert>}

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

        {!desktopClient && iosDeepLink && (
          <div style={{ marginTop: 14, textAlign: "center" }}>
            <a
              href={iosDeepLink}
              data-testid="pair-open-ios-app"
              style={{ fontSize: 13, fontWeight: 600, color: "#5b4df5", textDecoration: "none" }}
            >
              {text("已在 iPhone 安装 Crewden？点此在 App 中打开 ↗", "Have Crewden on iPhone? Open in the iOS app ↗")}
            </a>
          </div>
        )}
      </AuthPageFrame>
    </div>
  );
}
