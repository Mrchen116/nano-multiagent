import type { ReactNode } from "react";

interface PreviewDisclosureProps {
  title: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  onOpen: () => void;
  disabled?: boolean;
  loadingText?: string;
  children: ReactNode;
}

export function PreviewDisclosure({ title, open, setOpen, onOpen, disabled, loadingText, children }: PreviewDisclosureProps) {
  return (
    <div>
      <button
        type="button"
        className={`im-behavior-preview-toggle ${open ? "im-behavior-preview-toggle--open" : ""}`}
        disabled={disabled}
        onClick={() => {
          setOpen(!open);
          if (!open) onOpen();
        }}
        aria-expanded={open}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          background: "none",
          border: "none",
          padding: "6px 0",
          cursor: "pointer",
          fontSize: "0.8rem",
          fontWeight: 600,
          color: "var(--im-accent, oklch(0.55 0.18 180))",
        }}
      >
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
        <span>{title}</span>
      </button>
      {open && (
        <div className="im-behavior-preview-panel im-behavior-preview-panel--open" style={{ marginTop: 8 }}>
          {loadingText && <p className="text-[11px] text-slate-500">{loadingText}</p>}
          {children}
        </div>
      )}
    </div>
  );
}

export function PreviewText({ children }: { children: string }) {
  return (
    <pre style={{
      fontSize: "0.72rem",
      lineHeight: 1.5,
      color: "var(--im-muted, oklch(0.50 0.01 240))",
      whiteSpace: "pre-wrap",
      wordBreak: "break-word",
      background: "oklch(0.96 0.004 240)",
      border: "1px solid var(--im-border)",
      borderRadius: 8,
      padding: "10px 12px",
      maxHeight: 360,
      overflowY: "auto",
      margin: 0,
    }}>{children}</pre>
  );
}

/** Cancel the pending preview when a tracked field changes again or its editor closes. */
export function schedulePromptPreview(load: () => void) {
  const timer = setTimeout(load, 600);
  return () => clearTimeout(timer);
}
