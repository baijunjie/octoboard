//! The change a tool call makes to a file, as hunks of a unified diff: the shapes agents give a
//! change in (a text and what replaced it, a whole file written, a unified diff) turned into one
//! form, and that form cut to the feed's budget (`protocol::ToolFileChange`). Which of an agent's
//! tools changes which file, and which of these shapes its input or result holds, is its
//! provider's to say.

use std::collections::HashMap;

use crate::protocol::ToolFileChange;

/// The most the patches of one tool call take together, in bytes: hunks past it are cut.
pub const CHANGES_LIMIT: usize = 64 * 1024;
/// Lines of unchanged text kept around each change of a replaced text.
const CONTEXT: usize = 3;
/// The largest product of the two sides' changed line counts compared line by line; past it a
/// replaced text reads as all its old lines removed and all its new ones added.
const COMPARED_CELLS: usize = 1_000_000;

/// One hunk: where it starts in the old and the new file, how many lines it spans in each, and its
/// lines, each with its mark (` `, `-` or `+`), or a `\ No newline at end of file` marker.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Hunk {
    pub old_start: usize,
    pub old_count: usize,
    pub new_start: usize,
    pub new_count: usize,
    /// The text after the header's second `@@`, empty when there is none.
    pub heading: String,
    pub lines: Vec<String>,
}

impl Hunk {
    /// A hunk of `lines` (each marked), its counts taken from the marks.
    pub fn of_lines(old_start: usize, new_start: usize, heading: &str, lines: Vec<String>) -> Self {
        let (old_count, new_count) = counts(&lines);
        Self {
            old_start,
            old_count,
            new_start,
            new_count,
            heading: heading.to_owned(),
            lines,
        }
    }

    fn header(&self) -> String {
        let heading = if self.heading.is_empty() {
            String::new()
        } else {
            format!(" {}", self.heading)
        };
        format!(
            "@@ -{},{} +{},{} @@{heading}\n",
            self.old_start, self.old_count, self.new_start, self.new_count
        )
    }

    fn render(&self) -> String {
        let mut text = self.header();
        for line in &self.lines {
            text.push_str(line);
            text.push('\n');
        }
        text
    }

    /// The hunk's start, with its counts made to match, kept within `budget` bytes rendered: as
    /// many of its lines as fit, or its header alone (counting no line) when not even one does;
    /// none when not even the header fits.
    fn cut_to(&self, budget: usize) -> Option<String> {
        let mut kept = Vec::new();
        let mut size = self.header().len() + 16;
        if size > budget {
            return None;
        }
        for line in &self.lines {
            if size + line.len() + 1 > budget {
                break;
            }
            size += line.len() + 1;
            kept.push(line.clone());
        }
        Some(Self::of_lines(self.old_start, self.new_start, &self.heading, kept).render())
    }
}

/// How many lines of the old and of the new file marked `lines` span.
fn counts(lines: &[String]) -> (usize, usize) {
    lines
        .iter()
        .fold((0, 0), |(old, new), line| match line.as_bytes().first() {
            Some(b' ') => (old + 1, new + 1),
            Some(b'-') => (old + 1, new),
            Some(b'+') => (old, new + 1),
            _ => (old, new),
        })
}

/// The change a tool call makes to one file, as its provider reads it. Where the record does not
/// say where a change sits in the file, each text it changes (a replaced text, a patch's chunk)
/// is numbered as starting at line 1.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileChange {
    pub path: String,
    pub hunks: Vec<Hunk>,
}

impl FileChange {
    /// `old` replaced by `new` in the file at `path`: the lines that differ, each run with up to
    /// three unchanged lines around it, numbered from 1 within the replaced text. None when the
    /// two are the same.
    pub fn replaced(path: &str, old: &str, new: &str) -> Option<Self> {
        let hunks = replaced_hunks(old, new);
        (!hunks.is_empty()).then(|| Self {
            path: path.to_owned(),
            hunks,
        })
    }

    /// Each of `pairs`, a text and what replaced it, in the one file at `path`, a hunk or more for
    /// each pair that differs. None when none does.
    pub fn replaced_each<'a>(
        path: &str,
        pairs: impl IntoIterator<Item = (&'a str, &'a str)>,
    ) -> Option<Self> {
        let hunks: Vec<Hunk> = pairs
            .into_iter()
            .flat_map(|(old, new)| replaced_hunks(old, new))
            .collect();
        (!hunks.is_empty()).then(|| Self {
            path: path.to_owned(),
            hunks,
        })
    }

    /// The file at `path` written whole with `content`: every line added. What it held before is
    /// not known, so a file written over shows only what it holds now. None for empty content.
    pub fn written(path: &str, content: &str) -> Option<Self> {
        Self::whole(path, content, '+')
    }

    /// The file at `path`, which held `content`, deleted: every line removed. None for empty
    /// content.
    pub fn deleted(path: &str, content: &str) -> Option<Self> {
        Self::whole(path, content, '-')
    }

    fn whole(path: &str, content: &str, mark: char) -> Option<Self> {
        let lines: Vec<String> = split_lines(content)
            .into_iter()
            .map(|line| format!("{mark}{line}"))
            .collect();
        if lines.is_empty() {
            return None;
        }
        let (old_start, new_start) = if mark == '+' { (0, 1) } else { (1, 0) };
        Some(Self {
            path: path.to_owned(),
            hunks: vec![Hunk::of_lines(old_start, new_start, "", lines)],
        })
    }

    /// The hunks of the unified diff `text`, for the file at `path`: whatever comes before the
    /// first hunk (file headers, an `Index:` line) is passed over. None when it holds no hunk.
    pub fn unified(path: &str, text: &str) -> Option<Self> {
        let hunks = parse_hunks(text);
        (!hunks.is_empty()).then(|| Self {
            path: path.to_owned(),
            hunks,
        })
    }
}

/// The lines of `text`, a final line break ending the last line rather than starting another.
fn split_lines(text: &str) -> Vec<&str> {
    if text.is_empty() {
        return Vec::new();
    }
    let text = text.strip_suffix('\n').unwrap_or(text);
    text.split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .collect()
}

/// The hunks of a unified diff, read by the counts their headers give; a header that does not
/// read is passed over with its lines.
fn parse_hunks(text: &str) -> Vec<Hunk> {
    let lines: Vec<&str> = text
        .split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .collect();
    let mut hunks = Vec::new();
    let mut index = 0;
    while index < lines.len() {
        let Some((old_start, old_count, new_start, new_count, heading)) = header_of(lines[index])
        else {
            index += 1;
            continue;
        };
        index += 1;
        let (mut old_left, mut new_left) = (old_count, new_count);
        let mut body = Vec::new();
        while index < lines.len() {
            let line = lines[index];
            if line.starts_with('\\') {
                body.push(line.to_owned());
                index += 1;
                continue;
            }
            if old_left == 0 && new_left == 0 {
                break;
            }
            match line.as_bytes().first() {
                Some(b' ') if old_left > 0 && new_left > 0 => {
                    old_left -= 1;
                    new_left -= 1;
                }
                // Some tools leave the space off an empty context line.
                None if old_left > 0 && new_left > 0 && index + 1 < lines.len() => {
                    old_left -= 1;
                    new_left -= 1;
                    body.push(" ".to_owned());
                    index += 1;
                    continue;
                }
                Some(b'-') if old_left > 0 => old_left -= 1,
                Some(b'+') if new_left > 0 => new_left -= 1,
                _ => break,
            }
            body.push(line.to_owned());
            index += 1;
        }
        if body.iter().any(|line| !line.starts_with('\\')) {
            hunks.push(Hunk::of_lines(old_start, new_start, &heading, body));
        }
    }
    hunks
}

/// The numbers and heading of a hunk header, `@@ -a[,b] +c[,d] @@[ heading]`.
fn header_of(line: &str) -> Option<(usize, usize, usize, usize, String)> {
    let rest = line.strip_prefix("@@ -")?;
    let (ranges, heading) = rest.split_once(" @@")?;
    let (old, new) = ranges.split_once(" +")?;
    let range = |text: &str| -> Option<(usize, usize)> {
        match text.split_once(',') {
            Some((start, count)) => Some((start.parse().ok()?, count.parse().ok()?)),
            None => Some((text.parse().ok()?, 1)),
        }
    };
    let (old_start, old_count) = range(old)?;
    let (new_start, new_count) = range(new)?;
    Some((
        old_start,
        old_count,
        new_start,
        new_count,
        heading.trim().to_owned(),
    ))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Op {
    Same,
    Removed,
    Added,
}

/// The hunks that turn `old` into `new`, numbered from 1 within the two texts.
fn replaced_hunks(old: &str, new: &str) -> Vec<Hunk> {
    if old == new {
        return Vec::new();
    }
    let old_lines = split_lines(old);
    let new_lines = split_lines(new);
    let ops = line_ops(&old_lines, &new_lines);
    // Each op with the line it stands for and its position in each text.
    let mut marked = Vec::with_capacity(ops.len());
    let (mut i, mut j) = (0, 0);
    for op in ops {
        let line = match op {
            Op::Same => {
                i += 1;
                j += 1;
                format!(" {}", old_lines[i - 1])
            }
            Op::Removed => {
                i += 1;
                format!("-{}", old_lines[i - 1])
            }
            Op::Added => {
                j += 1;
                format!("+{}", new_lines[j - 1])
            }
        };
        marked.push((op, line, i, j));
    }
    // The runs of changed lines, each widened by the context around it and joined with the next
    // where the two overlap.
    let mut hunks = Vec::new();
    let mut index = 0;
    while index < marked.len() {
        if marked[index].0 == Op::Same {
            index += 1;
            continue;
        }
        let start = index.saturating_sub(CONTEXT);
        let mut end = index;
        let mut same_run = 0;
        while end < marked.len() {
            if marked[end].0 == Op::Same {
                same_run += 1;
                if same_run > 2 * CONTEXT {
                    break;
                }
            } else {
                same_run = 0;
            }
            end += 1;
        }
        // Keep at most `CONTEXT` unchanged lines after the last change.
        let trailing = marked[index..end]
            .iter()
            .rev()
            .take_while(|(op, _, _, _)| *op == Op::Same)
            .count();
        let end = end - trailing + trailing.min(CONTEXT);
        let lines: Vec<String> = marked[start..end]
            .iter()
            .map(|(_, line, _, _)| line.clone())
            .collect();
        // The positions before the hunk's first line, in each text.
        let (before_old, before_new) = if start == 0 {
            (0, 0)
        } else {
            let (_, _, i, j) = &marked[start - 1];
            (*i, *j)
        };
        let (old_count, new_count) = counts(&lines);
        hunks.push(Hunk {
            old_start: if old_count == 0 {
                before_old
            } else {
                before_old + 1
            },
            old_count,
            new_start: if new_count == 0 {
                before_new
            } else {
                before_new + 1
            },
            new_count,
            heading: String::new(),
            lines,
        });
        index = end;
    }
    hunks
}

/// The ops that turn `old` into `new` line by line: the lines both start and end with kept, and a
/// longest common run of lines between them where comparing them costs little.
fn line_ops<'a>(old: &[&'a str], new: &[&'a str]) -> Vec<Op> {
    let prefix = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let suffix = old[prefix..]
        .iter()
        .rev()
        .zip(new[prefix..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    // Each distinct line as a number, so comparing two lines costs the same however long they are.
    let mut numbers: HashMap<&str, u32> = HashMap::new();
    let mut number = |line: &'a str| {
        let next = numbers.len() as u32;
        *numbers.entry(line).or_insert(next)
    };
    let a: Vec<u32> = old[prefix..old.len() - suffix]
        .iter()
        .map(|line| number(line))
        .collect();
    let b: Vec<u32> = new[prefix..new.len() - suffix]
        .iter()
        .map(|line| number(line))
        .collect();
    let mut ops = vec![Op::Same; prefix];
    if a.len().saturating_mul(b.len()) > COMPARED_CELLS {
        ops.extend(std::iter::repeat_n(Op::Removed, a.len()));
        ops.extend(std::iter::repeat_n(Op::Added, b.len()));
    } else {
        // `lengths[i][j]`: the longest common run of `a[i..]` and `b[j..]`.
        let width = b.len() + 1;
        let mut lengths = vec![0u32; (a.len() + 1) * width];
        for i in (0..a.len()).rev() {
            for j in (0..b.len()).rev() {
                lengths[i * width + j] = if a[i] == b[j] {
                    lengths[(i + 1) * width + j + 1] + 1
                } else {
                    lengths[(i + 1) * width + j].max(lengths[i * width + j + 1])
                };
            }
        }
        let (mut i, mut j) = (0, 0);
        while i < a.len() || j < b.len() {
            if i < a.len() && j < b.len() && a[i] == b[j] {
                ops.push(Op::Same);
                i += 1;
                j += 1;
            } else if j == b.len()
                || (i < a.len() && lengths[(i + 1) * width + j] >= lengths[i * width + j + 1])
            {
                ops.push(Op::Removed);
                i += 1;
            } else {
                ops.push(Op::Added);
                j += 1;
            }
        }
    }
    ops.extend(std::iter::repeat_n(Op::Same, suffix));
    ops
}

/// A call's changes as they are published: one entry per file with hunks, in order, their
/// patches together kept to [`CHANGES_LIMIT`] at whole hunks where they can be (a hunk that does
/// not fit is cut at a line, its counts made to match), and a file past the budget listed with an
/// empty patch.
pub fn published(changes: Vec<FileChange>) -> Vec<ToolFileChange> {
    let mut budget = CHANGES_LIMIT;
    changes
        .into_iter()
        .filter(|change| !change.hunks.is_empty())
        .map(|change| {
            let mut patch = String::new();
            let mut truncated = false;
            for hunk in &change.hunks {
                let text = hunk.render();
                if text.len() <= budget {
                    budget -= text.len();
                    patch.push_str(&text);
                    continue;
                }
                if let Some(cut) = hunk.cut_to(budget) {
                    patch.push_str(&cut);
                }
                truncated = true;
                budget = 0;
                break;
            }
            ToolFileChange {
                path: change.path,
                patch,
                truncated,
            }
        })
        .collect()
}

/// Each change as its path and published patch, for the providers' tests.
#[cfg(test)]
pub fn published_patches(changes: Vec<FileChange>) -> Vec<(String, String)> {
    published(changes)
        .into_iter()
        .map(|change| (change.path, change.patch))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn patch_of(change: &FileChange) -> String {
        change.hunks.iter().map(Hunk::render).collect()
    }

    /// A replaced text reads as the lines that differ, with the unchanged ones around them as
    /// context, numbered within the text.
    #[test]
    fn a_replaced_text_reads_as_its_changed_lines_with_context() {
        let change = FileChange::replaced("a.rs", "one\ntwo\nthree", "one\nTWO\nthree").unwrap();
        assert_eq!(change.path, "a.rs");
        assert_eq!(
            patch_of(&change),
            "@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n"
        );
    }

    /// Changes far apart within a long text are hunks of their own, each with three lines of
    /// context, and the lines between them are left out.
    #[test]
    fn changes_far_apart_are_separate_hunks() {
        let old: Vec<String> = (1..=20).map(|n| format!("line {n}")).collect();
        let mut new = old.clone();
        new[1] = "changed 2".to_owned();
        new[17] = "changed 18".to_owned();
        let change = FileChange::replaced("f", &old.join("\n"), &new.join("\n")).unwrap();
        assert_eq!(change.hunks.len(), 2);
        assert_eq!(
            change.hunks[0].render(),
            "@@ -1,5 +1,5 @@\n line 1\n-line 2\n+changed 2\n line 3\n line 4\n line 5\n"
        );
        assert_eq!(
            change.hunks[1].render(),
            "@@ -15,6 +15,6 @@\n line 15\n line 16\n line 17\n-line 18\n+changed 18\n line 19\n \
             line 20\n"
        );
    }

    /// Changes close together share a hunk.
    #[test]
    fn changes_close_together_share_a_hunk() {
        let old = "a\nb\nc\nd\ne\nf\ng";
        let new = "A\nb\nc\nd\ne\nf\nG";
        let change = FileChange::replaced("f", old, new).unwrap();
        assert_eq!(change.hunks.len(), 1);
        assert_eq!(change.hunks[0].old_count, 7);
    }

    /// Text added where there was none, and text removed entirely, number their empty side 0.
    #[test]
    fn a_text_added_or_removed_whole_numbers_its_empty_side_zero() {
        let added = FileChange::replaced("f", "", "x\ny").unwrap();
        assert_eq!(patch_of(&added), "@@ -0,0 +1,2 @@\n+x\n+y\n");
        let removed = FileChange::replaced("f", "x", "").unwrap();
        assert_eq!(patch_of(&removed), "@@ -1,1 +0,0 @@\n-x\n");
    }

    #[test]
    fn the_same_text_on_both_sides_is_no_change() {
        assert_eq!(FileChange::replaced("f", "same", "same"), None);
        assert_eq!(
            FileChange::replaced_each("f", [("a", "a"), ("b", "b")]),
            None
        );
    }

    /// Several replacements in one file give the hunks of each in order.
    #[test]
    fn several_replacements_in_one_file_give_the_hunks_of_each() {
        let change =
            FileChange::replaced_each("f", [("a", "b"), ("same", "same"), ("c", "d")]).unwrap();
        assert_eq!(
            patch_of(&change),
            "@@ -1,1 +1,1 @@\n-a\n+b\n@@ -1,1 +1,1 @@\n-c\n+d\n"
        );
    }

    /// Texts too large to compare line by line read as everything removed and everything added.
    #[test]
    fn texts_too_large_to_compare_read_as_replaced_whole() {
        let old: String = (0..1200).map(|n| format!("o{n}\n")).collect();
        let new: String = (0..1200).map(|n| format!("n{n}\n")).collect();
        let change = FileChange::replaced("f", &old, &new).unwrap();
        assert_eq!(change.hunks.len(), 1);
        let lines = &change.hunks[0].lines;
        assert!(lines[..1200].iter().all(|line| line.starts_with('-')));
        assert!(lines[1200..].iter().all(|line| line.starts_with('+')));
    }

    /// A file written whole is every line added, a final line break ending the last line; a file
    /// deleted is every line removed; empty content is no change.
    #[test]
    fn a_whole_file_written_or_deleted_is_every_line_added_or_removed() {
        let written = FileChange::written("new.txt", "a\nb\n").unwrap();
        assert_eq!(patch_of(&written), "@@ -0,0 +1,2 @@\n+a\n+b\n");
        let deleted = FileChange::deleted("old.txt", "a").unwrap();
        assert_eq!(patch_of(&deleted), "@@ -1,1 +0,0 @@\n-a\n");
        assert_eq!(FileChange::written("f", ""), None);
    }

    /// A unified diff gives its hunks with their numbers, passing over its headers, a missing
    /// count read as 1, a marker kept and what follows the last hunk dropped.
    #[test]
    fn a_unified_diff_gives_its_hunks() {
        let text = "Index: a.txt\n===\n--- a.txt\tOriginal\n+++ a.txt\tWritten\n\
                    @@ -10,2 +10,2 @@ fn main\n ctx\n-old\n+new\n\\ No newline at end of file\n\
                    @@ -40 +40 @@\n-x\n+y\ntrailing text\n";
        let change = FileChange::unified("a.txt", text).unwrap();
        assert_eq!(
            patch_of(&change),
            "@@ -10,2 +10,2 @@ fn main\n ctx\n-old\n+new\n\\ No newline at end of file\n\
             @@ -40,1 +40,1 @@\n-x\n+y\n"
        );
    }

    /// Text with no hunk, or only a header that does not read, gives no change.
    #[test]
    fn text_without_a_hunk_is_no_change() {
        for text in [
            "",
            "@@ TOOL-OUTPUT",
            "Invented text.",
            "@@ -a,b +c,d @@\n-x",
        ] {
            assert_eq!(FileChange::unified("f", text), None, "{text:?}");
        }
    }

    /// The published patches are rendered whole while they fit the budget; the hunk that does not
    /// is cut at a line with its counts made to match, and files after it are listed empty.
    #[test]
    fn published_changes_are_cut_to_the_budget_at_whole_hunks_and_lines() {
        let line = "x".repeat(1000);
        let big: String = (0..100).map(|_| format!("{line}\n")).collect();
        let changes = vec![
            FileChange::replaced("small", "a", "b").unwrap(),
            FileChange::written("big", &big).unwrap(),
            FileChange::written("after", "z").unwrap(),
            FileChange {
                path: "no hunks".to_owned(),
                hunks: Vec::new(),
            },
        ];
        let published = published(changes);
        assert_eq!(published.len(), 3);
        assert_eq!(published[0].patch, "@@ -1,1 +1,1 @@\n-a\n+b\n");
        assert!(!published[0].truncated);
        let cut = &published[1];
        assert!(cut.truncated);
        let total: usize = published.iter().map(|change| change.patch.len()).sum();
        assert!(total <= CHANGES_LIMIT, "{total}");
        let kept = cut.patch.lines().count() - 1;
        assert!(kept > 50 && kept < 100, "{kept}");
        assert!(cut.patch.starts_with(&format!("@@ -0,0 +1,{kept} @@\n")));
        assert_eq!(published[2].path, "after");
        assert_eq!(published[2].patch, "");
        assert!(published[2].truncated);
    }

    /// A first hunk whose first line alone is past the budget keeps its header, counting no
    /// line, so the file still shows as changed and cut.
    #[test]
    fn a_hunk_whose_first_line_does_not_fit_keeps_its_header() {
        let line = "y".repeat(CHANGES_LIMIT + 10);
        let replaced = published(vec![FileChange::replaced("long.txt", "x", &line).unwrap()]);
        assert_eq!(replaced[0].patch, "@@ -1,1 +1,0 @@\n-x\n");
        assert!(replaced[0].truncated);
        let line = "z".repeat(CHANGES_LIMIT + 10);
        let written = published(vec![FileChange::written("w.txt", &line).unwrap()]);
        assert_eq!(written[0].patch, "@@ -0,0 +1,0 @@\n");
        assert!(written[0].truncated);
    }

    /// Lines are compared whole however long they are: a long line that recurs is matched.
    #[test]
    fn long_recurring_lines_are_matched_as_lines() {
        let long = "q".repeat(4096);
        let old = format!("{long}\na\n{long}");
        let new = format!("{long}\nb\n{long}");
        let change = FileChange::replaced("f", &old, &new).unwrap();
        assert_eq!(change.hunks.len(), 1);
        assert_eq!(change.hunks[0].lines[1], "-a");
        assert_eq!(change.hunks[0].lines[2], "+b");
    }
}
