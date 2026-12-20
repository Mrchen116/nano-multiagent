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
  openNetworkProxy:'crewden:open-network-proxy',
} as const;
export const desktopNavigation = text;
export const htmlFrameMeasure = 'iui-html-view-measure';
export const htmlFrameHeight = z.object({type:z.literal('iui-html-view-height'),height:number});
export const htmlPreviewBridgeMarker = 'nanoHtmlPreviewBridge';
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
    type: z.literal('describe-region'),
    documentEpoch: text,
    requestId: text,
    x: number,
    y: number,
    w: number,
    h: number,
  }),
]);
export const htmlPreviewRect = z.object({x:number, y:number, w:number, h:number});
export const htmlPreviewExternalLink = z.object({href:text, text:text, rects:z.array(htmlPreviewRect)});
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
    type: z.literal('region-described'),
    requestId: text,
    quote: text,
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

/** Static untrusted external-link geometry reporter injected only into html-preview responses.
 *
 * The parent treats every message from this script as hostile input, independently validates
 * all URLs and coordinate bounds, and owns all clickable hotspot elements.
 */
export function htmlPreviewBridgeScript(frame?: { nonce: string; parentOrigin: string }): string {
  const search = frame ? JSON.stringify(new URLSearchParams({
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
var MARKER=${JSON.stringify(htmlPreviewBridgeMarker)};
var MAX_LINKS=64;
var MAX_RECTS=8;
var documentEpoch=null;
var scheduled=0;
function normText(s){return (typeof s==="string"?s:"").replace(/\\s+/g," ").trim().slice(0,200);}
function collectLinks(){
var vw=window.innerWidth||0;
var vh=window.innerHeight||0;
if(vw<=0||vh<=0)return[];
var out=[];
var anchors=document.querySelectorAll("a[href]");
for(var i=0;i<anchors.length&&out.length<MAX_LINKS;i++){
var a=anchors[i];
var raw=a.getAttribute("href");
if(!raw)continue;
var href=raw.trim();
if(!href||href.charAt(0)==="#"||href.length>4097||/[\\x00-\\x1f\\x7f]/.test(href))continue;
if(!/^https?:\\/\\//i.test(href))continue;
var style=window.getComputedStyle?window.getComputedStyle(a):null;
if(style&&(style.display==="none"||style.visibility==="hidden"||parseFloat(style.opacity||"1")===0))continue;
var rawRects=a.getClientRects?a.getClientRects():[];
var rects=[];
for(var j=0;j<rawRects.length&&rects.length<MAX_RECTS;j++){
var r=rawRects[j];
var x1=Math.max(0,r.left);
var y1=Math.max(0,r.top);
var x2=Math.min(vw,r.right);
var y2=Math.min(vh,r.bottom);
var w=x2-x1;
var h=y2-y1;
if(w>=1&&h>=1)rects.push({x:Math.round(x1*10)/10,y:Math.round(y1*10)/10,w:Math.round(w*10)/10,h:Math.round(h*10)/10});
}
if(!rects.length)continue;
out.push({href:href,text:normText(a.textContent||a.getAttribute("aria-label")||""),rects:rects});
}
return out;
}
function sendLinks(){
scheduled=0;
if(!documentEpoch)return;
var msg={nonce:nonce,documentEpoch:documentEpoch,type:"links",links:collectLinks()};
msg[MARKER]=1;
window.parent.postMessage(msg,parentOrigin);
}
function scheduleSend(){
if(!documentEpoch||scheduled)return;
scheduled=window.requestAnimationFrame?window.requestAnimationFrame(sendLinks):window.setTimeout(sendLinks,16);
}
function describeRegion(rx,ry,rw,rh){
if(typeof rx!=="number"||typeof ry!=="number"||typeof rw!=="number"||typeof rh!=="number"||rw<=0||rh<=0)return"";
var rx2=rx+rw,ry2=ry+rh;
var snippets=[];
var total=0;
var visited=0;
var MAX_VISITED=2000;
var MAX_CHARS=240;
function intersects(r){return r&&r.width>0&&r.height>0&&r.right>rx&&r.left<rx2&&r.bottom>ry&&r.top<ry2;}
try{
if(document.body&&typeof document.createTreeWalker==="function"){
var tw=document.createTreeWalker(document.body,4,null);
var range=document.createRange();
var node;
while((node=tw.nextNode())&&visited<MAX_VISITED&&total<MAX_CHARS){
visited++;
var raw=node.nodeValue;
if(!raw||!raw.trim())continue;
var parent=node.parentElement;
if(!parent)continue;
var tag=parent.tagName;
if(tag==="SCRIPT"||tag==="STYLE"||tag==="NOSCRIPT")continue;
var st=window.getComputedStyle?window.getComputedStyle(parent):null;
if(st&&(st.display==="none"||st.visibility==="hidden"||parseFloat(st.opacity||"1")===0))continue;
range.selectNodeContents(node);
var rects=range.getClientRects?range.getClientRects():[];
var hit=false;
for(var i=0;i<rects.length;i++){if(intersects(rects[i])){hit=true;break;}}
if(!hit)continue;
var clean=normText(raw);
if(!clean)continue;
if(snippets.length===0||snippets[snippets.length-1]!==clean){
snippets.push(clean);
total+=clean.length+1;
}
}
}
if(snippets.length===0&&document.body){
var labeled=document.body.querySelectorAll("img[alt],[aria-label]");
for(var k=0;k<labeled.length&&total<MAX_CHARS;k++){
var el=labeled[k];
var br=el.getBoundingClientRect?el.getBoundingClientRect():null;
if(!intersects(br))continue;
var lbl=normText(el.getAttribute("alt")||el.getAttribute("aria-label")||"");
if(lbl&&snippets.indexOf(lbl)===-1){snippets.push(lbl);total+=lbl.length+1;}
}
}
}catch(_){}
return normText(snippets.join(" ")).slice(0,MAX_CHARS);
}
window.addEventListener("message",function(ev){
if(ev.source!==window.parent)return;
var d=ev.data;
if(!d||typeof d!=="object"||d[MARKER]!==1||d.nonce!==nonce)return;
if(d.type==="activate"&&typeof d.documentEpoch==="string"&&d.documentEpoch){
documentEpoch=d.documentEpoch;
sendLinks();
}else if(d.type==="describe-region"&&documentEpoch&&d.documentEpoch===documentEpoch&&typeof d.requestId==="string"){
var quote=describeRegion(d.x,d.y,d.w,d.h);
var reply={nonce:nonce,documentEpoch:documentEpoch,type:"region-described",requestId:d.requestId,quote:quote};
reply[MARKER]=1;
window.parent.postMessage(reply,parentOrigin);
}
});
window.addEventListener("scroll",scheduleSend,true);
window.addEventListener("resize",scheduleSend);
window.addEventListener("load",scheduleSend);
if(typeof MutationObserver==="function"){
var obs=new MutationObserver(scheduleSend);
var observeRoot=function(){if(document.documentElement)obs.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:["href","style","class","hidden"]});};
if(document.documentElement)observeRoot();else window.addEventListener("DOMContentLoaded",observeRoot);
}
}catch(_){}
})();</script>`;
}
