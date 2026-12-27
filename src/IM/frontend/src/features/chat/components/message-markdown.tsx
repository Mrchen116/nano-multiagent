import React from "react";
import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { DesktopMailLink } from "./desktop-mail-link";
import { Maximize2, PanelRight } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useOptionalWorkspaceLayout } from "../use-workspace-layout";
import type { Components } from "react-markdown";
import { getDesktopImOrigin, isDesktopClient } from "../../../desktop/desktop-context";
import { DesktopWorkspaceFileLink } from "../../../desktop/workspace-path-actions";
import { useTranslation } from "../../../i18n";
import { splitStreamingMarkdownBlocks } from "./streaming-markdown-blocks";
import { getPublicImBaseUrl, remarkStripBareUrlTrailingPunctuation } from "../../navigation/in-app-im-link";
import { TaskGraphLink } from "../../tasks/task-graph-link";
import { classifyChatLink, isLabelJustUrl } from "./message-content-policy";
import { useOptionalArtifactWorkspace } from "../artifacts/artifact-context";
import { snippetFileName } from "../artifacts/artifact-types";
import { AttachmentLink } from "../attachments/attachment-link";
import { protectedResourceUrl, MessageImage, messageImageUrlTransform } from "./message-image";
import type { Actor } from "../chat-types";
import { mentionNameMap, mentionDisplayName } from "./mention-parser";
import { remarkMention } from "./remark-mention";
import { MentionChip } from "./message-inline-content";

// CR-3: remarkPlugins 和无闭包依赖的 table/th/td components 提到模块级常量，
// 避免每次 render 重建引用导致 react-markdown 重建 unified pipeline。

// CR-2: node prop 不透传 DOM（react-markdown v10 ExtraProps 传 node，不是合法 DOM attr）。
// CR-6: hast-util-to-jsx-runtime 已将 hast align → style.textAlign，直接透传 props
// 即可保留对齐（无需在 components 中二次转换 align 属性）。
// Chat prose keeps ordinary line breaks without changing Markdown block parsing.
const MD_REMARK_PLUGINS = [
  remarkGfm,
  remarkStripBareUrlTrailingPunctuation,
  remarkMention,
  remarkBreaks,
];
export type MarkdownSurface = "default" | "thread";
export const MarkdownSurfaceContext = createContext<MarkdownSurface>("default");

function MarkdownTable({ children, ...tableProps }: React.ComponentPropsWithoutRef<"table">) {
  const surface = useContext(MarkdownSurfaceContext);
  const workspaceLayout = useOptionalWorkspaceLayout();
  const { t } = useTranslation();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [scrolledEnd, setScrolledEnd] = useState(false);

  const measureOverflow = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const isOverflow = el.scrollWidth > el.clientWidth + 4;
    const isAtEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 4;
    setOverflowing(isOverflow);
    setScrolledEnd(isAtEnd);
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    measureOverflow();
    if (typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(measureOverflow);
    obs.observe(el);
    if (tableRef.current) {
      obs.observe(tableRef.current);
    }
    return () => obs.disconnect();
  }, [measureOverflow]);

  const showExpandMicro = Boolean(
    overflowing &&
    surface === "thread" &&
    workspaceLayout?.isDesktopFourPane &&
    workspaceLayout.focusMode === "normal",
  );

  return (
    <div
      className={`im-md-table-wrap${overflowing ? " is-overflowing" : ""}${scrolledEnd ? " is-scrolled-end" : ""}`}
    >
      {showExpandMicro && (
        <button
          type="button"
          className="im-md-table-expand-btn"
          data-clipboard-exclude
          data-testid="table-expand-thread-btn"
          aria-label={t("chat.workspaceLayout.expandWideTable")}
          title={t("chat.workspaceLayout.expandWideTable")}
          onClick={() => workspaceLayout?.toggleThreadFocus()}
        >
          <Maximize2 size={12} strokeWidth={2} aria-hidden="true" />
        </button>
      )}
      <div className="im-md-table-scroller" ref={scrollerRef} onScroll={measureOverflow}>
        <table {...tableProps} ref={tableRef} className="im-md-table">
          {children}
        </table>
      </div>
    </div>
  );
}

const MD_TABLE_COMPONENTS: Pick<Components, "table" | "th" | "td"> = {
  table: ({ node: _node, ...props }) => <MarkdownTable {...props} />,
  th: ({ node: _node, ...props }) => <th {...props} />,
  td: ({ node: _node, ...props }) => <td {...props} />,
};

function getReactNodeText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(getReactNodeText).join("");
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return getReactNodeText(node.props.children);
  }
  return "";
}

type CodeBlockResizeRegistry = {
  ctor: typeof ResizeObserver;
  observer: ResizeObserver;
  wrappers: WeakMap<Element, HTMLElement>;
};

let codeBlockResizeRegistry: CodeBlockResizeRegistry | null = null;

function getCodeBlockResizeRegistry(): CodeBlockResizeRegistry | null {
  if (typeof ResizeObserver === "undefined") return null;
  if (!codeBlockResizeRegistry || codeBlockResizeRegistry.ctor !== ResizeObserver) {
    const wrappers = new WeakMap<Element, HTMLElement>();
    const observer = new ResizeObserver((entries) => {
      // Phase 1 (read-only): measure all resized scrollports before any style writes
      // so mounting multiple code blocks never interleaves layout reads and writes.
      // WebKit can omit a nested horizontal scrollbar from a Grid row's height.
      // Reserve the scrollport's actual outer height without forcing a scrollbar.
      const updates: Array<{ wrapper: HTMLElement; height: string }> = [];
      for (const entry of entries) {
        const wrapper = wrappers.get(entry.target);
        if (!wrapper) continue;
        const borderBox = Array.isArray(entry.borderBoxSize)
          ? entry.borderBoxSize[0]
          : entry.borderBoxSize;
        const rawHeight =
          typeof borderBox?.blockSize === "number"
            ? borderBox.blockSize
            : entry.target.getBoundingClientRect().height;
        updates.push({ wrapper, height: `${rawHeight}px` });
      }
      // Phase 2 (write-only): apply changed minBlockSize values in one batch.
      for (const { wrapper, height } of updates) {
        if (wrapper.style.minBlockSize !== height) wrapper.style.minBlockSize = height;
      }
    });
    codeBlockResizeRegistry = { ctor: ResizeObserver, observer, wrappers };
  }
  return codeBlockResizeRegistry;
}

function MarkdownCodeBlock({ copyLabel, onCopyCode, children, ...preProps }: React.ComponentPropsWithoutRef<"pre"> & {
  copyLabel: string;
  onCopyCode?(codeElement: HTMLElement): void;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const artifactWorkspace = useOptionalArtifactWorkspace();
  const wrapperRef = useRef<HTMLDivElement>(null);
  const preRef = useRef<HTMLPreElement>(null);

  useLayoutEffect(() => {
    const wrapper = wrapperRef.current;
    const pre = preRef.current;
    if (!wrapper || !pre) return;
    const registry = getCodeBlockResizeRegistry();
    if (!registry) return;
    registry.wrappers.set(pre, wrapper);
    registry.observer.observe(pre, { box: "border-box" });
    return () => {
      registry.wrappers.delete(pre);
      registry.observer.unobserve?.(pre);
    };
  }, []);

  const handleOpenInArtifactPanel = () => {
    if (!artifactWorkspace) return;
    const code = preRef.current?.querySelector("code");
    const raw = code?.textContent ?? preRef.current?.textContent ?? "";
    if (!raw.trim()) return;
    const langMatch = /language-([a-zA-Z0-9_-]+)/.exec(code?.className ?? "");
    const language = langMatch?.[1]?.toLowerCase() ?? "";
    // Deterministic hash so clicking the same code block re-activates its existing tab.
    let hash = 2166136261;
    for (let i = 0; i < raw.length; i += 1) {
      hash ^= raw.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const id = `${language || "code"}-${(hash >>> 0).toString(36)}-${raw.length}`;
    artifactWorkspace.openArtifact({
      kind: "inline_snippet",
      id,
      title: snippetFileName(language),
      language: language || undefined,
      content: raw,
      conversationId: artifactWorkspace.conversationId ?? undefined,
    });
  };

  return (
    <div className="im-code-block" ref={wrapperRef}>
      <div className="im-code-actions" data-clipboard-exclude>
        {artifactWorkspace && (
          <button
            type="button"
            className="im-code-open"
            data-clipboard-exclude
            data-testid="code-block-open-artifact"
            onClick={handleOpenInArtifactPanel}
            aria-label={zh ? "在右侧打开" : "Open in side panel"}
            title={zh ? "在右侧打开" : "Open in side panel"}
          >
            <PanelRight size={14} strokeWidth={1.85} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          className="im-code-copy"
          data-clipboard-exclude
          onClick={() => {
            const code = preRef.current?.querySelector("code");
            if (code) onCopyCode?.(code);
          }}
          aria-label={copyLabel}
          title={copyLabel}
        >
          ⎘
        </button>
      </div>
      <pre {...preProps} ref={preRef}>{children}</pre>
    </div>
  );
}

const MarkdownBlock = React.memo(function MarkdownBlock({
  content,
  components,
}: {
  content: string;
  components: Components;
}) {
  return (
    <ReactMarkdown
      urlTransform={messageImageUrlTransform}
      remarkPlugins={MD_REMARK_PLUGINS}
      components={components}
    >
      {content}
    </ReactMarkdown>
  );
});

export const MarkdownContent = React.memo(function MarkdownContent({
  content,
  messageId,
  participants,
  onCopyCode,
  onMentionClick,
  inlineTaskTag = true,
  streaming = false,
}: {
  content: string;
  messageId?: string;
  participants?: Actor[];
  onCopyCode?(codeElement: HTMLElement): void;
  onMentionClick?(targetId: string, displayName: string, element: HTMLElement): void;
  inlineTaskTag?: boolean;
  streaming?: boolean;
}) {
  const { t } = useTranslation();
  // CR-3: participantMap 和 components 用 useMemo，仅 participants 变化时重建，
  // 保证 react-markdown 的 components 引用稳定，不触发不必要的 pipeline 重建。
  const participantMap = useMemo(() => mentionNameMap(participants), [participants]);

  const components: Components = useMemo(() => ({
    ...MD_TABLE_COMPONENTS,
    img: ({ src, alt, title }) => <MessageImage src={src} alt={alt} title={title} messageId={messageId} />,
    // CR-2: node prop 不透传 DOM。
    // remarkMention sets data-mention-target-id on the injected <span>.
    span: (props: any) => {
      const { node: _node, children, ...rest } = props;
      const targetId = rest["data-mention-target-id"] as string | undefined;

      if (!targetId) {
        // Plain span — pass through untouched.
        return <span {...rest}>{children}</span>;
      }

      return <MentionChip targetId={targetId} displayName={mentionDisplayName(targetId, participantMap)}
        participants={participants} onMentionClick={onMentionClick} />;
    },
    a: (props: any) => {
      const { node: _node, children, href, ...rest } = props;
      const label = getReactNodeText(children);
      if (protectedResourceUrl(href ?? "")) return <AttachmentLink href={href}>{children}</AttachmentLink>;
      if (isDesktopClient() && /^file:\/\//i.test(href ?? "")) {
        return <DesktopWorkspaceFileLink href={href}>{children}</DesktopWorkspaceFileLink>;
      }
      const desktopImOrigin = getDesktopImOrigin();
      const disposition = classifyChatLink(href ?? "", window.location.href, desktopImOrigin);
      if (disposition === "unsupported") {
        return <span className="im-md-link-unsupported">{children}</span>;
      }
      if (disposition === "system") {
        if (isDesktopClient()) {
          return <DesktopMailLink key={href} {...rest} href={href} className="im-md-link-system">{children}</DesktopMailLink>;
        }
        return <a {...rest} href={href} className="im-md-link-system">{children}</a>;
      }
      const isExternal = disposition === "external";
      const publicBase = getPublicImBaseUrl(window.location.href, desktopImOrigin);
      const isNamedExternal =
        isExternal &&
        !isLabelJustUrl(label, href ?? "", window.location.href) &&
        !isLabelJustUrl(label, href ?? "", publicBase);
      return (
        <TaskGraphLink
          {...rest}
          href={href}
          inlineTaskTag={inlineTaskTag}
          target={isExternal ? "_blank" : undefined}
          rel={isExternal ? "noopener noreferrer" : undefined}
          className={`im-md-link ${isExternal ? "im-md-link--external" : ""}`}
          aria-label={
            isExternal
              ? t("chat.messagePane.linkOpensInNewTab", { label: label || href })
              : undefined
          }
        >
          {children}
          {isNamedExternal && <span className="im-md-link-indicator" aria-hidden="true" />}
        </TaskGraphLink>
      );
    },
    pre: ({ node: _node, ...props }) => (
      <MarkdownCodeBlock {...props} copyLabel={t("chat.messagePane.copyCode")} onCopyCode={onCopyCode} />
    ),
  }), [participantMap, participants, messageId, onCopyCode, onMentionClick, inlineTaskTag, t]);

  const streamingBlocks = useMemo(
    () => (streaming ? splitStreamingMarkdownBlocks(content) : null),
    [streaming, content],
  );

  if (streamingBlocks) {
    return (
      <div className="im-md">
        {streamingBlocks.completedBlocks.map((block, index) => (
          <MarkdownBlock key={index} content={block} components={components} />
        ))}
        {streamingBlocks.activeBlock ? (
          <MarkdownBlock key={streamingBlocks.completedBlocks.length} content={streamingBlocks.activeBlock} components={components} />
        ) : null}
      </div>
    );
  }

  return (
    <div className="im-md">
      <MarkdownBlock content={content} components={components} />
    </div>
  );
});
