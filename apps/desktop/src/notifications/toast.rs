use super::matches_notification_scope;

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

pub(super) fn has_stale_toast_entry<E>(
    count: u32,
    mut read_launch: impl FnMut(u32) -> Result<String, E>,
    mut on_error: impl FnMut(u32, E),
    scope: Option<&str>,
) -> bool {
    for i in 0..count {
        match read_launch(i) {
            Ok(link) => {
                if !matches_notification_scope(Some(&link), scope) {
                    return true;
                }
            }
            Err(err) => {
                on_error(i, err);
                continue;
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn has_stale_toast_entry_continues_past_xml_errors_to_detect_stale_toasts() {
        let mut logged_errors: Vec<(u32, &'static str)> = Vec::new();
        let active_scope = "0".repeat(64);
        let stale_scope = "1".repeat(64);
        let make_link = |scope: &str, route: &str| {
            let mut link = url::Url::parse("crewden-desktop://open").unwrap();
            link.query_pairs_mut()
                .append_pair("notification_scope", scope)
                .append_pair("route", route);
            link.to_string()
        };
        let matching_link = make_link(&active_scope, "/chat/c1");
        let stale_link = make_link(&stale_scope, "/chat/c2");

        // Toast #0 throws COM/XML error, Toast #1 matches, Toast #2 is stale -> must continue and detect staleness.
        let stale = has_stale_toast_entry(
            3,
            |i| match i {
                0 => Err("missing launch attribute"),
                1 => Ok(matching_link.clone()),
                _ => Ok(stale_link.clone()),
            },
            |i, err| logged_errors.push((i, err)),
            Some(&active_scope),
        );
        assert!(stale);
        assert_eq!(logged_errors, vec![(0, "missing launch attribute")]);

        // If every readable toast matches scope, unreadable entries are skipped without falsely triggering clear.
        logged_errors.clear();
        let not_stale = has_stale_toast_entry(
            2,
            |i| match i {
                0 => Err("corrupt xml"),
                _ => Ok(matching_link.clone()),
            },
            |i, err| logged_errors.push((i, err)),
            Some(&active_scope),
        );
        assert!(!not_stale);
        assert_eq!(logged_errors, vec![(0, "corrupt xml")]);
    }
}
