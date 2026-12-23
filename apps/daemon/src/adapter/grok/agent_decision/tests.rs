use std::path::PathBuf;

use super::*;
use crate::adapter::{ConfigLevel, RequestedModel};
use crate::protocol::AgentId;

fn agent(name: &str) -> AgentDefinition {
    AgentDefinition {
        name: name.to_string(),
        description: "A.".to_string(),
        instructions: String::new(),
        model: RequestedModel::Inherited,
        effort: None,
        allowed_tools: None,
        disallowed_tools: Vec::new(),
        read_only: false,
        no_commands: false,
        own_limits: Vec::new(),
        own_hooks: false,
        skills: Vec::new(),
        origin: ConfigLevel::User,
        source: AgentId::CLAUDE,
        file: PathBuf::from("/a.md"),
        not_read: None,
    }
}

fn names(dirs: &[Option<&[&str]>]) -> Names {
    let owned = |names: &[&str]| names.iter().map(|name| name.to_string()).collect();
    Names(dirs.iter().map(|names| names.map(owned)).collect())
}

fn dir(at: usize, stem: &str) -> Seat {
    let stem = stem.to_string();
    Seat::Dir { at, stem }
}

/// What becomes of the agent `name` of the file at `seat`: whether it is laid over, and whether the
/// name Grok lists is hidden.
fn fate(name: &str, seat: Seat, starts: bool, names: &Names, roles_unknown: bool) -> (bool, bool) {
    let agent = agent(name);
    let candidates = [Candidate {
        agent: &agent,
        seat,
        starts,
    }];
    let decided = decide(&candidates, names, roles_unknown, |_| false);
    assert_eq!(decided.laid_over.len() + decided.to_write.len(), 1);
    (!decided.laid_over.is_empty(), !decided.hidden.is_empty())
}

const LAID_OVER: (bool, bool) = (true, false);
const WRITTEN: (bool, bool) = (false, false);
const WRITTEN_AND_HIDDEN: (bool, bool) = (false, true);

/// An agent stays with its own file only where Grok surely has its name from there, and a name is
/// hidden only where surely nothing else goes by it.
#[test]
fn an_agent_stays_with_its_file_only_where_grok_has_the_name_from_it() {
    let of = |name, seat, starts, dirs: &[Option<&[&str]>]| {
        fate(name, seat, starts, &names(dirs), false)
    };
    let alone: &[Option<&[&str]>] = &[Some(&[]), Some(&["a"])];
    assert_eq!(of("a", dir(1, "a"), true, alone), LAID_OVER);
    assert_eq!(of("a", dir(1, "a"), false, alone), WRITTEN_AND_HIDDEN);
    assert_eq!(of("a", Seat::Nowhere, true, alone), WRITTEN);
    // Another file has the name, before it or after it.
    let twice: &[Option<&[&str]>] = &[Some(&["a"]), Some(&["a"])];
    assert_eq!(of("a", dir(1, "a"), true, twice), WRITTEN);
    assert_eq!(of("a", dir(0, "a"), true, twice), LAID_OVER);
    assert_eq!(of("a", dir(0, "a"), false, twice), WRITTEN);
    // A directory that was not looked at may have it, which matters where it comes first.
    let unknown_first: &[Option<&[&str]>] = &[None, Some(&["a"])];
    assert_eq!(of("a", dir(1, "a"), true, unknown_first), WRITTEN);
    let unknown_last: &[Option<&[&str]>] = &[Some(&["a"]), None];
    assert_eq!(of("a", dir(0, "a"), true, unknown_last), LAID_OVER);
    assert_eq!(of("a", dir(0, "a"), false, unknown_last), WRITTEN);
    // A file that states another name.
    let renamed: &[Option<&[&str]>] = &[Some(&["file"])];
    assert_eq!(of("a", dir(0, "file"), true, renamed), WRITTEN_AND_HIDDEN);
    let borne: &[Option<&[&str]>] = &[Some(&["file", "a"])];
    assert_eq!(of("a", dir(0, "file"), true, borne), WRITTEN);
    // One Grok has built in.
    let built_in: &[Option<&[&str]>] = &[Some(&["plan"])];
    assert_eq!(of("plan", dir(0, "plan"), true, built_in), WRITTEN);
}

#[test]
fn a_plugins_agent_stays_with_its_file_where_grok_lists_it_by_its_name() {
    let of = |listed: &str, starts| {
        fate(
            "kit:a",
            Seat::Plugin(listed.to_string()),
            starts,
            &names(&[]),
            false,
        )
    };
    assert_eq!(of("kit:a", true), LAID_OVER);
    assert_eq!(of("kit:file", true), WRITTEN_AND_HIDDEN);
    assert_eq!(of("kit:a", false), WRITTEN_AND_HIDDEN);
}

/// A role written for a name could take the place of one in a directory that was not looked at.
#[test]
fn nothing_is_laid_over_while_the_roles_are_not_known() {
    let fate = fate("a", dir(0, "a"), true, &names(&[Some(&["a"])]), true);
    assert!(!fate.0);
}

#[test]
fn the_first_of_a_name_counts_and_what_was_not_read_is_told() {
    let first = AgentDefinition {
        origin: ConfigLevel::Project,
        ..agent("a")
    };
    let (second, off, off_again) = (agent("a"), agent("off"), agent("off"));
    let unread = |name, why| AgentDefinition {
        not_read: Some(why),
        ..agent(name)
    };
    let followed = unread("followed", Hindrance::OutsideProject);
    let lost = unread("lost", Hindrance::OutsideProject);
    let locked = unread("locked", Hindrance::Unreadable);
    let candidate = |agent, seat| Candidate {
        agent,
        seat,
        starts: true,
    };
    let candidates = [
        candidate(&first, Seat::Nowhere),
        candidate(&second, Seat::Nowhere),
        candidate(&off, Seat::Nowhere),
        candidate(&off_again, Seat::Nowhere),
        candidate(&followed, dir(0, "followed")),
        candidate(&lost, Seat::Nowhere),
        candidate(&locked, dir(0, "locked")),
    ];
    let decided = decide(&candidates, &names(&[]), false, |name| name == "off");
    assert_eq!(decided.to_write.len(), 1);
    assert!(std::ptr::eq(decided.to_write[0], &first));
    let skipped: Vec<&str> = decided.skipped.iter().map(|item| &*item.name).collect();
    assert_eq!(skipped, ["a", "off", "lost", "locked"]);
    assert_eq!(decided.skipped[0].source, Some(second.told_source()));
    assert_eq!(decided.skipped[0].kept, Some(first.told_source()));
    // The one the user turned off is not in the session, so nothing is told of as in use.
    assert_eq!(decided.skipped[1].reason, SkipReason::NameRepeated);
    assert_eq!(decided.skipped[1].kept, None);
}
