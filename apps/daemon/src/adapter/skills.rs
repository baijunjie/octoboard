//! What a provider reads to list the skills its agent offers a session (`AgentProvider::skills`):
//! the scope it lists for, the front matter of a skill or command file, and the shared end of every
//! listing (each name once, sorted).

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::files::{canonical_project, read_text_of_owner};
use super::CompatibilitySource;
use crate::extensions::launch::LaunchExtensions;
use crate::protocol::{AgentId, SessionSkill};

/// What names a skill's instructions inside its directory.
pub(super) const SKILL_FILE: &str = "SKILL.md";

/// The most bytes of a skill or command file read for its front matter. A larger file is listed
/// as one with no front matter.
const FRONT_MATTER_LIMIT: usize = 256 * 1024;

/// The most entries of one directory a listing looks at.
const CHILD_LIMIT: usize = 5_000;

/// What a session's skills are listed for: where its launch would look.
pub struct SkillScope<'a> {
    /// The login-shell environment the launch runs in, with the session's pinned account directory
    /// exported through its agent's own variable, so that the agent's configuration directory in
    /// effect is read from it as at launch.
    pub shell_env: &'a HashMap<String, String>,
    /// The directory the session works in.
    pub cwd: &'a Path,
    /// `cwd` canonical, which a project file is read inside of.
    pub project: PathBuf,
    /// The compatibility sources the launch reads (`LaunchSpec::compatibility_sources`).
    pub compatibility_sources: &'a [(AgentId, &'static dyn CompatibilitySource)],
    /// What the extension library would give a launch of the session, as the provider takes it
    /// natively (`LaunchSpec::extensions`); empty unless [`Self::with_extensions`] says otherwise.
    pub extensions: &'a LaunchExtensions,
}

/// The extension library's content of a scope given none.
static NO_EXTENSIONS: LaunchExtensions = LaunchExtensions {
    skills: Vec::new(),
    plugins: Vec::new(),
    mcp_servers: std::collections::BTreeMap::new(),
    connectors: std::collections::BTreeMap::new(),
    connector_secrets: crate::extensions::launch::ConnectorSecrets::new(),
    connector_ids: std::collections::BTreeMap::new(),
    plugin_servers: std::collections::BTreeMap::new(),
};

impl<'a> SkillScope<'a> {
    pub fn new(
        shell_env: &'a HashMap<String, String>,
        cwd: &'a Path,
        compatibility_sources: &'a [(AgentId, &'static dyn CompatibilitySource)],
    ) -> Self {
        Self {
            shell_env,
            cwd,
            project: canonical_project(cwd),
            compatibility_sources,
            extensions: &NO_EXTENSIONS,
        }
    }

    /// The scope with the extension library's content a launch would be given, `extensions`.
    pub fn with_extensions(self, extensions: &'a LaunchExtensions) -> Self {
        Self { extensions, ..self }
    }

    /// The compatibility source of `agent` the launch reads, as `LaunchSpec::compatibility_source`.
    pub fn compatibility_source(&self, agent: AgentId) -> Option<&'static dyn CompatibilitySource> {
        super::compatibility_source_in(self.compatibility_sources, agent)
    }
}

/// The fields of a skill or command file's front matter that a listing reads.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct FrontMatter {
    pub name: Option<String>,
    pub description: Option<String>,
    /// `user-invocable: false` keeps a skill out of the user's own invocations.
    pub user_invocable: bool,
}

/// A file with no front matter.
impl Default for FrontMatter {
    fn default() -> Self {
        Self {
            name: None,
            description: None,
            user_invocable: true,
        }
    }
}

/// The front matter of the file `path` (a block between two `---` lines at its top), read by its
/// owner (`read_text_of_owner`: `project` is the canonical project for a file it keeps, `None` for
/// the agent's own) within [`FRONT_MATTER_LIMIT`] bytes; a file that cannot be read has none.
pub(super) fn read_front_matter(path: &Path, project: Option<&Path>) -> FrontMatter {
    read_text_of_owner(path, project, FRONT_MATTER_LIMIT)
        .map(|text| parse_front_matter(&text))
        .unwrap_or_default()
}

/// The entries of the directory `dir` whose names do not start with a dot (`.system` among them),
/// by name, at most [`CHILD_LIMIT`] of them; none while it cannot be listed.
pub(super) fn children(dir: &Path) -> Vec<(String, PathBuf)> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut found: Vec<_> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            (!name.starts_with('.')).then(|| (name, entry.path()))
        })
        .take(CHILD_LIMIT)
        .collect();
    found.sort();
    found
}

/// What bounds one walk of a listing: the entries it visits and the time it takes. Once spent it
/// stays spent, and the walk answers what it found.
pub(super) struct Budget {
    ends: Instant,
    left: usize,
}

impl Budget {
    pub(super) fn new(entries: usize, within: Duration) -> Self {
        Self {
            ends: Instant::now() + within,
            left: entries,
        }
    }

    /// Takes one entry; false once the walk may look at no more.
    pub(super) fn visit(&mut self) -> bool {
        if self.left == 0 || Instant::now() >= self.ends {
            self.left = 0;
            return false;
        }
        self.left -= 1;
        true
    }

    pub(super) fn spent(&self) -> bool {
        self.left == 0
    }
}

/// Reads the `name`, `description` and `user-invocable` keys of `text`'s front matter, tolerantly:
/// a top-level `key: value` line, the value plain or quoted, or a block (`>`, `|`) or continued
/// plain scalar on the indented lines after it, joined with single spaces. Anything else in the
/// block is skipped; a block that never closes is read to its end, as the file's top is all that
/// was read.
pub(super) fn parse_front_matter(text: &str) -> FrontMatter {
    let mut found = FrontMatter::default();
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if lines.next().map(str::trim_end) != Some("---") {
        return found;
    }
    let mut pending: Option<(&str, String, bool)> = None;
    let mut finish = |entry: Option<(&str, String, bool)>| {
        let Some((key, value, block)) = entry else {
            return;
        };
        let value = if block {
            value.trim().to_string()
        } else {
            scalar(value.trim())
        };
        match key {
            "name" if !value.is_empty() => found.name = Some(value),
            "description" if !value.is_empty() => found.description = Some(value),
            "user-invocable" => found.user_invocable = !value.eq_ignore_ascii_case("false"),
            _ => {}
        }
    };
    for line in lines {
        if line.trim_end() == "---" {
            break;
        }
        // A blank line stays inside the value it is in.
        if line.trim().is_empty() || line.starts_with([' ', '\t']) {
            if let Some((_, value, _)) = pending.as_mut() {
                let part = line.trim();
                if !part.is_empty() {
                    value.push(' ');
                    value.push_str(part);
                }
            }
            continue;
        }
        finish(pending.take());
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let value = value.trim();
        // A block scalar's indicator (`>-`, `|`) is no part of the text.
        pending = Some(if value.starts_with(['>', '|']) {
            (key.trim(), String::new(), true)
        } else {
            (key.trim(), value.to_string(), false)
        });
    }
    finish(pending);
    found
}

/// A flow scalar as written on one line (continuation lines already joined): a quoted one without
/// its quotes, `''` inside single quotes standing for `'`; a plain one cut at a ` #` comment.
/// Escapes inside double quotes are not unescaped, and a quoted value followed by a comment keeps
/// its quotes and the comment.
fn scalar(value: &str) -> String {
    if let Some(inner) = value
        .strip_prefix('"')
        .and_then(|rest| rest.strip_suffix('"'))
    {
        return inner.to_string();
    }
    if let Some(inner) = value
        .strip_prefix('\'')
        .and_then(|rest| rest.strip_suffix('\''))
    {
        return inner.replace("''", "'");
    }
    let cut = value.find(" #").unwrap_or(value.len());
    value[..cut].trim_end().to_string()
}

/// A listing's skills, each name once, the first of a name kept (so the caller adds the
/// highest-precedence place first), sorted by name.
#[derive(Default)]
pub(super) struct Listing(BTreeMap<String, Option<String>>);

impl Listing {
    pub(super) fn add(&mut self, name: String, description: Option<String>) {
        self.0.entry(name).or_insert(description);
    }

    pub(super) fn finish(self) -> Vec<SessionSkill> {
        self.0
            .into_iter()
            .map(|(name, description)| SessionSkill { name, description })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_name_description_and_invocability_are_read_from_the_front_matter() {
        let found = parse_front_matter(
            "---\nname: review\ndescription: \"Reviews a diff\"\nuser-invocable: false\nother: x\n---\nBody\n",
        );
        assert_eq!(found.name.as_deref(), Some("review"));
        assert_eq!(found.description.as_deref(), Some("Reviews a diff"));
        assert!(!found.user_invocable);
    }

    #[test]
    fn a_file_without_front_matter_sets_nothing_and_stays_invocable() {
        for text in ["", "# Title\nname: x\n", "name: x\n---\n"] {
            let found = parse_front_matter(text);
            assert_eq!(found.name, None, "{text:?}");
            assert_eq!(found.description, None, "{text:?}");
            assert!(found.user_invocable, "{text:?}");
        }
    }

    #[test]
    fn block_and_continued_descriptions_are_joined_on_one_line() {
        let folded = parse_front_matter("---\ndescription: >-\n  First line\n  second line\n---\n");
        assert_eq!(
            folded.description.as_deref(),
            Some("First line second line")
        );
        let literal = parse_front_matter("---\ndescription: |\n  One\n\n  Two\nname: n\n---\n");
        assert_eq!(literal.description.as_deref(), Some("One Two"));
        assert_eq!(literal.name.as_deref(), Some("n"));
        let plain =
            parse_front_matter("---\r\ndescription: Starts here\r\n  and goes on\r\n---\r\n");
        assert_eq!(
            plain.description.as_deref(),
            Some("Starts here and goes on")
        );
    }

    #[test]
    fn single_quotes_a_byte_order_mark_and_an_unclosed_block_are_tolerated() {
        let found = parse_front_matter("\u{feff}---\nname: 'x'\nuser-invocable: true\n");
        assert_eq!(found.name.as_deref(), Some("x"));
        assert!(found.user_invocable);
    }

    #[test]
    fn a_file_over_the_limit_or_unreadable_has_no_front_matter() {
        let scratch = crate::test_support::ScratchDir::new("front-matter");
        let file = scratch.join("SKILL.md");
        let mut text = String::from("---\nname: big\n---\n");
        text.push_str(&"x".repeat(300_000));
        std::fs::write(&file, text).unwrap();
        // Over the limit the file is read whole or not at all: it counts as having none.
        assert_eq!(read_front_matter(&file, None), FrontMatter::default());
        std::fs::write(&file, "---\nname: small\n---\n").unwrap();
        let project = canonical_project(&scratch);
        for owner in [None, Some(project.as_path())] {
            assert_eq!(
                read_front_matter(&file, owner).name.as_deref(),
                Some("small")
            );
        }
        assert_eq!(
            read_front_matter(&scratch.join("absent.md"), None),
            FrontMatter::default()
        );
        assert_eq!(read_front_matter(&scratch, None), FrontMatter::default());
    }

    #[test]
    fn a_listing_keeps_the_first_of_a_name_and_sorts() {
        let mut listing = Listing::default();
        listing.add("b".into(), Some("first".into()));
        listing.add("a".into(), None);
        listing.add("b".into(), Some("second".into()));
        let skills = listing.finish();
        let names: Vec<_> = skills.iter().map(|skill| skill.name.as_str()).collect();
        assert_eq!(names, ["a", "b"]);
        assert_eq!(skills[1].description.as_deref(), Some("first"));
    }

    /// The spellings of a value that a YAML reader reads as the text they stand for.
    #[test]
    fn the_common_yaml_spellings_of_a_value_read_as_yaml_reads_them() {
        let cases = [
            ("description: \"Has: a colon\"", "Has: a colon"),
            ("description: 'Single quoted'", "Single quoted"),
            ("description: |-\n  Literal\n  text", "Literal text"),
        ];
        for (line, expected) in cases {
            let found = parse_front_matter(&format!("---\n{line}\nname: after\n---\n"));
            assert_eq!(found.description.as_deref(), Some(expected), "{line:?}");
            assert_eq!(found.name.as_deref(), Some("after"), "{line:?}");
        }
    }

    /// A quoted scalar may run over several lines, which YAML folds into one with the quotes
    /// around the whole.
    #[test]
    fn a_quoted_description_over_several_lines_is_read_whole_without_its_quotes() {
        let found =
            parse_front_matter("---\ndescription: \"Over\n  two lines\"\nname: after\n---\n");
        assert_eq!(found.description.as_deref(), Some("Over two lines"));
        assert_eq!(found.name.as_deref(), Some("after"));
    }

    /// In a plain scalar ` #` starts a comment, and in a single-quoted one `''` stands for `'`.
    #[test]
    fn a_trailing_comment_is_not_part_of_a_plain_value_and_a_doubled_single_quote_is_one() {
        let found = parse_front_matter("---\ndescription: Plain # a comment\nname: 'It''s'\n---\n");
        assert_eq!(found.description.as_deref(), Some("Plain"));
        assert_eq!(found.name.as_deref(), Some("It's"));
    }

    #[test]
    fn user_invocable_is_false_only_for_a_false_in_any_spelling() {
        for (value, invocable) in [
            ("false", false),
            ("False", false),
            ("\"false\"", false),
            ("true", true),
            ("yes", true),
            ("", true),
        ] {
            let found = parse_front_matter(&format!("---\nuser-invocable: {value}\n---\n"));
            assert_eq!(found.user_invocable, invocable, "{value:?}");
        }
    }

    #[test]
    fn keys_nested_under_another_key_are_not_the_top_level_ones() {
        let found = parse_front_matter(
            "---\nmetadata:\n  name: nested\n  description: nested\ndescription: top\n---\n",
        );
        assert_eq!(found.name, None);
        assert_eq!(found.description.as_deref(), Some("top"));
    }

    #[test]
    fn a_skill_without_a_name_or_description_value_has_none() {
        let found = parse_front_matter("---\nname:\ndescription: \"\"\n---\n");
        assert_eq!(found.name, None);
        assert_eq!(found.description, None);
    }
}
