import {z} from 'zod';
import {resourceHttp} from './im-service-http.js';

const text = z.string(), number = z.number(), bool = z.boolean();
const bookmark = z.object({top:number, firstSeq:number.optional(), rowKey:text.nullish(), detailTab:text.optional()});
export const viewerInitialCatalog = z.object({capturedAt:number,result:z.json()});
const viewerInit = z.object({type:z.literal('nano-trajectory-init'),sessionId:text,active:bool,version:text,assetBase:text,language:text,theme:text,
  targetRunId:text.optional(), parentSessionId:text.optional(),position:bookmark.optional(),
  initialCatalog:viewerInitialCatalog.optional()});
export const viewerHostMessage = z.discriminatedUnion('type', [viewerInit,z.object({type:z.literal('viewer-visibility'),active:bool})]);
export const viewerFrameMessage = z.discriminatedUnion('type', [
  z.object({type:z.literal('nano-trajectory-ready')}),
  bookmark.extend({type:z.literal('viewer-position')}),
  z.object({type:z.literal('viewer-status'),state:z.enum(['ready','interrupted','error']),message:text.optional()}),
  z.object({type:z.literal('viewer-navigate'),run:z.looseObject({runId:text,sessionId:text,parentSessionId:text,label:text.optional()})}),
]);

export const viewerRequest = z.discriminatedUnion('type', [
  z.object({type:z.literal('call'),requestId:text,method:text,params:z.json().optional()}),
  z.object({type:z.literal('open'),requestId:text,method:text,params:z.json().optional(),initialBatch:bool.optional()}),
  z.object({type:z.literal('next'),requestId:text,streamId:text}), z.object({type:z.literal('abort'),requestId:text,streamId:text}),
]);
export const viewerResult = z.discriminatedUnion('type', [
  z.object({type:z.literal('result'),requestId:text,value:z.json()}),
  z.object({type:z.literal('error'),requestId:text,code:text,message:text}),
]);
export const viewerFragment = z.object({type:z.literal('trajectory-fragment'),transferId:text,index:number.int().nonnegative(),
  final:bool,data:text,observerId:text.optional(),requestId:text.optional()});

/** Frame families are distinct so only the host can transfer the read capability. */
export function postViewerHost(target: Window, message:z.input<typeof viewerHostMessage>, ports:Transferable[] = []) {
  target.postMessage(viewerHostMessage.parse(message), '*', ports);
}
export function postViewerFrame(target: Window, message:z.input<typeof viewerFrameMessage>) {
  target.postMessage(viewerFrameMessage.parse(message), '*');
}

export const sessionChanges = z.enum(['login','logout']);
export const sessionChannelName = 'im-session';
export function receiveSessionChanges(channel:BroadcastChannel, receive:(change:typeof sessionChanges._output)=>void) {
  channel.onmessage = ({data}) => {
    const change = sessionChanges.safeParse(data);
    if (change.success) receive(change.data);
  };
}
export function sendSessionChange(channel:BroadcastChannel, change:typeof sessionChanges._output) {
  channel.postMessage(sessionChanges.parse(change));
}
export const desktopShellReady = '__CREWDEN_SHELL_READY__';
export const desktopWindowEvents = {
  navigate:'crewden:navigate', updater:'crewden:updater-changed', autostart:'crewden:login-autostart-changed',
  context:'crewden:host-context-updated', reload:'crewden:before-hot-reload',
} as const;
export const desktopNavigation = text;
export const htmlFrameMeasure = 'iui-html-view-measure';
export const htmlFrameHeight = z.object({type:z.literal('iui-html-view-height'),height:number});
export const htmlPreviewBridgeMarker = 'nanoHtmlPreviewBridge';
export const htmlPreviewRect = z.object({x:number, y:number, w:number, h:number});
export const htmlPreviewExternalLink = z.object({href:text, text:text, rects:z.array(htmlPreviewRect)});
export const htmlPreviewAnnotateMark = z.object({
  id: text,
  index: number.int().min(1),
  variant: z.enum(['posted', 'draft', 'active-draft']),
  target_kind: z.enum(['element', 'text']),
  css_selector: text.optional(),
  quote: text.optional(),
  prefix: text.optional(),
  suffix: text.optional(),
  text_start: number.int().min(0).optional(),
  text_end: number.int().min(0).optional(),
  label: text.optional(),
});
export const htmlPreviewHostMessage = z.discriminatedUnion('type', [
  z.object({
    [htmlPreviewBridgeMarker]: z.literal(1),
    nonce: text,
    type: z.literal('activate'),
    documentEpoch: text,
  }),
  z.object({
    [htmlPreviewBridgeMarker]: z.literal(1),
    nonce: text,
    type: z.literal('annotate-mode'),
    documentEpoch: text,
    elements: bool,
    text: bool,
  }),
  z.object({
    [htmlPreviewBridgeMarker]: z.literal(1),
    nonce: text,
    type: z.literal('annotate-show'),
    documentEpoch: text,
    marks: z.array(htmlPreviewAnnotateMark).max(200),
    activeId: text.nullish(),
  }),
  z.object({
    [htmlPreviewBridgeMarker]: z.literal(1),
    nonce: text,
    type: z.literal('annotate-focus'),
    documentEpoch: text,
    id: text.optional(),
    target_kind: z.enum(['element', 'text']).optional(),
    css_selector: text.optional(),
    quote: text.optional(),
    prefix: text.optional(),
    suffix: text.optional(),
    text_start: number.int().min(0).optional(),
    text_end: number.int().min(0).optional(),
  }),
  z.object({
    [htmlPreviewBridgeMarker]: z.literal(1),
    nonce: text,
    type: z.literal('annotate-track'),
    documentEpoch: text,
    id: text.nullable(),
    selection: bool.optional(),
  }),
  z.object({
    [htmlPreviewBridgeMarker]: z.literal(1),
    nonce: text,
    type: z.literal('annotate-clear-selection'),
    documentEpoch: text,
  }),
]);
export const htmlPreviewFrameMessage = z.discriminatedUnion('type', [
  z.object({
    [htmlPreviewBridgeMarker]: z.literal(1),
    nonce: text,
    documentEpoch: text,
    type: z.literal('links'),
    links: z.array(htmlPreviewExternalLink),
  }),
  z.object({
    [htmlPreviewBridgeMarker]: z.literal(1),
    nonce: text,
    documentEpoch: text,
    type: z.literal('annotate-selected'),
    target_kind: z.enum(['element', 'text']),
    css_selector: text.optional(),
    quote: text.optional(),
    prefix: text.optional(),
    suffix: text.optional(),
    text_start: number.int().min(0).optional(),
    text_end: number.int().min(0).optional(),
    label: text.optional(),
    headings: z.array(text).max(3).optional(),
    region: text.optional(),
    rect: htmlPreviewRect,
    inView: bool,
  }),
  z.object({
    [htmlPreviewBridgeMarker]: z.literal(1),
    nonce: text,
    documentEpoch: text,
    type: z.literal('annotate-unselected'),
  }),
  z.object({
    [htmlPreviewBridgeMarker]: z.literal(1),
    nonce: text,
    documentEpoch: text,
    type: z.literal('annotate-cancelled'),
  }),
  z.object({
    [htmlPreviewBridgeMarker]: z.literal(1),
    nonce: text,
    documentEpoch: text,
    type: z.literal('annotate-anchored'),
    results: z.array(z.object({
      id: text,
      state: z.enum(['attached', 'orphaned']),
      rect: htmlPreviewRect.optional(),
      inView: bool.optional(),
    })),
  }),
  z.object({
    [htmlPreviewBridgeMarker]: z.literal(1),
    nonce: text,
    documentEpoch: text,
    type: z.literal('annotate-activated'),
    id: text,
    rect: htmlPreviewRect,
  }),
  z.object({
    [htmlPreviewBridgeMarker]: z.literal(1),
    nonce: text,
    documentEpoch: text,
    type: z.literal('annotate-tracked'),
    id: text.optional(),
    selection: bool.optional(),
    state: z.enum(['attached', 'orphaned']),
    rect: htmlPreviewRect.optional(),
    inView: bool,
  }),
]);

export const wkHandler = 'intelligentUI';
export const wkStatusFunction = 'nanoSetStatus';
export const wkStatus = z.object({disabled:bool});
export const wkState = z.record(text,z.json());
export const wkActionEvent = z.looseObject({type:text, params:wkState.optional(), humanFriendlyMessage:text.optional()});
const stateReport = {state:wkState,sequence:number.int(),touched:bool.optional()};
const report = {state:wkState.optional(),sequence:number.int().optional(),touched:bool.optional(),label:text.optional()};
const receipt = z.object({message_id:text,delivery_status:text});
const row = z.object({id:text,sender:text,content:text,delivery_status:text});
const nativeOp = <const T extends string,S extends z.ZodRawShape,R extends z.ZodType>(type:T, fields:S, reply:R) =>
  ({request:z.object({type:z.literal(type), ...fields}),reply});

/** WebKit message names, envelopes and successful reply branches. Native authorization stays with the card runtime. */
export const wkOperations = {
  ready:nativeOp('ready',{},z.object({source:text,state:wkState,disabled:bool})),
  height:nativeOp('height',{height:number},z.null()),
  error:nativeOp('error',{message:text},z.null()),
  state:nativeOp('state',stateReport,z.null()),
  resource:nativeOp('resource',{path:text},z.record(text,z.json())),
  tool:nativeOp('tool',{...report,name:z.enum(['conversation_messages','continue_conversation']),args:wkState},z.union([z.array(row),receipt])),
  action:nativeOp('action',{...report,event:wkActionEvent},z.union([z.null(),z.literal(true),receipt])),
  'attachment-image':nativeOp('attachment-image',{index:number.int()},z.object({data:text,mime:z.enum(['image/png','image/jpeg','image/webp','image/gif'])})),
  'attachment-open':nativeOp('attachment-open',{index:number.int()},z.null()),
  'attachment-visible':nativeOp('attachment-visible',{index:number.int(),visible:bool},z.null()),
} as const;

type WKOps = typeof wkOperations;
export type WKOperation = keyof WKOps;
export type WKInput<K extends WKOperation = WKOperation> = z.input<WKOps[K]['request']>;
export type WKReply<K extends WKOperation> = z.output<WKOps[K]['reply']>;
export function decodeWKReply<K extends WKOperation>(input: WKInput<K>, raw:unknown, resourcePath?:string): WKReply<K> {
  if (input.type === 'resource') {
    const path = resourcePath ?? new URL(input.path, 'http://im.invalid').pathname;
    const resource = Object.values(resourceHttp).find(op => op.route.url === path);
    if (!resource) throw new Error('This resource is not connected');
    resource.response.parse(raw);
  }
  const reply = input.type === 'tool' ? input.name === 'conversation_messages' ? z.array(row) : receipt : wkOperations[input.type].reply;
  return reply.parse(raw) as WKReply<K>;
}

/** Build the strict sandboxing CSP header for single-file HTML attachment previews.
 *
 * Defense in depth: includes `sandbox allow-scripts` so even direct navigation to the
 * preview URL executes in an opaque origin without access to IM cookies or storage.
 */
export function buildHtmlPreviewCsp(embedded = false): string {
  return [
    "default-src 'none'",
    ...(embedded ? [] : ["sandbox allow-scripts"]),
    "script-src 'unsafe-inline' https:",
    "style-src 'unsafe-inline' https:",
    "img-src data: blob: https:",
    "font-src data: https:",
    "media-src data: blob: https:",
    "connect-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "worker-src 'none'",
    ...(embedded ? [] : ["frame-ancestors 'self'"]),
  ].join("; ");
}

function escapeJsStringForScript(value: string): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** Static untrusted external-link & DOM annotation bridge injected into sandboxed HTML previews.
 *
 * Runs before document scripts inside `<iframe sandbox="allow-scripts">` (opaque origin) to capture
 * native DOM prototypes, render highlights in a closed ShadowRoot, and report W3C DOM selectors.
 * The parent treats every message from this script as hostile input, independently validates all
 * URLs, strings, and coordinate bounds, and owns all comment editors, drafts, and write permissions.
 */
export function htmlPreviewBridgeScript(frame?: { nonce: string; parentOrigin: string }): string {
  const search = frame ? escapeJsStringForScript(new URLSearchParams({
    bridge_nonce: frame.nonce, bridge_parent_origin: frame.parentOrigin,
  }).toString()) : "window.location.search";
  return `<script>(function(){
"use strict";
try{
if(window.parent===window)return;
var qs=new URLSearchParams(${search});
var nonce=qs.get("bridge_nonce");
var rawOrigin=qs.get("bridge_parent_origin");
if(!nonce||!rawOrigin)return;
var parentOrigin="";
try{
var u=new URL(rawOrigin);
if((u.protocol==="http:"||u.protocol==="https:")&&u.origin===rawOrigin)parentOrigin=u.origin;
}catch(_){return;}
if(!parentOrigin)return;
var MARKER=${escapeJsStringForScript(htmlPreviewBridgeMarker)};
var MAX_LINKS=64;
var MAX_RECTS=8;
var MAX_MARKS=200;
var MAX_QUOTE=400;
var MAX_CTX=64;
var MAX_SEL=600;
var MAX_LABEL=120;
var MAX_HEADING=80;
var MAX_HEADINGS=3;
var MAX_REGION=80;
var _postMessage=window.parent.postMessage.bind(window.parent);
var _attachShadow=Element.prototype.attachShadow;
var _getBoundingClientRect=Element.prototype.getBoundingClientRect;
var _getClientRects=Element.prototype.getClientRects;
var _querySelectorAll=Document.prototype.querySelectorAll;
var _querySelector=Document.prototype.querySelector;
var _createTreeWalker=Document.prototype.createTreeWalker;
var _createRange=Document.prototype.createRange;
var _getComputedStyle=typeof window.getComputedStyle==="function"?window.getComputedStyle.bind(window):null;
var _cssEscape=(window.CSS&&typeof window.CSS.escape==="function")?window.CSS.escape.bind(window.CSS):null;
var _MutationObserver=typeof window.MutationObserver==="function"?window.MutationObserver:null;
var _raf=typeof window.requestAnimationFrame==="function"?window.requestAnimationFrame.bind(window):function(fn){return window.setTimeout(fn,16);};
var _setTimeout=window.setTimeout.bind(window);
var _clearTimeout=window.clearTimeout.bind(window);
var documentEpoch=null;
var linkScheduled=0;
var renderScheduled=0;
var mutTimer=0;
var selTimer=0;
var flashId=null;
var flashTimer=0;
var mode={elements:false,text:false};
var marks=[];
var activeId=null;
var trackState={id:null,selection:false};
var lastAnchorSig="";
var lastTrackSig="";
var hoveredEl=null;
var layerHost=null;
var layerShadow=null;
var layerMarksRoot=null;
var layerHoverBox=null;
var layerHoverTag=null;
var cachedMarkRects={};
var SKIP_TAGS={SCRIPT:1,STYLE:1,NOSCRIPT:1,TEMPLATE:1};
var BLOCK_TAGS={ADDRESS:1,ARTICLE:1,ASIDE:1,BLOCKQUOTE:1,DD:1,DETAILS:1,DIV:1,DL:1,DT:1,FIGCAPTION:1,FIGURE:1,FOOTER:1,H1:1,H2:1,H3:1,H4:1,H5:1,H6:1,HEADER:1,HR:1,LI:1,MAIN:1,NAV:1,OL:1,P:1,PRE:1,SECTION:1,SUMMARY:1,TABLE:1,TBODY:1,TD:1,TFOOT:1,TH:1,THEAD:1,TR:1,UL:1};
function send(payload){
if(!documentEpoch)return;
payload[MARKER]=1;
payload.nonce=nonce;
payload.documentEpoch=documentEpoch;
try{_postMessage(payload,parentOrigin);}catch(_){}
}
function stripInv(s){return (typeof s==="string"?s:"").replace(/[\\x00-\\x08\\x0b\\x0c\\x0e-\\x1f\\x7f\\u200B-\\u200F\\u202A-\\u202E\\u2066-\\u2069\\uFEFF]/g,"");}
function normText(s,max){return stripInv(s).replace(/\\s+/g," ").trim().slice(0,max||200);}
function cssEsc(val){
if(_cssEscape){try{return _cssEscape(val);}catch(_){}}
var str=String(val),out="";
for(var i=0;i<str.length;i++){
var c=str.charCodeAt(i);
if(c===0){out+="\\ufffd";continue;}
if((c>=0x30&&c<=0x39&&i===0)||(c>=0x30&&c<=0x39&&i===1&&str.charCodeAt(0)===0x2d)){out+="\\\\"+c.toString(16)+" ";continue;}
if((c>=0x30&&c<=0x39)||(c>=0x41&&c<=0x5a)||(c>=0x61&&c<=0x7a)||c===0x2d||c===0x5f||c>=0x80){out+=str.charAt(i);}
else{out+="\\\\"+str.charAt(i);}
}
return out;
}
function isLayerNode(node){
if(!layerHost||!node)return false;
return node===layerHost||(layerHost.contains&&layerHost.contains(node));
}
function ensureLayer(){
if(layerShadow&&layerHost&&layerHost.isConnected)return true;
if(!document.documentElement||typeof _attachShadow!=="function")return false;
var host=document.createElement("div");
host.setAttribute("data-nano-annotate-layer","1");
host.style.cssText="position:fixed;inset:0;pointer-events:none;z-index:2147483646;overflow:hidden;margin:0;padding:0;border:0;";
var shadow=_attachShadow.call(host,{mode:"closed"});
var style=document.createElement("style");
style.textContent=
":host{all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483646;overflow:hidden;}"+
".root{position:fixed;inset:0;pointer-events:none;overflow:hidden;}"+
".hl{position:fixed;box-sizing:border-box;pointer-events:none;border-radius:3px;transition:background-color 120ms ease,outline-color 120ms ease;}"+
".hl--posted{background:rgba(245,158,11,0.20);outline:1.5px solid rgba(217,119,6,0.72);}"+
".hl--draft{background:rgba(59,130,246,0.18);outline:1.5px dashed rgba(37,99,235,0.82);}"+
".hl--active-draft{background:rgba(59,130,246,0.24);outline:2px solid rgba(37,99,235,0.92);}"+
".hl--active{outline-width:2px;box-shadow:0 0 0 2px rgba(59,130,246,0.22);}"+
".hl--flash{animation:nanoAnnFlash 1.6s ease-out;}"+
"@keyframes nanoAnnFlash{0%{box-shadow:0 0 0 4px rgba(245,158,11,0.55);background:rgba(245,158,11,0.36);}100%{box-shadow:0 0 0 0 rgba(245,158,11,0);}}"+
".badge{position:fixed;pointer-events:auto;cursor:pointer;display:flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 4px;border-radius:999px;border:1.5px solid #fff;font:600 10px/1 -apple-system,BlinkMacSystemFont,sans-serif;color:#fff;box-shadow:0 1px 4px rgba(0,0,0,0.26);transform:translate(-50%,-50%);user-select:none;}"+
".badge--posted{background:#d97706;}"+
".badge--draft{background:#2563eb;}"+
".badge:hover{transform:translate(-50%,-50%) scale(1.12);}"+
".hover{position:fixed;box-sizing:border-box;pointer-events:none;border:2px solid #2563eb;background:rgba(37,99,235,0.10);border-radius:4px;display:none;}"+
".hover-tag{position:fixed;pointer-events:none;padding:2px 6px;border-radius:4px;background:#1e3a8a;color:#fff;font:500 11px/1.3 -apple-system,BlinkMacSystemFont,sans-serif;white-space:nowrap;max-width:260px;overflow:hidden;text-overflow:ellipsis;box-shadow:0 2px 6px rgba(0,0,0,0.2);display:none;}";
var marksRoot=document.createElement("div");
marksRoot.className="root";
var hoverBox=document.createElement("div");
hoverBox.className="hover";
var hoverTag=document.createElement("div");
hoverTag.className="hover-tag";
shadow.appendChild(style);
shadow.appendChild(marksRoot);
shadow.appendChild(hoverBox);
shadow.appendChild(hoverTag);
document.documentElement.appendChild(host);
layerHost=host;
layerShadow=shadow;
layerMarksRoot=marksRoot;
layerHoverBox=hoverBox;
layerHoverTag=hoverTag;
return true;
}
function isHiddenOrDetached(el){
if(!el||!el.isConnected||isLayerNode(el))return true;
try{
var rects=_getClientRects.call(el);
if(!rects||rects.length===0)return true;
}catch(_){return true;}
var cur=el;
while(cur&&cur.nodeType===1){
if(cur.hasAttribute&&cur.hasAttribute("hidden"))return true;
if(_getComputedStyle){
var st=_getComputedStyle(cur);
if(st&&(st.display==="none"||st.visibility==="hidden"||parseFloat(st.opacity||"1")===0||st.contentVisibility==="hidden"))return true;
}
cur=cur.parentElement;
}
return false;
}
function computeClipRect(el){
var clip={left:0,top:0,right:window.innerWidth||0,bottom:window.innerHeight||0};
var cur=el&&el.parentElement?el.parentElement:null;
while(cur&&cur!==document.documentElement&&cur!==document.body){
if(_getComputedStyle){
var st=_getComputedStyle(cur);
if(st){
var ov=(st.overflow||"")+" "+(st.overflowX||"")+" "+(st.overflowY||"");
if(/hidden|clip|scroll|auto/.test(ov)){
var cr=_getBoundingClientRect.call(cur);
if(cr){
if(cr.left>clip.left)clip.left=cr.left;
if(cr.top>clip.top)clip.top=cr.top;
if(cr.right<clip.right)clip.right=cr.right;
if(cr.bottom<clip.bottom)clip.bottom=cr.bottom;
}
}
}
}
cur=cur.parentElement;
}
return clip;
}
function intersectRect(r,clip){
if(!r)return null;
var x1=Math.max(clip.left,r.left);
var y1=Math.max(clip.top,r.top);
var x2=Math.min(clip.right,r.right);
var y2=Math.min(clip.bottom,r.bottom);
var w=x2-x1,h=y2-y1;
if(w<1||h<1)return null;
return {x:Math.round(x1*10)/10,y:Math.round(y1*10)/10,w:Math.round(w*10)/10,h:Math.round(h*10)/10};
}
function roundRect(r){
return {x:Math.round(r.left*10)/10,y:Math.round(r.top*10)/10,w:Math.max(1,Math.round(r.width*10)/10),h:Math.max(1,Math.round(r.height*10)/10)};
}
function buildCssSelector(el){
if(!el||el.nodeType!==1)return"";
var parts=[];
var cur=el;
while(cur&&cur.nodeType===1&&cur!==document.documentElement){
var tag=(cur.localName||cur.tagName||"div").toLowerCase();
var id=cur.getAttribute?cur.getAttribute("id"):"";
if(id){
var idSel="#"+cssEsc(id);
try{
if(_querySelectorAll.call(document,idSel).length===1){parts.unshift(idSel);break;}
}catch(_){}
}
var seg=cssEsc(tag);
if(cur.classList&&cur.classList.length>0){
var added=0;
for(var ci=0;ci<cur.classList.length&&added<2;ci++){
var cls=cur.classList[ci];
if(cls&&cls.length<=40){seg+="."+cssEsc(cls);added++;}
}
}
var parent=cur.parentElement;
if(parent){
var sameTag=0,pos=0;
for(var si=0;si<parent.children.length;si++){
var sib=parent.children[si];
if((sib.localName||sib.tagName||"").toLowerCase()===tag){
sameTag++;
if(sib===cur)pos=sameTag;
}
}
if(sameTag>1&&pos>0)seg+=":nth-of-type("+pos+")";
}
var nextLen=parts.length>0?parts.join(" > ").length+3+seg.length:seg.length;
if(parts.length>0&&nextLen>MAX_SEL)break;
parts.unshift(seg);
if(cur===document.body)break;
cur=parent;
}
return parts.join(" > ");
}
function buildElementLabel(el){
if(!el||el.nodeType!==1)return"HTML element";
var tag=(el.localName||el.tagName||"div").toLowerCase();
var id=el.getAttribute?el.getAttribute("id"):"";
var head=tag+(id?"#"+id.slice(0,24):(el.classList&&el.classList.length>0?"."+el.classList[0].slice(0,24):""));
var txt=normText(el.getAttribute("aria-label")||el.getAttribute("alt")||el.textContent||"",60);
return normText(txt?head+" "+txt:head,MAX_LABEL);
}
function buildVisibleFlatIndex(){
var segments=[],text="",prevBlock=null;
var root=document.body||document.documentElement;
if(!root||typeof _createTreeWalker!=="function")return{text:"",segments:[],collapsed:"",collapsedToRaw:[]};
var tw=_createTreeWalker.call(document,root,4,null);
var node;
while((node=tw.nextNode())){
var val=node.nodeValue||"";
if(!val)continue;
var parent=node.parentElement;
if(!parent||isLayerNode(parent))continue;
var tag=(parent.tagName||"").toUpperCase();
if(SKIP_TAGS[tag])continue;
if(isHiddenOrDetached(parent))continue;
var block=parent;
while(block&&block!==root&&!BLOCK_TAGS[(block.tagName||"").toUpperCase()])block=block.parentElement;
if(prevBlock&&block!==prevBlock&&text.length>0&&!/\\s$/.test(text)&&!/^\\s/.test(val))text+="\\n";
var start=text.length;
text+=val;
segments.push({node:node,start:start,end:text.length});
prevBlock=block;
}
var collapsed="",collapsedToRaw=[],inWs=false;
for(var i=0;i<text.length;i++){
var ch=text.charAt(i);
if(/\\s/.test(ch)){if(!inWs){collapsed+=" ";collapsedToRaw.push(i);inWs=true;}}
else{collapsed+=ch;collapsedToRaw.push(i);inWs=false;}
}
return{text:text,segments:segments,collapsed:collapsed,collapsedToRaw:collapsedToRaw};
}
function scoreCtx(before,after,prefix,suffix){
var score=0;
if(prefix){
var a=before.toLowerCase(),b=prefix.toLowerCase(),m=0;
while(m<a.length&&m<b.length&&a.charAt(a.length-1-m)===b.charAt(b.length-1-m))m++;
score+=m*2;
}
if(suffix){
var c=after.toLowerCase(),d=suffix.toLowerCase(),n=0;
while(n<c.length&&n<d.length&&c.charAt(n)===d.charAt(n))n++;
score+=n*2;
}
return score;
}
function locateTextRange(idx,sel){
var quote=typeof sel.quote==="string"?sel.quote.trim():"";
if(!quote||!idx.text)return null;
var colQ=quote.replace(/\\s+/g," ").trim().toLowerCase();
if(typeof sel.text_start==="number"&&typeof sel.text_end==="number"&&sel.text_start>=0&&sel.text_end>sel.text_start&&sel.text_end<=idx.text.length){
var direct=idx.text.slice(sel.text_start,sel.text_end);
if(direct===quote||direct.toLowerCase()===quote.toLowerCase()||direct.replace(/\\s+/g," ").trim().toLowerCase()===colQ){
return{start:sel.text_start,end:sel.text_end};
}
}
var cands=[],from=0,pos;
while((pos=idx.text.indexOf(quote,from))!==-1){cands.push({start:pos,end:pos+quote.length});from=pos+1;}
if(cands.length===0){
var lt=idx.text.toLowerCase(),lq=quote.toLowerCase();from=0;
while((pos=lt.indexOf(lq,from))!==-1){cands.push({start:pos,end:pos+quote.length});from=pos+1;}
}
if(cands.length===0&&colQ){
var lc=idx.collapsed.toLowerCase();from=0;
while((pos=lc.indexOf(colQ,from))!==-1){
var rs=idx.collapsedToRaw[pos],re=idx.collapsedToRaw[pos+colQ.length-1];
if(rs!==undefined&&re!==undefined)cands.push({start:rs,end:Math.min(idx.text.length,re+1)});
from=pos+1;
}
}
if(cands.length===0)return null;
if(cands.length===1)return cands[0];
var best=cands[0],bestScore=-1;
for(var i=0;i<cands.length;i++){
var c=cands[i];
var before=idx.text.slice(Math.max(0,c.start-MAX_CTX),c.start);
var after=idx.text.slice(c.end,Math.min(idx.text.length,c.end+MAX_CTX));
var sc=scoreCtx(before,after,sel.prefix,sel.suffix);
if(typeof sel.text_start==="number")sc+=1/(1+Math.abs(c.start-sel.text_start)/50);
if(sc>bestScore){bestScore=sc;best=c;}
}
return best;
}
function rangeFromFlat(idx,flatRange){
var startNode=null,startOff=0,endNode=null,endOff=0;
for(var i=0;i<idx.segments.length;i++){
var s=idx.segments[i];
if(!startNode&&flatRange.start>=s.start&&flatRange.start<s.end){startNode=s.node;startOff=flatRange.start-s.start;}
if(flatRange.end>s.start&&flatRange.end<=s.end){endNode=s.node;endOff=flatRange.end-s.start;break;}
}
if(!startNode||!endNode)return null;
var range=_createRange.call(document);
range.setStart(startNode,startOff);
range.setEnd(endNode,endOff);
return range;
}
function textMatchesQuote(el,quote){
if(!quote)return true;
var expected=normText(quote,MAX_QUOTE).toLowerCase();
if(!expected)return true;
var actual=normText((el.textContent||el.getAttribute("aria-label")||el.getAttribute("alt")||""),MAX_QUOTE).toLowerCase();
if(!actual)return false;
if(actual===expected)return true;
var probeLen=Math.min(24,expected.length,actual.length);
if(probeLen>=4&&(actual.indexOf(expected.slice(0,probeLen))!==-1||expected.indexOf(actual.slice(0,probeLen))!==-1))return true;
return false;
}
function resolveMarkGeometry(mark,idx){
if(mark.target_kind==="element"){
var el=null;
if(mark.css_selector){
try{el=_querySelector.call(document,mark.css_selector);}catch(_){el=null;}
}
if(el){
if(isHiddenOrDetached(el))return{state:"orphaned",el:null,rects:[],rawRect:null,inView:false};
if(textMatchesQuote(el,mark.quote)){
var clip=computeClipRect(el);
var raw=_getBoundingClientRect.call(el);
var clipped=intersectRect(raw,clip);
return{state:"attached",el:el,rects:clipped?[clipped]:[],rawRect:roundRect(raw),inView:Boolean(clipped)};
}
}
if(mark.quote){
var tr=locateTextRange(idx,mark);
if(tr){
var r=rangeFromFlat(idx,tr);
if(r){
var startParent=r.startContainer&&r.startContainer.nodeType===1?r.startContainer:r.startContainer.parentElement;
var anc=startParent||(r.commonAncestorContainer&&r.commonAncestorContainer.nodeType===1?r.commonAncestorContainer:r.commonAncestorContainer.parentElement);
if(anc&&!isHiddenOrDetached(anc)){
var tclip=computeClipRect(anc),rr=r.getClientRects(),vis=[];
for(var k=0;k<rr.length;k++){var cr=intersectRect(rr[k],tclip);if(cr)vis.push(cr);}
return{state:"attached",el:anc,rects:vis,rawRect:roundRect(r.getBoundingClientRect()),inView:vis.length>0};
}
}
}
}
return{state:"orphaned",el:null,rects:[],rawRect:null,inView:false};
}
var flat=locateTextRange(idx,mark);
if(flat){
var range=rangeFromFlat(idx,flat);
if(range){
var leafEl=range.startContainer&&range.startContainer.nodeType===1?range.startContainer:range.startContainer.parentElement;
var hostEl=leafEl||(range.commonAncestorContainer&&range.commonAncestorContainer.nodeType===1?range.commonAncestorContainer:range.commonAncestorContainer.parentElement);
if(hostEl&&!isHiddenOrDetached(hostEl)){
var clip2=computeClipRect(hostEl),rawRects=range.getClientRects(),visible=[];
for(var j=0;j<rawRects.length;j++){var clipped2=intersectRect(rawRects[j],clip2);if(clipped2)visible.push(clipped2);}
return{state:"attached",el:hostEl,rects:visible,rawRect:roundRect(range.getBoundingClientRect()),inView:visible.length>0};
}
}
}
if(!mark.quote&&mark.css_selector){
var fb=null;
try{fb=_querySelector.call(document,mark.css_selector);}catch(_){fb=null;}
if(fb&&!isHiddenOrDetached(fb)){
var fbClip=computeClipRect(fb),fbRaw=_getBoundingClientRect.call(fb),fbVis=intersectRect(fbRaw,fbClip);
return{state:"attached",el:fb,rects:fbVis?[fbVis]:[],rawRect:roundRect(fbRaw),inView:Boolean(fbVis)};
}
}
return{state:"orphaned",el:null,rects:[],rawRect:null,inView:false};
}
function renderMarks(){
renderScheduled=0;
if(!documentEpoch)return;
if(!ensureLayer())return;
var idx=buildVisibleFlatIndex();
var frag=document.createDocumentFragment();
var results=[];
cachedMarkRects={};
for(var i=0;i<marks.length&&i<MAX_MARKS;i++){
var m=marks[i];
var geom=resolveMarkGeometry(m,idx);
var primaryRect=geom.rects.length>0?geom.rects[0]:geom.rawRect;
cachedMarkRects[m.id]={state:geom.state,rect:primaryRect,inView:geom.inView,el:geom.el};
results.push({id:m.id,state:geom.state,rect:primaryRect||undefined,inView:geom.inView});
if(geom.state!=="attached"||geom.rects.length===0)continue;
for(var ri=0;ri<geom.rects.length;ri++){
var rc=geom.rects[ri];
var box=document.createElement("div");
box.className="hl hl--"+m.variant+(m.id===activeId?" hl--active":"")+(m.id===flashId?" hl--flash":"");
box.style.left=rc.x+"px";
box.style.top=rc.y+"px";
box.style.width=rc.w+"px";
box.style.height=rc.h+"px";
frag.appendChild(box);
}
if(m.variant!=="active-draft"){
var anchorRect=geom.rects[0];
var badge=document.createElement("button");
badge.type="button";
badge.className="badge badge--"+m.variant;
badge.textContent=String(m.index);
badge.style.left=(anchorRect.x+anchorRect.w)+"px";
badge.style.top=anchorRect.y+"px";
(function(markId,rectSnapshot){
badge.addEventListener("click",function(ev){
ev.preventDefault();
ev.stopPropagation();
send({type:"annotate-activated",id:markId,rect:rectSnapshot});
});
})(m.id,anchorRect);
frag.appendChild(badge);
}
}
layerMarksRoot.replaceChildren(frag);
var anchorSig=JSON.stringify(results.map(function(r){return r.id+":"+r.state;}));
if(anchorSig!==lastAnchorSig){
lastAnchorSig=anchorSig;
send({type:"annotate-anchored",results:results});
}
if(trackState.id){
var tracked=cachedMarkRects[trackState.id];
var tState=tracked?tracked.state:"orphaned";
var tInView=tracked?Boolean(tracked.inView):false;
var tRect=tracked&&tracked.rect?tracked.rect:undefined;
var tSig=trackState.id+"|"+tState+"|"+tInView+"|"+(tRect?tRect.x+","+tRect.y+","+tRect.w+","+tRect.h:"");
if(tSig!==lastTrackSig){
lastTrackSig=tSig;
send({type:"annotate-tracked",id:trackState.id,state:tState,rect:tRect,inView:tInView});
}
}
}
function scheduleRender(){
if(!documentEpoch||renderScheduled)return;
renderScheduled=_raf(renderMarks);
}
function updateHover(el){
if(!ensureLayer())return;
if(!mode.elements||!el||isLayerNode(el)||el===document.documentElement||el===document.body){
hoveredEl=null;
layerHoverBox.style.display="none";
layerHoverTag.style.display="none";
return;
}
hoveredEl=el;
var raw=_getBoundingClientRect.call(el);
var clip=computeClipRect(el);
var rc=intersectRect(raw,clip);
if(!rc){layerHoverBox.style.display="none";layerHoverTag.style.display="none";return;}
layerHoverBox.style.display="block";
layerHoverBox.style.left=rc.x+"px";
layerHoverBox.style.top=rc.y+"px";
layerHoverBox.style.width=rc.w+"px";
layerHoverBox.style.height=rc.h+"px";
layerHoverTag.style.display="block";
layerHoverTag.textContent=buildElementLabel(el);
layerHoverTag.style.left=Math.max(4,Math.min((window.innerWidth||400)-160,rc.x))+"px";
layerHoverTag.style.top=Math.max(4,rc.y>=24?rc.y-22:rc.y+rc.h+4)+"px";
}
function resolveDomBoundaryOff(idx,container,offset,isEnd){
if(container&&container.nodeType===3){
for(var i=0;i<idx.segments.length;i++){
var s=idx.segments[i];
if(s.node===container)return s.start+Math.max(0,Math.min(s.end-s.start,offset));
}
return -1;
}
if(container&&container.nodeType===1){
var kids=container.childNodes;
if(isEnd&&offset===0){
for(var j=0;j<idx.segments.length;j++){if(container.contains(idx.segments[j].node))return idx.segments[j].start;}
return -1;
}
if(!isEnd&&offset>=kids.length){
for(var k=idx.segments.length-1;k>=0;k--){if(container.contains(idx.segments[k].node))return idx.segments[k].end;}
return -1;
}
var child=kids[isEnd?Math.max(0,Math.min(kids.length-1,offset-1)):Math.max(0,Math.min(kids.length-1,offset))];
if(child){
var matched=[];
for(var m=0;m<idx.segments.length;m++){
var seg=idx.segments[m];
if(seg.node===child||(child.contains&&child.contains(seg.node)))matched.push(seg);
}
if(matched.length>0)return isEnd?matched[matched.length-1].end:matched[0].start;
}
}
return -1;
}
function resolveAriaName(el,max){
if(!el||el.nodeType!==1||!el.getAttribute)return"";
var direct=normText(el.getAttribute("aria-label")||"",max);
if(direct)return direct;
var by=el.getAttribute("aria-labelledby")||"";
if(by){
var ids=by.trim().split(/\\s+/),parts=[];
for(var i=0;i<ids.length;i++){
var ref=ids[i]?document.getElementById(ids[i]):null;
if(ref&&!isLayerNode(ref)){var t=normText(ref.textContent||"",max);if(t)parts.push(t);}
}
if(parts.length>0)return normText(parts.join(" "),max);
}
return"";
}
function collectSectionContext(el){
if(!el||el.nodeType!==1)return{};
var region="";
var LANDMARK_TAGS={SECTION:1,NAV:1,MAIN:1,ASIDE:1,ARTICLE:1,DIALOG:1};
var LANDMARK_ROLES={region:1,tabpanel:1,dialog:1,navigation:1,main:1,complementary:1,article:1};
var cur=el;
while(cur&&cur!==document.documentElement&&cur!==document.body){
if(!isLayerNode(cur)){
var role=(cur.getAttribute&&cur.getAttribute("role")||"").toLowerCase();
var tag=(cur.tagName||"").toUpperCase();
if(LANDMARK_ROLES[role]||LANDMARK_TAGS[tag]){
var rName=resolveAriaName(cur,MAX_REGION);
if(rName){region=rName;break;}
}
}
cur=cur.parentElement;
}
var activeTabs=[];
try{
var tablists=_querySelectorAll.call(document,'[role="tablist"]');
for(var ti=0;ti<tablists.length&&activeTabs.length<1;ti++){
var tl=tablists[ti];
if(isLayerNode(tl)||isHiddenOrDetached(tl))continue;
var pos=el.compareDocumentPosition?el.compareDocumentPosition(tl):0;
if((pos&1)||(!(pos&2)&&!(tl.contains&&tl.contains(el))))continue;
var tabs=Element.prototype.querySelectorAll.call(tl,'[role="tab"]');
var activeTab=null,ariaTab=null;
for(var tbi=0;tbi<tabs.length;tbi++){
var cand=tabs[tbi];
if(isHiddenOrDetached(cand))continue;
var isCur=(cand.classList&&cand.classList.contains("active"))||cand.getAttribute("aria-current")==="true"||cand.getAttribute("aria-current")==="page";
if(isCur&&!activeTab){activeTab=cand;break;}
if(cand.getAttribute("aria-selected")==="true"&&!ariaTab)ariaTab=cand;
}
var tab=activeTab||ariaTab;
if(tab){
var tabText=normText(tab.textContent||tab.getAttribute("aria-label")||"",MAX_HEADING);
if(tabText)activeTabs.push(tabText);
}
}
}catch(_){}
var stack=[];
try{
var headingNodes=_querySelectorAll.call(document,'h1,h2,h3,h4,h5,h6,[role="heading"]');
for(var hi=0;hi<headingNodes.length;hi++){
var h=headingNodes[hi];
if(isLayerNode(h)||isHiddenOrDetached(h))continue;
var hPos=el.compareDocumentPosition?el.compareDocumentPosition(h):0;
if((hPos&1)||(h!==el&&!(hPos&2)&&!(h.contains&&h.contains(el))))continue;
var hText=normText(h.textContent||h.getAttribute("aria-label")||"",MAX_HEADING);
if(!hText)continue;
var hTag=(h.tagName||"").toUpperCase();
var lvl=hTag.length===2&&hTag.charAt(0)==="H"?parseInt(hTag.charAt(1),10):parseInt((h.getAttribute&&h.getAttribute("aria-level"))||"2",10);
if(!Number.isFinite(lvl)||lvl<1||lvl>6)lvl=2;
while(stack.length>0&&stack[stack.length-1].lvl>=lvl)stack.pop();
stack.push({lvl:lvl,text:hText});
}
}catch(_){}
var merged=[];
for(var ai=0;ai<activeTabs.length;ai++){if(merged.indexOf(activeTabs[ai])===-1)merged.push(activeTabs[ai]);}
for(var si=0;si<stack.length;si++){if(merged.indexOf(stack[si].text)===-1)merged.push(stack[si].text);}
var headings=merged.length>MAX_HEADINGS?merged.slice(merged.length-MAX_HEADINGS):merged;
return{headings:headings.length>0?headings:undefined,region:region||undefined};
}
function emitTextSelection(){
if(!documentEpoch||mode.elements||!mode.text)return;
var sel=window.getSelection?window.getSelection():null;
if(!sel||sel.isCollapsed||sel.rangeCount===0){
send({type:"annotate-unselected"});
return;
}
var range=sel.getRangeAt(0);
var anc=range.commonAncestorContainer&&range.commonAncestorContainer.nodeType===1?range.commonAncestorContainer:range.commonAncestorContainer.parentElement;
if(!anc||isLayerNode(anc)||isHiddenOrDetached(anc)){send({type:"annotate-unselected"});return;}
var idx=buildVisibleFlatIndex();
var startOff=resolveDomBoundaryOff(idx,range.startContainer,range.startOffset,false);
var endOff=resolveDomBoundaryOff(idx,range.endContainer,range.endOffset,true);
var rawQuote=normText(sel.toString(),MAX_QUOTE);
if(!rawQuote){send({type:"annotate-unselected"});return;}
var prefix="",suffix="",textStart,textEnd;
if(startOff>=0&&endOff>startOff){
var slice=idx.text.slice(startOff,endOff);
var lead=slice.length-slice.trimStart().length;
var trail=slice.length-slice.trimEnd().length;
textStart=startOff+lead;
textEnd=Math.max(textStart,endOff-trail);
prefix=stripInv(idx.text.slice(Math.max(0,textStart-MAX_CTX),textStart)).slice(-MAX_CTX);
suffix=stripInv(idx.text.slice(textEnd,Math.min(idx.text.length,textEnd+MAX_CTX))).slice(0,MAX_CTX);
}
var clip=computeClipRect(anc);
var rawRect=range.getBoundingClientRect();
var rc=intersectRect(rawRect,clip)||roundRect(rawRect);
var secCtx=collectSectionContext(anc);
send({
type:"annotate-selected",
target_kind:"text",
css_selector:buildCssSelector(anc)||undefined,
quote:rawQuote,
prefix:prefix||undefined,
suffix:suffix||undefined,
text_start:textStart,
text_end:textEnd,
label:normText(rawQuote,MAX_LABEL),
headings:secCtx.headings,
region:secCtx.region,
rect:rc,
inView:Boolean(intersectRect(rawRect,clip))
});
}
function collectLinks(){
var vw=window.innerWidth||0,vh=window.innerHeight||0;
if(vw<=0||vh<=0)return[];
var out=[],anchors=_querySelectorAll.call(document,"a[href]");
for(var i=0;i<anchors.length&&out.length<MAX_LINKS;i++){
var a=anchors[i];
if(isLayerNode(a))continue;
var raw=a.getAttribute("href");
if(!raw)continue;
var href=raw.trim();
if(!href||href.charAt(0)==="#"||href.length>4097||/[\\x00-\\x1f\\x7f]/.test(href))continue;
if(!/^https?:\\/\\//i.test(href))continue;
if(isHiddenOrDetached(a))continue;
var clip=computeClipRect(a);
var rawRects=_getClientRects.call(a),rects=[];
for(var j=0;j<rawRects.length&&rects.length<MAX_RECTS;j++){
var cr=intersectRect(rawRects[j],clip);
if(cr)rects.push(cr);
}
if(!rects.length)continue;
out.push({href:href,text:normText(a.textContent||a.getAttribute("aria-label")||"",200),rects:rects});
}
return out;
}
function sendLinks(){
linkScheduled=0;
if(!documentEpoch)return;
send({type:"links",links:collectLinks()});
}
function scheduleLinks(){
if(!documentEpoch||linkScheduled)return;
linkScheduled=_raf(sendLinks);
}
function scheduleAll(){
scheduleLinks();
scheduleRender();
}
function handleFocus(d){
var targetMark=null;
if(d.id){
for(var i=0;i<marks.length;i++){if(marks[i].id===d.id){targetMark=marks[i];break;}}
}
if(!targetMark&&(d.css_selector||d.quote)){
targetMark={id:d.id||"__focus__",target_kind:d.target_kind||(d.css_selector?"element":"text"),css_selector:d.css_selector,quote:d.quote,prefix:d.prefix,suffix:d.suffix,text_start:d.text_start,text_end:d.text_end};
}
if(!targetMark)return;
var idx=buildVisibleFlatIndex();
var geom=resolveMarkGeometry(targetMark,idx);
if(geom.state==="attached"&&geom.el){
try{geom.el.scrollIntoView({behavior:"smooth",block:"center",inline:"nearest"});}catch(_){try{geom.el.scrollIntoView();}catch(_2){}}
flashId=d.id||targetMark.id;
if(flashTimer)_clearTimeout(flashTimer);
flashTimer=_setTimeout(function(){flashId=null;scheduleRender();},1700);
scheduleRender();
_setTimeout(scheduleRender,280);
}else{
send({type:"annotate-tracked",id:"__focus_miss__",state:"orphaned",inView:false});
}
}
document.addEventListener("pointermove",function(ev){
if(!mode.elements)return;
var el=document.elementFromPoint?document.elementFromPoint(ev.clientX,ev.clientY):null;
updateHover(el);
},true);
document.addEventListener("click",function(ev){
if(!mode.elements)return;
var el=document.elementFromPoint?document.elementFromPoint(ev.clientX,ev.clientY):ev.target;
if(!el||isLayerNode(el)||el===document.documentElement||el===document.body)return;
ev.preventDefault();
ev.stopPropagation();
var sel=buildCssSelector(el);
var quote=normText(el.textContent||el.getAttribute("aria-label")||el.getAttribute("alt")||"",MAX_QUOTE);
var label=buildElementLabel(el);
var raw=_getBoundingClientRect.call(el);
var clip=computeClipRect(el);
var rc=intersectRect(raw,clip)||roundRect(raw);
var idx=buildVisibleFlatIndex();
var prefix="",suffix="",textStart,textEnd;
var elSegs=[];
for(var es=0;es<idx.segments.length;es++){
if(el.contains(idx.segments[es].node))elSegs.push(idx.segments[es]);
}
if(elSegs.length>0){
var elStart=elSegs[0].start,elEnd=elSegs[elSegs.length-1].end;
var elSlice=idx.text.slice(elStart,elEnd);
var elLead=elSlice.length-elSlice.trimStart().length;
var elTrail=elSlice.length-elSlice.trimEnd().length;
textStart=elStart+elLead;
textEnd=Math.max(textStart,elEnd-elTrail);
prefix=stripInv(idx.text.slice(Math.max(0,textStart-MAX_CTX),textStart)).slice(-MAX_CTX);
suffix=stripInv(idx.text.slice(textEnd,Math.min(idx.text.length,textEnd+MAX_CTX))).slice(0,MAX_CTX);
}
var secCtx=collectSectionContext(el);
updateHover(null);
send({
type:"annotate-selected",
target_kind:"element",
css_selector:sel||undefined,
quote:quote||undefined,
prefix:prefix||undefined,
suffix:suffix||undefined,
text_start:textStart,
text_end:textEnd,
label:label||undefined,
headings:secCtx.headings,
region:secCtx.region,
rect:rc,
inView:Boolean(intersectRect(raw,clip))
});
},true);
document.addEventListener("keydown",function(ev){
if(ev.key==="Escape"&&mode.elements){
ev.preventDefault();
updateHover(null);
send({type:"annotate-cancelled"});
}
},true);
document.addEventListener("mouseup",function(){
if(!mode.text||mode.elements)return;
if(selTimer)_clearTimeout(selTimer);
selTimer=_setTimeout(emitTextSelection,30);
});
document.addEventListener("selectionchange",function(){
if(!mode.text||mode.elements)return;
if(selTimer)_clearTimeout(selTimer);
selTimer=_setTimeout(emitTextSelection,80);
});
window.addEventListener("message",function(ev){
if(ev.source!==window.parent)return;
var d=ev.data;
if(!d||typeof d!=="object"||d[MARKER]!==1||d.nonce!==nonce)return;
if(d.type==="activate"&&typeof d.documentEpoch==="string"&&d.documentEpoch){
documentEpoch=d.documentEpoch;
lastAnchorSig="";
lastTrackSig="";
sendLinks();
scheduleRender();
return;
}
if(!documentEpoch||d.documentEpoch!==documentEpoch)return;
if(d.type==="annotate-mode"){
mode.elements=Boolean(d.elements);
mode.text=Boolean(d.text);
if(!mode.elements)updateHover(null);
}else if(d.type==="annotate-show"){
marks=Array.isArray(d.marks)?d.marks.slice(0,MAX_MARKS):[];
activeId=typeof d.activeId==="string"?d.activeId:null;
lastAnchorSig="";
scheduleRender();
}else if(d.type==="annotate-focus"){
handleFocus(d);
}else if(d.type==="annotate-track"){
var nextTrackId=typeof d.id==="string"?d.id:null;
if(nextTrackId!==trackState.id){
trackState.id=nextTrackId;
lastTrackSig="";
scheduleRender();
}
}else if(d.type==="annotate-clear-selection"){
try{var s=window.getSelection&&window.getSelection();if(s)s.removeAllRanges();}catch(_){}
updateHover(null);
}
});
window.addEventListener("scroll",scheduleAll,true);
window.addEventListener("resize",scheduleAll);
window.addEventListener("load",scheduleAll);
if(_MutationObserver){
var obs=new _MutationObserver(function(muts){
var onlyLayer=true;
for(var i=0;i<muts.length;i++){if(!isLayerNode(muts[i].target)){onlyLayer=false;break;}}
if(onlyLayer)return;
scheduleLinks();
if(mutTimer)_clearTimeout(mutTimer);
mutTimer=_setTimeout(scheduleRender,120);
});
var observeRoot=function(){if(document.documentElement)obs.observe(document.documentElement,{childList:true,subtree:true,attributes:true,characterData:true});};
if(document.documentElement)observeRoot();else window.addEventListener("DOMContentLoaded",observeRoot);
}
}catch(_){}
})();</script>`;
}
