//! The limits every browse read is held to, in one place so they are read together (apart from the
//! `git` read deadline and stderr ceiling, which `git/isolated.rs` owns, and the upstream-lookup
//! budgets, which `git/remote_branches.rs` owns): each one bounds memory or time on its own, and
//! the retained-bytes reservation is derived from the others. The values and the measurements
//! behind them are recorded in `apps/daemon/PROTOCOL.md`'s "Browse budgets" section; a change here
//! is a change there. A change listing is counted against its two limits here too
//! (`ChangeBudget`), so the cut is made the same way wherever one is built.
//!
//! A `git` run that only decorates an already-read reply gets a deadline of a few seconds here
//! (not `GIT_READ_TIMEOUT`): failing or overrunning means "no addition", not a failed reply.
//! Repeated asks are remembered while their inputs are unchanged, and every buffer such a run holds
//! is a constant here, added to the reply's reservation.
//!
//! Where a test lowers a budget for work that runs on threads of its own, a `thread_local!`
//! override would not reach them, so the limit is passed in as a bounds value instead
//! (`browse::content_search::Bounds`, whose `standard()` reads this file).

use std::time::Duration;

use crate::browse::content::json_escaped_len;
use crate::git::remote_branches::{
    UPSTREAM_LOOKUP_STDOUT, UPSTREAM_PATTERN_BYTES, UPSTREAM_REMOTES_STDOUT,
};
use crate::protocol::{BrowseBody, ChangeEntry, ChangeSide};

/// The largest file body a read returns. Sized from the tracked files of a set of real projects:
/// 99.9 % are under 2.4 MB, the largest text file seen was a 2.3 MB string catalog and the largest
/// image 2.6 MB, so 4 MiB opens all of those with room, while a multi-megabyte binary nobody reads
/// in a viewer (a `.wasm`, a model file) is refused rather than shipped.
pub const MAX_FILE_BYTES: usize = 4 * 1024 * 1024;

/// The most bytes one `read_file_range` part returns. A part travels as base64 inside one frame
/// among the connection's events, so it is kept small enough not to hold them back for long.
pub const MAX_RANGE_BYTES: usize = 1024 * 1024;

/// The most bytes of a held reply one `reply_part` carries, before base64: the same as a file
/// range part, for the same reason.
pub const MAX_REPLY_PART_BYTES: usize = MAX_RANGE_BYTES;

/// The fewest bytes a part size is raised to, so that a reply is not read in a flood of tiny
/// requests.
pub const MIN_REPLY_PART_BYTES: usize = 16 * 1024;

/// What a reply held for parts keeps reserved beside its text: one part's frame at the largest
/// part size, base64-encoded, with room for the rest of the frame.
pub const REPLY_PART_ROOM: usize = MAX_REPLY_PART_BYTES.div_ceil(3) * 4 + 64 * 1024;

/// How long a held reply is kept after its latest part was written, with no part asked for.
pub const HELD_REPLY_IDLE: Duration = Duration::from_secs(60);

/// A part size a request asked for, cut and raised to the bounds.
pub fn reply_part_bytes(asked: u64) -> usize {
    usize::try_from(asked)
        .unwrap_or(usize::MAX)
        .clamp(MIN_REPLY_PART_BYTES, MAX_REPLY_PART_BYTES)
}

/// The most entries one directory listing carries before it is cut and marked incomplete. The
/// largest directories seen in real projects held 6,418 entries (a Gradle cache) and 4,536 (an
/// icon package under `node_modules`); 99.99 % held under 1,600.
pub const MAX_DIR_ENTRIES: usize = 10_000;

/// The most name bytes, as sent on the wire, one listing carries before it is cut and marked
/// incomplete — the bound that holds when the entries are few but their names are long. Ten
/// thousand typical names come to well under a tenth of this.
pub const MAX_LISTING_NAME_BYTES: usize = 2 * 1024 * 1024;

/// Recursive filename searches stop before growing beyond these traversal and reply limits.
/// Unlike one directory listing, the visited-entry cap includes names that do not match.
pub const MAX_SEARCH_VISITED: usize = 250_000;
pub const MAX_SEARCH_MATCHES: usize = 2_000;
pub const MAX_SEARCH_PATH_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_SEARCH_DEPTH: usize = 128;
pub const SEARCH_TIMEOUT: Duration = Duration::from_secs(5);

/// The bounds of one content search (`browse::content_search`). Its time, matches, file size and
/// line length follow VS Code's defaults; the bytes it reads and sends are set from measurements
/// (see "Browse budgets" in `apps/daemon/PROTOCOL.md`). Reaching any but the file size ends the
/// search marked incomplete; a larger file is skipped.
pub const CONTENT_SEARCH_TIMEOUT: Duration = Duration::from_secs(10);
pub const MAX_CONTENT_MATCHES: usize = 20_000;
pub const MAX_CONTENT_FILE_BYTES: u64 = 50 * 1024 * 1024;
pub const MAX_CONTENT_BYTES_READ: u64 = 2 * 1024 * 1024 * 1024;
pub const MAX_CONTENT_RESULT_BYTES: usize = 8 * 1024 * 1024;
/// The characters of a matching line a content search sends, around its first match, and how many
/// of them come before that match when the line is clipped at its start.
pub const MAX_CONTENT_LINE_CHARS: usize = 250;
pub const CONTENT_LINE_CHARS_BEFORE: usize = 40;
/// A batch of a content search's matches is sent once it holds this many matching lines or this
/// many bytes of text, or once its first match has waited this long.
pub const CONTENT_BATCH_LINES: usize = 500;
pub const CONTENT_BATCH_TEXT_BYTES: usize = 128 * 1024;
pub const CONTENT_BATCH_WAIT: Duration = Duration::from_millis(100);
/// The longest line a content search reads, the most each of its walk threads' buffers grows to;
/// a file with a longer line cannot be searched and leaves the search incomplete.
pub const MAX_CONTENT_LINE_BYTES: usize = 2 * 1024 * 1024;
/// How many files' matches a content search's walk threads hand over ahead of its batches.
pub const CONTENT_FILES_AHEAD: usize = 16;
/// The longest `search` name a content search takes, which each of its events echoes.
pub const MAX_SEARCH_NAME_BYTES: usize = 256;
/// The room a content search keeps in its reservation for its last event.
pub const CONTENT_END_BYTES: usize = 4 * 1024;
/// What a content search reserves: every byte it sends, its batches and its last event, which
/// leave as they are found and give their share back as each is written.
pub const CONTENT_SEARCH_RESERVATION: usize = MAX_CONTENT_RESULT_BYTES + CONTENT_END_BYTES;

/// The most stdout a metadata `git` command (`rev-parse`, `worktree list`, `ls-files` and
/// `ls-tree` for one path, `grep -c` over a change's two blobs) may print. A `worktree list` entry
/// is about 200 bytes, so this is thousands of worktrees; past it the command is killed rather
/// than read further.
pub const GIT_METADATA_STDOUT: usize = 1024 * 1024;

/// The deadline of the `git check-ignore` runs behind a listing, all of them together. Which
/// entries are ignored is an addition to a listing already read, and a client relists a folder in
/// view every few seconds, so a slow run is dropped quickly and the listing returns with nothing
/// marked, rather than waiting out the `git` read deadline.
pub const IGNORE_CHECK_TIMEOUT: Duration = Duration::from_secs(5);

/// The deadline of the `git ls-files` runs that tell a search which paths Git ignores, all of them
/// together, counted from the start of the search and so inside [`SEARCH_TIMEOUT`]. A run that
/// takes longer is dropped and the search goes on with nothing excluded.
pub const IGNORED_PATHS_TIMEOUT: Duration = Duration::from_secs(2);

/// The most stdout the `git ls-files` runs of one search may print, together. Ignored folders are
/// reported as one path each, so this is reached only by an enormous number of separately ignored
/// files; a run past it is dropped like one past its deadline.
pub const IGNORED_PATHS_STDOUT: usize = 4 * 1024 * 1024;

/// The most ignored paths one search holds. A run that would take it past this is dropped.
pub const MAX_IGNORED_PATHS: usize = 100_000;

/// What one held ignored path takes beyond its bytes: the vector and its slot in the set, counted
/// generously.
pub const IGNORED_PATH_ENTRY_BYTES: usize = 64;

/// How many folders' ignored entries the daemon remembers between listings, so that the
/// relisting of a folder in view does not start a `git` each time nothing changed.
pub const IGNORE_CACHE_FOLDERS: usize = 32;

/// How long a remembered folder is trusted at most. What the daemon cannot see change cheaply (the
/// global excludes file, named by a configuration anywhere) is picked up at the latest by then.
pub const IGNORE_CACHE_TTL: Duration = Duration::from_secs(30);

/// The most entries one change listing carries before it is cut and marked incomplete. The largest
/// commit measured across the same projects changed 704 files and 99 % changed under 170; a
/// worktree's pending changes are smaller still, so this is reached only by something like an
/// untracked dependency directory nobody ignored.
pub const MAX_CHANGE_ENTRIES: usize = 10_000;

/// The most path bytes, as sent on the wire, one change listing carries before it is cut and marked
/// incomplete — the bound that holds when the entries are few but their paths are long.
pub const MAX_CHANGE_PATH_BYTES: usize = 2 * 1024 * 1024;

/// How many path bytes `entry` puts on the wire, counted as JSON writes them.
pub(super) fn entry_path_bytes(entry: &ChangeEntry) -> usize {
    let len = |path: &String| json_escaped_len(path.as_bytes());
    let side = |side: &ChangeSide| match side {
        ChangeSide::Present { path, .. } => len(path),
        ChangeSide::OutOfScope { repository_path } => len(repository_path),
        ChangeSide::Absent => 0,
    };
    match entry {
        ChangeEntry::Staged { old, new, .. }
        | ChangeEntry::Unstaged { old, new, .. }
        | ChangeEntry::Untracked { old, new, .. }
        | ChangeEntry::Committed { old, new, .. } => side(old) + side(new),
        ChangeEntry::Conflicted { path, .. } => len(path),
    }
}

/// What a change listing has taken so far against [`MAX_CHANGE_ENTRIES`] and
/// [`MAX_CHANGE_PATH_BYTES`].
#[derive(Debug, Default)]
pub struct ChangeBudget {
    entries: usize,
    path_bytes: usize,
}

impl ChangeBudget {
    /// Takes `entry` against the budget, or returns false, leaving the budget as it was, when the
    /// entry would go past either limit.
    pub fn admit(&mut self, entry: &ChangeEntry) -> bool {
        let path_bytes = entry_path_bytes(entry);
        if self.entries == MAX_CHANGE_ENTRIES
            || self.path_bytes + path_bytes > MAX_CHANGE_PATH_BYTES
        {
            return false;
        }
        self.entries += 1;
        self.path_bytes += path_bytes;
        true
    }
}

/// What one change listing entry takes beyond its paths, counted generously as JSON writes it: two
/// sides, each with its kind and a source naming a commit, a worktree, a directory or a version and
/// an object id (64 hex digits in a SHA-256 repository), and the `stats` of its line counts.
pub const CHANGE_ENTRY_BYTES: usize = 768;

/// The most stdout the `git status` behind a change listing may print. It covers the whole
/// worktree, since a rename into a project's directory is only found against the rest of the
/// repository; a record is about 120 bytes plus its path, so this holds tens of thousands of
/// changes. Past it the listing is refused rather than built from part of the output.
pub const CHANGE_STATUS_STDOUT: usize = 8 * 1024 * 1024;

/// The most stdout the `git diff-tree` behind a branch comparison, and the `git log --raw` behind
/// a commit listing, may print. Like a change listing's `git status`, each covers the whole tree,
/// so that a rename into or out of the project's directory is found against the rest of the
/// repository; a record is about 100 bytes plus its paths, so this holds tens of thousands of
/// changed files (for a commit listing, across all its commits). Past it a project below the
/// repository's root is read within its own directory instead, and a read still past it is
/// refused rather than built from part of the output.
pub const TREE_DIFF_STDOUT: usize = 8 * 1024 * 1024;

/// The most bytes of untracked files one change listing reads to count their lines, together;
/// the files past it are listed without a count. A file larger than [`MAX_FILE_BYTES`] is never
/// counted. This is reached only by something like an untracked dependency directory nobody
/// ignored, where reading every file would be the listing's slowest part.
pub const UNTRACKED_COUNT_BYTES: usize = 32 * 1024 * 1024;

/// The most stdout the `git diff --numstat` or `git log --numstat` behind a listing's line counts
/// may print: sized for what a listing carries (a record is two counts and a path, two for a
/// rename, within [`MAX_CHANGE_PATH_BYTES`] of paths). A run that prints more, as one beside a
/// cut listing can, leaves the listing without counts.
pub const LINE_COUNT_STDOUT: usize = 2 * 1024 * 1024;

/// The deadline of a line count run. The counts are an addition to a listing that is already
/// read, so a run that is slow (a huge diff, a repository on a slow volume) is dropped quickly and
/// the listing returns without counts, rather than waiting out the `git` read deadline for them.
pub const LINE_COUNT_TIMEOUT: Duration = Duration::from_secs(5);

/// What one entry of the map of a line count run takes beyond its path: the key and the record
/// as the map holds them, with their per-entry overhead, counted generously.
pub const LINE_COUNT_ENTRY_BYTES: usize = 128;

/// What a listing's line counts reserve beyond the listing itself: the output of a count run, and
/// the paths a listing asks counts for and the records read back, each at its largest. The
/// untracked files read for their counts come one at a time after a run's buffers are released,
/// and fit in it.
pub const LINE_COUNT_RESERVATION: usize =
    LINE_COUNT_STDOUT + 2 * (MAX_CHANGE_PATH_BYTES + MAX_CHANGE_ENTRIES * LINE_COUNT_ENTRY_BYTES);

/// The most commits one commit listing carries, newest first, before it is cut and marked
/// incomplete. A branch under review usually holds a handful to a few tens of commits since it
/// forked; each one listed is a section of the change list, so past this the list stops being a
/// way to read a branch commit by commit.
pub const MAX_COMMITS: usize = 100;

/// The most characters of a commit's subject line a commit listing carries; a longer one is cut
/// to this. A subject is the commit message's first paragraph joined into one line, which nothing
/// bounds.
pub const MAX_COMMIT_SUBJECT_CHARS: usize = 200;

/// What one listed commit takes beyond its changes, counted generously as JSON writes it: two
/// commit ids (64 hex digits each in a SHA-256 repository), the subject at six bytes a character if
/// every one needed a `\u00XX` escape, and the JSON around them.
pub const COMMIT_ENTRY_BYTES: usize = 1536;

/// The most local branches one branch listing carries before it is cut and marked incomplete. A
/// repository usually has a handful to tens of local branches, and one kept for years with every
/// branch left behind a few thousand; this matches the other listings' entry budgets.
pub const MAX_BRANCHES: usize = 10_000;

/// The most name bytes, as sent on the wire, one branch listing carries — each branch's name and
/// the name of its upstream, when it has one — before it is cut and marked incomplete: the bound
/// that holds when the branches are few but their names are long.
pub const MAX_BRANCH_NAME_BYTES: usize = 2 * 1024 * 1024;

/// The most stdout the `git for-each-ref` behind a branch listing may print. It is asked for one
/// branch past [`MAX_BRANCHES`], each a line of about 90 bytes beside its name, so this is room for
/// names averaging some 270 bytes; past it the listing is refused rather than read further.
pub const BRANCH_LIST_STDOUT: usize = 3584 * 1024;

/// What one branch listing entry takes beyond its name, counted generously as JSON writes it: a
/// commit id (64 hex digits in a SHA-256 repository) and the JSON around the two.
pub const BRANCH_ENTRY_BYTES: usize = 128;

/// What an upstream lookup holds at once beyond the listing's own entries: the names asked for
/// held as built, as arguments and as the process takes them, with their per-name overhead (twice
/// again), the output of `git remote` and that of the lookup, each at its largest, and the entry
/// the upstream is attached to.
pub const UPSTREAM_LOOKUP_RESERVATION: usize = 4 * UPSTREAM_PATTERN_BYTES
    + UPSTREAM_REMOTES_STDOUT
    + UPSTREAM_LOOKUP_STDOUT
    + 2 * BRANCH_ENTRY_BYTES;

/// The most branches of one repository the daemon keeps an origin for (`store::BranchOrigin`), and
/// so the most one branch listing attaches. A repository with more branches than this has the ones
/// a look reaches first attributed — the listing it works from is in the byte order of the names,
/// so a branch late in that order carries none — and a row past the cap is dropped by the time its
/// branch was created, oldest first.
pub const MAX_BRANCH_ORIGINS: usize = 1_000;

/// The most characters of a session's title a branch origin keeps.
pub const MAX_ORIGIN_TITLE_CHARS: usize = 80;

/// What one attached origin takes, counted generously as JSON writes it: a session id, the title at
/// six bytes a character if every one needed a `\u00XX` escape, a time and the JSON around them.
pub const BRANCH_ORIGIN_BYTES: usize = 768;

/// The largest patch one change's diff returns. 99 % of the measured commits' whole patches were
/// under about 1.2 MB, so one file's patch under this is the overwhelming case; a larger one is
/// refused, never cut, since part of a patch is not the change.
pub const MAX_PATCH_BYTES: usize = 4 * 1024 * 1024;

/// The most a patch may be when a diff reply also carries the bodies of both sides: only a patch
/// with no content in it — a binary change's, which `git` writes as one line — comes with bodies,
/// so this is room for its header lines and nothing else.
pub const BODIES_PATCH_BYTES: usize = 64 * 1024;

/// How many browse reads run at once across the whole daemon, each one a blocking thread doing
/// file I/O or waiting on one `git`. Enough for a viewer, its neighbour and a couple of directory
/// expansions in parallel; anything past it waits its turn. A file read has no deadline of its
/// own — the operating system gives no portable way to abandon a blocked one — so a volume that
/// stops answering can hold these until it answers or fails.
pub const MAX_CONCURRENT_READS: usize = 4;

/// How many browse requests one control connection may have outstanding — waiting for a turn,
/// being read, or queued until their frame is written to the socket. A request past this is
/// refused with `limit_exceeded` at once rather than queued, so a client that floods the socket
/// cannot grow the daemon's backlog.
pub const MAX_PENDING_REQUESTS: usize = 16;

/// What a file read reserves out of the retained bytes before it starts: its worst case, three
/// times the file budget plus room for the rest of the frame. A text body is held once as read and
/// once serialized, where JSON escaping at most doubles it (a body that escaping would grow further
/// is sent as binary); a binary body is held base64-encoded (four thirds of it) and then
/// serialized again. Once the reply is serialized, the reservation shrinks to the frame's real
/// length. A project source reserves the same: its `git` output is bounded far below it, but what
/// that becomes on the wire is not worth a separate bound.
pub const READ_RESERVATION: usize = 3 * MAX_FILE_BYTES + 64 * 1024;

/// What a file range reserves: the part as read, base64-encoded and serialized again, with room
/// for the rest of the frame.
pub const RANGE_RESERVATION: usize = 3 * MAX_RANGE_BYTES + 64 * 1024;

/// What a directory listing reserves: its names at [`MAX_LISTING_NAME_BYTES`] held as read and as
/// serialized, and the rest of each of [`MAX_DIR_ENTRIES`] entries (kind, size, link target and
/// the JSON around them, under 200 bytes) likewise. A recursive filename search starts from the
/// same reservation and adds that of its ignored paths ([`SEARCH_RESERVATION`]).
pub const LISTING_RESERVATION: usize = 2 * (MAX_LISTING_NAME_BYTES + MAX_DIR_ENTRIES * 200);

/// What the ignored paths of a search reserve beyond the search itself: the stdout of a
/// `git ls-files` run while it is parsed, and the paths at [`MAX_IGNORED_PATHS`] as the set holds
/// them. (The folders remembered between listings are a few kilobytes each and not part of a
/// request.)
pub const IGNORED_PATHS_RESERVATION: usize =
    2 * IGNORED_PATHS_STDOUT + MAX_IGNORED_PATHS * IGNORED_PATH_ENTRY_BYTES;

/// What a recursive filename search reserves: a listing's reservation, whose smaller match count
/// leaves room for the bounded directory-reader stack, and its ignored paths.
pub const SEARCH_RESERVATION: usize = LISTING_RESERVATION + IGNORED_PATHS_RESERVATION;

/// What a change listing reserves: the `git status` output while it is parsed, and its entries at
/// [`MAX_CHANGE_ENTRIES`] with [`MAX_CHANGE_PATH_BYTES`] of paths, held as built and as serialized,
/// and its line counts ([`LINE_COUNT_RESERVATION`]).
pub const CHANGE_LIST_RESERVATION: usize = CHANGE_STATUS_STDOUT
    + LINE_COUNT_RESERVATION
    + 2 * (MAX_CHANGE_PATH_BYTES + MAX_CHANGE_ENTRIES * CHANGE_ENTRY_BYTES);

/// What a branch comparison reserves: the `git diff-tree` output while it is parsed, and its
/// entries as a change listing's are held, and its line counts. Its two endpoints, each a branch
/// name and a commit id, fit in the room each entry is given generously.
pub const COMPARISON_RESERVATION: usize = TREE_DIFF_STDOUT
    + LINE_COUNT_RESERVATION
    + 2 * (MAX_CHANGE_PATH_BYTES + MAX_CHANGE_ENTRIES * CHANGE_ENTRY_BYTES);

/// What a commit listing reserves: the `git log` output while it is parsed — held to the same
/// budget as a comparison's `git diff-tree` — and its commits and their entries, held as built
/// and as serialized, the entries across every commit within one change listing's budgets, and the
/// line counts of all of them.
pub const COMMITS_RESERVATION: usize = TREE_DIFF_STDOUT
    + LINE_COUNT_RESERVATION
    + 2 * (MAX_CHANGE_PATH_BYTES
        + MAX_CHANGE_ENTRIES * CHANGE_ENTRY_BYTES
        + MAX_COMMITS * COMMIT_ENTRY_BYTES);

/// What a branch listing reserves: the `git for-each-ref` output while it is parsed, and its
/// entries, at [`MAX_BRANCHES`] with [`MAX_BRANCH_NAME_BYTES`] of names and [`MAX_BRANCH_ORIGINS`]
/// origins, held as built and as serialized, and what the upstream lookup holds
/// ([`UPSTREAM_LOOKUP_RESERVATION`]).
pub const BRANCH_LIST_RESERVATION: usize = BRANCH_LIST_STDOUT
    + UPSTREAM_LOOKUP_RESERVATION
    + 2 * (MAX_BRANCH_NAME_BYTES
        + MAX_BRANCHES * BRANCH_ENTRY_BYTES
        + MAX_BRANCH_ORIGINS * BRANCH_ORIGIN_BYTES);

/// What one change's diff reserves: its worst case is two bodies at their worst, each as a file
/// read reserves, beside a patch of at most [`BODIES_PATCH_BYTES`] held as read and serialized; a
/// text patch alone, at most [`MAX_PATCH_BYTES`], is held no more than a file body is.
pub const DIFF_RESERVATION: usize = 2 * READ_RESERVATION + 3 * BODIES_PATCH_BYTES;

/// The part of [`MAX_RETAINED_BYTES`] one connection may hold: enough for
/// [`MAX_CONCURRENT_READS`] file reads at their worst at once, so one window gets every read the
/// daemon runs at a time, while a client that stops reading its socket still leaves the rest to
/// every other connection.
pub const MAX_RETAINED_PER_CONNECTION: usize = MAX_CONCURRENT_READS * READ_RESERVATION;

/// The most bytes the daemon holds for browse replies at once, across every connection: each
/// read's buffers while it runs, and each finished reply until its frame is written to the socket.
/// Twice one connection's share, so a second window still gets a full share beside the first.
pub const MAX_RETAINED_BYTES: usize = 2 * MAX_RETAINED_PER_CONNECTION;

/// The retained bytes a request is admitted under: the reservation of the read it runs.
pub fn reservation_for(body: &BrowseBody) -> usize {
    match body {
        BrowseBody::ListProjectDir { .. } => LISTING_RESERVATION,
        BrowseBody::SearchProjectFiles { .. } => SEARCH_RESERVATION,
        BrowseBody::SearchProjectContent(_) => CONTENT_SEARCH_RESERVATION,
        BrowseBody::GetProjectSource { .. }
        | BrowseBody::ReadProjectFile { .. }
        | BrowseBody::ReadPathLink { .. } => READ_RESERVATION,
        BrowseBody::ReadFileRange { .. } => RANGE_RESERVATION,
        BrowseBody::ListProjectChanges { .. } => CHANGE_LIST_RESERVATION,
        BrowseBody::ReadProjectChange { .. }
        | BrowseBody::ReadProjectComparisonChange { .. }
        | BrowseBody::ReadProjectChangeBodies { .. }
        | BrowseBody::ReadProjectComparisonChangeBodies { .. }
        | BrowseBody::ReadProjectCommitChange { .. }
        | BrowseBody::ReadProjectCommitChangeBodies { .. } => DIFF_RESERVATION,
        BrowseBody::ListProjectBranches { .. } => BRANCH_LIST_RESERVATION,
        BrowseBody::CompareProjectBranches { .. } => COMPARISON_RESERVATION,
        BrowseBody::ListProjectCommits { .. } => COMMITS_RESERVATION,
        // A part is sent from the room its held reply keeps.
        BrowseBody::ReadReplyPart { .. } => 0,
    }
}

const _: () = assert!(MAX_SEARCH_PATH_BYTES <= MAX_LISTING_NAME_BYTES);
const _: () = assert!(MAX_SEARCH_MATCHES <= MAX_DIR_ENTRIES);
const _: () = assert!(RANGE_RESERVATION <= READ_RESERVATION);
const _: () = assert!(LISTING_RESERVATION <= READ_RESERVATION);
const _: () = assert!(READ_RESERVATION <= MAX_RETAINED_PER_CONNECTION);
const _: () = assert!(SEARCH_RESERVATION <= MAX_RETAINED_PER_CONNECTION);
const _: () = assert!(CONTENT_SEARCH_RESERVATION <= READ_RESERVATION);
// The last event, with its `search` and a project id, fits the room kept for it.
const _: () = assert!(MAX_SEARCH_NAME_BYTES * 2 < CONTENT_END_BYTES);
const _: () = assert!(IGNORED_PATHS_TIMEOUT.as_secs() < SEARCH_TIMEOUT.as_secs());
const _: () = assert!(CHANGE_LIST_RESERVATION <= MAX_RETAINED_PER_CONNECTION);
const _: () = assert!(DIFF_RESERVATION <= MAX_RETAINED_PER_CONNECTION);
const _: () = assert!(COMPARISON_RESERVATION <= MAX_RETAINED_PER_CONNECTION);
const _: () = assert!(COMMITS_RESERVATION <= MAX_RETAINED_PER_CONNECTION);
const _: () = assert!(BRANCH_LIST_RESERVATION <= READ_RESERVATION);
const _: () = assert!(MAX_FILE_BYTES <= LINE_COUNT_RESERVATION);
const _: () = assert!(MAX_PATCH_BYTES <= MAX_FILE_BYTES);
const _: () = assert!(MAX_RETAINED_PER_CONNECTION <= MAX_RETAINED_BYTES);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::ConflictKind;

    fn conflicted(path: String) -> ChangeEntry {
        ChangeEntry::Conflicted {
            path,
            conflict: ConflictKind::BothModified,
        }
    }

    #[test]
    fn a_change_budget_refuses_the_entry_past_its_entry_limit() {
        let mut budget = ChangeBudget::default();
        for _ in 0..MAX_CHANGE_ENTRIES {
            assert!(budget.admit(&conflicted("a".into())));
        }
        assert!(!budget.admit(&conflicted("a".into())));
    }

    #[test]
    fn a_change_budget_refuses_the_entry_past_its_path_limit_without_counting_it() {
        let mut budget = ChangeBudget::default();
        assert!(budget.admit(&conflicted("a".repeat(MAX_CHANGE_PATH_BYTES - 1))));
        assert!(!budget.admit(&conflicted("aa".into())));
        assert_eq!(
            (budget.entries, budget.path_bytes),
            (1, MAX_CHANGE_PATH_BYTES - 1)
        );
        assert!(budget.admit(&conflicted("a".into())));
        assert_eq!(budget.path_bytes, MAX_CHANGE_PATH_BYTES);
    }

    #[test]
    fn a_change_budget_counts_paths_as_json_escapes_them() {
        let mut budget = ChangeBudget::default();
        assert!(budget.admit(&conflicted("\"\u{1}".into())));
        assert_eq!(budget.path_bytes, 2 + 6);
    }

    #[test]
    fn a_part_size_asked_for_is_kept_within_the_bounds_of_a_part() {
        assert_eq!(reply_part_bytes(0), MIN_REPLY_PART_BYTES);
        assert_eq!(reply_part_bytes(1), MIN_REPLY_PART_BYTES);
        assert_eq!(
            reply_part_bytes(MIN_REPLY_PART_BYTES as u64 - 1),
            MIN_REPLY_PART_BYTES
        );
        let between = (MIN_REPLY_PART_BYTES + MAX_REPLY_PART_BYTES) / 2;
        assert_eq!(reply_part_bytes(between as u64), between);
        assert_eq!(
            reply_part_bytes(MIN_REPLY_PART_BYTES as u64),
            MIN_REPLY_PART_BYTES
        );
        assert_eq!(
            reply_part_bytes(MAX_REPLY_PART_BYTES as u64),
            MAX_REPLY_PART_BYTES
        );
        assert_eq!(
            reply_part_bytes(MAX_REPLY_PART_BYTES as u64 + 1),
            MAX_REPLY_PART_BYTES
        );
        assert_eq!(reply_part_bytes(u64::MAX), MAX_REPLY_PART_BYTES);
    }

    #[test]
    fn reading_a_part_of_a_held_reply_reserves_nothing_of_its_own() {
        let body = BrowseBody::ReadReplyPart {
            reply: "reply-0".to_string(),
            offset: 0,
            length: None,
        };
        assert_eq!(reservation_for(&body), 0);
    }
}
