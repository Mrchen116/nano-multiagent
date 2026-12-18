import { ChevronDown, ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";

interface JsonNodeProps {
  name?: string;
  value: unknown;
  depth: number;
  isLast: boolean;
}

const MAX_AUTO_EXPAND_DEPTH = 2;
const MAX_INLINE_PREVIEW_ITEMS = 60;

function JsonNode({ name, value, depth, isLast }: JsonNodeProps) {
  const isObject = value !== null && typeof value === "object";
  const isArray = Array.isArray(value);
  const [expanded, setExpanded] = useState(depth < MAX_AUTO_EXPAND_DEPTH);

  const comma = isLast ? "" : ",";

  if (!isObject) {
    let cls = "artifact-json-val";
    let display: string;
    if (typeof value === "string") {
      cls = "artifact-json-str";
      display = JSON.stringify(value);
    } else if (typeof value === "number") {
      cls = "artifact-json-num";
      display = String(value);
    } else if (typeof value === "boolean") {
      cls = "artifact-json-bool";
      display = String(value);
    } else {
      cls = "artifact-json-null";
      display = "null";
    }
    return (
      <div className="artifact-json-line" style={{ paddingLeft: depth * 16 }}>
        {name !== undefined && (
          <>
            <span className="artifact-json-key">{JSON.stringify(name)}</span>
            <span className="artifact-json-punct">: </span>
          </>
        )}
        <span className={cls}>{display}</span>
        {comma && <span className="artifact-json-punct">{comma}</span>}
      </div>
    );
  }

  const entries: Array<[string | undefined, unknown]> = isArray
    ? (value as unknown[]).map((item) => [undefined, item])
    : Object.entries(value as Record<string, unknown>);
  const openBracket = isArray ? "[" : "{";
  const closeBracket = isArray ? "]" : "}";

  if (entries.length === 0) {
    return (
      <div className="artifact-json-line" style={{ paddingLeft: depth * 16 }}>
        {name !== undefined && (
          <>
            <span className="artifact-json-key">{JSON.stringify(name)}</span>
            <span className="artifact-json-punct">: </span>
          </>
        )}
        <span className="artifact-json-punct">
          {openBracket}
          {closeBracket}
          {comma}
        </span>
      </div>
    );
  }

  const visibleEntries = entries.length > MAX_INLINE_PREVIEW_ITEMS && !expanded
    ? []
    : entries;

  return (
    <div className="artifact-json-branch">
      <div className="artifact-json-line" style={{ paddingLeft: depth * 16 }}>
        <button
          type="button"
          className="artifact-json-toggle"
          onClick={() => setExpanded(prev => !prev)}
          aria-expanded={expanded}
        >
          {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
        {name !== undefined && (
          <>
            <span className="artifact-json-key">{JSON.stringify(name)}</span>
            <span className="artifact-json-punct">: </span>
          </>
        )}
        <span className="artifact-json-punct">{openBracket}</span>
        {!expanded && (
          <>
            <button
              type="button"
              className="artifact-json-summary"
              onClick={() => setExpanded(true)}
            >
              {isArray ? `${entries.length} items` : `${entries.length} keys`}
            </button>
            <span className="artifact-json-punct">
              {closeBracket}
              {comma}
            </span>
          </>
        )}
      </div>
      {expanded && (
        <>
          {visibleEntries.map(([childKey, childVal], idx) => (
            <JsonNode
              key={childKey ?? idx}
              name={childKey}
              value={childVal}
              depth={depth + 1}
              isLast={idx === visibleEntries.length - 1}
            />
          ))}
          <div className="artifact-json-line" style={{ paddingLeft: depth * 16 }}>
            <span className="artifact-json-punct">
              {closeBracket}
              {comma}
            </span>
          </div>
        </>
      )}
    </div>
  );
}

/** Structured collapsible JSON viewer with graceful parse-error signal for raw fallback. */
export function JsonTreeView({ text, zh }: { text: string; zh: boolean }) {
  const parsed = useMemo(() => {
    try {
      return { ok: true as const, value: JSON.parse(text) as unknown };
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : "Invalid JSON" };
    }
  }, [text]);

  if (!parsed.ok) {
    return (
      <div className="artifact-json-invalid">
        <div className="artifact-inline-notice">
          {zh ? `JSON 解析失败（${parsed.error}），以下展示原始内容。` : `Could not parse JSON (${parsed.error}). Showing raw text.`}
        </div>
        <pre className="artifact-plain-pre">{text}</pre>
      </div>
    );
  }

  return (
    <div className="artifact-json-tree" role="region" aria-label={zh ? "JSON 结构视图" : "JSON tree view"}>
      <JsonNode value={parsed.value} depth={0} isLast />
    </div>
  );
}
