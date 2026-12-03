//! Fetching a plugin or a marketplace from a git repository, from local repositories only.

use super::*;
use crate::test_support::{code_of, git, param_of, system_git, ScratchDir};

fn runner() -> Runner {
    super::runner(system_git().expect("git"))
}

fn url(dir: &Path) -> String {
    format!("file://{}", dir.to_string_lossy())
}

/// Writes `text` to `name` in the repository at `dir` and commits it; returns the commit.
fn commit(dir: &Path, name: &str, text: &str) -> String {
    std::fs::write(dir.join(name), text).unwrap();
    git(dir, &["add", "-A"]);
    git(dir, &["commit", "-q", "-m", "change"]);
    String::from_utf8(git(dir, &["rev-parse", "HEAD"]))
        .unwrap()
        .trim()
        .to_string()
}

/// A repository whose first commit holds `version.txt` as `one`, a second commit (the tip of the
/// default branch) as `two`, and a branch `release` and a tag `v1` at the first commit.
fn repository(label: &str) -> (ScratchDir, String, String) {
    let dir = ScratchDir::new(label);
    git(&dir, &["init", "-q"]);
    let first = commit(&dir, "version.txt", "one");
    git(&dir, &["branch", "release"]);
    git(&dir, &["tag", "v1"]);
    let second = commit(&dir, "version.txt", "two");
    (dir, first, second)
}

fn read(dir: &Path) -> String {
    std::fs::read_to_string(dir.join("version.txt")).unwrap()
}

/// A clone is of the default branch's tip unless a branch or tag is named, returns the commit it
/// checked out, and keeps the files alone, with no `.git`.
#[test]
fn a_clone_keeps_the_files_of_the_commit_it_returns_and_no_git_directory() {
    let (source, first, second) = repository("extensions-fetch-clone");
    let scratch = ScratchDir::new("extensions-fetch-clone-into");

    let tip = scratch.join("tip");
    assert_eq!(
        clone(&runner(), &url(&source), None, None, &tip).unwrap(),
        second
    );
    assert_eq!(read(&tip), "two");
    assert!(!tip.join(".git").exists());

    for reference in ["release", "v1"] {
        let into = scratch.join(reference);
        assert_eq!(
            clone(&runner(), &url(&source), Some(reference), None, &into).unwrap(),
            first,
            "{reference}"
        );
        assert_eq!(read(&into), "one", "{reference}");
        assert!(!into.join(".git").exists(), "{reference}");
    }
}

/// A commit asked for by its sha may lie anywhere in the history: the clone is of that commit
/// though the tip is later.
#[test]
fn a_clone_at_a_sha_is_of_that_commit_whatever_the_tip_is() {
    let (source, first, second) = repository("extensions-fetch-sha");
    let scratch = ScratchDir::new("extensions-fetch-sha-into");
    let into = scratch.join("at-sha");
    assert_eq!(
        clone(&runner(), &url(&source), None, Some(&first), &into).unwrap(),
        first
    );
    assert_eq!(read(&into), "one");
    assert_ne!(first, second);
    assert!(!into.join(".git").exists());
}

/// A repository, a branch or a sha that git cannot fetch is refused with the fetch's code naming
/// the source, and leaves no directory behind.
#[test]
fn a_clone_git_cannot_make_is_refused_naming_the_source_and_leaves_nothing() {
    let (source, _first, _second) = repository("extensions-fetch-refused");
    let scratch = ScratchDir::new("extensions-fetch-refused-into");
    let cases = [
        (url(&scratch.join("no-such-repository")), None, None),
        (url(&source), Some("no-such-branch"), None),
        (
            url(&source),
            None,
            Some("0123456789abcdef0123456789abcdef01234567"),
        ),
    ];
    for (at, (source_url, reference, sha)) in cases.into_iter().enumerate() {
        let into = scratch.join(format!("refused-{at}"));
        let err = clone(&runner(), &source_url, reference, sha, &into).unwrap_err();
        assert_eq!(
            code_of(&err),
            error_code::EXTENSION_MARKETPLACE_FETCH_FAILED,
            "case {at}"
        );
        assert_eq!(param_of(&err, "source"), source_url, "case {at}");
        assert!(!into.exists(), "case {at}");
    }
}

/// The commit of a folder is read only where the folder is the top of a repository: one that
/// only lies inside a repository would give the enclosing one's commit, and a plain folder has none.
#[test]
fn only_the_top_of_a_repository_has_a_commit() {
    let (source, _first, second) = repository("extensions-fetch-head");
    assert_eq!(
        head_commit(&runner(), &source).as_deref(),
        Some(second.as_str())
    );

    let inside = source.join("inside");
    std::fs::create_dir_all(&inside).unwrap();
    assert_eq!(head_commit(&runner(), &inside), None);

    let plain = ScratchDir::new("extensions-fetch-head-plain");
    assert_eq!(head_commit(&runner(), &plain), None);

    let empty = ScratchDir::new("extensions-fetch-head-empty");
    git(&empty, &["init", "-q"]);
    assert_eq!(head_commit(&runner(), &empty), None);
}

#[test]
fn a_commits_version_is_its_first_twelve_digits() {
    assert_eq!(
        commit_version("0123456789abcdef0123456789abcdef01234567"),
        "0123456789ab"
    );
    assert_eq!(commit_version("abc"), "abc");
}

/// A commit id is 7 to 64 hexadecimal digits and nothing else: a word git would read as an option
/// (`--orphan`), a branch or tag name, or an id too short or too long is none.
#[test]
fn a_commit_id_is_seven_to_sixty_four_hex_digits() {
    for good in ["abc1234", "ABCDEF0", &"a".repeat(40), &"0".repeat(64)] {
        assert!(is_commit_id(good), "{good}");
    }
    for bad in [
        "",
        "abc123",
        "--orphan",
        "main",
        "v1.0.0",
        "abc123g",
        &"a".repeat(65),
        "abc 1234",
    ] {
        assert!(!is_commit_id(bad), "{bad}");
    }
}

/// A sha that is no commit id is refused before `git` runs, with the fetch's code naming the
/// source, and leaves no directory.
#[test]
fn a_clone_at_a_sha_that_is_no_commit_id_is_refused() {
    let (source, _first, _second) = repository("extensions-fetch-bad-sha");
    let scratch = ScratchDir::new("extensions-fetch-bad-sha-into");
    for sha in ["--orphan", "release", "v1"] {
        let into = scratch.join(format!("at-{}", sha.trim_start_matches('-')));
        let err = clone(&runner(), &url(&source), None, Some(sha), &into).unwrap_err();
        assert_eq!(
            code_of(&err),
            error_code::EXTENSION_MARKETPLACE_FETCH_FAILED,
            "{sha}"
        );
        assert_eq!(param_of(&err, "source"), url(&source), "{sha}");
        assert!(param_of(&err, "detail").contains(sha), "{sha}");
        assert!(!into.exists(), "{sha}");
    }
}
