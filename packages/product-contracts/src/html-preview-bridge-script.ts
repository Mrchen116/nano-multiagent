import {
  HTML_PREVIEW_BRIDGE_DOM_CONTEXT_SNIPPET,
  HTML_PREVIEW_BRIDGE_DOM_GEOMETRY_SNIPPET,
  htmlPreviewBridgeMarker,
} from './html-preview-bridge-dom.js';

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
${HTML_PREVIEW_BRIDGE_DOM_GEOMETRY_SNIPPET}function renderMarks(){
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
${HTML_PREVIEW_BRIDGE_DOM_CONTEXT_SNIPPET}function emitTextSelection(){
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
