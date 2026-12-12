import { useEffect, useRef, useState } from "react";
import { CircleHelp, Sparkles } from "lucide-react";
import { useTranslation } from "../../../i18n";
import type { AgentConfig } from "./im-agent-config-api";

export type SignatureIntent = { mode: "manual"; text: string } | { mode: "auto" };

export function invalidSignature(text: string) {
  return Array.from(text).length > 80 || /[\r\n\u2028\u2029]/.test(text);
}

/** Only these main engines can run without the assistant's tools and conversation. */
export function supportsSignatureGeneration(agent: Pick<AgentConfig, "main_runtime" | "work_mode">) {
  return agent.work_mode === "global" && ["dsh", "claude"].includes(agent.main_runtime ?? "dsh");
}

export function AgentSignatureField({ saved, intent, canGenerate, disabled, onChange }: {
  saved?: AgentConfig;
  intent?: SignatureIntent;
  canGenerate: boolean;
  disabled: boolean;
  onChange(value: SignatureIntent): void;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const legacy = !intent && saved?.signature_source === "legacy" && saved.description;
  const value = intent?.mode === "manual" ? intent.text : saved?.signature ?? "";
  const auto = canGenerate && (intent?.mode ?? saved?.signature_source ?? "auto") === "auto";
  const status = auto && !intent ? saved?.signature_status : undefined;
  const manual = (text: string) => onChange({ mode: "manual", text });
  const invalid = invalidSignature(value);
  const help = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const [open, setOpen] = useState<"hover" | "pinned" | null>(null);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (!help.current?.contains(event.target as Node)) setOpen(null);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (help.current?.contains(document.activeElement)) trigger.current?.focus();
      setOpen(null);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      window.clearTimeout(closeTimer.current);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  return (
    <div className="im-agent-field">
      <div className="relative flex flex-wrap items-center justify-between gap-1">
        <div className="inline-flex items-center gap-1">
          <label htmlFor="description">{zh ? "个性签名" : "Signature"}</label>
          <div ref={help} className="inline-flex"
            onMouseEnter={() => {
              window.clearTimeout(closeTimer.current);
              setOpen(current => current ?? "hover");
            }}
            onMouseLeave={() => {
              // Allow diagonal travel from the small icon to the wider action row.
              if (open === "hover") closeTimer.current = window.setTimeout(() => setOpen(null), 220);
            }}
            onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(null); }}>
            <button ref={trigger} type="button" className="signature-help-trigger"
              aria-label={zh ? "关于个性签名" : "About signatures"} aria-expanded={!!open}
              aria-controls={open ? "signature-info" : undefined} aria-haspopup="dialog"
              onClick={() => setOpen(current => current === "pinned" ? null : "pinned")}>
              <CircleHelp size={15} aria-hidden="true" />
            </button>
            {open && <div id="signature-info" role="dialog" aria-label={zh ? "个性签名说明" : "Signature help"} className="signature-info">
              <p>{zh ? "能看到这位助手的人都能看到签名。" : "Anyone who can see this assistant can see its signature."}</p>
              {canGenerate && <p>{zh ? "AI 根据名字和角色约定自动更新签名。手写或清空后，自动更新会停止。" : "AI updates it from the name and role. Writing or clearing it turns updates off."}</p>}
              {auto && <div className="flex flex-wrap items-center justify-between gap-1">
                <span>{intent ? (zh ? "待开启自动更新" : "Automatic updates pending") :
                  !value && (!status || status === "empty") ? (zh ? "写下角色约定后自动生成。" : "Add a role to generate a signature.") :
                  (zh ? "自动更新已开启" : "Automatic updates are on")}</span>
                <button type="button" disabled={disabled} className="text-im-accent"
                  onClick={() => { manual(""); setOpen(null); trigger.current?.focus(); }}>
                  {zh ? "清空并关闭" : "Clear and turn off"}
                </button>
              </div>}
            </div>}
          </div>
        </div>
        {canGenerate && (
          <button type="button" className="inline-flex items-center gap-1 text-xs text-im-accent disabled:opacity-50"
            disabled={disabled || intent?.mode === "auto"} onClick={() => onChange({ mode: "auto" })}>
            <Sparkles size={14} aria-hidden="true" />
            {zh ? "AI 生成" : "Generate with AI"}
          </button>
        )}
      </div>
      <input id="description" className="im-input" value={value} disabled={disabled}
        aria-describedby="signature-help" aria-invalid={invalid}
        placeholder={zh ? "比如，帮你把灵感整理成读书笔记" : "I turn your ideas into reading notes"}
        onChange={event => manual(event.target.value)} />
      <div id="signature-help" className="im-agent-field-help" hidden={!invalid && !legacy && !(canGenerate && intent?.mode === "auto") && status !== "pending" && status !== "failed"}>
        {invalid && <p role="alert" className="im-agent-field-error">{zh ? "签名请写在一行内，最多 80 个字符。" : "Use one line, up to 80 characters."}</p>}
        {legacy && <p className="[overflow-wrap:anywhere]">
          {zh ? "旧介绍仅自己可见" : "Private description"} · {legacy}{" "}
          <button type="button" disabled={disabled} className="underline" onClick={() => manual(legacy.replace(/[\r\n]+/g, " "))}>
            {zh ? "用作签名" : "Use as signature"}
          </button>
        </p>}
        <div aria-live="polite">
          {canGenerate && intent?.mode === "auto" && (saved
            ? zh ? "保存后开启自动生成，未写角色约定时留空。" : "Save to turn on AI. Without a role, the signature stays blank."
            : zh ? "创建后自动生成，未写角色约定时留空。" : "Generated after creation if a role is set.")}
          {status === "pending" && (zh ? "正在生成签名…" : "Generating signature…")}
          {status === "failed" && (zh ? "生成失败，可再点 AI 生成并保存。" : "Generation failed. Choose Generate with AI and save to retry.")}
        </div>
      </div>
    </div>
  );
}
