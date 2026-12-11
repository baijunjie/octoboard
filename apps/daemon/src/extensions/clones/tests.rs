use std::time::Duration;

use super::*;
use crate::extensions::Library;
use crate::test_support::ScratchDir;

fn clone_into(runs: &std::sync::atomic::AtomicUsize) -> impl Fn(&Path) -> Result<()> + '_ {
    move |into| {
        runs.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        std::fs::create_dir_all(into)?;
        std::fs::write(into.join("file"), "x")?;
        Ok(())
    }
}

#[test]
fn a_clone_is_reused_for_the_same_url_and_reference_only() {
    let dir = ScratchDir::new("clones-reuse");
    let library = Library::new(dir.join("library"));
    let runs = std::sync::atomic::AtomicUsize::new(0);
    let first = library
        .cloned("file:///a", None, clone_into(&runs))
        .unwrap();
    let again = library
        .cloned("file:///a", None, clone_into(&runs))
        .unwrap();
    assert!(Arc::ptr_eq(&first, &again));
    let other = library
        .cloned("file:///a", Some("v1"), clone_into(&runs))
        .unwrap();
    let elsewhere = library
        .cloned("file:///b", None, clone_into(&runs))
        .unwrap();
    assert!(!Arc::ptr_eq(&first, &other) && !Arc::ptr_eq(&first, &elsewhere));
    assert_eq!(runs.load(std::sync::atomic::Ordering::SeqCst), 3);
}

#[test]
fn a_repository_named_two_ways_is_one_clone() {
    let dir = ScratchDir::new("clones-key");
    let library = Library::new(dir.join("library"));
    let runs = std::sync::atomic::AtomicUsize::new(0);
    let first = library
        .cloned("https://github.com/o/r.git", None, clone_into(&runs))
        .unwrap();
    let again = library
        .cloned("https://github.com/o/r", None, clone_into(&runs))
        .unwrap();
    assert!(Arc::ptr_eq(&first, &again));
    assert_eq!(runs.load(std::sync::atomic::Ordering::SeqCst), 1);
}

#[test]
fn a_file_url_is_kept_as_written() {
    let dir = ScratchDir::new("clones-file-key");
    let library = Library::new(dir.join("library"));
    let runs = std::sync::atomic::AtomicUsize::new(0);
    let first = library
        .cloned("file:///r", None, clone_into(&runs))
        .unwrap();
    let other = library
        .cloned("file:///r.git", None, clone_into(&runs))
        .unwrap();
    assert!(!Arc::ptr_eq(&first, &other));
    assert_eq!(runs.load(std::sync::atomic::Ordering::SeqCst), 2);
}

#[test]
fn a_failed_clone_is_not_kept_and_leaves_nothing() {
    let dir = ScratchDir::new("clones-failed");
    let library = Library::new(dir.join("library"));
    let failed = library.cloned("file:///a", None, |into| {
        std::fs::create_dir_all(into)?;
        anyhow::bail!("offline")
    });
    assert!(failed.is_err());
    let runs = std::sync::atomic::AtomicUsize::new(0);
    library
        .cloned("file:///a", None, clone_into(&runs))
        .unwrap();
    assert_eq!(runs.load(std::sync::atomic::Ordering::SeqCst), 1);
}

/// A library that keeps a clone for no time at all: every clone is out of time the moment it is
/// made, so what a request still holds, and what goes when it lets go, shows without waiting.
#[test]
fn a_clone_goes_once_its_time_is_up_and_the_last_request_holding_it_is_done() {
    let dir = ScratchDir::new("clones-expire");
    let library = Library::with_clones_kept_for(dir.join("library"), Duration::ZERO);
    let runs = std::sync::atomic::AtomicUsize::new(0);
    let held = library
        .cloned("file:///a", None, clone_into(&runs))
        .unwrap();
    let path = held.path().to_path_buf();
    // Out of time, so the next request clones again and does not get the held one.
    let next = library
        .cloned("file:///a", None, clone_into(&runs))
        .unwrap();
    assert!(!Arc::ptr_eq(&held, &next));
    assert_eq!(runs.load(std::sync::atomic::Ordering::SeqCst), 2);
    assert!(path.join("file").is_file(), "a request still holds it");
    drop(held);
    assert!(!path.exists(), "the last holder letting go removes it");
}
