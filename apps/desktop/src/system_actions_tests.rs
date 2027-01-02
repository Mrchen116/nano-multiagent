use super::*;

#[test]
fn local_records_follow_team_and_account_across_sessions() {
    let root = tempfile::tempdir().unwrap();
    let paths = DesktopPaths::resolve(&crate::config::DesktopCliOptions {
        isolated_root: Some(root.path().to_owned()),
        ..Default::default()
    })
    .unwrap();
    let mut session = Session {
        key: "team-a".into(),
        user: "person".into(),
        epoch: 1,
        origin: "localhost".into(),
    };
    let original = record_path(&paths, &session, "resource");
    session.epoch += 1;
    assert_eq!(record_path(&paths, &session, "resource"), original);
    session.user = "other".into();
    assert_ne!(record_path(&paths, &session, "resource"), original);
    session.user = "person".into();
    session.key = "team-b".into();
    assert_ne!(record_path(&paths, &session, "resource"), original);
}

#[test]
fn only_original_im_resources_and_safe_basenames() {
    assert!(valid_source("/im/v1/conversations/c-1/images/i_2"));
    assert!(valid_source("/im/v1/conversations/c-1/attachments/file2"));
    for path in [
        "https://elsewhere.invalid/im/v1/conversations/c/images/i",
        "/im/v1/conversations/c/images/..",
        "/im/v1/conversations/c/images/i?x=1",
        "/im/v1/conversations/c/attachments/a/video-stream",
        "/im/v1/conversations/%2e/images/i",
        "/im/v1/auth/me",
    ] {
        assert!(!valid_source(path), "{path}");
    }
    for name in [
        "../a",
        "a\\b",
        "data:stream",
        "a*",
        "CON.txt",
        "con .txt",
        "COM1",
        "NUL",
        "LPT².ini",
        "a.",
        "..",
        ".hidden",
        "a\u{202e}exe.pdf",
    ] {
        assert!(!valid_name(name), "{name}");
    }
}

#[test]
fn only_mail_composition_fields_are_forwarded() {
    let normal = "mailto:team+docs@example.org?subject=Draft%20review&body=A%26B";
    assert_eq!(mail_url(normal).as_deref(), Some(normal));
    assert_eq!(
        mail_url("MAILTO:a%40example.org?Subject=你好").unwrap(),
        "mailto:a@example.org?subject=%E4%BD%A0%E5%A5%BD"
    );
    for url in [
        "file:///etc/passwd",
        "javascript:alert(1)",
        "mailto://a@b.com",
        "mailto:a",
        "mailto:a@b.com?bcc=x@y.com",
        "mailto:a@b.com?attach=file:///x",
        "mailto:a@b.com?subject=A%0Ab",
        "mailto:a@b.com?body=A%250db",
        "mailto:a@b.com?subject=a&subject=b",
        "mailto:%22a@b.com",
        "mailto:a@b.com\0",
    ] {
        assert_eq!(mail_url(url), None, "{url}");
    }
}

#[cfg(windows)]
#[test]
fn windows_downloaded_file_remains_openable_without_zone_identifier_ads() {
    let dir = tempfile::tempdir().unwrap();
    let pdf = dir.path().join("report.pdf");
    fs::write(&pdf, b"%PDF-1.4\n").unwrap();
    // Simulate exFAT/FAT32/SMB/AV/Unblock where `:Zone.Identifier` is absent or modified.
    let handle = Handle::from_path(&pdf).unwrap();
    let receipt = Receipt {
        record: Record {
            id: "a".repeat(96),
            name: "report.pdf".into(),
            identity: file_identity(handle.as_file()).unwrap(),
            modified: handle.as_file().metadata().unwrap().modified().unwrap(),
            size: Some(9),
        },
        path: pdf.clone(),
        identity: handle,
        remembered: true,
    };
    assert!(
        receipt.can_open(),
        "tracked regular PDF must remain openable even when :Zone.Identifier ADS is absent"
    );

    // Unsafe extensions remain strictly blocked.
    let cmd = dir.path().join("script.cmd");
    fs::write(&cmd, b"@echo off\n").unwrap();
    let cmd_handle = Handle::from_path(&cmd).unwrap();
    let blocked = Receipt {
        record: Record {
            id: "b".repeat(96),
            name: "script.cmd".into(),
            identity: file_identity(cmd_handle.as_file()).unwrap(),
            modified: cmd_handle.as_file().metadata().unwrap().modified().unwrap(),
            size: Some(10),
        },
        path: cmd,
        identity: cmd_handle,
        remembered: true,
    };
    assert!(!blocked.can_open());
}

#[cfg(windows)]
#[test]
fn windows_publish_retries_transient_sharing_violation() {
    use std::fs::OpenOptions;
    use std::os::windows::fs::OpenOptionsExt;

    let dir = tempfile::tempdir().unwrap();
    let (mut f, temp) = NamedTempFile::new_in(dir.path()).unwrap().into_parts();
    std::io::Write::write_all(&mut f, b"payload").unwrap();
    drop(f);

    // Hold a non-delete-share handle briefly on the temp file to simulate AV scanning during publish.
    let lock_handle = OpenOptions::new()
        .read(true)
        .share_mode(1) // FILE_SHARE_READ only (no FILE_SHARE_DELETE)
        .open(&temp)
        .unwrap();
    let releaser = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(80));
        drop(lock_handle);
    });

    let published = publish(temp, "document.pdf").unwrap();
    releaser.join().unwrap();
    assert_eq!(published, dir.path().join("document.pdf"));
    assert_eq!(fs::read(published).unwrap(), b"payload");
}
