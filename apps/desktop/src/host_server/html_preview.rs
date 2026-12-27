use super::im_proxy::verify_html_preview_origin_guard;
use super::*;

pub(super) const WORKSPACE_HTML_PREVIEW_MAX_BYTES: u64 = 10 * 1024 * 1024;
pub(super) const WORKSPACE_HTML_TICKET_TTL_SECS: u64 = 300;
pub(super) const WORKSPACE_HTML_TICKET_MAX_ENTRIES: usize = 64;
pub(super) const WORKSPACE_HTML_PREVIEW_CSP: &str = "default-src 'none'; sandbox allow-scripts; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; media-src data: blob: https:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'; frame-ancestors 'self'";

/// Static untrusted external-link geometry reporter injected into local HTML previews.
/// Matches `apps/im-server/src/html-preview-bridge.ts` (`nanoHtmlPreviewBridge` v1).
const LOCAL_HTML_PREVIEW_BRIDGE_SCRIPT: &str = r##"<script>(function(){
"use strict";
try{
if(window.parent===window)return;
var qs=new URLSearchParams(window.location.search);
var nonce=qs.get("bridge_nonce");
var rawOrigin=qs.get("bridge_parent_origin");
if(!nonce||!rawOrigin)return;
var parentOrigin="";
try{
var u=new URL(rawOrigin);
if((u.protocol==="http:"||u.protocol==="https:")&&u.origin===rawOrigin)parentOrigin=u.origin;
}catch(_){return;}
if(!parentOrigin)return;
var MARKER="nanoHtmlPreviewBridge";
var MAX_LINKS=64;
var MAX_RECTS=8;
var documentEpoch=null;
var scheduled=0;
function normText(s){return (typeof s==="string"?s:"").replace(/\s+/g," ").trim().slice(0,200);}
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
if(!href||href.charAt(0)==="#"||href.length>4097||/[\x00-\x1f\x7f]/.test(href))continue;
if(!/^https?:\/\//i.test(href))continue;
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
window.addEventListener("message",function(ev){
if(ev.source!==window.parent)return;
var d=ev.data;
if(!d||typeof d!=="object"||d[MARKER]!==1||d.nonce!==nonce)return;
if(d.type==="activate"&&typeof d.documentEpoch==="string"&&d.documentEpoch){
documentEpoch=d.documentEpoch;
sendLinks();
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
})();</script>"##;

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() {
        return Some(0);
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn find_meta_csp_tag_index(raw: &[u8]) -> Option<usize> {
    let bytes: Vec<u8> = raw.iter().map(|b| b.to_ascii_lowercase()).collect();
    let len = bytes.len();
    let mut i = 0usize;
    while i < len {
        let Some(rel_lt) = bytes[i..].iter().position(|&b| b == b'<') else {
            return None;
        };
        let lt = i + rel_lt;
        if bytes[lt..].starts_with(b"<!--") {
            let Some(end_rel) = find_bytes(&bytes[lt + 4..], b"-->") else {
                return None;
            };
            i = lt + 4 + end_rel + 3;
            continue;
        }
        if bytes[lt..].starts_with(b"<script")
            && matches!(bytes.get(lt + 7), Some(b' ' | b'\t' | b'\r' | b'\n' | b'/' | b'>'))
        {
            let Some(end_rel) = find_bytes(&bytes[lt + 7..], b"</script") else {
                return None;
            };
            let end_pos = lt + 7 + end_rel + 8;
            let Some(gt_rel) = bytes[end_pos..].iter().position(|&b| b == b'>') else {
                return None;
            };
            i = end_pos + gt_rel + 1;
            continue;
        }
        if bytes[lt..].starts_with(b"<style")
            && matches!(bytes.get(lt + 6), Some(b' ' | b'\t' | b'\r' | b'\n' | b'/' | b'>'))
        {
            let Some(end_rel) = find_bytes(&bytes[lt + 6..], b"</style") else {
                return None;
            };
            let end_pos = lt + 6 + end_rel + 7;
            let Some(gt_rel) = bytes[end_pos..].iter().position(|&b| b == b'>') else {
                return None;
            };
            i = end_pos + gt_rel + 1;
            continue;
        }
        if bytes[lt..].starts_with(b"<meta")
            && matches!(bytes.get(lt + 5), Some(b' ' | b'\t' | b'\r' | b'\n' | b'/' | b'>'))
        {
            let mut quote: Option<u8> = None;
            let mut j = lt + 5;
            while j < len {
                let ch = bytes[j];
                if let Some(q) = quote {
                    if ch == q {
                        quote = None;
                    }
                } else if ch == b'"' || ch == b'\'' {
                    quote = Some(ch);
                } else if ch == b'>' {
                    break;
                }
                j += 1;
            }
            if j >= len {
                return None;
            }
            let tag = &bytes[lt..=j];
            if find_bytes(tag, b"http-equiv").is_some()
                && find_bytes(tag, b"content-security-policy").is_some()
            {
                return Some(lt);
            }
            i = j + 1;
            continue;
        }
        i = lt + 1;
    }
    None
}

pub(super) fn inject_local_html_preview_bridge(raw: &[u8]) -> (Vec<u8>, bool) {
    if raw.len() >= 2 && ((raw[0] == 0xff && raw[1] == 0xfe) || (raw[0] == 0xfe && raw[1] == 0xff)) {
        return (raw.to_vec(), true);
    }
    let scan_len = raw.len().min(64 * 1024);
    let bridge = LOCAL_HTML_PREVIEW_BRIDGE_SCRIPT.as_bytes();
    let mut out = Vec::with_capacity(raw.len() + bridge.len());
    if let Some(idx) = find_meta_csp_tag_index(&raw[..scan_len]) {
        out.extend_from_slice(&raw[..idx]);
        out.extend_from_slice(bridge);
        out.extend_from_slice(&raw[idx..]);
    } else {
        out.extend_from_slice(raw);
        out.extend_from_slice(bridge);
    }
    (out, false)
}

pub(super) async fn handle_workspace_html_preview(
    State(state): State<Arc<HostSharedState>>,
    headers: HeaderMap,
    Query(query): Query<desktop_http::WorkspaceHtmlPreviewQuery>,
) -> Response {
    if let Err(err) = verify_html_preview_origin_guard(&state, &headers) {
        return err;
    }
    let _ = (&query.bridge_nonce, &query.bridge_parent_origin);
    if query.preview_token.trim().is_empty() {
        return json_error(StatusCode::UNAUTHORIZED, "Missing preview_token");
    }
    let (active_storage_key, active_epoch) = {
        let cfg = state.host_config.read().unwrap();
        (cfg.storage_key(), cfg.context_epoch)
    };
    let ticket = {
        let now = Instant::now();
        let mut tickets = state.workspace_html_tickets.lock().unwrap();
        tickets.retain(|_, v| v.expires_at > now);
        tickets.get(&query.preview_token).cloned()
    };
    let Some(ticket) = ticket else {
        return json_error(StatusCode::UNAUTHORIZED, "Invalid or expired HTML preview token");
    };
    if ticket.storage_key != active_storage_key || ticket.epoch != active_epoch {
        return json_error(StatusCode::UNAUTHORIZED, "HTML preview token no longer matches active workspace");
    }

    let read_res = tokio::task::spawn_blocking(move || -> Result<(Vec<u8>, bool), (StatusCode, String)> {
        let verified_target = fs::canonicalize(&ticket.canonical_path)
            .map_err(|_| (StatusCode::NOT_FOUND, "Target file no longer exists on this computer".to_string()))?;
        let verified_root = fs::canonicalize(&ticket.workspace_root)
            .map_err(|_| (StatusCode::NOT_FOUND, "Local workspace directory does not exist".to_string()))?;
        if !verified_target.starts_with(&verified_root) {
            return Err((StatusCode::FORBIDDEN, "Target path is outside the Agent workspace".to_string()));
        }
        let meta = fs::metadata(&verified_target)
            .map_err(|_| (StatusCode::NOT_FOUND, "Target file no longer exists on this computer".to_string()))?;
        if !meta.is_file() {
            return Err((StatusCode::BAD_REQUEST, "Target path is not a regular file".to_string()));
        }
        if meta.len() > WORKSPACE_HTML_PREVIEW_MAX_BYTES {
            return Err((StatusCode::PAYLOAD_TOO_LARGE, "HTML file exceeds inline preview size limit".to_string()));
        }
        let file = fs::File::open(&verified_target)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Failed to open HTML file: {e}")))?;
        let mut raw = Vec::new();
        use std::io::Read as _;
        file.take(WORKSPACE_HTML_PREVIEW_MAX_BYTES + 1)
            .read_to_end(&mut raw)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, format!("Failed to read HTML file: {e}")))?;
        if (raw.len() as u64) > WORKSPACE_HTML_PREVIEW_MAX_BYTES {
            return Err((StatusCode::PAYLOAD_TOO_LARGE, "HTML file exceeds inline preview size limit".to_string()));
        }
        Ok(inject_local_html_preview_bridge(&raw))
    })
    .await;

    match read_res {
        Ok(Ok((body, is_utf16))) => Response::builder()
            .status(StatusCode::OK)
            .header("content-type", if is_utf16 { "text/html" } else { "text/html; charset=utf-8" })
            .header("content-security-policy", WORKSPACE_HTML_PREVIEW_CSP)
            .header("x-content-type-options", "nosniff")
            .header("referrer-policy", "no-referrer")
            .header("cache-control", "no-store")
            .body(Body::from(body))
            .unwrap(),
        Ok(Err((status, detail))) => json_error(status, detail),
        Err(err) => json_error(StatusCode::INTERNAL_SERVER_ERROR, err.to_string()),
    }
}
