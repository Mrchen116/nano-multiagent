/** Bridge envelope marker shared between sandboxed HTML previews and the parent host. */
export const htmlPreviewBridgeMarker = 'nanoHtmlPreviewBridge';

/** Sandboxed HTML preview DOM geometry, W3C selector, and flat-text range helpers.
 *
 * Composed into the opaque-origin iframe bridge by `htmlPreviewBridgeScript` so DOM traversal,
 * clipping, and W3C selector resolution stay decoupled from ShadowRoot overlay rendering.
 */
export const HTML_PREVIEW_BRIDGE_DOM_GEOMETRY_SNIPPET = `function isHiddenOrDetached(el){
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
`;

/** Sandboxed HTML preview DOM boundary-offset and ARIA/heading section-context helpers. */
export const HTML_PREVIEW_BRIDGE_DOM_CONTEXT_SNIPPET = `function resolveDomBoundaryOff(idx,container,offset,isEnd){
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
`;
