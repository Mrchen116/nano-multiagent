import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { Paperclip } from "lucide-react";
import { useTranslation } from "../../../i18n";

/** Let the keyboard finish composing or inserting a mobile newline before app shortcuts run. */
export function handleNativeComposerEnter(event: KeyboardEvent<HTMLTextAreaElement>, isMobile: boolean): boolean {
  if (event.key !== "Enter") return false;
  // WebKit may report only keyCode 229 when compositionend precedes the confirmation keydown.
  if (isMobile || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
    event.stopPropagation();
    return true;
  }
  if (event.repeat && !event.shiftKey) {
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  return false;
}

export function ComposerAttachmentButton({ onAdd, disabled }: {
  onAdd(files: File[]): void; disabled: boolean;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLInputElement>(null);
  const label = t("chat.messagePane.threadAttach");
  return <>
    <input ref={ref} type="file" multiple hidden onChange={event => {
      onAdd(Array.from(event.target.files ?? []));
      event.target.value = "";
    }} />
    <button type="button" className="chat-composer-attach" title={label} aria-label={label}
      disabled={disabled} onClick={() => ref.current?.click()}><Paperclip size={17} /></button>
  </>;
}

/** Keep wrapped lines within the same height limits on both reading surfaces. */
export function useComposerHeight(ref: RefObject<HTMLTextAreaElement | null>, draft: string, visible: boolean) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!visible || !el) return;
    const resize = () => {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight + 2}px`;
    };
    resize();
    let lastWidth = el.clientWidth;
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(() => {
        if (el.clientWidth !== lastWidth) {
          lastWidth = el.clientWidth;
          resize();
        }
      });
      observer.observe(el);
    }
    window.addEventListener("resize", resize);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", resize);
    };
  }, [ref, draft, visible]);
}
