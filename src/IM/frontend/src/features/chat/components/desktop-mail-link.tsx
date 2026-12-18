import { useState, type ComponentPropsWithoutRef } from "react";
import { DesktopApiError, openDesktopMail } from "../../../desktop/desktop-api";
import { useClipboardWrite } from "../../../hooks/use-clipboard-write";
import { useTranslation } from "../../../i18n";

function recipient(href: string) {
  try {
    const address = decodeURIComponent(href.trim().slice("mailto:".length).split(/[?#]/, 1)[0]);
    return /^[^@\s\p{Cc}]+@[^@\s\p{Cc}]+$/u.test(address) ? address : null;
  } catch {
    return null;
  }
}

/** Delegate mail drafts only to the dedicated desktop handler. */
export function DesktopMailLink({ href, ...props }: ComponentPropsWithoutRef<"a"> & { href: string }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<"idle" | "opening" | "invalid" | "failed">("idle");
  const { copyText, copiedKey, failed, reset } = useClipboardWrite();
  const address = recipient(href);

  async function open() {
    if (status === "opening") return;
    reset();
    setStatus("opening");
    try {
      await openDesktopMail(href);
      setStatus("idle");
    } catch (error) {
      setStatus(error instanceof DesktopApiError && error.code === "mail_invalid" ? "invalid" : "failed");
    }
  }

  return <>
    <a {...props} href={href} onClick={event => { event.preventDefault(); void open(); }} />
    {(status === "invalid" || status === "failed") && (
      <span role="alert" style={{ display: "block", marginBlock: 6 }}>
        {status === "invalid" || !address ? t("chat.messagePane.mailInvalid") : <>
          {t("chat.messagePane.mailFailed")}
          <input className="im-input" aria-label={t("chat.messagePane.recipient")} readOnly value={address}
            onFocus={event => event.currentTarget.select()} />
          <button type="button" className="im-btn" onClick={() => copyText("address", address)}>
            {copiedKey ? t("common.copied") : t("chat.messagePane.copyAddress")}
          </button>
          {failed && <span>{t("common.manualCopy")}</span>}
        </>}
      </span>
    )}
  </>;
}
