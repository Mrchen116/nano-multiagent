import { readdirSync, readFileSync } from "node:fs";
import { dirname, posix, relative, resolve } from "node:path";

export interface SourceFile {
  path: string;
  content: string;
}

interface CssRule {
  file: string;
  selector: string;
  properties: Set<string>;
}

interface ScopedRule {
  file: string;
  selector: string;
  /** Each entry is one ancestor selector segment (OR within a segment, AND across segments). */
  ancestorGroups: string[][];
  properties: Set<string>;
}

interface ControlUsage {
  file: string;
  line: number;
  classes: string[];
}

interface RelativeImport {
  moduleKey: string;
  specifiers: string[];
}

export interface CssScopeViolation {
  kind: "split-scope-control" | "orphaned-scoped-control";
  className: string;
  location: string;
  detail: string;
}

const BOX_VISUAL_PROPS = new Set(["background", "background-color", "border", "border-color"]);
const GEOMETRY_PROPS = new Set([
  "padding", "padding-inline", "padding-block", "padding-left", "padding-right",
  "padding-top", "padding-bottom", "font-size", "min-height", "height",
]);
const NON_SUBSTANTIVE_BASE_PROPS = new Set([
  "outline", "outline-color", "outline-offset", "outline-style", "outline-width",
]);
/** Narrow matcher for Tailwind text-size tokens tweaked inside scoped CSS (e.g. `.im-work-tool-body .text-xs`). */
const TAILWIND_TEXT_UTILITY_RE = /^(?:[a-z0-9-]+:)*text-(?:xs|sm|base|lg|xl|[2-9]xl|\[.+\])$/;

/** Recursively collect non-test source files under `rootSrc` with the given suffix. */
export function walkFrontendFiles(rootSrc: string, suffix: string, dir = rootSrc, out: SourceFile[] = []): SourceFile[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "test" || entry.name === "__tests__") continue;
      walkFrontendFiles(rootSrc, suffix, full, out);
      continue;
    }
    if (!entry.name.endsWith(suffix)) continue;
    if (
      entry.name.endsWith(`.test${suffix}`) ||
      entry.name.endsWith(`.spec${suffix}`) ||
      entry.name.endsWith(`-fixture${suffix}`)
    ) {
      continue;
    }
    out.push({ path: relative(rootSrc, full).split("\\").join("/"), content: readFileSync(full, "utf8") });
  }
  return out;
}

function splitTopLevel(input: string, delimiter: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === "(" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0 && ch === delimiter) {
      parts.push(input.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(input.slice(start));
  return parts;
}

/** Parse CSS into flat selector/property rules while descending into @media/@container/@supports/@layer blocks. */
function parseCssRules(file: string, rawCss: string): CssRule[] {
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: CssRule[] = [];
  const walkBlock = (text: string): void => {
    let i = 0;
    while (i < text.length) {
      while (i < text.length && /\s/.test(text[i])) i += 1;
      if (i >= text.length) break;
      const openIdx = text.indexOf("{", i);
      const semiIdx = text.indexOf(";", i);
      if (semiIdx !== -1 && (openIdx === -1 || semiIdx < openIdx)) {
        i = semiIdx + 1;
        continue;
      }
      if (openIdx === -1) break;
      const prelude = text.slice(i, openIdx).trim();
      let depth = 1;
      let j = openIdx + 1;
      while (j < text.length && depth > 0) {
        if (text[j] === "{") depth += 1;
        else if (text[j] === "}") depth -= 1;
        j += 1;
      }
      const body = text.slice(openIdx + 1, j - 1);
      i = j;
      if (prelude.startsWith("@")) {
        if (/^@(?:media|container|supports|layer)\b/i.test(prelude)) walkBlock(body);
        continue;
      }
      const props = new Set<string>();
      for (const match of body.matchAll(/(?:^|;)\s*([a-zA-Z-]+)\s*:/g)) props.add(match[1].toLowerCase());
      if (props.size === 0) continue;
      for (const sel of splitTopLevel(prelude, ",")) {
        const normalized = sel.replace(/\s+/g, " ").trim();
        if (normalized) rules.push({ file, selector: normalized, properties: props });
      }
    }
  };
  walkBlock(css);
  return rules;
}

function splitCompoundSegments(selector: string): string[] {
  const segments: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (ch === "(" || ch === "[") {
      depth += 1;
      current += ch;
    } else if (ch === ")" || ch === "]") {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (depth === 0 && (ch === " " || ch === ">" || ch === "+" || ch === "~")) {
      if (current.trim()) {
        segments.push(current.trim());
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function extractClasses(segment: string): string[] {
  const cleaned = segment.replace(/:not\([^)]*\)/g, "");
  return [...cleaned.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)].map((m) => m[1]);
}

function readBalancedBraces(source: string, openBraceIndex: number): { content: string; endIndex: number } {
  let depth = 1;
  let i = openBraceIndex + 1;
  while (i < source.length && depth > 0) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") depth -= 1;
    i += 1;
  }
  return { content: source.slice(openBraceIndex + 1, i - 1), endIndex: i };
}

function extractClassTokensFromExpr(expr: string): string[] {
  const out: string[] = [];
  const addTokens = (text: string) => {
    for (const token of text.split(/\s+/)) {
      if (token && /^[a-zA-Z0-9_:-]+$/.test(token)) out.push(token);
    }
  };
  for (const tpl of expr.matchAll(/`([^`]+)`/g)) {
    addTokens(tpl[1].replace(/\$\{[^}]*\}/g, " "));
    for (const innerLit of tpl[1].matchAll(/['"]([^'"]+)['"]/g)) addTokens(innerLit[1]);
  }
  for (const lit of expr.replace(/`[^`]+`/g, " ").matchAll(/['"]([^'"]+)['"]/g)) addTokens(lit[1]);
  return out;
}

function extractJsxClassNames(tsx: string): Set<string> {
  const classes = new Set<string>();
  for (const m of tsx.matchAll(/\bclassName\s*=\s*/g)) {
    const pos = m.index + m[0].length;
    if (tsx[pos] === '"') {
      const end = tsx.indexOf('"', pos + 1);
      if (end !== -1) {
        for (const token of tsx.slice(pos + 1, end).split(/\s+/)) if (token) classes.add(token);
      }
    } else if (tsx[pos] === "{") {
      for (const token of extractClassTokensFromExpr(readBalancedBraces(tsx, pos).content)) classes.add(token);
    }
  }
  return classes;
}

function extractControlUsages(file: string, tsx: string): ControlUsage[] {
  const usages: ControlUsage[] = [];
  for (const m of tsx.matchAll(/<(?:button|Link|a|input|select|textarea)(?=[\s>])/g)) {
    let i = m.index + m[0].length;
    let tokens: string[] = [];
    while (i < tsx.length) {
      if (tsx[i] === ">") break;
      if (tsx[i] === "{") {
        i = readBalancedBraces(tsx, i).endIndex;
        continue;
      }
      if (tsx.startsWith("className", i) && /[\s=]/.test(tsx[i + 9] ?? "")) {
        const after = tsx.slice(i + 9).match(/^\s*=\s*/);
        if (after) {
          const valPos = i + 9 + after[0].length;
          if (tsx[valPos] === '"') {
            const end = tsx.indexOf('"', valPos + 1);
            if (end !== -1) {
              tokens = tsx.slice(valPos + 1, end).split(/\s+/).filter(Boolean);
              i = end + 1;
              continue;
            }
          } else if (tsx[valPos] === "{") {
            const balanced = readBalancedBraces(tsx, valPos);
            tokens = extractClassTokensFromExpr(balanced.content);
            i = balanced.endIndex;
            continue;
          }
        }
      }
      i += 1;
    }
    if (tokens.length === 0) continue;
    usages.push({ file, line: tsx.slice(0, m.index).split("\n").length, classes: tokens });
  }
  return usages;
}

function extractHookClassNames(source: string): Set<string> {
  const classes = new Set<string>();
  for (const m of source.matchAll(/['"]([a-z][a-z0-9-]+)['"]/g)) classes.add(m[1]);
  return classes;
}

function extractWrappingComponents(tsx: string): Set<string> {
  const wrappers = new Set<string>();
  for (const m of tsx.matchAll(/<\/([A-Z][A-Za-z0-9_]*)\s*>/g)) wrappers.add(m[1]);
  return wrappers;
}

/** Parse individual ES import statements without letting one import clause bleed across statements. */
function extractRelativeImports(file: string, tsx: string): RelativeImport[] {
  const stripped = tsx.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const imports: RelativeImport[] = [];
  const baseDir = dirname(file);
  const singleImportRe =
    /(?:^|[\r\n;])\s*import\s+(?:type\s+)?((?:\*\s+as\s+[A-Za-z_$][\w$]*|[A-Za-z_$][\w$]*(?:\s*,\s*(?:\{[^;{}]*\}|\*\s+as\s+[A-Za-z_$][\w$]*))?|\{[^;{}]*\}))\s+from\s+['"](\.[^'"]+)['"]/g;
  for (const m of stripped.matchAll(singleImportRe)) {
    const spec = m[2];
    if (spec.endsWith(".css")) continue;
    const moduleKey = posix.normalize(posix.join(baseDir, spec)).replace(/\.(?:ts|tsx|js|jsx)$/, "");
    const specifiers: string[] = [];
    for (const part of m[1].replace(/[{}]/g, ",").split(",")) {
      const cleaned = part.replace(/^\s*type\s+/, "").trim();
      if (!cleaned) continue;
      const alias = cleaned.match(/\bas\s+([A-Za-z_$][\w$]*)$/);
      if (alias) specifiers.push(alias[1]);
      else if (/^[A-Za-z_$][\w$]*$/.test(cleaned)) specifiers.push(cleaned);
    }
    imports.push({ moduleKey, specifiers });
  }
  return imports;
}

function hasAny(set: Set<string>, needles: Set<string>): boolean {
  for (const n of needles) if (set.has(n)) return true;
  return false;
}

function isBareBaseClassSelector(segment: string): string | null {
  const m = segment.match(/^(?:[a-z]+)?\.([a-zA-Z_-][a-zA-Z0-9_-]*)$/);
  return m ? m[1] : null;
}

/**
 * Audit CSS/TSX pairs for two root-cause styling regressions:
 * 1. split-scope-control: any control class that defines bare box visual styles (background/border)
 *    without bare geometry (padding/font-size/height), while relying on an ancestor-scoped rule
 *    (`.parent .btn`) for geometry — banned globally so controls remain self-contained across hosts.
 * 2. orphaned-scoped-control: a control whose project-defined CSS classes lack any self-contained bare
 *    base styling and are only styled under ancestor selectors, yet some render host path fails to
 *    supply all required ancestor segments for at least one matching rule.
 */
export function auditCssScopeContracts(cssFiles: SourceFile[], tsxFiles: SourceFile[]): CssScopeViolation[] {
  const bareBaseProps = new Map<string, Set<string>>();
  const scopedRulesByTarget = new Map<string, ScopedRule[]>();

  for (const rule of cssFiles.flatMap((cf) => parseCssRules(cf.path, cf.content))) {
    const segments = splitCompoundSegments(rule.selector);
    if (segments.length === 0) continue;
    if (segments.length === 1) {
      const bareCls = isBareBaseClassSelector(segments[0]);
      if (bareCls) {
        const props = bareBaseProps.get(bareCls) ?? new Set<string>();
        bareBaseProps.set(bareCls, props);
        for (const p of rule.properties) props.add(p);
      }
      continue;
    }
    const targetClasses = extractClasses(segments[segments.length - 1]);
    const ancestorGroups = segments.slice(0, -1).map(extractClasses).filter((g) => g.length > 0);
    if (ancestorGroups.length === 0) continue;
    for (const cls of targetClasses) {
      const list = scopedRulesByTarget.get(cls) ?? [];
      scopedRulesByTarget.set(cls, list);
      list.push({ file: rule.file, selector: rule.selector, ancestorGroups, properties: rule.properties });
    }
  }

  const isSelfContainedBare = (cls: string): boolean => {
    const props = bareBaseProps.get(cls);
    if (!props) return false;
    for (const p of props) if (!NON_SUBSTANTIVE_BASE_PROPS.has(p)) return true;
    return false;
  };

  const jsxClassesByFile = new Map<string, Set<string>>();
  const fileByModuleKey = new Map<string, SourceFile>();
  const importsByFile = new Map<string, RelativeImport[]>();
  const controlUsages: ControlUsage[] = [];
  const controlClassesUsed = new Set<string>();
  const importersByModule = new Map<string, string[]>();

  for (const tf of tsxFiles) {
    fileByModuleKey.set(tf.path.replace(/\.(?:ts|tsx)$/, ""), tf);
    jsxClassesByFile.set(tf.path, extractJsxClassNames(tf.content));
    for (const usage of extractControlUsages(tf.path, tf.content)) {
      controlUsages.push(usage);
      for (const c of usage.classes) controlClassesUsed.add(c);
    }
    const imports = extractRelativeImports(tf.path, tf.content);
    importsByFile.set(tf.path, imports);
    for (const imp of imports) {
      const list = importersByModule.get(imp.moduleKey) ?? [];
      importersByModule.set(imp.moduleKey, list);
      list.push(tf.path);
    }
  }

  const effectiveClassesByFile = new Map<string, Set<string>>();
  for (const tf of tsxFiles) {
    const combined = new Set(jsxClassesByFile.get(tf.path) ?? []);
    const wrappers = extractWrappingComponents(tf.content);
    for (const imp of importsByFile.get(tf.path) ?? []) {
      const target = fileByModuleKey.get(imp.moduleKey);
      if (!target) continue;
      if (posix.basename(target.path).startsWith("use-")) {
        for (const cls of extractHookClassNames(target.content)) combined.add(cls);
      } else if (imp.specifiers.some((s) => wrappers.has(s))) {
        for (const cls of jsxClassesByFile.get(target.path) ?? []) combined.add(cls);
      }
    }
    effectiveClassesByFile.set(tf.path, combined);
  }

  const violations: CssScopeViolation[] = [];
  const seenKeys = new Set<string>();

  for (const cls of [...controlClassesUsed].sort()) {
    const bp = bareBaseProps.get(cls);
    if (!bp || !hasAny(bp, BOX_VISUAL_PROPS) || hasAny(bp, GEOMETRY_PROPS)) continue;
    const scopedWithGeometry = (scopedRulesByTarget.get(cls) ?? []).filter((r) => hasAny(r.properties, GEOMETRY_PROPS));
    if (scopedWithGeometry.length === 0) continue;
    const key = `split:${cls}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const sample = scopedWithGeometry[0];
    const requiredAncestors = [...new Set(scopedWithGeometry.flatMap((r) => r.ancestorGroups.flat()))];
    violations.push({
      kind: "split-scope-control",
      className: cls,
      location: `${sample.file} (${sample.selector})`,
      detail: `Class .${cls} defines bare box visual styles without bare padding/font-size/height, while relying on ancestor-scoped "${sample.selector}" (requires: ${requiredAncestors.join(", ")}) for geometry.`,
    });
  }

  for (const usage of controlUsages) {
    const projectClasses = usage.classes.filter(
      (c) => !TAILWIND_TEXT_UTILITY_RE.test(c) && (bareBaseProps.has(c) || scopedRulesByTarget.has(c)),
    );
    if (projectClasses.length === 0 || projectClasses.some(isSelfContainedBare)) continue;
    const scopedClasses = projectClasses.filter((c) => scopedRulesByTarget.has(c));
    const ownClasses = effectiveClassesByFile.get(usage.file) ?? new Set<string>();

    for (const cls of scopedClasses) {
      if (/^(?:is-|has-)/.test(cls) && scopedClasses.some((o) => o !== cls && !/^(?:is-|has-)/.test(o))) continue;
      const rules = scopedRulesByTarget.get(cls) ?? [];
      const satisfiedBy = (acc: Set<string>) =>
        rules.some((r) => r.ancestorGroups.every((group) => group.some((anc) => acc.has(anc))));
      if (satisfiedBy(ownClasses)) continue;

      const missingHosts: string[] = [];
      const checkChain = (filePath: string, acc: Set<string>, visited: Set<string>): boolean => {
        if (visited.has(filePath)) return true;
        visited.add(filePath);
        const merged = new Set(acc);
        for (const c of effectiveClassesByFile.get(filePath) ?? []) merged.add(c);
        if (satisfiedBy(merged)) return true;
        const parents = importersByModule.get(filePath.replace(/\.(?:ts|tsx)$/, "")) ?? [];
        if (parents.length === 0) {
          missingHosts.push(filePath);
          return false;
        }
        return parents.map((p) => checkChain(p, merged, new Set(visited))).every(Boolean);
      };

      const directImporters = importersByModule.get(usage.file.replace(/\.(?:ts|tsx)$/, "")) ?? [];
      const hostSatisfied =
        directImporters.length > 0 && directImporters.every((imp) => checkChain(imp, ownClasses, new Set([usage.file])));
      if (hostSatisfied) continue;

      const key = `orphan:${usage.file}:${usage.line}:${cls}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const required = [...new Set(rules.map((r) => r.ancestorGroups.map((g) => g.join("|")).join(" > ")))];
      violations.push({
        kind: "orphaned-scoped-control",
        className: cls,
        location: `${usage.file}:${usage.line}`,
        detail: `Control .${cls} is only styled under ancestor chain(s) [${required.join(", ")}], which are missing from ${usage.file}${missingHosts.length ? ` and host(s) [${[...new Set(missingHosts)].join(", ")}]` : ""}.`,
      });
    }
  }
  return violations;
}
