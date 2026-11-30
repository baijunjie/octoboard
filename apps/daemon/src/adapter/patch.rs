//! The files named by a patch in the `*** Begin Patch` format some agents edit files with (a GPT
//! model's `apply_patch` tool), for the cross-project guard to ask about each: an agent that edits
//! this way hands the guard such a patch in place of a path. The same patch also reads as the
//! change it makes to each file, for the conversation feed.

use crate::records::feed::{FileChange, Hunk};

/// The headers of a patch that name a file, the path following each.
const HEADERS: [&str; 4] = [
    "*** Add File: ",
    "*** Update File: ",
    "*** Delete File: ",
    "*** Move to: ",
];

/// The files `patch` names: the path after each of its file headers, in order, an empty one left
/// out. Text that is no patch names none.
pub(crate) fn patch_targets(patch: &str) -> Vec<String> {
    patch
        .lines()
        .filter_map(|line| HEADERS.iter().find_map(|header| line.strip_prefix(header)))
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(str::to_owned)
        .collect()
}

/// The change `patch` makes to each file it adds or updates, in order: an added file's lines
/// all added, an updated one's chunks as hunks (each numbered as starting at line 1, since the
/// patch gives no line numbers), under the path it is moved to where it is moved. A deleted file,
/// whose lines the patch does not hold, and text that is no patch give none.
pub(crate) fn patch_changes(patch: &str) -> Vec<FileChange> {
    let mut changes = Vec::new();
    let mut current: Option<Section> = None;
    for line in patch.lines() {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if let Some(path) = line.strip_prefix("*** Add File: ") {
            finish(&mut current, &mut changes);
            current = Some(Section::new(path, true));
        } else if let Some(path) = line.strip_prefix("*** Update File: ") {
            finish(&mut current, &mut changes);
            current = Some(Section::new(path, false));
        } else if let Some(path) = line.strip_prefix("*** Move to: ") {
            if let Some(section) = current.as_mut() {
                section.path = path.trim().to_owned();
            }
        } else if line.starts_with("*** ") {
            // `*** Delete File:`, `*** End of File`, `*** End Patch` and the like end no lines
            // of their own; a delete or the patch's end closes the file before it.
            if !line.starts_with("*** End of File") {
                finish(&mut current, &mut changes);
            }
        } else if let Some(section) = current.as_mut() {
            section.line(line);
        }
    }
    finish(&mut current, &mut changes);
    changes
}

/// A file of a patch being read: its path and its chunks so far.
struct Section {
    path: String,
    added: bool,
    /// Each chunk's heading (the text after its `@@`) and marked lines.
    chunks: Vec<(String, Vec<String>)>,
}

impl Section {
    fn new(path: &str, added: bool) -> Self {
        Self {
            path: path.trim().to_owned(),
            added,
            chunks: Vec::new(),
        }
    }

    fn line(&mut self, line: &str) {
        if !self.added {
            if let Some(heading) = line.strip_prefix("@@") {
                self.chunks.push((heading.trim().to_owned(), Vec::new()));
                return;
            }
        }
        let marked = match line.as_bytes().first() {
            Some(b' ' | b'-' | b'+') => line.to_owned(),
            // An empty context line is sometimes written without its space.
            None if !self.added => " ".to_owned(),
            _ => return,
        };
        if self.added && !marked.starts_with('+') {
            return;
        }
        if self.chunks.is_empty() {
            self.chunks.push((String::new(), Vec::new()));
        }
        if let Some((_, lines)) = self.chunks.last_mut() {
            lines.push(marked);
        }
    }

    fn change(self) -> Option<FileChange> {
        let mut hunks = Vec::new();
        for (heading, lines) in self.chunks {
            if !lines.iter().any(|line| !line.starts_with(' ')) {
                continue;
            }
            // The patch says where no chunk sits, so each is numbered as starting at line 1.
            let old_start = if self.added { 0 } else { 1 };
            hunks.push(Hunk::of_lines(old_start, 1, &heading, lines));
        }
        (!hunks.is_empty() && !self.path.is_empty()).then_some(FileChange {
            path: self.path,
            hunks,
        })
    }
}

fn finish(current: &mut Option<Section>, changes: &mut Vec<FileChange>) {
    if let Some(change) = current.take().and_then(Section::change) {
        changes.push(change);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every file header names its file, in order, the destination of a move included; the patch's
    /// own begin and end lines and its hunks name none.
    #[test]
    fn every_file_header_of_a_patch_names_its_file() {
        let patch = "*** Begin Patch\n*** Add File: a.txt\n+x\n*** Update File: b/c.txt\n\
                     *** Move to: d/e.txt\n@@\n-x\n+y\n*** Delete File: /f.txt\n*** End Patch\n";
        assert_eq!(
            patch_targets(patch),
            ["a.txt", "b/c.txt", "d/e.txt", "/f.txt"]
        );
    }

    /// Text that is no patch, an empty patch and a header with no path name no file.
    #[test]
    fn text_that_names_no_file_gives_none() {
        for text in [
            "ls -la",
            "",
            "*** Begin Patch\n*** End Patch\n",
            "*** Add File: \n",
            "  *** Add File: indented.txt",
        ] {
            assert!(patch_targets(text).is_empty(), "{text:?}");
        }
    }

    fn rendered(change: &FileChange) -> Vec<String> {
        change
            .hunks
            .iter()
            .map(|hunk| {
                format!(
                    "-{},{} +{},{} {:?} {}",
                    hunk.old_start,
                    hunk.old_count,
                    hunk.new_start,
                    hunk.new_count,
                    hunk.heading,
                    hunk.lines.join("|")
                )
            })
            .collect()
    }

    /// An added file is its lines all added; an updated one its chunks, each numbered from 1,
    /// under the path it moves to; a deleted file gives no change.
    #[test]
    fn a_patch_reads_as_the_change_to_each_file_it_adds_or_updates() {
        let patch = "*** Begin Patch\n*** Add File: a.txt\n+one\n+two\n\
                     *** Update File: b.rs\n*** Move to: c.rs\n@@ fn main\n ctx\n-old\n+new\n\
                     @@\n-x\n\n+y\n*** End of File\n*** Delete File: d.txt\n*** End Patch\n";
        let changes = patch_changes(patch);
        assert_eq!(changes.len(), 2);
        assert_eq!(changes[0].path, "a.txt");
        assert_eq!(rendered(&changes[0]), ["-0,0 +1,2 \"\" +one|+two"]);
        assert_eq!(changes[1].path, "c.rs");
        assert_eq!(
            rendered(&changes[1]),
            [
                "-1,2 +1,2 \"fn main\"  ctx|-old|+new",
                "-1,2 +1,2 \"\" -x| |+y"
            ]
        );
    }

    /// An update whose lines change nothing, and text that is no patch, give no change.
    #[test]
    fn a_patch_without_changed_lines_gives_none() {
        for text in [
            "ls -la",
            "",
            "*** Begin Patch\n*** End Patch\n",
            "*** Begin Patch\n*** Update File: a\n@@\n same\n*** End Patch",
            "*** Begin Patch\n*** Delete File: a\n*** End Patch",
        ] {
            assert!(patch_changes(text).is_empty(), "{text:?}");
        }
    }
}
