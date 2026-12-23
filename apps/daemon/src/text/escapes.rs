//! A program's output as plain text.

/// `text` without its escape sequences: CSI (colour and cursor control), the string-introducing
/// sequences (OSC, DCS and the like, which run to a terminator rather than to a single final
/// byte) and the shorter escapes (`ESC =`, `ESC ( B`). Everything else is kept, control characters
/// included.
pub(crate) fn strip_escapes(text: &str) -> String {
    strip_escapes_with_links(text, |_| {})
}

/// Also reports the destinations of complete OSC 8 hyperlinks.
pub(crate) fn strip_escapes_with_links(text: &str, mut link: impl FnMut(&str)) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.char_indices().peekable();
    while let Some((_, ch)) = chars.next() {
        if ch != '\x1b' {
            out.push(ch);
            continue;
        }
        match chars.peek().map(|&(_, ch)| ch) {
            // CSI: parameters and intermediates, then one final byte in `@`..`~`.
            Some('[') => {
                chars.next();
                for (_, next) in chars.by_ref() {
                    if ('@'..='~').contains(&next) {
                        break;
                    }
                }
            }
            Some(']' | 'P' | 'X' | '^' | '_') => {
                let Some((start, kind)) = chars.next() else {
                    break;
                };
                while let Some((end, next)) = chars.next() {
                    let st = next == '\x1b' && chars.peek().is_some_and(|&(_, ch)| ch == '\\');
                    if st {
                        chars.next();
                    }
                    if st || next == '\x07' {
                        if kind == ']' {
                            if let Some((_, url)) = text[start + 1..end]
                                .strip_prefix("8;")
                                .and_then(|payload| payload.split_once(';'))
                                .filter(|(_, url)| !url.is_empty())
                            {
                                link(url);
                            }
                        }
                        break;
                    }
                }
            }
            // Any other escape: intermediates (`0x20`..`0x2F`, as in a charset selection
            // `ESC ( B`), then one final byte.
            Some(_) => {
                while chars
                    .next_if(|(_, next)| ('\x20'..='\x2f').contains(next))
                    .is_some()
                {}
                chars.next();
            }
            None => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_hyperlink_destinations_are_separate_from_visible_text() {
        let mut links = Vec::new();
        let text = strip_escapes_with_links(
            concat!(
                "\x1b]0;https://example.invalid/title\x07",
                "\x1b]8;id=first;https://example.invalid/one?a=x;y\x07one\x1b]8;;\x07 ",
                "\x1b]8;;https://example.invalid/two\x1b\\two\x1b]8;;\x1b\\",
                "\x1b]8;;https://example.invalid/unfinished",
            ),
            |destination| links.push(destination.to_owned()),
        );
        assert_eq!(text, "one two");
        assert_eq!(
            links,
            [
                "https://example.invalid/one?a=x;y",
                "https://example.invalid/two",
            ]
        );
    }

    /// Colour and cursor sequences, string sequences ending in BEL or ST, and shorter escapes go;
    /// the text between them stays.
    #[test]
    fn escape_sequences_are_removed_and_the_text_between_them_kept() {
        assert_eq!(
            strip_escapes("\x1b[1;32mABCDE-12345\x1b[0m \x1b[2K\x1b[1Gdone"),
            "ABCDE-12345 done"
        );
        assert_eq!(
            strip_escapes("\x1b]8;;https://example.com\x07link\x1b]8;;\x1b\\ \x1b]0;title\x07ok"),
            "link ok"
        );
        assert_eq!(strip_escapes("a\x1b=b\x1b>c"), "abc");
        assert_eq!(strip_escapes("a\x1b(Bb"), "ab");
        assert_eq!(strip_escapes("plain ✓\r\n\x07"), "plain ✓\r\n\x07");
        assert_eq!(strip_escapes("cut off\x1b"), "cut off");
        assert_eq!(strip_escapes("cut off\x1b[31"), "cut off");
    }
}
