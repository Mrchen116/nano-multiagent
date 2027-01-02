use super::*;
use std::time::{Duration, SystemTime};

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

#[test]
fn repeated_identical_read_and_touch_short_circuit_without_rewriting_file() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("read-history");
    let scope = Scope::new("https://im.example", "reader");
    let mut store = Store::new(dir.clone());

    let m1 = entry(1, None);
    let m2 = entry(2, None);
    let bytes = store
        .apply(&scope, observed("room", vec![m1.clone(), m2.clone()]))
        .unwrap();
    assert_eq!(store.file_writes, 1);

    // Pin the file mtime in the past so any rewrite/rename is detectable on disk too.
    let chat_path = dir.join(scope.filename("room"));
    let past = SystemTime::now() - Duration::from_secs(120);
    File::options()
        .write(true)
        .open(fs_path(&chat_path))
        .unwrap()
        .set_times(fs::FileTimes::new().set_modified(past))
        .unwrap();
    let pinned_mtime = fs::metadata(fs_path(&chat_path)).unwrap().modified().unwrap();

    for _ in 0..20 {
        assert_eq!(
            store
                .apply(&scope, observed("room", vec![m1.clone(), m2.clone()]))
                .unwrap(),
            bytes
        );
        assert_eq!(
            store
                .apply(&scope, observed("room", vec![m2.clone()]))
                .unwrap(),
            bytes
        );
        assert_eq!(
            store
                .apply(
                    &scope,
                    Action::Touch {
                        conversation_id: "room".into(),
                        message_ids: vec!["2".into()],
                    },
                )
                .unwrap(),
            bytes
        );
        assert_eq!(
            store
                .apply(
                    &scope,
                    Action::Touch {
                        conversation_id: "room".into(),
                        message_ids: vec!["1".into(), "2".into()],
                    },
                )
                .unwrap(),
            bytes
        );
    }

    assert_eq!(store.file_writes, 1, "idempotent reads/touches must not rewrite");
    assert_eq!(
        fs::metadata(fs_path(&chat_path)).unwrap().modified().unwrap(),
        pinned_mtime
    );

    // Oversized-only read on existing chat also hits no-op without rewriting.
    let mut oversized = entry(99, None);
    oversized.text = "x".repeat(LIMIT as usize);
    assert_eq!(
        store.apply(&scope, observed("room", vec![oversized])).unwrap(),
        bytes
    );
    assert_eq!(store.file_writes, 1);
}

#[test]
fn in_memory_index_serves_repeated_state_and_noops_without_rescanning_directory() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("read-history");
    let scope = Scope::new("https://im.example", "alice");
    let mut store = Store::new(dir.clone());

    for idx in 0..CHATS {
        store
            .apply(&scope, observed(&format!("chat-{idx}"), vec![entry(idx + 1, None)]))
            .unwrap();
    }
    let scans_after_seed = store.inventory_scans;
    let writes_after_seed = store.file_writes;
    assert_eq!(scans_after_seed, 1, "only initial empty-dir scan before writes");

    let (expected_bytes, expected_convs) = Store::new(dir.clone()).state(&scope).unwrap();
    let expected_ids: Vec<String> = expected_convs
        .iter()
        .map(|c| c.conversation_id.clone())
        .collect();

    for _ in 0..20 {
        let (bytes, convs) = store.state(&scope).unwrap();
        assert_eq!(bytes, expected_bytes);
        assert_eq!(
            convs
                .iter()
                .map(|c| c.conversation_id.clone())
                .collect::<Vec<_>>(),
            expected_ids
        );
        // Repeated touch & read on the most recent chat stay fully cached.
        store
            .apply(
                &scope,
                Action::Touch {
                    conversation_id: "chat-19".into(),
                    message_ids: vec!["20".into()],
                },
            )
            .unwrap();
        store
            .apply(&scope, observed("chat-19", vec![entry(20, None)]))
            .unwrap();
    }

    assert_eq!(
        store.inventory_scans, scans_after_seed,
        "cached index should avoid re-scanning all 20 chat files"
    );
    assert_eq!(store.file_writes, writes_after_seed);

    // An external deletion marker still invalidates the cache on recover()/state().
    store.mark(&scope.filename("chat-19")).unwrap();
    let (_, after_marker) = store.state(&scope).unwrap();
    assert_eq!(after_marker.len(), CHATS - 1);
    assert!(!after_marker.iter().any(|c| c.conversation_id == "chat-19"));
    assert!(store.inventory_scans > scans_after_seed);
}

#[test]
fn content_edits_lru_reordering_and_revocations_still_persist_and_sync_index() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("read-history");
    let scope = Scope::new("https://im.example", "alice");
    let mut store = Store::new(dir.clone());

    let m1 = entry(1, None);
    let m2 = entry(2, None);
    store
        .apply(&scope, observed("chat-a", vec![m1.clone(), m2.clone()]))
        .unwrap();
    store
        .apply(&scope, observed("chat-b", vec![entry(10, None)]))
        .unwrap();
    let writes_before = store.file_writes;

    // 1. Cross-chat Touch on older chat-a MUST persist and promote chat-a to index 0.
    store
        .apply(
            &scope,
            Action::Touch {
                conversation_id: "chat-a".into(),
                message_ids: vec!["2".into()],
            },
        )
        .unwrap();
    assert_eq!(store.file_writes, writes_before + 1);
    let (_, convs) = store.state(&scope).unwrap();
    assert_eq!(convs[0].conversation_id, "chat-a");

    // 2. Touching older row "1" within chat-a changes row LRU order and MUST persist.
    store
        .apply(
            &scope,
            Action::Touch {
                conversation_id: "chat-a".into(),
                message_ids: vec!["1".into()],
            },
        )
        .unwrap();
    assert_eq!(store.file_writes, writes_before + 2);
    // Adding 49 new rows evicts row "2" (oldest seen) while preserving touched row "1".
    let extra: Vec<_> = (3..=51).map(|i| entry(i, None)).collect();
    store.apply(&scope, observed("chat-a", extra)).unwrap();
    let retained_ids: Vec<String> = store
        .read(&scope, "chat-a", None)
        .unwrap()
        .0
        .into_iter()
        .map(|e| e.id)
        .collect();
    assert!(retained_ids.contains(&"1".to_string()));
    assert!(!retained_ids.contains(&"2".to_string()));

    // 3. Same-byte-length text edit on the latest message MUST NOT falsely no-op.
    let mut edited = entry(51, None);
    edited.text = "EDITED  text 51".into();
    assert_eq!(edited.text.len(), entry(51, None).text.len());
    let writes_before_edit = store.file_writes;
    let gen_before_edit = store.generation(1, &scope);
    store
        .apply(&scope, observed("chat-a", vec![edited.clone()]))
        .unwrap();
    assert_eq!(store.file_writes, writes_before_edit + 1);
    assert_ne!(store.generation(1, &scope), gen_before_edit);
    let reopened_row = Store::new(dir.clone())
        .read(&scope, "chat-a", None)
        .unwrap()
        .0
        .into_iter()
        .find(|e| e.id == "51")
        .unwrap();
    assert_eq!(reopened_row.text, "EDITED  text 51");

    // 4. Title change with unchanged message also persists.
    let writes_before_title = store.file_writes;
    store
        .apply(
            &scope,
            Action::Read {
                conversation_id: "chat-a".into(),
                title: "Renamed Chat A".into(),
                role: Role::Member,
                revision: 0,
                messages: vec![edited],
            },
        )
        .unwrap();
    assert_eq!(store.file_writes, writes_before_title + 1);
    assert_eq!(store.state(&scope).unwrap().1[0].title, "Renamed Chat A");

    // 5. Forget single message & conversation keep disk and in-memory index exact.
    store
        .apply(
            &scope,
            Action::Forget {
                conversation_id: "chat-a".into(),
                message_id: Some("51".into()),
            },
        )
        .unwrap();
    assert!(
        !store.state(&scope).unwrap().1[0]
            .message_ids
            .contains(&"51".to_string())
    );
    store
        .apply(
            &scope,
            Action::Forget {
                conversation_id: "chat-b".into(),
                message_id: None,
            },
        )
        .unwrap();
    assert_eq!(store.state(&scope).unwrap().1.len(), 1);
    assert_eq!(Store::new(dir).state(&scope).unwrap().1.len(), 1);
}
