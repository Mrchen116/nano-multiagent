/** Lightweight zero-WASM syntax highlighter for Artifact Panel code & diff views. */

export type HighlightTokenType =
  | "plain"
  | "keyword"
  | "string"
  | "number"
  | "comment"
  | "type"
  | "property"
  | "punctuation"
  | "tag"
  | "attr";

export interface HighlightToken {
  type: HighlightTokenType;
  text: string;
}

const MAX_HIGHLIGHT_LINE_LEN = 1200;

const KEYWORDS_BY_LANG: Record<string, Set<string>> = {
  typescript: new Set([
    "import", "export", "from", "default", "const", "let", "var", "function", "return",
    "if", "else", "for", "while", "do", "switch", "case", "break", "continue", "try",
    "catch", "finally", "throw", "new", "class", "extends", "implements", "interface",
    "type", "enum", "async", "await", "true", "false", "null", "undefined", "void",
    "typeof", "keyof", "readonly", "as", "in", "of", "satisfies", "private", "public", "protected",
  ]),
  javascript: new Set([
    "import", "export", "from", "default", "const", "let", "var", "function", "return",
    "if", "else", "for", "while", "do", "switch", "case", "break", "continue", "try",
    "catch", "finally", "throw", "new", "class", "extends", "async", "await", "true",
    "false", "null", "undefined", "void", "typeof", "in", "of",
  ]),
  python: new Set([
    "import", "from", "as", "def", "class", "return", "yield", "if", "elif", "else",
    "for", "while", "break", "continue", "pass", "try", "except", "finally", "raise",
    "with", "lambda", "async", "await", "and", "or", "not", "in", "is", "True", "False", "None",
  ]),
  rust: new Set([
    "use", "mod", "pub", "fn", "let", "mut", "const", "static", "struct", "enum", "impl",
    "trait", "for", "in", "while", "loop", "if", "else", "match", "return", "break",
    "continue", "async", "await", "move", "ref", "where", "type", "crate", "self", "Self",
    "super", "true", "false", "Some", "None", "Ok", "Err",
  ]),
  go: new Set([
    "package", "import", "func", "var", "const", "type", "struct", "interface", "map",
    "chan", "if", "else", "for", "range", "switch", "case", "default", "return", "defer",
    "go", "select", "break", "continue", "true", "false", "nil",
  ]),
  sql: new Set([
    "SELECT", "FROM", "WHERE", "JOIN", "LEFT", "RIGHT", "INNER", "OUTER", "ON", "AS",
    "GROUP", "BY", "ORDER", "LIMIT", "OFFSET", "INSERT", "INTO", "VALUES", "UPDATE",
    "SET", "DELETE", "CREATE", "TABLE", "INDEX", "ALTER", "DROP", "AND", "OR", "NOT",
    "NULL", "IS", "IN", "DISTINCT", "HAVING", "UNION", "CASE", "WHEN", "THEN", "ELSE", "END",
    "select", "from", "where", "join", "left", "right", "inner", "on", "as", "group",
    "by", "order", "limit", "insert", "into", "values", "update", "set", "delete",
    "create", "table", "and", "or", "not", "null", "is", "in",
  ]),
  bash: new Set([
    "if", "then", "else", "elif", "fi", "for", "in", "do", "done", "while", "case", "esac",
    "function", "export", "local", "return", "exit", "set", "unset", "echo", "printf", "cd",
    "true", "false",
  ]),
  css: new Set(["@import", "@media", "@keyframes", "@supports", "@theme", "important"]),
};

function tokenizeGenericLine(line: string, lang: string): HighlightToken[] {
  if (!line || line.length > MAX_HIGHLIGHT_LINE_LEN || lang === "plain") {
    return [{ type: "plain", text: line || " " }];
  }

  if (lang === "html") {
    return tokenizeMarkupLine(line);
  }
  if (lang === "json") {
    return tokenizeJsonLine(line);
  }
  if (lang === "yaml") {
    return tokenizeYamlLine(line);
  }

  const keywords = KEYWORDS_BY_LANG[lang] ?? KEYWORDS_BY_LANG.typescript!;
  const hashComments = lang === "python" || lang === "bash" || lang === "yaml";
  const dashComments = lang === "sql";
  const tokens: HighlightToken[] = [];
  let i = 0;

  const push = (type: HighlightTokenType, text: string) => {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.type === type) {
      prev.text += text;
    } else {
      tokens.push({ type, text });
    }
  };

  while (i < line.length) {
    const ch = line[i]!;
    const next = line[i + 1];

    // Comments
    if ((!hashComments && !dashComments && ch === "/" && next === "/") || (hashComments && ch === "#") || (dashComments && ch === "-" && next === "-")) {
      push("comment", line.slice(i));
      break;
    }
    if (ch === "/" && next === "*") {
      const end = line.indexOf("*/", i + 2);
      if (end === -1) {
        push("comment", line.slice(i));
        break;
      }
      push("comment", line.slice(i, end + 2));
      i = end + 2;
      continue;
    }

    // Strings
    if (ch === '"' || ch === "'" || ch === "`") {
      let j = i + 1;
      while (j < line.length) {
        if (line[j] === "\\") {
          j += 2;
          continue;
        }
        if (line[j] === ch) {
          j += 1;
          break;
        }
        j += 1;
      }
      push("string", line.slice(i, j));
      i = j;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]!))) {
      let j = i + 1;
      while (j < line.length && /[0-9a-fA-FxXoObB._]/.test(line[j]!)) j += 1;
      push("number", line.slice(i, j));
      i = j;
      continue;
    }

    // Identifiers / keywords / PascalCase types
    if (/[A-Za-z_@$]/.test(ch)) {
      let j = i + 1;
      while (j < line.length && /[A-Za-z0-9_$-]/.test(line[j]!)) {
        if (line[j] === "-" && lang !== "css") break;
        j += 1;
      }
      const word = line.slice(i, j);
      if (keywords.has(word)) {
        push("keyword", word);
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1) {
        push("type", word);
      } else {
        push("plain", word);
      }
      i = j;
      continue;
    }

    push("plain", ch);
    i += 1;
  }

  return tokens.length > 0 ? tokens : [{ type: "plain", text: " " }];
}

function tokenizeJsonLine(line: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  const regex = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(line)) !== null) {
    if (match.index > last) {
      tokens.push({ type: "plain", text: line.slice(last, match.index) });
    }
    if (match[1]) {
      tokens.push({ type: match[2] ? "property" : "string", text: match[1] });
      if (match[2]) tokens.push({ type: "punctuation", text: match[2] });
    } else if (match[3]) {
      tokens.push({ type: "keyword", text: match[3] });
    } else {
      tokens.push({ type: "number", text: match[0] });
    }
    last = regex.lastIndex;
  }
  if (last < line.length) {
    tokens.push({ type: "plain", text: line.slice(last) });
  }
  return tokens.length > 0 ? tokens : [{ type: "plain", text: " " }];
}

function tokenizeYamlLine(line: string): HighlightToken[] {
  const trimmed = line.trimStart();
  if (trimmed.startsWith("#")) return [{ type: "comment", text: line }];
  const keyMatch = /^(\s*-?\s*)([A-Za-z0-9_.-]+)(\s*:)(.*)$/.exec(line);
  if (!keyMatch) return [{ type: "plain", text: line || " " }];
  const tokens: HighlightToken[] = [];
  if (keyMatch[1]) tokens.push({ type: "plain", text: keyMatch[1] });
  tokens.push({ type: "property", text: keyMatch[2]! });
  tokens.push({ type: "punctuation", text: keyMatch[3]! });
  const rest = keyMatch[4] ?? "";
  if (rest) {
    const valTrim = rest.trim();
    if (/^(true|false|null|~)$/i.test(valTrim)) {
      tokens.push({ type: "keyword", text: rest });
    } else if (/^-?\d+(?:\.\d+)?$/.test(valTrim)) {
      tokens.push({ type: "number", text: rest });
    } else if (/^["'].*["']$/.test(valTrim)) {
      tokens.push({ type: "string", text: rest });
    } else {
      tokens.push({ type: "plain", text: rest });
    }
  }
  return tokens;
}

function tokenizeMarkupLine(line: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  const regex = /(<!--[\s\S]*?-->)|(<\/?[A-Za-z][A-Za-z0-9:-]*)|(\/?>)|(\s+[A-Za-z_:][A-Za-z0-9_.:-]*)(=)("[^"]*"|'[^']*')?/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(line)) !== null) {
    if (match.index > last) {
      tokens.push({ type: "plain", text: line.slice(last, match.index) });
    }
    if (match[1]) {
      tokens.push({ type: "comment", text: match[1] });
    } else if (match[2]) {
      tokens.push({ type: "tag", text: match[2] });
    } else if (match[3]) {
      tokens.push({ type: "tag", text: match[3] });
    } else if (match[4]) {
      tokens.push({ type: "attr", text: match[4] });
      if (match[5]) tokens.push({ type: "punctuation", text: match[5] });
      if (match[6]) tokens.push({ type: "string", text: match[6] });
    }
    last = regex.lastIndex;
  }
  if (last < line.length) {
    tokens.push({ type: "plain", text: line.slice(last) });
  }
  return tokens.length > 0 ? tokens : [{ type: "plain", text: " " }];
}

/** Tokenize a single line of source code for fast styled rendering. */
export function highlightCodeLine(line: string, lang: string): HighlightToken[] {
  return tokenizeGenericLine(line, lang);
}

export type DiffLineKind = "meta" | "hunk" | "add" | "del" | "context";

/** Classify a unified diff line for structured coloring. */
export function classifyDiffLine(line: string): DiffLineKind {
  if (line.startsWith("@@")) return "hunk";
  if (
    line.startsWith("diff --git") ||
    line.startsWith("index ") ||
    line.startsWith("--- ") ||
    line.startsWith("+++ ")
  ) {
    return "meta";
  }
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "context";
}
