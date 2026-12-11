use std::path::Path;
use std::time::Duration;

use super::*;
use crate::test_support::ScratchDir;

fn skill_at(dir: &Path, path: &str) {
    let file = dir.join(path).join("SKILL.md");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(file, "# skill\n").unwrap();
}

fn listed(inspection: &Inspection) -> Vec<String> {
    inspection
        .skills
        .iter()
        .map(|skill| skill.path.to_wire())
        .collect()
}

#[test]
fn skills_are_listed_in_byte_order_of_their_whole_path() {
    let dir = ScratchDir::new("inspect-order");
    // A walk in each folder's own order meets `a/b` before `a-b`, though `-` sorts before `/`.
    for path in ["a/b", "a-b", "a0"] {
        skill_at(&dir, path);
    }
    let inspection = inspect(&dir, None, &dir, false).unwrap();
    assert_eq!(listed(&inspection), ["a-b", "a/b", "a0"]);
}

#[test]
fn no_more_than_the_first_skills_by_path_are_kept() {
    let dir = ScratchDir::new("inspect-cap");
    for n in 0..MAX_SKILLS + 20 {
        skill_at(&dir, &format!("s/{n:04}"));
    }
    // Met first in the walk, last by path.
    skill_at(&dir, "zz");
    let inspection = inspect(&dir, None, &dir, false).unwrap();
    let paths = listed(&inspection);
    assert!(inspection.truncated, "a list cut at the cap says so");
    assert_eq!(paths.len(), MAX_SKILLS);
    assert_eq!(paths.first().map(String::as_str), Some("s/0000"));
    assert_eq!(paths.last().map(String::as_str), Some("s/0499"));
}

#[test]
fn a_search_that_runs_out_of_entries_answers_what_it_found() {
    let dir = ScratchDir::new("inspect-budget");
    for path in ["a", "b", "c", "d"] {
        skill_at(&dir, path);
    }
    let few = inspect_within(
        &dir,
        None,
        &dir,
        false,
        Budget::new(2, Duration::from_secs(60)),
    )
    .unwrap();
    assert_eq!(listed(&few), ["a", "b"]);
    assert!(few.truncated, "a search stopped by its budget says so");
    let spent = inspect_within(
        &dir,
        None,
        &dir,
        false,
        Budget::new(0, Duration::from_secs(60)),
    )
    .expect("a search that ran out of budget is not refused");
    assert!(spent.skills.is_empty() && spent.truncated);
    let whole = inspect(&dir, None, &dir, false).unwrap();
    assert!(!whole.truncated, "a search that finished says nothing");
}

#[test]
fn a_search_past_its_time_looks_at_nothing_more() {
    let dir = ScratchDir::new("inspect-time");
    skill_at(&dir, "a");
    skill_at(&dir, "b");
    let late = inspect_within(&dir, None, &dir, false, Budget::new(100, Duration::ZERO)).unwrap();
    assert!(late.skills.is_empty() && late.truncated);
}
