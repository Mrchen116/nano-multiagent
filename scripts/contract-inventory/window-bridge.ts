import ts from 'typescript';
import {desktopWindowEvents, htmlFrameHeight, htmlFrameMeasure, htmlPreviewFrameMessage, htmlPreviewHostMessage, sessionChanges, viewerFrameMessage, viewerHostMessage, viewerRequest, wkOperations, wkStatusFunction} from '../../packages/product-contracts/src/window-bridge.js';
import type {SourceFinding} from './source.js';

const viewers = [...viewerFrameMessage.options, ...viewerHostMessage.options].map(s=>s.shape.type.value);
const requests = viewerRequest.options.map(s=>s.shape.type.value);
const wk = Object.keys(wkOperations);
const desktop = Object.values(desktopWindowEvents);
const htmlPreviewHostOps: string[] = htmlPreviewHostMessage.options.map(s=>s.shape.type.value);
const htmlPreviewFrameOps: string[] = htmlPreviewFrameMessage.options.map(s=>s.shape.type.value);
const ops = [...viewers.map(s=>'frame '+s), ...requests.map(s=>'port '+s), ...wk.map(s=>'wk '+s), wkStatusFunction, ...desktop,
  ...sessionChanges.options.map(s=>'session '+s), htmlFrameHeight.shape.type.value, htmlFrameMeasure,
  ...htmlPreviewHostOps.map(s=>'html-preview '+s), ...htmlPreviewFrameOps.map(s=>'html-preview '+s)];
type Emit = (node:ts.Node,boundary:string,role:SourceFinding['role'],operation:string,symbol:string)=>void;
const opTag = (obj?:ts.Node) => obj && ts.isObjectLiteralExpression(obj) ? obj.properties.flatMap(p =>
  ts.isPropertyAssignment(p) && p.name.getText()==='type' && ts.isStringLiteralLike(p.initializer) ? [p.initializer.text] : [])[0] : undefined;

/** Record sends and receives at their product boundaries; schema declarations alone are not a peer. */
export function recordWindowBridge(node:ts.Node, checker:ts.TypeChecker, add:Emit) {
  const file = node.getSourceFile().fileName;
  if (ts.isCallExpression(node)) {
    const expr = node.expression;
    const key = ts.isIdentifier(expr) ? expr.text : ts.isPropertyAccessExpression(expr) ? expr.name.text : '';
    const first = node.arguments[0];
    const record = (role:SourceFinding['role'], operation:string) => add(node,'window-protocol',role,operation,key);
    if (key==='postMessage' && (file.includes('/dsh-trajectory-viewer/src/') || file.endsWith('/agents/agent-trajectory.tsx'))) {
      const raw = opTag(first);
      if (raw) record('consumer','unbound postMessage '+raw);
    } else if (['postViewerFrame','postViewerHost'].includes(key)) {
      const type = opTag(node.arguments[1]); if(type) record('consumer','frame '+type);
    } else if (key==='nativeRequest' && file.includes('/ios-interactive/')) {
      const type = opTag(first); if(type) record('consumer','wk '+type);
    } else if (key==='request' && file.endsWith('/dsh-trajectory-viewer/src/transport.ts') && first && ts.isStringLiteralLike(first)) {
      record('consumer','port '+first.text);
    } else if (key==='safeParse' && ts.isPropertyAccessExpression(expr) && expr.expression.getText()==='viewerRequest' && file.endsWith('/trajectory-frame-port.ts')) {
      for (const type of requests) record('provider','port '+type);
    } else if (key==='addEventListener' && first) {
      const type = checker.getTypeAtLocation(first);
      if (type.isStringLiteral() && desktop.some(x=>x===type.value)) record('provider',type.value);
    } else if (key==='broadcastSessionChange' && first && ts.isStringLiteralLike(first)) record('consumer','session '+first.text);
    else if (key==='receiveSessionChanges' && file.endsWith('/features/auth/auth-session.ts'))
      for (const name of sessionChanges.options) record('provider','session '+name);
    else if (file.endsWith('/components/html-view.tsx')) {
      if (key==='stringify' && first?.getText()==='htmlFrameHeight.shape.type.value') record('consumer',htmlFrameHeight.shape.type.value);
      if (key==='stringify' && first?.getText()==='htmlFrameMeasure') record('provider',htmlFrameMeasure);
      if (key==='postMessage' && first?.getText()==='htmlFrameMeasure') record('consumer',htmlFrameMeasure);
      if (key==='safeParse' && ts.isPropertyAccessExpression(expr) && expr.expression.getText()==='htmlFrameHeight') record('provider',htmlFrameHeight.shape.type.value);
    } else if (file.endsWith('/im-server/src/html-preview-bridge.ts')) {
      if (key==='htmlPreviewBridgeScript') {
        for (const op of htmlPreviewHostOps) record('provider','html-preview '+op);
        for (const op of htmlPreviewFrameOps) record('consumer','html-preview '+op);
      }
    } else if (file.endsWith('/attachments/html-preview-bridge.ts')) {
      const tag = opTag(first);
      if (key==='postMessage' && tag && htmlPreviewHostOps.includes(tag)) {
        record('consumer','html-preview '+tag);
      }
    }
  }
  if (file.endsWith('/attachments/html-preview-bridge.ts') && ts.isBinaryExpression(node)
      && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(node.operatorToken.kind)
      && node.left.getText()==='payload.type' && ts.isStringLiteralLike(node.right)
      && htmlPreviewFrameOps.includes(node.right.text)) {
    add(node,'window-protocol','provider','html-preview '+node.right.text,'payload.type');
  }
  if (file.endsWith('/ios-interactive/main.tsx') && ts.isBinaryExpression(node) && node.operatorToken.kind===ts.SyntaxKind.EqualsToken
      && ts.isElementAccessExpression(node.left) && node.left.expression.getText()==='window'
      && node.left.argumentExpression.getText()==='wkStatusFunction')
    add(node,'window-protocol','provider',wkStatusFunction,'window[wkStatusFunction]');
  if ((file.endsWith('/dsh-trajectory-viewer/src/boot.jsx') || file.endsWith('/agents/agent-trajectory.tsx'))
      && ts.isBinaryExpression(node) && ts.isStringLiteralLike(node.right) && ['data.type','message.data.type'].includes(node.left.getText())
      && [ts.SyntaxKind.EqualsEqualsEqualsToken,ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(node.operatorToken.kind))
    add(node,'window-protocol','provider','frame '+node.right.text,'message.type');
}

export function nativeWindowRows(syntax:string, isSwift:boolean) {
  const result:Array<{index:number; role:SourceFinding['role']; operation:string; symbol:string}> = [];
  if (isSwift) {
    for (const hit of syntax.matchAll(/\.evaluateJavaScript\(\s*\+\s*WKBridgeOperation\.statusFunction\b/g))
      result.push({index:hit.index,role:'consumer',operation:wkStatusFunction,symbol:'evaluateJavaScript'});
    const start = syntax.indexOf('func webRequest(');
    if (start >= 0) {
      const body = syntax.slice(start).split(/\n    (?:private )?func /,1)[0];
      for (const clause of body.matchAll(/case\s+((?:\.\w+[\s,]*)+):/g)) {
        for (const label of clause[1].matchAll(/\.(\w+)/g)) {
          if (label[1]==='height') continue; // The coordinator owns view sizing.
          const key = label[1].replace(/[A-Z]/g, c=>'-'+c.toLowerCase());
          result.push({index:start+clause.index,role:'provider',operation:'wk '+key,symbol:'webRequest'});
        }
      }
    }
    for (const hit of syntax.matchAll(/if\s+operation\s*==\s*\.height\b/g))
      result.push({index:hit.index,role:'provider',operation:'wk height',symbol:'WKScriptMessageHandlerWithReply'});
  } else {
    for (const hit of syntax.matchAll(/desktop_http::WINDOW_([A-Z]+)/g)) {
      const key = hit[1].toLowerCase();
      const name = desktopWindowEvents[key as keyof typeof desktopWindowEvents];
      result.push({index:hit.index,role:'consumer',operation:name ?? key,symbol:hit[0]});
    }
  }
  return result;
}

export function compareWindowBridgeSources(rows:readonly SourceFinding[]) {
  const seen = rows.filter(r=>r.boundary==='window-protocol'), known = new Set(ops);
  const failures = seen.filter(row=>!known.has(row.operation)).map(row=>`${row.file}:${row.line} unknown ${row.operation}`);
  for (const op of known) for (const role of ['consumer','provider'] as const)
    if (!seen.some(row=>row.operation===op && row.role===role)) failures.push(`missing ${role} ${op}`);
  return failures.sort();
}
