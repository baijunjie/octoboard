//! A failed or incomplete comparison leaves the ordinary collision notice in place. The
//! allowance covers both sides of every collision in one launch, including ignored entries.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

use crate::browse::live;
use crate::platform::fs::{open_without_links, DirReader, EntryType, Opens};
use crate::wire_path::RelPath;

pub(super) struct Budget {
    entries: usize,
    bytes: usize,
    remaining: Duration,
}

type Tree = HashMap<RelPath, Option<Vec<u8>>>;

impl Budget {
    pub(super) fn new() -> Self {
        Self {
            entries: 512,
            bytes: 8 * 1024 * 1024,
            remaining: Duration::from_millis(250),
        }
    }

    pub(super) fn same(&mut self, left: &Path, right: &Path, adds_policy: bool) -> bool {
        // Only charge comparison work, never the server round trips between passes.
        let started = Instant::now();
        let end = started + self.remaining;
        let same = self.compare(left, right, adds_policy, end);
        self.remaining = self.remaining.saturating_sub(started.elapsed());
        same && !self.remaining.is_zero()
    }

    fn compare(&mut self, left: &Path, right: &Path, adds_policy: bool, end: Instant) -> bool {
        let Some(first) = self.tree(left, end) else {
            return false;
        };
        // skills/list omits the invocation policy. A user-only overlay is equivalent
        // only if the original already contains the policy we would write.
        if adds_policy {
            let Some(policy) = RelPath::parse(super::USER_ONLY.path)
                .and_then(|path| first.get(&path))
                .and_then(Option::as_deref)
                .and_then(|bytes| std::str::from_utf8(bytes).ok())
            else {
                return false;
            };
            if policy.trim() != super::user_only_policy(Some(policy)).trim() {
                return false;
            }
        }
        self.tree(right, end).as_ref() == Some(&first)
    }

    fn tree(&mut self, dir: &Path, end: Instant) -> Option<Tree> {
        if Instant::now() >= end || self.entries == 0 {
            return None;
        }
        let root = crate::hostfs::canonical(dir).ok()?;
        let mut dirs = vec![RelPath::parse("")?];
        let mut tree = Tree::new();
        while let Some(parent) = dirs.pop() {
            if Instant::now() >= end {
                return None;
            }
            let opened = open_without_links(&root, &parent.host_path()?, Opens::Directory).ok()?;
            let mut reader = DirReader::new(opened).ok()?;
            while let Some(entry) = reader.next_entry().ok()? {
                if Instant::now() >= end {
                    return None;
                }
                self.entries = self.entries.checked_sub(1)?;
                let stat = reader.stat(&entry)?;
                if stat.kind == EntryType::File
                    && matches!(entry.name.as_slice(), b".DS_Store" | b"Thumbs.db")
                {
                    continue;
                }
                let path = parent.join(&RelPath::from_bytes(entry.name)?);
                let content = match stat.kind {
                    EntryType::Directory => {
                        dirs.push(path.clone());
                        None
                    }
                    EntryType::File => {
                        let size = usize::try_from(stat.size).ok()?;
                        self.bytes = self.bytes.checked_sub(size)?;
                        let file = live::read_resolved(
                            &root.join(path.host_path()?),
                            &path,
                            size,
                            &AtomicBool::new(false),
                        )
                        .ok()?;
                        if file.bytes.len() != size {
                            return None;
                        }
                        Some(file.bytes)
                    }
                    EntryType::Link | EntryType::Other => return None,
                };
                tree.insert(path, content);
            }
        }
        tree.get(&RelPath::parse("SKILL.md")?)?.as_ref()?;
        Some(tree)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::ScratchDir;

    #[test]
    fn an_incomplete_comparison_never_hides_a_collision() {
        let root = ScratchDir::new("codex-skill-bounds");
        std::fs::write(root.join("SKILL.md"), "body").unwrap();
        for mut budget in [
            Budget {
                entries: 1,
                ..Budget::new()
            },
            Budget {
                bytes: 7,
                ..Budget::new()
            },
            Budget {
                remaining: Duration::ZERO,
                ..Budget::new()
            },
        ] {
            assert!(!budget.same(&root, &root, false));
        }
    }
}
