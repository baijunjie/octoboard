//! Giving a launch's skills, the library's and those of the user's Claude Code configuration, and the
//! commands of both written as skills, to a session's private app server before its terminal attaches
//! (`skills/extraRoots/set`), and what Codex makes of them.
//!
//! Codex keeps every skill of a name it finds, and two of one name spoil each other: a message sent
//! through the server that names it loads neither (0.175.0). So the skills Codex has of its own are
//! read first and one of ours with a name among them is left out, unless Codex's own is turned off,
//! which leaves the name free; one that is the very file Codex has, reached through a link, is had
//! already and not told of. Names are compared as they are written, as Codex tells `Lint` from
//! `lint`. What Codex then lists says which it took: a `SKILL.md` it cannot read, or a name its
//! configuration turns off, is left out too, and the root given again without it, so that Codex
//! neither warns of it nor holds what the user is told was skipped.
//!
//! Codex loads the skills that lie below a skill's directory with it, and lists them under the
//! directory a link leads to, not the link. One of those with a name in use, be it that of another
//! such, would spoil the other, so the skill holding it is left out; the rest are the session's too.
//!
//! The root is replaced as a whole by each request, is kept in the server's memory only, and is gone
//! with it.

mod identical;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use anyhow::{anyhow, Context, Result};
use serde::Deserialize;
use serde_json::json;

use super::super::private_server::{NativeSkill, NativeSkills};
use super::rpc::Rpc;
use crate::adapter::extension_dirs::{numbered_skill_links, Beside, LinkedSkill};
use crate::extensions::outcome::GivenExtensions;
use crate::protocol::{system_words, SessionSkill, SkipReason, SkippedItem};

/// The file through which a skill tells Codex not to invoke it by itself: Codex leaves the skill out
/// of what it tells the model of, and loads it when the user names it (0.175.0, measured).
const USER_ONLY: Beside = Beside {
    path: "agents/openai.yaml",
    text: user_only_policy,
};

/// How long giving the skills may take as a whole; past it the server counts as refusing them. The
/// launch waits for it.
const GIVE_LIMIT: Duration = Duration::from_secs(15);

/// The text of [`USER_ONLY`]: the policy, after the `interface` block of `own`, the skill's own file,
/// where that is certain to stay what it is ([`plain_interface`]). The rest goes: a file Codex cannot
/// read says nothing to it, and it would tell the model of the skill.
fn user_only_policy(own: Option<&str>) -> String {
    let interface = own.and_then(plain_interface).unwrap_or_default();
    format!("{interface}policy:\n  allow_implicit_invocation: false\n")
}

/// The top-level `interface` block of the YAML `text`, without its comments, where every line up to
/// its end is plainly one key with its value, or one item, and those of the block are texts Codex
/// takes, at one depth and of different keys. `None` for anything else: YAML has forms whose lines
/// mean something else than they look like (a flow mapping, a text over several lines).
fn plain_interface(text: &str) -> Option<String> {
    let text = text.trim_start_matches('\u{feff}');
    let is_break = |c: char| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}');
    let mut lines = text
        .lines()
        .map(str::trim_end)
        .filter(|line| !line.is_empty() && !line.trim_start().starts_with('#'))
        .enumerate();
    loop {
        let (at, line) = lines.next()?;
        if line == "interface:" {
            break;
        }
        let content = line.trim_start_matches(' ');
        let value = match content.strip_prefix("- ") {
            Some(item) => Some(item),
            None => key_and_value(content).map(|(_, value)| value),
        };
        let is_plain = value.is_some_and(|value| {
            is_plain_text(value) || value.chars().all(|c| c.is_ascii_alphanumeric())
        });
        if line.contains(is_break) || !(is_plain || at == 0 && line == "---") {
            return None;
        }
    }
    let mut block = String::from("interface:\n");
    let mut depth = None;
    let mut keys = HashSet::new();
    for (_, line) in lines.take_while(|(_, line)| line.starts_with([' ', '\t'])) {
        let content = line.trim_start_matches(' ');
        let (key, value) = key_and_value(content)?;
        let indent = line.len() - content.len();
        if line.contains(is_break)
            || *depth.get_or_insert(indent) != indent
            || !keys.insert(key)
            || !is_plain_text(value)
        {
            return None;
        }
        block.push_str(line);
        block.push('\n');
    }
    depth.map(|_| block)
}

/// The key and the value of `line`, a key written without quotes.
fn key_and_value(line: &str) -> Option<(&str, &str)> {
    let (key, value) = line.split_once(':')?;
    let is_key = key.starts_with(|c: char| c.is_ascii_alphabetic())
        && key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'));
    (is_key && (value.is_empty() || value.starts_with(' '))).then(|| (key, value.trim()))
}

/// Whether the YAML `value` is a text that ends where it does: in quotes, or starting as only a text
/// does.
fn is_plain_text(value: &str) -> bool {
    let within = |quote: char| {
        value
            .strip_prefix(quote)
            .and_then(|rest| rest.strip_suffix(quote))
    };
    if let Some(text) = within('"') {
        let mut chars = text.chars();
        while let Some(c) = chars.next() {
            let is_known = |c: char| matches!(c, '"' | '\\' | '/' | 'n' | 't');
            if c == '"' || c == '\\' && !chars.next().is_some_and(is_known) {
                return false;
            }
        }
        return true;
    }
    if let Some(text) = within('\'') {
        return !text.replace("''", "").contains('\'');
    }
    let is_word = ["true", "false", "null"]
        .iter()
        .any(|word| value.eq_ignore_ascii_case(word));
    (value.starts_with("./") || value.starts_with(char::is_alphabetic))
        && !(is_word || value.contains(": ") || value.contains(" #") || value.ends_with(':'))
}

/// What `skills/list` answers of one working directory.
#[derive(Deserialize)]
struct Listing {
    skills: Vec<Listed>,
    #[serde(default)]
    errors: Vec<Unread>,
}

#[derive(Deserialize)]
struct Listed {
    name: String,
    path: PathBuf,
    #[serde(default)]
    description: Option<String>,
    #[serde(default = "enabled")]
    enabled: bool,
}

fn enabled() -> bool {
    true
}

/// A `SKILL.md` Codex could not take.
#[derive(Deserialize)]
struct Unread {
    path: PathBuf,
    message: String,
}

/// Gives `wanted` to the server behind `rpc` for the working directory `cwd`, and says which it
/// took. An error means the server gives no such way in, or the links could not be made: none is
/// given then, and the server is not to be kept. **Blocks.**
pub(super) fn give(rpc: &mut Rpc, cwd: &Path, wanted: &NativeSkills) -> Result<GivenExtensions> {
    let limit = Instant::now() + GIVE_LIMIT;
    let mut comparisons = identical::Budget::new();
    let mut own: HashMap<String, Vec<PathBuf>> = HashMap::new();
    let listing = list(rpc, cwd, limit)?;
    for skill in listing.skills.into_iter().filter(|own| own.enabled) {
        own.entry(skill.name).or_default().push(skill.path);
    }
    // Each with its place in `wanted`, by which what is left out is told in order.
    let mut left_out: Vec<(usize, SkippedItem)> = Vec::new();
    let mut offered: Vec<(usize, &NativeSkill)> = Vec::new();
    let mut held: Vec<(usize, &NativeSkill)> = Vec::new();
    for (place, wanted) in wanted.skills.iter().enumerate() {
        let skill = &wanted.skill;
        if let Some(files) = own.get(&skill.name) {
            let identical = wanted.unusable.is_none()
                && files.iter().any(|file| {
                    file.parent()
                        .is_some_and(|dir| comparisons.same(&skill.dir, dir, wanted.user_only))
                });
            if !identical {
                left_out.push((place, skipped(wanted, SkipReason::NameTaken, None)));
            }
        } else if let Some((reason, said)) = &wanted.unusable {
            left_out.push((place, skipped(wanted, *reason, said.clone())));
        } else if offered
            .iter()
            .any(|(_, other)| other.skill.name == skill.name)
        {
            held.push((place, wanted));
        } else {
            offered.push((place, wanted));
        }
    }
    // Each pass drops a skill for good, or is the last.
    let mut rooted = false;
    let mut given = Vec::new();
    while !offered.is_empty() {
        let linked: Vec<LinkedSkill<'_>> = offered
            .iter()
            .map(|(_, wanted)| LinkedSkill {
                skill: &wanted.skill,
                renamed: wanted.renamed,
                beside: wanted.user_only.then_some(USER_ONLY),
            })
            .collect();
        let files = numbered_skill_links(&wanted.links, &linked).context("linking the skills")?;
        set_roots(rpc, &[&wanted.links], limit)?;
        rooted = true;
        let mut pass = Pass {
            listing: list(rpc, cwd, limit)?,
            own: &own,
            offered: offered
                .iter()
                .zip(&files)
                .filter_map(|((_, wanted), file)| {
                    Some((wanted.skill.name.as_str(), file.as_ref().ok()?))
                })
                .collect(),
            nested: HashMap::new(),
        };
        let mut kept = Vec::new();
        let mut refused = false;
        for ((place, wanted), file) in offered.iter().zip(&files) {
            let taken = match file {
                Ok(file) => pass.judge(wanted, file),
                Err(err) => {
                    tracing::warn!(skill = %wanted.skill.name, dir = %wanted.skill.dir.display(), %err, "could not link or copy a skill");
                    Err(Box::new(skipped(
                        wanted,
                        SkipReason::NotPrepared,
                        system_words(err),
                    )))
                }
            };
            match taken {
                Ok(taken) => {
                    given.extend(taken);
                    kept.push((*place, *wanted));
                }
                Err(left) => {
                    refused = true;
                    left_out.push((*place, *left));
                    // The next of its name, held back for it, has its turn.
                    let next = held
                        .iter()
                        .position(|(_, other)| other.skill.name == wanted.skill.name);
                    kept.extend(next.map(|next| held.remove(next)));
                }
            }
        }
        if !refused {
            break;
        }
        given.clear();
        offered = kept;
    }
    if rooted && offered.is_empty() {
        set_roots(rpc, &[], limit)?;
    }
    for (place, wanted) in held {
        let kept = offered
            .iter()
            .find(|(_, other)| other.skill.name == wanted.skill.name)
            .map(|(_, other)| *other);
        if kept.is_some_and(|other| {
            other.user_only == wanted.user_only
                && other.kind == wanted.kind
                && comparisons.same(&wanted.skill.dir, &other.skill.dir, false)
        }) {
            continue;
        }
        let item = skipped(wanted, SkipReason::NameRepeated, None)
            .beside(kept.map(|other| other.source.clone()));
        left_out.push((place, item));
    }
    left_out.sort_by_key(|(place, _)| *place);
    Ok(GivenExtensions {
        skills: given,
        skipped: left_out.into_iter().map(|(_, item)| item).collect(),
        ..Default::default()
    })
}

/// What Codex made of the skills given to it at once.
struct Pass<'a> {
    listing: Listing,
    /// The names Codex has of its own, with the files of each.
    own: &'a HashMap<String, Vec<PathBuf>>,
    /// The names given, with the `SKILL.md` of each.
    offered: HashMap<&'a str, &'a PathBuf>,
    /// The names of the skills found below those taken so far, with the `SKILL.md` of each.
    nested: HashMap<String, PathBuf>,
}

impl Pass<'_> {
    /// What the listing says of `wanted`, given as the `SKILL.md` at `file`: how the session invokes it
    /// and the skills Codex loads with it, or why it is left out.
    fn judge(
        &mut self,
        wanted: &NativeSkill,
        file: &Path,
    ) -> std::result::Result<Vec<SessionSkill>, Box<SkippedItem>> {
        let skill = &wanted.skill;
        let Some(listed) = self
            .listing
            .skills
            .iter()
            .find(|listed| listed.path == file)
        else {
            let said = self
                .listing
                .errors
                .iter()
                .find(|unread| unread.path == file)
                .map(|unread| unread.message.clone());
            return Err(Box::new(skipped(wanted, SkipReason::NotAccepted, said)));
        };
        if !listed.enabled {
            return Err(Box::new(skipped(wanted, SkipReason::TurnedOff, None)));
        }
        // Codex may read another name out of the file than was read here.
        if self.own.contains_key(&listed.name) {
            return Err(Box::new(skipped(wanted, SkipReason::NameTaken, None)));
        }
        // The one in use has the name Codex read, not the one the user is told of, so it is not told of.
        if listed.name != skill.name && self.offered.contains_key(listed.name.as_str()) {
            return Err(Box::new(skipped(wanted, SkipReason::NameRepeated, None)));
        }
        let mut taken = vec![SessionSkill {
            name: listed.name.clone(),
            description: skill.description.clone(),
        }];
        // Below the directory given, and below the skill's own, where what a copy links to lies.
        let given = file.parent().unwrap_or(file);
        let source = resolved(skill.dir.clone());
        let below = self.listing.skills.iter().filter(|other| {
            other.enabled
                && (other.path.starts_with(given) || other.path.starts_with(&source))
                && other.path != file
                && !self.offered.values().any(|offered| **offered == other.path)
                && !self
                    .own
                    .get(&other.name)
                    .is_some_and(|files| files.contains(&other.path))
        });
        let mut nested: HashMap<String, PathBuf> = HashMap::new();
        for other in below {
            // One below two of the skills given, one of which holds the other, is the one skill.
            let found = nested.get(&other.name).or(self.nested.get(&other.name));
            if found == Some(&other.path) {
                continue;
            }
            let in_use = other.name == listed.name
                || self.own.contains_key(&other.name)
                || self.offered.contains_key(other.name.as_str())
                || found.is_some();
            if in_use {
                let mut item = skipped(wanted, SkipReason::HoldsNameTaken, None);
                item.other = Some(other.name.clone());
                return Err(Box::new(item));
            }
            nested.insert(other.name.clone(), other.path.clone());
            taken.push(SessionSkill {
                name: other.name.clone(),
                description: other.description.clone(),
            });
        }
        self.nested.extend(nested);
        Ok(taken)
    }
}

/// `path` with its links followed, as Codex lists a skill, where there is such a file.
fn resolved(path: PathBuf) -> PathBuf {
    crate::hostfs::canonical(&path).unwrap_or(path)
}

fn skipped(wanted: &NativeSkill, reason: SkipReason, detail: Option<String>) -> SkippedItem {
    SkippedItem::new(wanted.kind, &wanted.skill.name, reason)
        .saying(detail)
        .of(wanted.source.clone())
}

/// The skills Codex has for `cwd`, their paths resolved.
fn list(rpc: &mut Rpc, cwd: &Path, limit: Instant) -> Result<Listing> {
    let answer = rpc
        .request_by("skills/list", json!({ "cwds": [cwd] }), limit)
        .context("listing Codex's skills")?;
    let listing = answer
        .get("data")
        .and_then(|data| data.get(0))
        .ok_or_else(|| anyhow!("Codex listed no skills for the working directory"))?;
    let mut listing = Listing::deserialize(listing).context("reading the skills Codex listed")?;
    for skill in &mut listing.skills {
        skill.path = resolved(std::mem::take(&mut skill.path));
    }
    for unread in &mut listing.errors {
        unread.path = resolved(std::mem::take(&mut unread.path));
    }
    Ok(listing)
}

/// Makes `roots` the directories Codex looks for skills in besides its own.
fn set_roots(rpc: &mut Rpc, roots: &[&Path], limit: Instant) -> Result<()> {
    let params = json!({ "extraRoots": roots });
    rpc.request_by("skills/extraRoots/set", params, limit)
        .map(drop)
        .context("giving Codex the skills")
}

#[cfg(test)]
mod tests;
