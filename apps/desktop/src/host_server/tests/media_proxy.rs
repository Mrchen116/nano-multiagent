use super::*;

#[test]
fn html_preview_proxy_path_and_token_allowlist_are_strict_raw_matchers() {
    assert!(is_html_preview_proxy_path(
        "/im/v1/conversations/conv_1-a/attachments/res_2-b/html-preview"
    ));
    assert!(!is_html_preview_proxy_path(
        "/im/v1/conversations/../attachments/res_2/html-preview"
    ));
    assert!(!is_html_preview_proxy_path(
        "/im/v1/conversations/./attachments/res_2/html-preview"
    ));
    assert!(!is_html_preview_proxy_path(
        "/im/v1/conversations/conv%2F1/attachments/res_2/html-preview"
    ));
    assert!(!is_html_preview_proxy_path(
        "/im/v1/conversations/conv_1/attachments/res_2/html-preview/"
    ));
    assert!(!is_html_preview_proxy_path(
        "/im/v1/conversations/conv_1/images/res_2/html-preview"
    ));
    let long_id = "a".repeat(101);
    assert!(!is_html_preview_proxy_path(&format!(
        "/im/v1/conversations/{long_id}/attachments/res_2/html-preview"
    )));

    assert!(has_single_nonempty_preview_token(Some(
        "preview_token=abc.def&bridge_nonce=1"
    )));
    assert!(!has_single_nonempty_preview_token(None));
    assert!(!has_single_nonempty_preview_token(Some("preview_token=")));
    assert!(!has_single_nonempty_preview_token(Some(
        "preview_token=a&preview_token=b"
    )));
}

#[tokio::test]
async fn html_preview_proxy_passes_security_headers_and_isolates_cookie_exempt_branch() {
    let upstream_router = Router::new().route(
        "/im/v1/conversations/:cid/attachments/:rid/html-preview",
        get(|headers: HeaderMap| async move {
            let auth_present = headers.contains_key("authorization");
            let idem_present = headers.contains_key("idempotency-key");
            Response::builder()
                .status(StatusCode::OK)
                .header("content-type", "text/html; charset=utf-8")
                .header("content-disposition", "inline; filename=\"demo.html\"")
                .header("cache-control", "private, no-store")
                .header(
                    "content-security-policy",
                    "default-src 'none'; sandbox allow-scripts; frame-ancestors 'self'",
                )
                .header("x-content-type-options", "nosniff")
                .header("referrer-policy", "no-referrer")
                .header("x-frame-options", "SAMEORIGIN")
                .body(Body::from(format!(
                    "<html><body>auth={auth_present};idem={idem_present}</body></html>"
                )))
                .unwrap()
        }),
    );
    let upstream_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let upstream_port = upstream_listener.local_addr().unwrap().port();
    let _upstream_task = tokio::spawn(async move {
        let _ = axum::serve(upstream_listener, upstream_router).await;
    });

    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()),
        ..Default::default()
    })
    .unwrap();
    let upstream_origin = format!("http://127.0.0.1:{upstream_port}");
    let host = start_host_server(paths, Some(&upstream_origin), None, Arc::new(NoopUiBridge::default()))
        .await
        .unwrap();
    let host_origin = format!("http://127.0.0.1:{}", host.port);
    let client = reqwest::Client::new();

    // 1. Sandboxed iframe navigation (no cap cookie, Origin: null) succeeds with security headers intact and auth stripped.
    let ok = client
        .get(format!(
            "{host_origin}/im/v1/conversations/c1/attachments/r1/html-preview?preview_token=tok1"
        ))
        .header("Origin", "null")
        .header("Authorization", "Bearer should-not-forward")
        .header("Idempotency-Key", "idem-should-not-forward")
        .send()
        .await
        .unwrap();
    assert_eq!(ok.status(), reqwest::StatusCode::OK);
    assert_eq!(
        ok.headers().get("content-security-policy").and_then(|v| v.to_str().ok()),
        Some("default-src 'none'; sandbox allow-scripts; frame-ancestors 'self'")
    );
    assert_eq!(
        ok.headers().get("x-content-type-options").and_then(|v| v.to_str().ok()),
        Some("nosniff")
    );
    assert_eq!(
        ok.headers().get("referrer-policy").and_then(|v| v.to_str().ok()),
        Some("no-referrer")
    );
    assert_eq!(
        ok.headers().get("x-frame-options").and_then(|v| v.to_str().ok()),
        Some("SAMEORIGIN")
    );
    let body = ok.text().await.unwrap();
    assert!(body.contains("auth=false;idem=false"), "unexpected body: {body}");

    // 2. Cross-origin request is rejected even with preview_token.
    let evil_origin = client
        .get(format!(
            "{host_origin}/im/v1/conversations/c1/attachments/r1/html-preview?preview_token=tok1"
        ))
        .header("Origin", "https://evil.example")
        .send()
        .await
        .unwrap();
    assert_eq!(evil_origin.status(), reqwest::StatusCode::FORBIDDEN);

    // 3. Missing preview_token without cap cookie is rejected.
    let missing_tok = client
        .get(format!(
            "{host_origin}/im/v1/conversations/c1/attachments/r1/html-preview"
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(missing_tok.status(), reqwest::StatusCode::FORBIDDEN);

    // 4. Percent-encoded path without cap cookie is rejected.
    let encoded_path = client
        .get(format!(
            "{host_origin}/im/v1/conversations/c%2F1/attachments/r1/html-preview?preview_token=tok1"
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(encoded_path.status(), reqwest::StatusCode::FORBIDDEN);
}

#[test]
fn video_stream_proxy_path_and_query_allowlist_are_strict_raw_matchers() {
    assert!(is_video_stream_proxy_path(
        "/im/v1/conversations/conv_1-a/attachments/res_2-b/video-stream"
    ));
    assert!(!is_video_stream_proxy_path(
        "/im/v1/conversations/../attachments/res_2/video-stream"
    ));
    assert!(!is_video_stream_proxy_path(
        "/im/v1/conversations/conv%2F1/attachments/res_2/video-stream"
    ));
    assert!(!is_video_stream_proxy_path(
        "/im/v1/conversations/conv_1/attachments/res_2/video-stream/"
    ));
    assert!(!is_video_stream_proxy_path(
        "/im/v1/conversations/conv_1/images/res_2/video-stream"
    ));

    assert!(has_only_nonempty_query_param(Some("media_token=abc.def"), "media_token"));
    assert!(!has_only_nonempty_query_param(None, "media_token"));
    assert!(!has_only_nonempty_query_param(Some("media_token="), "media_token"));
    assert!(!has_only_nonempty_query_param(
        Some("media_token=abc&extra=1"),
        "media_token"
    ));
    assert!(!has_only_nonempty_query_param(
        Some("media_token=a&media_token=b"),
        "media_token"
    ));
}

#[tokio::test]
async fn video_stream_proxy_forwards_range_head_and_enforces_isolation() {
    let upstream_router = Router::new().route(
        "/im/v1/conversations/:cid/attachments/:rid/video-stream",
        axum::routing::get(|method: Method, headers: HeaderMap| async move {
            let auth_present = headers.contains_key("authorization");
            let idem_present = headers.contains_key("idempotency-key");
            let range = headers
                .get("range")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_string();
            let payload = format!("range={range};auth={auth_present};idem={idem_present}");
            if method == Method::HEAD {
                return Response::builder()
                    .status(StatusCode::OK)
                    .header("content-type", "video/mp4")
                    .header("accept-ranges", "bytes")
                    .header("content-length", payload.len().to_string())
                    .header("cache-control", "private, no-store")
                    .header("content-security-policy", "default-src 'none'; sandbox")
                    .header("x-content-type-options", "nosniff")
                    .header("referrer-policy", "no-referrer")
                    .body(Body::empty())
                    .unwrap();
            }
            if !range.is_empty() {
                return Response::builder()
                    .status(StatusCode::PARTIAL_CONTENT)
                    .header("content-type", "video/mp4")
                    .header("accept-ranges", "bytes")
                    .header("content-range", format!("bytes 0-3/{}", payload.len()))
                    .header("content-length", "4")
                    .header("cache-control", "private, no-store")
                    .header("content-security-policy", "default-src 'none'; sandbox")
                    .header("x-content-type-options", "nosniff")
                    .header("referrer-policy", "no-referrer")
                    .body(Body::from(payload[..4].to_string()))
                    .unwrap();
            }
            Response::builder()
                .status(StatusCode::OK)
                .header("content-type", "video/mp4")
                .header("accept-ranges", "bytes")
                .header("cache-control", "private, no-store")
                .body(Body::from(payload))
                .unwrap()
        })
        .head(|headers: HeaderMap| async move {
            let auth_present = headers.contains_key("authorization");
            Response::builder()
                .status(StatusCode::OK)
                .header("content-type", "video/mp4")
                .header("accept-ranges", "bytes")
                .header("content-length", if auth_present { "999" } else { "42" })
                .header("cache-control", "private, no-store")
                .header("content-security-policy", "default-src 'none'; sandbox")
                .header("x-content-type-options", "nosniff")
                .header("referrer-policy", "no-referrer")
                .body(Body::empty())
                .unwrap()
        }),
    );
    let upstream_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let upstream_port = upstream_listener.local_addr().unwrap().port();
    let _upstream_task = tokio::spawn(async move {
        let _ = axum::serve(upstream_listener, upstream_router).await;
    });

    let tmp = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().to_owned()),
        ..Default::default()
    })
    .unwrap();
    let upstream_origin = format!("http://127.0.0.1:{upstream_port}");
    let host = start_host_server(paths, Some(&upstream_origin), None, Arc::new(NoopUiBridge::default()))
        .await
        .unwrap();
    let host_origin = format!("http://127.0.0.1:{}", host.port);
    let client = reqwest::Client::new();

    // 1. Cookie-exempt Range GET forwards Range, returns 206 + Content-Range + Accept-Ranges, strips auth/idem.
    let partial = client
        .get(format!(
            "{host_origin}/im/v1/conversations/c1/attachments/r1/video-stream?media_token=vtok1"
        ))
        .header("Range", "bytes=0-3")
        .header("Authorization", "Bearer should-not-forward")
        .header("Idempotency-Key", "idem-should-not-forward")
        .send()
        .await
        .unwrap();
    assert_eq!(partial.status(), reqwest::StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        partial.headers().get("accept-ranges").and_then(|v| v.to_str().ok()),
        Some("bytes")
    );
    assert!(partial
        .headers()
        .get("content-range")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("bytes 0-3/")));
    assert_eq!(
        partial.headers().get("content-security-policy").and_then(|v| v.to_str().ok()),
        Some("default-src 'none'; sandbox")
    );
    assert_eq!(partial.text().await.unwrap(), "rang");

    // 2. Cookie-exempt HEAD returns empty body with Accept-Ranges and strips Authorization.
    let head = client
        .head(format!(
            "{host_origin}/im/v1/conversations/c1/attachments/r1/video-stream?media_token=vtok1"
        ))
        .header("Authorization", "Bearer should-not-forward")
        .send()
        .await
        .unwrap();
    assert_eq!(head.status(), reqwest::StatusCode::OK);
    assert_eq!(
        head.headers().get("accept-ranges").and_then(|v| v.to_str().ok()),
        Some("bytes")
    );
    assert_eq!(
        head.headers().get("content-length").and_then(|v| v.to_str().ok()),
        Some("42")
    );
    assert!(head.bytes().await.unwrap().is_empty());

    // 3. Full GET confirms auth and idempotency-key were stripped.
    let full = client
        .get(format!(
            "{host_origin}/im/v1/conversations/c1/attachments/r1/video-stream?media_token=vtok1"
        ))
        .header("Authorization", "Bearer nope")
        .header("Idempotency-Key", "idem-nope")
        .send()
        .await
        .unwrap();
    assert_eq!(full.status(), reqwest::StatusCode::OK);
    assert_eq!(full.text().await.unwrap(), "range=;auth=false;idem=false");

    // 4. Rejects Origin: null, cross-origin, and extra query parameters without cap cookie.
    let null_origin = client
        .get(format!(
            "{host_origin}/im/v1/conversations/c1/attachments/r1/video-stream?media_token=vtok1"
        ))
        .header("Origin", "null")
        .send()
        .await
        .unwrap();
    assert_eq!(null_origin.status(), reqwest::StatusCode::FORBIDDEN);

    let extra_param = client
        .get(format!(
            "{host_origin}/im/v1/conversations/c1/attachments/r1/video-stream?media_token=vtok1&foo=bar"
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(extra_param.status(), reqwest::StatusCode::FORBIDDEN);
}

#[test]
fn local_html_preview_bridge_injects_before_meta_csp_and_skips_utf16() {
    let with_csp = b"<html><head><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'\"></head><body>Hi</body></html>";
    let (injected, is_utf16) = inject_local_html_preview_bridge(with_csp);
    assert!(!is_utf16);
    let text = String::from_utf8(injected).unwrap();
    let bridge_idx = text.find("nanoHtmlPreviewBridge").unwrap();
    let meta_idx = text.find("Content-Security-Policy").unwrap();
    assert!(bridge_idx < meta_idx);

    // Non-ASCII UTF-8 bytes before <meta http-equiv="Content-Security-Policy"> must preserve exact byte offsets.
    let non_ascii = "<!doctype html><html><head><title>中文标题与产物预览报告</title><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'\"></head><body>你好世界</body></html>".as_bytes();
    let (injected_cn, is_utf16_cn) = inject_local_html_preview_bridge(non_ascii);
    assert!(!is_utf16_cn);
    let text_cn = String::from_utf8(injected_cn).unwrap();
    let bridge_cn = text_cn.find("nanoHtmlPreviewBridge").unwrap();
    let meta_cn = text_cn.find("<meta http-equiv=\"Content-Security-Policy\"").unwrap();
    assert!(bridge_cn < meta_cn);
    assert!(text_cn.contains("中文标题与产物预览报告"));
    assert!(text_cn.contains("你好世界"));

    let utf16_le = [0xffu8, 0xfe, b'<', 0, b'h', 0];
    let (untouched, utf16_flag) = inject_local_html_preview_bridge(&utf16_le);
    assert!(utf16_flag);
    assert_eq!(untouched, utf16_le);
}
