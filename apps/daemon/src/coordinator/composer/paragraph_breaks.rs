//! The blank lines a queued message gets as it is written to its agent. The composer shows each
//! line the user ends with Enter as a line of its own, but Markdown joins lines that are not set
//! apart by a blank line: two lines of text into one paragraph, and a line under a quote or a list
//! item into it (a lazy continuation line). So that the agent reads the message as the composer
//! showed it, a blank line is put between two lines of different blocks as the message is written,
//! while the queue keeps the message as the user wrote it, so editing it shows no added line.
//! Lines that run on as one block are left together: the lines of one quote, a list's items and
//! the indented lines under them, a table's rows, a fenced code block, a heading's underline.

use crate::protocol::MessageSegment;

/// `segments` with the line breaks between blocks doubled (see the module's documentation). A
/// line break that follows a deeper quote gets a quote line of the shallower depth in place of
/// the blank line, so the two stay in one quote but in separate paragraphs. Lines are put only in
/// text segments: a line break another segment writes (a quoted path holding one) is counted, and
/// that segment kept as it is.
pub(in crate::coordinator) fn with_paragraph_breaks(
    segments: &[MessageSegment],
) -> Vec<MessageSegment> {
    let text: String = segments.iter().map(MessageSegment::sent).collect();
    let breaks = breaks_between(&text);
    if breaks.iter().all(Option::is_none) {
        return segments.to_vec();
    }
    let mut index = 0;
    segments
        .iter()
        .map(|segment| match segment {
            MessageSegment::Text { text } => {
                let mut spaced = String::with_capacity(text.len());
                for character in text.chars() {
                    spaced.push(character);
                    if character == '\n' {
                        if let Some(separator) = &breaks[index] {
                            spaced.push_str(separator);
                            spaced.push('\n');
                        }
                        index += 1;
                    }
                }
                MessageSegment::Text { text: spaced }
            }
            other => {
                index += other.sent().matches('\n').count();
                other.clone()
            }
        })
        .collect()
}

/// For each line break of `text`, the line to put after it: none where the lines either side run
/// on as one block, or either is blank.
fn breaks_between(text: &str) -> Vec<Option<String>> {
    let lines = read_lines(text);
    lines
        .windows(2)
        .map(|pair| match pair {
            [above, below] if !above.blank && !below.blank => separator(above, below),
            _ => None,
        })
        .collect()
}

/// One line of the message as the composer reads it.
struct Line<'a> {
    /// Nothing but whitespace after its quote marks, `>` alone included.
    blank: bool,
    /// How many quotes it is in, by the `>` marks at its start.
    depth: usize,
    /// What follows its quote marks.
    rest: &'a str,
    /// The fenced code block it belongs to, its fences included, numbered in the order they open.
    fence: Option<usize>,
    /// The table it is a row of, numbered by its first row: a table starts with a row holding `|`
    /// over a delimiter row (`|---|---|`).
    table: Option<usize>,
    /// Whether it is a list item, or an indented line under one (or under such a line).
    listed: bool,
}

/// A fenced code block not yet closed: its fence, and the quote depth and the list item it opened
/// in, whose end closes it as well.
#[derive(Clone, Copy)]
struct OpenFence {
    mark: char,
    length: usize,
    number: usize,
    depth: usize,
    listed: bool,
}

fn read_lines(text: &str) -> Vec<Line<'_>> {
    let raw: Vec<&str> = text.split('\n').collect();
    let mut lines: Vec<Line<'_>> = Vec::with_capacity(raw.len());
    let mut open: Option<OpenFence> = None;
    let mut fences = 0;
    for (index, line) in raw.iter().enumerate() {
        let (depth, rest) = quote_marks(line);
        let blank = rest.trim().is_empty();
        let indented = rest.starts_with([' ', '\t']);
        let listed = is_list_item(rest)
            || (indented
                && !blank
                && lines
                    .last()
                    .is_some_and(|above| above.listed && above.depth == depth));
        // A quote or a list item that ends closes a fence left open in it.
        if open.is_some_and(|fence| depth < fence.depth || (fence.listed && !blank && !listed)) {
            open = None;
        }
        let fence = match (open, fence_of(rest)) {
            (Some(fence), Some((mark, length, bare)))
                if mark == fence.mark && length >= fence.length && bare =>
            {
                open = None;
                Some(fence.number)
            }
            (Some(fence), _) => Some(fence.number),
            (None, Some((mark, length, _))) => {
                fences += 1;
                open = Some(OpenFence {
                    mark,
                    length,
                    number: fences,
                    depth,
                    listed: indented || is_list_item(rest),
                });
                Some(fences)
            }
            (None, None) => None,
        };
        let opens_table = || {
            raw.get(index + 1)
                .map(|next| quote_marks(next))
                .is_some_and(|(next_depth, next)| next_depth == depth && is_delimiter_row(next))
        };
        let table = (fence.is_none() && rest.contains('|'))
            .then(|| {
                lines
                    .last()
                    .and_then(|above| above.table.filter(|_| above.depth == depth))
                    .or_else(|| opens_table().then_some(index))
            })
            .flatten();
        lines.push(Line {
            blank,
            depth,
            rest,
            fence,
            table,
            listed,
        });
    }
    lines
}

/// The line to put between `above` and `below`, two lines with text, or none.
fn separator(above: &Line, below: &Line) -> Option<String> {
    if above.fence.is_some() && above.fence == below.fence {
        return None;
    }
    if above.depth > 0 && below.depth > 0 {
        return (below.depth < above.depth).then(|| ">".repeat(below.depth));
    }
    if above.depth != below.depth {
        return Some(String::new());
    }
    let runs_on = (above.listed && below.listed)
        || (above.table.is_some() && above.table == below.table)
        || (below.fence.is_none() && above.fence.is_none() && is_heading_underline(below.rest));
    (!runs_on).then(String::new)
}

/// The number of quote marks `line` starts with, and what follows them (less the one space a
/// mark takes after it).
fn quote_marks(line: &str) -> (usize, &str) {
    let mut depth = 0;
    let mut rest = line;
    loop {
        let unindented = up_to_three_spaces_off(rest);
        let Some(after) = unindented.strip_prefix('>') else {
            return (depth, rest);
        };
        depth += 1;
        rest = after
            .strip_prefix(' ')
            .or_else(|| after.strip_prefix('\t'))
            .unwrap_or(after);
    }
}

fn up_to_three_spaces_off(line: &str) -> &str {
    let spaces = line
        .bytes()
        .take(4)
        .take_while(|byte| *byte == b' ')
        .count();
    if spaces > 3 {
        line
    } else {
        &line[spaces..]
    }
}

/// The fence `line` opens or closes a fenced code block with: its character, its length, and
/// whether nothing follows it (only such a fence closes a block). A backtick fence whose info
/// string holds a backtick is none, as Markdown reads such a line as inline code.
fn fence_of(line: &str) -> Option<(char, usize, bool)> {
    let unindented = up_to_three_spaces_off(line.trim_start());
    let mark = unindented
        .chars()
        .next()
        .filter(|mark| matches!(mark, '`' | '~'))?;
    let length = unindented
        .chars()
        .take_while(|character| *character == mark)
        .count();
    let info = &unindented[length..];
    (length >= 3 && !(mark == '`' && info.contains('`')))
        .then(|| (mark, length, info.trim().is_empty()))
}

/// Whether `line` is a table's delimiter row: cells of `-` with optional `:`, between `|`.
fn is_delimiter_row(line: &str) -> bool {
    let row = line.trim();
    row.contains('|')
        && row.contains('-')
        && row
            .chars()
            .all(|character| matches!(character, '|' | '-' | ':' | ' ' | '\t'))
}

/// Whether `line` underlines the text above it as a heading (`===` or `---`).
fn is_heading_underline(line: &str) -> bool {
    let underline = up_to_three_spaces_off(line).trim_end();
    !underline.is_empty()
        && (underline.bytes().all(|byte| byte == b'=')
            || underline.bytes().all(|byte| byte == b'-'))
}

/// Whether `line` starts a list item: `-`, `*` or `+`, or a number with `.` or `)`, followed by
/// a space or nothing.
fn is_list_item(line: &str) -> bool {
    let item = up_to_three_spaces_off(line);
    let digits = item.bytes().take_while(u8::is_ascii_digit).count();
    let after = match item.as_bytes().first() {
        Some(b'-' | b'*' | b'+') => &item[1..],
        Some(_)
            if (1..=9).contains(&digits)
                && matches!(item.as_bytes().get(digits), Some(b'.' | b')')) =>
        {
            &item[digits + 1..]
        }
        _ => return false,
    };
    after.is_empty() || after.starts_with([' ', '\t'])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::MentionKind;

    fn spaced(text: &str) -> String {
        match with_paragraph_breaks(&[MessageSegment::Text { text: text.into() }]).as_slice() {
            [MessageSegment::Text { text }] => text.clone(),
            other => panic!("unexpected segments: {other:?}"),
        }
    }

    #[test]
    fn sets_the_lines_of_different_blocks_apart() {
        for (text, expected) in [
            ("first\nsecond", "first\n\nsecond"),
            ("> quoted\nmine", "> quoted\n\nmine"),
            ("- item\nafter", "- item\n\nafter"),
            ("- item\n  under it\nafter", "- item\n  under it\n\nafter"),
            ("# Title\ntext", "# Title\n\ntext"),
            ("text\n> quoted", "text\n\n> quoted"),
            ("text\n    indented", "text\n\n    indented"),
            ("ls | grep a\ncat b | wc", "ls | grep a\n\ncat b | wc"),
            ("Title\n===\nSub\n---", "Title\n===\n\nSub\n---"),
            ("> > inner\n> outer", "> > inner\n>\n> outer"),
        ] {
            assert_eq!(spaced(text), expected, "{text:?}");
        }
    }

    #[test]
    fn leaves_lines_that_run_on_as_one_block_together() {
        for text in [
            "> one\n> two\n>\n> > deeper",
            "- one\n- two\n  under two\n1. three",
            "| a | b |\n|---|---|\n| 1 | 2 |",
            "Title\n===",
            "~~~\na\n```\nb\n~~~",
        ] {
            assert_eq!(spaced(text), text, "{text:?}");
        }
    }

    #[test]
    fn sets_a_fenced_code_block_apart_and_closes_it_with_the_quote_or_item_it_is_in() {
        for (text, expected) in [
            (
                "before\n```sh\nls\npwd\n```\nafter",
                "before\n\n```sh\nls\npwd\n```\n\nafter",
            ),
            (
                "> ```\n> partial code\nmine\nmore",
                "> ```\n> partial code\n\nmine\n\nmore",
            ),
            (
                "- item\n  ```\n  code\nafter\nmore",
                "- item\n  ```\n  code\n\nafter\n\nmore",
            ),
            (
                "```ls``` is inline\nthen this",
                "```ls``` is inline\n\nthen this",
            ),
        ] {
            assert_eq!(spaced(text), expected, "{text:?}");
        }
    }

    #[test]
    fn adds_nothing_where_a_blank_line_is_there_already() {
        for text in [
            "one\n\ntwo",
            "one\n\n\ntwo\n",
            "> > a\n>\n> b",
            "single line",
            "",
            "\n\n",
        ] {
            assert_eq!(spaced(text), text, "{text:?}");
        }
    }

    #[test]
    fn counts_line_breaks_across_segments_and_keeps_the_others() {
        let mention = MessageSegment::Mention {
            mention: MentionKind::File,
            label: "a.ts".into(),
            content: "src/a.ts".into(),
        };
        let segments = [
            MessageSegment::Text {
                text: "> see ".into(),
            },
            mention.clone(),
            MessageSegment::Text {
                text: "\nmine\nmore".into(),
            },
            MessageSegment::Image {
                path: "/i.png".into(),
            },
        ];
        assert_eq!(
            with_paragraph_breaks(&segments),
            [
                MessageSegment::Text {
                    text: "> see ".into()
                },
                mention,
                MessageSegment::Text {
                    text: "\n\nmine\n\nmore".into()
                },
                MessageSegment::Image {
                    path: "/i.png".into()
                },
            ]
        );
    }
}
