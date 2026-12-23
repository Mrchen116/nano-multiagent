use super::*;

pub(super) async fn spawn_fake_im(fail_refresh_503: Arc<Mutex<bool>>, revoke_refresh_401: Arc<Mutex<bool>>) -> u16 {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let default_user = json!({
        "id": "u-1",
        "owner_id": "u-1",
        "username": "xiaolin",
        "display_name": "小林",
        "membership_status": "active", "team_role": "member",
        "team": {"name":"Renamed Crew","active_member_count":1,"invite_enabled":false,
            "public_application_enabled":false,"pending_request_count":0},
        "is_company_admin": false,
        "locale": "zh",
        "default_entry_node_id": null,
        "owned_node_ids": [],
        "created_at": "2026-11-25T00:00:00Z"
    });
    let admin_user = json!({
        "id": "u-admin",
        "owner_id": "u-admin",
        "username": "root",
        "display_name": "Root",
        "membership_status": "active", "team_role": "member",
        "is_company_admin": true,
        "locale": "en",
        "default_entry_node_id": null,
        "owned_node_ids": [],
        "created_at": "2026-11-25T00:00:00Z"
    });
    let active_user = Arc::new(Mutex::new(default_user.clone()));
    let app = Router::new()
        .route("/im/v1/conversations/room/read-history/reconcile", post(|headers: HeaderMap| async move {
            Json(headers.get("x-crewden-history-author").is_some_and(|v| v == "1"))
        }))
        .route("/im/v1/auth/me", get(|headers: HeaderMap| async move {
            assert_eq!(headers["authorization"], "Bearer acc-1");
            Json(json!({"id": "u-1", "owner_id": "u-1", "team": {
                "name": "Renamed Crew", "active_member_count": 1, "invite_enabled": false,
                "public_application_enabled": false, "pending_request_count": 0
            }}))
        }))
        .route(
            "/im/v1/auth/setup",
            post({
                let active_user = active_user.clone();
                let admin_user = admin_user.clone();
                move |headers: HeaderMap| {
                    let active_user = active_user.clone();
                    let admin_user = admin_user.clone();
                    async move {
                        // Verify Desktop NEVER sends browser cookie session header!
                        assert!(headers.get("x-im-session").is_none());
                        *active_user.lock().unwrap() = admin_user.clone();
                        (
                            StatusCode::CREATED,
                            Json(json!({
                                "access_token": "acc-setup-1",
                                "refresh_token": "ref-1",
                                "user": admin_user
                            })),
                        )
                    }
                }
            }),
        )
        .route(
            "/im/v1/auth/login",
            post({
                let active_user = active_user.clone();
                let default_user = default_user.clone();
                move |headers: HeaderMap| {
                    let active_user = active_user.clone();
                    let default_user = default_user.clone();
                    async move {
                        // Verify Desktop NEVER sends browser cookie session header!
                        assert!(headers.get("x-im-session").is_none());
                        *active_user.lock().unwrap() = default_user.clone();
                        Json(json!({
                            "access_token": "acc-1",
                            "refresh_token": "ref-1",
                            "user": default_user
                        }))
                    }
                }
            }),
        )
        .route(
            "/im/v1/auth/refresh",
            post({
                let f503 = fail_refresh_503.clone();
                let f401 = revoke_refresh_401.clone();
                let active_user = active_user.clone();
                let expected_ref = Arc::new(Mutex::new(("ref-1".to_string(), 1u64)));
                move |Json(body): Json<Value>| {
                    let f503 = f503.clone();
                    let f401 = f401.clone();
                    let active_user = active_user.clone();
                    let expected_ref = expected_ref.clone();
                    async move {
                        if *f503.lock().unwrap() {
                            return (StatusCode::BAD_GATEWAY, Json(json!({ "detail": "down" }))).into_response();
                        }
                        let next_ref = {
                            let mut guard = expected_ref.lock().unwrap();
                            if *f401.lock().unwrap() || body["refresh_token"].as_str() != Some(guard.0.as_str()) {
                                return (StatusCode::UNAUTHORIZED, Json(json!({ "detail": "revoked" }))).into_response();
                            }
                            guard.1 += 1;
                            guard.0 = format!("ref-{}", guard.1);
                            guard.0.clone()
                        };
                        let user = active_user.lock().unwrap().clone();
                        Json(json!({
                            "access_token": "acc-2",
                            "refresh_token": next_ref,
                            "user": user
                        }))
                        .into_response()
                    }
                }
            }),
        );
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    port
}
