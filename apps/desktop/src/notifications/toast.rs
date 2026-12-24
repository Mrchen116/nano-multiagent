use super::dismiss::{DeliveredNotificationMeta, DismissFilter};
use super::matches_notification_scope;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ToastHistoryEntry {
    pub launch: String,
    pub tag: String,
    pub group: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum StaleToastPlan {
    Noop,
    RemoveTagged(Vec<(String, String)>),
    ClearAllLegacy,
}

fn is_valid_xml10_char(ch: char) -> bool {
    !((ch < '\u{20}' && !matches!(ch, '\t' | '\n' | '\r'))
        || matches!(ch, '\u{FFFE}' | '\u{FFFF}'))
}

pub(super) fn escape_toast_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for ch in input.chars() {
        if !is_valid_xml10_char(ch) {
            continue;
        }
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Plan stale toast cleanup: remove tagged cross-scope entries selectively, falling back to
/// `ClearAllLegacy` only when a stale entry lacks `tag`/`group`.
pub(super) fn plan_stale_toast_cleanup<E>(
    count: u32,
    mut read_entry: impl FnMut(u32) -> Result<ToastHistoryEntry, E>,
    mut on_error: impl FnMut(u32, E),
    scope: Option<&str>,
) -> StaleToastPlan {
    let mut to_remove = Vec::new();
    for i in 0..count {
        match read_entry(i) {
            Ok(entry) => {
                if !matches_notification_scope(Some(&entry.launch), scope) {
                    if entry.tag.is_empty() || entry.group.is_empty() {
                        return StaleToastPlan::ClearAllLegacy;
                    }
                    to_remove.push((entry.tag, entry.group));
                }
            }
            Err(err) => {
                on_error(i, err);
            }
        }
    }
    if to_remove.is_empty() {
        StaleToastPlan::Noop
    } else {
        StaleToastPlan::RemoveTagged(to_remove)
    }
}

/// Select `(tag, group)` pairs to remove from Windows `ToastNotificationHistory` for a `DismissFilter`.
///
/// Legacy untagged entries are skipped so selective dismissal never clears unrelated unread chats.
pub(super) fn plan_toast_dismissals<E>(
    count: u32,
    mut read_entry: impl FnMut(u32) -> Result<ToastHistoryEntry, E>,
    mut on_error: impl FnMut(u32, E),
    filter: &DismissFilter,
) -> Vec<(String, String)> {
    let mut to_remove = Vec::new();
    for i in 0..count {
        match read_entry(i) {
            Ok(entry) => {
                if entry.tag.is_empty() || entry.group.is_empty() {
                    continue;
                }
                let Ok(Some((scope, route))) =
                    crate::config::parse_notification_link(&entry.launch)
                else {
                    continue;
                };
                let meta = DeliveredNotificationMeta {
                    scope,
                    route,
                    kind: None,
                    request_id: None,
                    permission_tag: Some(entry.tag.clone()),
                };
                if filter.matches(&meta) {
                    to_remove.push((entry.tag, entry.group));
                }
            }
            Err(err) => {
                on_error(i, err);
            }
        }
    }
    to_remove
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notifications::dismiss::{permission_toast_tag, windows_toast_group};

    fn make_link(scope: &str, route: &str) -> String {
        let mut link = url::Url::parse("crewden-desktop://open").unwrap();
        link.query_pairs_mut()
            .append_pair("notification_scope", scope)
            .append_pair("route", route);
        link.to_string()
    }

    #[test]
    fn escape_toast_xml_strips_xml10_illegal_control_chars_and_preserves_valid_markup() {
        let raw = "\x1b[32mBuild & <Deploy>\x1b[0m\x00\x07\x08\x0b\x0c\x1f\u{FFFE}\u{FFFF}\nLine 2\t'\"quoted\"'\r\n中文 🚀";
        let escaped = escape_toast_xml(raw);
        assert_eq!(
            escaped,
            "[32mBuild &amp; &lt;Deploy&gt;[0m\nLine 2\t&apos;&quot;quoted&quot;&apos;\r\n中文 🚀"
        );
        assert!(!escaped.chars().any(|ch| !is_valid_xml10_char(ch)));
    }

    #[test]
    fn stale_toast_plan_selectively_removes_tagged_and_falls_back_for_legacy_untagged() {
        let mut logged_errors: Vec<(u32, &'static str)> = Vec::new();
        let active_scope = "0".repeat(64);
        let stale_scope = "1".repeat(64);
        let matching = ToastHistoryEntry {
            launch: make_link(&active_scope, "/chat/c1"),
            tag: "n-a1b2c3d4-1".into(),
            group: windows_toast_group(&active_scope, "/chat/c1", None),
        };
        let stale_tagged = ToastHistoryEntry {
            launch: make_link(&stale_scope, "/chat/c2"),
            tag: "n-deadbeef-1".into(),
            group: windows_toast_group(&stale_scope, "/chat/c2", None),
        };
        let stale_legacy = ToastHistoryEntry {
            launch: make_link(&stale_scope, "/chat/c3"),
            tag: String::new(),
            group: String::new(),
        };

        let plan = plan_stale_toast_cleanup(
            3,
            |i| match i {
                0 => Err("missing launch attribute"),
                1 => Ok(matching.clone()),
                _ => Ok(stale_tagged.clone()),
            },
            |i, err| logged_errors.push((i, err)),
            Some(&active_scope),
        );
        assert_eq!(
            plan,
            StaleToastPlan::RemoveTagged(vec![(stale_tagged.tag.clone(), stale_tagged.group.clone())])
        );
        assert_eq!(logged_errors, vec![(0, "missing launch attribute")]);

        // Legacy untagged stale toast must trigger ClearAllLegacy.
        let legacy_plan = plan_stale_toast_cleanup(
            2,
            |i| Ok(if i == 0 { matching.clone() } else { stale_legacy.clone() }),
            |_, _: &str| {},
            Some(&active_scope),
        );
        assert_eq!(legacy_plan, StaleToastPlan::ClearAllLegacy);

        // If every readable toast matches scope, unreadable entries are skipped without clearing.
        logged_errors.clear();
        let noop_plan = plan_stale_toast_cleanup(
            2,
            |i| match i {
                0 => Err("corrupt xml"),
                _ => Ok(matching.clone()),
            },
            |i, err| logged_errors.push((i, err)),
            Some(&active_scope),
        );
        assert_eq!(noop_plan, StaleToastPlan::Noop);
        assert_eq!(logged_errors, vec![(0, "corrupt xml")]);
    }

    #[test]
    fn selective_toast_dismissal_matches_thread_permission_and_skips_untagged_entries() {
        let scope = "a".repeat(64);
        let group_c1 = windows_toast_group(&scope, "/chat/c1", None);
        let group_perm = windows_toast_group(&scope, "/chat/c1", Some("req-9"));
        let entries = vec![
            ToastHistoryEntry {
                launch: make_link(&scope, "/chat/c1"),
                tag: "n-12345678-1".into(),
                group: group_c1.clone(),
            },
            ToastHistoryEntry {
                launch: make_link(&scope, "/chat/c1?thread=t1"),
                tag: "n-12345678-2".into(),
                group: group_c1.clone(),
            },
            ToastHistoryEntry {
                launch: make_link(&scope, "/chat/c1"),
                tag: permission_toast_tag("req-9"),
                group: group_perm.clone(),
            },
            ToastHistoryEntry {
                launch: make_link(&scope, "/chat/c1?thread=t1"),
                tag: String::new(),
                group: String::new(),
            },
        ];

        let thread_removals = plan_toast_dismissals(
            entries.len() as u32,
            |i| Ok::<_, &str>(entries[i as usize].clone()),
            |_, _| {},
            &DismissFilter::ConversationThread {
                scope: scope.clone(),
                conversation_id: "c1".into(),
                thread_root_id: "t1".into(),
            },
        );
        assert_eq!(thread_removals, vec![("n-12345678-2".into(), group_c1.clone())]);

        let perm_removals = plan_toast_dismissals(
            entries.len() as u32,
            |i| Ok::<_, &str>(entries[i as usize].clone()),
            |_, _| {},
            &DismissFilter::PermissionRequest {
                scope,
                conversation_id: "c1".into(),
                request_id: "req-9".into(),
            },
        );
        assert_eq!(perm_removals, vec![(permission_toast_tag("req-9"), group_perm)]);
    }
}
