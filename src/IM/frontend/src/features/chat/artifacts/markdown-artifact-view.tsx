import katex from "katex";
import "katex/dist/katex.min.css";
import React, { useMemo } from "react";
import ReactMarkdown, { type Components, defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";

import { getDesktopImOrigin, isDesktopClient } from "../../../desktop/desktop-context";
import { DesktopMailLink } from "../components/desktop-mail-link";
import { remarkStripBareUrlTrailingPunctuation } from "../../navigation/in-app-im-link";
import { TaskGraphLink } from "../../tasks/task-graph-link";
import { classifyChatLink } from "../components/message-content-policy";
import { slugifyMarkdownHeading } from "./attachment-annotations";
import { highlightCodeLine } from "./code-highlight";

function plainNodeText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(plainNodeText).join("");
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return plainNodeText(node.props.children);
  }
  return "";
}

interface MathSegment {
  kind: "md" | "display-math";
  content: string;
}

/** Split top-level `$$ ... $$` display math blocks outside fenced code blocks for safe KaTeX rendering. */
function splitDisplayMath(markdown: string): MathSegment[] {
  const lines = markdown.split(/\r?\n/);
  const segments: MathSegment[] = [];
  let mdBuf: string[] = [];
  let mathBuf: string[] = [];
  let inFence = false;
  let inDisplayMath = false;

  const flushMd = () => {
    if (mdBuf.length > 0) {
      segments.push({ kind: "md", content: mdBuf.join("\n") });
      mdBuf = [];
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!inDisplayMath && /^```|^~~~/.test(trimmed)) {
      inFence = !inFence;
      mdBuf.push(line);
      continue;
    }
    if (!inFence) {
      if (!inDisplayMath && trimmed.startsWith("$$") && trimmed.endsWith("$$") && trimmed.length > 4) {
        flushMd();
        segments.push({ kind: "display-math", content: trimmed.slice(2, -2).trim() });
        continue;
      }
      if (!inDisplayMath && trimmed === "$$") {
        flushMd();
        inDisplayMath = true;
        mathBuf = [];
        continue;
      }
      if (inDisplayMath && trimmed === "$$") {
        inDisplayMath = false;
        segments.push({ kind: "display-math", content: mathBuf.join("\n").trim() });
        mathBuf = [];
        continue;
      }
    }
    if (inDisplayMath) {
      mathBuf.push(line);
    } else {
      mdBuf.push(line);
    }
  }
  if (inDisplayMath) {
    mdBuf.push("$$", ...mathBuf);
  }
  flushMd();
  return segments;
}

function renderKatexHtml(expr: string, displayMode: boolean): string | null {
  try {
    return katex.renderToString(expr, {
      displayMode,
      trust: false,
      throwOnError: false,
      strict: "ignore",
    });
  } catch {
    return null;
  }
}

const INLINE_MATH_RE = /(^|[^\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$/g;

function renderInlineMathInString(text: string): React.ReactNode {
  if (!text.includes("$")) return text;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  INLINE_MATH_RE.lastIndex = 0;
  while ((match = INLINE_MATH_RE.exec(text)) !== null) {
    const prefix = match[1] ?? "";
    const expr = match[2] ?? "";
    // Skip currency-like pure numbers ($100) without LaTeX commands or math operators.
    if (/^\d[\d,.]*$/.test(expr)) continue;
    const matchStart = match.index + prefix.length;
    if (matchStart > lastIndex) {
      parts.push(text.slice(lastIndex, matchStart));
    }
    const html = renderKatexHtml(expr, false);
    if (html === null) {
      parts.push(
        <code key={`math-${matchStart}`} className="artifact-md-inline-math-fallback">
          {expr}
        </code>,
      );
    } else {
      parts.push(
        <span
          key={`math-${matchStart}`}
          className="artifact-md-inline-math"
          dangerouslySetInnerHTML={{ __html: html }}
        />,
      );
    }
    lastIndex = match.index + match[0].length;
  }
  if (parts.length === 0) return text;
  if (lastIndex < text.length) parts.push(text.slice(lastIndex));
  return parts;
}

function renderInlineMathChildren(children: React.ReactNode): React.ReactNode {
  return React.Children.map(children, child =>
    typeof child === "string" ? renderInlineMathInString(child) : child,
  );
}

function HighlightedMarkdownCode({
  className,
  children,
}: {
  className?: string;
  children?: React.ReactNode;
}) {
  const raw = String(children ?? "").replace(/\n$/, "");
  const langMatch = /language-([a-zA-Z0-9_-]+)/.exec(className ?? "");
  const lang = langMatch?.[1]?.toLowerCase() ?? "plain";
  const lines = raw.split("\n");
  return (
    <code className={className}>
      {lines.map((line, lineIdx) => (
        <span key={lineIdx} className="artifact-hl-line">
          {highlightCodeLine(line, lang).map((tok, tokIdx) =>
            tok.type === "plain" ? (
              <span key={tokIdx}>{tok.text}</span>
            ) : (
              <span key={tokIdx} className={`artifact-tok-${tok.type}`}>
                {tok.text}
              </span>
            ),
          )}
          {lineIdx < lines.length - 1 ? "\n" : null}
        </span>
      ))}
    </code>
  );
}

function buildHeadingIdsByTitle(markdown: string): Map<string, string[]> {
  const counts = new Map<string, number>();
  const byTitle = new Map<string, string[]>();
  for (const line of markdown.split(/\r?\n/)) {
    const m = /^#{1,4}\s+(.+?)\s*#*$/.exec(line.trim());
    if (!m) continue;
    const title = m[1]!.trim();
    const base = slugifyMarkdownHeading(title);
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    const id = seen === 0 ? base : `${base}-${seen + 1}`;
    const list = byTitle.get(title) ?? [];
    list.push(id);
    byTitle.set(title, list);
  }
  return byTitle;
}

/** Rich Markdown renderer for the Artifact Panel with GFM tables, syntax-highlighted code, and safe KaTeX math. */
export const MarkdownArtifactView = React.memo(function MarkdownArtifactView({
  text,
  onInAppNavigate,
}: {
  text: string;
  onInAppNavigate?(): void;
}) {
  const segments = useMemo(() => splitDisplayMath(text), [text]);
  const headingIdsByTitle = useMemo(() => buildHeadingIdsByTitle(text), [text]);

  const components = useMemo<Components>(() => {
    const usedPerTitle = new Map<string, number>();
    function makeHeadingProps(children: React.ReactNode) {
      const title = plainNodeText(children).trim();
      const candidates = headingIdsByTitle.get(title);
      let id: string;
      if (candidates && candidates.length > 0) {
        const idx = usedPerTitle.get(title) ?? 0;
        id = candidates[Math.min(idx, candidates.length - 1)]!;
        usedPerTitle.set(title, idx + 1);
      } else {
        id = slugifyMarkdownHeading(title);
      }
      return {
        id,
        "data-anchor-heading-id": id,
        "data-anchor-heading-title": title || id,
      };
    }

    return {
      h1({ children, ...props }) {
        return <h1 {...props} {...makeHeadingProps(children)}>{renderInlineMathChildren(children)}</h1>;
      },
      h2({ children, ...props }) {
        return <h2 {...props} {...makeHeadingProps(children)}>{renderInlineMathChildren(children)}</h2>;
      },
      h3({ children, ...props }) {
        return <h3 {...props} {...makeHeadingProps(children)}>{renderInlineMathChildren(children)}</h3>;
      },
      h4({ children, ...props }) {
        return <h4 {...props} {...makeHeadingProps(children)}>{renderInlineMathChildren(children)}</h4>;
      },
      a({ href, children, ...props }) {
        const disposition = classifyChatLink(href ?? "", window.location.href, getDesktopImOrigin());
        if (disposition === "unsupported") {
          return <span className="im-md-link-unsupported">{children}</span>;
        }
        if (disposition === "system") {
          if (href && isDesktopClient()) {
            return (
              <DesktopMailLink key={href} href={href} className="im-md-link-system" {...props}>
                {children}
              </DesktopMailLink>
            );
          }
          return (
            <a href={href} className="im-md-link-system" {...props}>
              {children}
            </a>
          );
        }
        const isExternal = disposition === "external";
        return (
          <TaskGraphLink
            href={href}
            target={isExternal ? "_blank" : undefined}
            rel={isExternal ? "noreferrer noopener" : undefined}
            onInAppNavigate={onInAppNavigate}
            {...props}
          >
            {children}
          </TaskGraphLink>
        );
      },
      p({ children, ...props }) {
        return <p {...props}>{renderInlineMathChildren(children)}</p>;
      },
      li({ children, ...props }) {
        return <li {...props}>{renderInlineMathChildren(children)}</li>;
      },
      td({ children, ...props }) {
        return <td {...props}>{renderInlineMathChildren(children)}</td>;
      },
      th({ children, ...props }) {
        return <th {...props}>{renderInlineMathChildren(children)}</th>;
      },
      blockquote({ children, ...props }) {
        return <blockquote {...props}>{renderInlineMathChildren(children)}</blockquote>;
      },
      table({ children, ...props }) {
        return (
          <div className="chat-file-preview-md-table-wrap">
            <table className="im-md-table" {...props}>
              {children}
            </table>
          </div>
        );
      },
      pre({ children, ...props }) {
        return (
          <pre className="artifact-md-pre" {...props}>
            {children}
          </pre>
        );
      },
      code({ className, children, ...props }) {
        const isBlock = Boolean(className) || String(children ?? "").includes("\n");
        if (!isBlock) {
          return (
            <code className={className} {...props}>
              {children}
            </code>
          );
        }
        return <HighlightedMarkdownCode className={className}>{children}</HighlightedMarkdownCode>;
      },
    };
  }, [headingIdsByTitle, onInAppNavigate]);

  return (
    <div className="chat-file-preview-prose-scroll">
      <article className="im-md chat-file-preview-prose artifact-md-prose" data-anchor-md-root="true">
        {segments.map((seg, idx) =>
          seg.kind === "display-math" ? (
            (() => {
              const html = renderKatexHtml(seg.content, true);
              return html === null ? (
                <pre key={idx} className="artifact-md-math">
                  <code>{seg.content}</code>
                </pre>
              ) : (
                <div
                  key={idx}
                  className="artifact-md-math"
                  // KaTeX runs with `trust: false`, producing sanitized static MathML/HTML spans.
                  dangerouslySetInnerHTML={{ __html: html }}
                />
              );
            })()
          ) : (
            <ReactMarkdown
              key={idx}
              remarkPlugins={[remarkGfm, remarkStripBareUrlTrailingPunctuation]}
              urlTransform={defaultUrlTransform}
              components={components}
            >
              {seg.content}
            </ReactMarkdown>
          ),
        )}
      </article>
    </div>
  );
});
