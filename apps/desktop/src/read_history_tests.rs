use super::*;

fn entry(id: usize, root: Option<&str>) -> Entry {
    Entry {
        id: id.to_string(),
        root_id: root.map(String::from),
        author: "Reader".into(),
        sender_user_id: None,
        sender_type: None,
        text: format!("visible text {id}"),
        created_at: "2026-01-01".into(),
        position: id as i64,
    }
}

fn observed(id: &str, messages: Vec<Entry>) -> Action {
    Action::Read {
        conversation_id: id.into(),
        title: format!("Chat {id}"),
        role: Role::Member,
        revision: 0,
        messages,
    }
}

fn directory_usage(dir: &Path) -> u64 {
    fs::read_dir(fs_path(dir))
        .unwrap()
        .map(|e| allocated(&e.unwrap().path()).unwrap())
        .sum()
}

#[test]
fn legacy_rows_gain_author_identity_on_reconcile_and_keep_it_after_restart() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("read-history");
    let scope = Scope::new("https://im.example", "reader");
    let mut store = Store::new(dir.clone());
    store.apply(&scope, observed("room", vec![entry(1, None), entry(2, Some("1"))])).unwrap();
    let mut reopened = Store::new(dir.clone());
    let mut reply = serde_json::to_value(&reopened.read(&scope, "room", Some("1")).unwrap().0[0]).unwrap();
    assert!(reply.get("sender_user_id").is_none() && reply.get("sender_type").is_none());
    reply["sender_user_id"] = "agent-user".into();
    reply["sender_type"] = "agent".into();
    let action = serde_json::from_value(serde_json::json!({
        "action":"reconcile", "conversation_id":"room", "role":"member", "revision":0,
        "dissolved":false, "queried_ids":["2"], "messages":[reply]
    })).unwrap();
    reopened.apply(&scope, action).unwrap();
    let mut after = Store::new(dir);
    assert_eq!(serde_json::to_value(&after.read(&scope, "room", Some("1")).unwrap().0[0]).unwrap(), reply);
    assert_eq!(after.read(&scope, "room", None).unwrap().0, vec![entry(1, None)]);
}

#[test]
fn old_last_read_time_does_not_expire_main_or_thread_text_on_reopen() {
    use std::time::{Duration, SystemTime};
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("read-history");
    let scope = Scope::new("https://im.example", "reader");
    let (main, reply) = (entry(1, None), entry(2, Some("1")));
    let mut store = Store::new(dir.clone());
    store.apply(&scope, observed("room", vec![main.clone(), reply.clone()])).unwrap();
    drop(store);
    let then = SystemTime::now() - Duration::from_secs(30 * 24 * 3600);
    File::options().write(true).open(fs_path(&dir.join(scope.filename("room")))).unwrap()
        .set_times(fs::FileTimes::new().set_accessed(then).set_modified(then)).unwrap();
    let mut reopened = Store::new(dir);
    assert_eq!(reopened.read(&scope, "room", None).unwrap().0, vec![main]);
    assert_eq!(reopened.read(&scope, "room", Some("1")).unwrap().0, vec![reply]);
}

#[test]
fn unreadable_cache_keeps_a_revocation_across_restart() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("read-history");
    let scope = Scope::new("https://example.test", "person");
    let mut store = Store::new(dir.clone());
    store
        .apply(&scope, observed("chat", vec![entry(1, None)]))
        .unwrap();
    // Make only the cache inaccessible while leaving the host profile writable.
    let saved = tmp.path().join("parked");
    fs::rename(&dir, &saved).unwrap();
    fs::write(&dir, b"broken directory").unwrap();
    assert!(store.forget_identity(&scope).is_err());
    assert!(store.marker().exists());
    drop(store);
    fs::remove_file(&dir).unwrap();
    fs::rename(&saved, &dir).unwrap();
    let mut reopened = Store::new(dir);
    assert!(reopened.read(&scope, "chat", None).unwrap().0.is_empty());
}

#[test]
fn history_shares_chat_and_scope_limits_preserving_recently_viewed_topic() {
    let temp = tempfile::tempdir().unwrap();
    let a = Scope::new("https://im.example", "alice");
    let b = Scope::new("https://elsewhere.example", "bob");
    let mut store = Store::new(temp.path().join("history"));
    let chat = "chat";
    store
        .apply(
            &a,
            observed(
                chat,
                (1..=50)
                    .map(|id| entry(id, (id == 2).then_some("1")))
                    .collect(),
            ),
        )
        .unwrap();
    store
        .apply(
            &a,
            Action::Touch {
                conversation_id: chat.into(),
                message_ids: vec!["2".into()],
            },
        )
        .unwrap();
    store
        .apply(&a, observed(chat, vec![entry(51, None), entry(51, None)]))
        .unwrap();
    let (main, topics) = store.read(&a, chat, None).unwrap();
    assert_eq!(main.len(), 49);
    assert!(!main.iter().any(|e| e.id == "1"));
    assert_eq!(topics[0].root_id, "1");
    let offline = Store::new(store.dir.clone())
        .read(&a, chat, Some("1"))
        .unwrap()
        .0;
    assert_eq!(offline, vec![entry(2, Some("1"))]);
    let (size, current) = store.state(&a).unwrap();
    assert_eq!(size, directory_usage(&store.dir));
    assert_eq!(current[0].message_ids.len(), 50);
    assert_eq!(store.state(&b).unwrap().0, size);
    assert!(store.read(&b, chat, None).unwrap().0.is_empty());
    for id in 0..20 {
        store
            .apply(&b, observed(&id.to_string(), vec![entry(id, None)]))
            .unwrap();
    }
    assert!(store.state(&a).unwrap().1.is_empty());
    assert_eq!(store.state(&b).unwrap().1.len(), 20);
    assert_eq!(store.apply(&a, Action::Clear).unwrap(), 0);
    assert_eq!(directory_usage(&store.dir), 0);
}

#[test]
fn interrupted_invalidation_and_suspension_do_not_restore_stale_text() {
    let temp = tempfile::tempdir().unwrap();
    let scope = Scope::new("https://example", "person");
    let dir = temp.path().join("history");
    let mut store = Store::new(dir.clone());
    let id = "discussion";
    let initial: Vec<_> = (1..=4).map(|n| entry(n, (n != 1).then_some("1"))).collect();
    store.apply(&scope, observed(id, initial.clone())).unwrap();
    let before = store.generation(3, &scope);
    store
        .apply(
            &scope,
            Action::Suspend {
                conversation_id: id.into(),
            },
        )
        .unwrap();
    assert_ne!(before, store.generation(3, &scope));
    drop(store);
    let mut store = Store::new(dir);
    assert!(store.state(&scope).unwrap().1[0].suspended);
    assert!(store.read(&scope, id, Some("1")).unwrap().0.is_empty());
    store
        .apply(&scope, observed(id, vec![entry(5, None)]))
        .unwrap();
    store
        .apply(
            &scope,
            Action::Reconcile {
                conversation_id: id.into(),
                role: Role::Member,
                revision: 0,
                dissolved: false,
                queried_ids: vec!["2".into(), "3".into()],
                messages: vec![entry(3, Some("1")), entry(99, None)],
            },
        )
        .unwrap();
    assert_eq!(
        store.read(&scope, id, Some("1")).unwrap().0,
        vec![entry(3, Some("1")), entry(4, Some("1"))]
    );
    assert_eq!(
        store.read(&scope, id, None).unwrap().0,
        vec![entry(1, None)]
    );
    store
        .apply(
            &scope,
            Action::Reconcile {
                conversation_id: id.into(),
                role: Role::Visitor,
                revision: 0,
                dissolved: false,
                queried_ids: vec![],
                messages: vec![],
            },
        )
        .unwrap();
    assert!(store.state(&scope).unwrap().1.is_empty());
    store.apply(&scope, observed(id, initial)).unwrap();
    store
        .apply(&scope, observed("keep", vec![entry(100, None)]))
        .unwrap();
    store.mark(&scope.filename(id)).unwrap();
    fs::write(store.dir.join(TEMP), "interrupted").unwrap();
    let mut recovered = Store::new(store.dir);
    assert!(recovered.read(&scope, id, None).unwrap().0.is_empty());
    assert!(!recovered.dir.join(TEMP).exists());
    assert_eq!(
        recovered.read(&scope, "keep", None).unwrap().0,
        vec![entry(100, None)]
    );
}

#[test]
fn history_preserves_disk_budget_through_replacement_and_oversized_records() {
    let temp = tempfile::tempdir().unwrap();
    let a = Scope::new("https://im.example", "reader");
    let mut store = Store::new(temp.path().join("history"));
    let mut large = entry(1, None);
    large.text = "字".repeat(5_600_000);
    for chat in ["room-a", "room-b", "room-b"] {
        let size = store
            .apply(&a, observed(chat, vec![large.clone()]))
            .unwrap();
        assert!(size <= LIMIT);
        assert_eq!(directory_usage(&store.dir), size);
    }
    assert_eq!(store.state(&a).unwrap().1.len(), 1);
    let mut oversized = entry(2, None);
    oversized.text = "x".repeat(LIMIT as usize);
    store
        .apply(&a, observed("room-b", vec![oversized]))
        .unwrap();
    let mut almost_full = entry(3, None);
    almost_full.text = "x".repeat(LIMIT as usize - 128);
    store
        .apply(&a, observed("room-b", vec![almost_full]))
        .unwrap();
    assert_eq!(
        store.read(&a, "room-b", None).unwrap().0.len(),
        1,
        "skip a single unsavable record before evicting already cached text"
    );
    assert_eq!(store.read(&a, "room-b", None).unwrap().0, vec![large]);
}

#[test]
fn forget_origin_erases_all_users_under_removed_workspace_without_touching_others() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = Store::new(temp.path().join("history"));
    let team_a_user1 = Scope::new("https://team-a.example.com", "u1");
    let team_a_user2 = Scope::new("https://team-a.example.com", "u2");
    let solo_owner = Scope::new("solo://local", "u-solo");

    store.apply(&team_a_user1, observed("c1", vec![entry(1, None)])).unwrap();
    store.apply(&team_a_user2, observed("c2", vec![entry(2, None)])).unwrap();
    store.apply(&solo_owner, observed("c3", vec![entry(3, None)])).unwrap();
    assert_eq!(store.state(&team_a_user1).unwrap().1.len(), 1);
    assert_eq!(store.state(&team_a_user2).unwrap().1.len(), 1);
    assert_eq!(store.state(&solo_owner).unwrap().1.len(), 1);
    store.forget_origin("https://team-a.example.com").unwrap();
    assert!(store.state(&team_a_user1).unwrap().1.is_empty());
    assert!(store.state(&team_a_user2).unwrap().1.is_empty());
    assert_eq!(store.state(&solo_owner).unwrap().1.len(), 1);
}

#[test]
fn short_filenames_keep_63_chars_and_transparently_read_migrate_and_sweep_legacy_files() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("read-history");
    let scope = Scope::new("https://team-a.example.com", "alice");
    let other = Scope::new("https://team-b.example.com", "bob");
    assert_eq!(scope.filename("room-1").len(), 63);
    assert_eq!(scope.legacy_filename("room-1").len(), 199);

    let mut store = Store::new(dir.clone());
    store
        .apply(&scope, observed("room-1", vec![entry(1, None)]))
        .unwrap();
    store
        .apply(&scope, observed("room-2", vec![entry(2, None)]))
        .unwrap();
    store
        .apply(&other, observed("room-3", vec![entry(3, None)]))
        .unwrap();

    // Simulate pre-DEC-W01 199-char legacy files on disk.
    fs::rename(
        dir.join(scope.filename("room-1")),
        dir.join(scope.legacy_filename("room-1")),
    )
    .unwrap();
    fs::rename(
        dir.join(scope.filename("room-2")),
        dir.join(scope.legacy_filename("room-2")),
    )
    .unwrap();

    // Read & state transparently find legacy 199-char files.
    assert_eq!(
        store.read(&scope, "room-1", None).unwrap().0,
        vec![entry(1, None)]
    );
    assert_eq!(store.state(&scope).unwrap().1.len(), 2);

    // Updating a legacy conversation migrates it to the 63-char filename and deletes the legacy file.
    store
        .apply(&scope, observed("room-1", vec![entry(4, None)]))
        .unwrap();
    assert!(dir.join(scope.filename("room-1")).exists());
    assert!(!dir.join(scope.legacy_filename("room-1")).exists());
    assert_eq!(
        store.read(&scope, "room-1", None).unwrap().0,
        vec![entry(1, None), entry(4, None)]
    );

    // forget_origin sweeps both new 63-char and remaining legacy 199-char files for that origin only.
    store.forget_origin("https://team-a.example.com").unwrap();
    assert!(!dir.join(scope.filename("room-1")).exists());
    assert!(!dir.join(scope.legacy_filename("room-2")).exists());
    assert_eq!(store.state(&other).unwrap().1.len(), 1);
}

#[cfg(windows)]
#[test]
fn windows_store_apply_and_read_work_inside_long_directory_path_without_long_paths_enabled() {
    let temp = tempfile::tempdir().unwrap();
    // Construct a realistic >= 70-char Windows profile directory (e.g. AppData\Roaming\Crewden\desktop\read-history).
    let deep = temp
        .path()
        .join("Users-LongUsername-Profile")
        .join("AppData")
        .join("Roaming")
        .join("CrewdenDesktop")
        .join("read-history");
    assert!(
        deep.to_string_lossy().len() >= 70,
        "expected >= 70-char directory, got {}",
        deep.display()
    );
    let scope = Scope::new("https://team.example.com", "windows-user");
    let mut store = Store::new(deep.clone());
    store
        .apply(&scope, observed("conv-win-1", vec![entry(1, None), entry(2, Some("1"))]))
        .unwrap();
    assert_eq!(
        store.read(&scope, "conv-win-1", None).unwrap().0,
        vec![entry(1, None)]
    );
    assert_eq!(
        store.read(&scope, "conv-win-1", Some("1")).unwrap().0,
        vec![entry(2, Some("1"))]
    );

    // Also verify the verbatim `\\?\` fallback handles directories exceeding 240 chars total path length.
    let very_deep = deep
        .join("segment-aaaaaaaaaaaaaaaaaaaaaaaaaaaa")
        .join("segment-bbbbbbbbbbbbbbbbbbbbbbbbbbbb")
        .join("segment-cccccccccccccccccccccccccccc")
        .join("segment-dddddddddddddddddddddddddddd");
    assert!(
        very_deep.join(scope.filename("conv-win-2")).to_string_lossy().len() > 240,
        "expected > 240-char full path"
    );
    let mut long_store = Store::new(very_deep);
    long_store
        .apply(&scope, observed("conv-win-2", vec![entry(9, None)]))
        .unwrap();
    assert_eq!(
        long_store.read(&scope, "conv-win-2", None).unwrap().0,
        vec![entry(9, None)]
    );
}
