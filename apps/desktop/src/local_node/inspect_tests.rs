use super::*;
use crate::config::{DesktopCliOptions, DesktopPaths};
use serde_json::Value;
use std::fs;
use tempfile::tempdir;

#[test]
fn run_local_admin_inspect_sync_passes_scoped_cli_flags_only_when_false() {
    let tmp = tempdir().unwrap();
    let paths = DesktopPaths::resolve(&DesktopCliOptions {
        isolated_root: Some(tmp.path().join("iso")),
        ..Default::default()
    })
    .unwrap();

    let fake_repo = tmp.path().join("fake-repo");
    fs::create_dir_all(fake_repo.join("apps/node/lib")).unwrap();
    let trace_path = tmp.path().join("inspect-trace.jsonl");
    let cli_script = format!(
        r#"const fs = require('node:fs');
fs.appendFileSync({trace:?}, JSON.stringify({{ argv: process.argv.slice(2) }}) + '\n');
process.stdout.write(JSON.stringify({{
  ok: true,
  status: 200,
  data: {{ ownership: 'managed_stopped', node_name: 'Demo', running: false, logs: [] }}
}}) + '\n');
"#,
        trace = trace_path.to_string_lossy(),
    );
    fs::write(fake_repo.join("apps/node/lib/cli.js"), cli_script).unwrap();

    let origin = "https://inspect-flags.example.com";
    let bundle = resolve_active_bundle(&paths, origin, Some(&fake_repo)).unwrap();

    let res_light = run_local_admin_inspect_sync(
        &paths,
        &bundle,
        origin,
        Some("owner-1"),
        None,
        LocalInspectOptions {
            include_logs: Some(false),
            include_browser: Some(false),
            probe_chrome: Some(false),
            include_workers: Some(false),
        },
        Some(origin),
    )
    .unwrap();
    assert!(res_light.ok);

    let res_default = run_local_admin_inspect_sync(
        &paths,
        &bundle,
        origin,
        Some("owner-1"),
        None,
        LocalInspectOptions::default(),
        Some(origin),
    )
    .unwrap();
    assert!(res_default.ok);

    let raw_trace = fs::read_to_string(&trace_path).unwrap();
    let lines: Vec<Value> = raw_trace
        .lines()
        .map(|l| serde_json::from_str::<Value>(l).unwrap())
        .collect();
    assert_eq!(lines.len(), 2);
    let argv_light: Vec<&str> = lines[0]["argv"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert!(argv_light.contains(&"--no-logs"));
    assert!(argv_light.contains(&"--no-browser"));
    assert!(argv_light.contains(&"--no-chrome-probe"));
    assert!(argv_light.contains(&"--no-workers"));

    let argv_default: Vec<&str> = lines[1]["argv"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert!(!argv_default.contains(&"--no-logs"));
    assert!(!argv_default.contains(&"--no-browser"));
    assert!(!argv_default.contains(&"--no-chrome-probe"));
    assert!(!argv_default.contains(&"--no-workers"));
}
