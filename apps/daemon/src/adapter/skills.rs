//! What a provider reads to list the skills its agent offers a session (`AgentProvider::skills`):
//! the scope it lists for, the front matter of a skill or command file, and the shared end of every
//! listing (each name once, sorted).

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::files::{canonical_project, read_text_of_owner};
use super::CompatibilitySource;
use crate::extensions::launch::{LaunchExtensions, LaunchSkill};
use crate::protocol::{AgentId, SessionSkill};

/// What names a skill's instructions inside its directory.
pub(super) const SKILL_FILE: &str = "SKILL.md";

/// The most bytes of a skill or command file read for its front matter. A larger file is listed
/// as one with no front matter.
pub(super) const FRONT_MATTER_LIMIT: usize = 256 * 1024;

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
    /// The skills given to the session's running launch that its agent took, where it was asked
    /// (`crate::extensions::outcome`); empty unless [`Self::with_given`] says otherwise.
    pub given: &'a [SessionSkill],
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
    agent_plugins: Vec::new(),
    command_plugins: Vec::new(),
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
            given: &[],
        }
    }

    /// The scope with the extension library's content a launch would be given, `extensions`.
    pub fn with_extensions(self, extensions: &'a LaunchExtensions) -> Self {
        Self { extensions, ..self }
    }

    /// The scope with the skills the running launch's agent took, `given`.
    pub fn with_given(self, given: &'a [SessionSkill]) -> Self {
        Self { given, ..self }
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
    /// `disable-model-invocation: true` leaves invoking a skill to the user alone.
    pub user_only: bool,
    /// The file sets `hooks` of its own.
    pub hooks: bool,
}

/// A file with no front matter.
impl Default for FrontMatter {
    fn default() -> Self {
        Self {
            name: None,
            description: None,
            user_invocable: true,
            user_only: false,
            hooks: false,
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

/// Whether the file of `skill`, one of the extension library's, leaves it to the user alone.
pub(crate) fn is_user_only(skill: &LaunchSkill) -> bool {
    read_front_matter(&skill.skill_file(), None).user_only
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

/// One top-level key of a front matter with its value as written: what stands on the key's line, and
/// the lines below that belong to it, trimmed, blank ones left out.
pub(super) struct Entry<'a> {
    pub key: &'a str,
    first: &'a str,
    below: Vec<&'a str>,
}

impl Entry<'_> {
    /// The value as text: plain or quoted, or a block (`>`, `|`) or continued plain scalar, its lines
    /// joined with single spaces.
    pub(super) fn text(&self) -> String {
        // A block scalar's indicator (`>-`, `|`) is no part of the text.
        if self.first.starts_with(['>', '|']) {
            return self.below.join(" ");
        }
        let mut value = self.first.to_string();
        for part in &self.below {
            value.push(' ');
            value.push_str(part);
        }
        scalar(value.trim())
    }

    /// The value as a list: of a sequence (`[a, b]`, or a `- ` line each) its items, of anything else
    /// its text cut at the commas, those inside parentheses kept.
    pub(super) fn list(&self) -> Vec<String> {
        let items: Vec<String> = if self.first.is_empty() || self.first.starts_with('#') {
            self.below
                .iter()
                .filter_map(|line| line.strip_prefix('-'))
                .map(str::to_string)
                .collect()
        } else {
            let text = self.text();
            let text = text
                .strip_prefix('[')
                .and_then(|rest| rest.strip_suffix(']'))
                .unwrap_or(&text);
            let mut depth = 0usize;
            text.split(|c| {
                match c {
                    '(' => depth += 1,
                    ')' => depth = depth.saturating_sub(1),
                    _ => {}
                }
                c == ',' && depth == 0
            })
            .map(str::to_string)
            .collect()
        };
        items
            .iter()
            .map(|item| scalar(item.trim()))
            .filter(|item| !item.is_empty())
            .collect()
    }
}

/// The front matter of `text`, read tolerantly, and the text after it: every top-level `key: value`
/// line with the indented lines and the items of a sequence after it. Anything else in the block is
/// skipped; a block that never closes is read to its end, as the file's top may be all that was read.
/// `None` for a text without one.
pub(super) fn front_matter(text: &str) -> Option<(Vec<Entry<'_>>, &str)> {
    let text = text.trim_start_matches('\u{feff}');
    let mut lines = text.split_inclusive('\n');
    let opening = lines.next()?;
    if opening.trim_end() != "---" {
        return None;
    }
    let mut entries: Vec<Entry<'_>> = Vec::new();
    let mut read = opening.len();
    // Whether the lines below belong to the last key: not after a line that is no key's.
    let mut open = false;
    for line in lines {
        read += line.len();
        let line = line.trim_end();
        if line == "---" {
            break;
        }
        // A blank line stays inside the value it is in.
        if line.is_empty() || line.starts_with([' ', '\t']) || line.starts_with("- ") {
            let part = line.trim();
            if let Some(entry) = entries.last_mut().filter(|_| open && !part.is_empty()) {
                entry.below.push(part);
            }
            continue;
        }
        let split = line.split_once(':');
        open = split.is_some();
        if let Some((key, value)) = split {
            entries.push(Entry {
                key: key.trim(),
                first: value.trim(),
                below: Vec::new(),
            });
        }
    }
    Some((entries, &text[read..]))
}

/// Reads the keys of [`FrontMatter`] from `text`'s front matter ([`front_matter`]).
pub(super) fn parse_front_matter(text: &str) -> FrontMatter {
    let mut found = FrontMatter::default();
    for entry in front_matter(text)
        .into_iter()
        .flat_map(|(entries, _)| entries)
    {
        let value = entry.text();
        match entry.key {
            "name" if !value.is_empty() => found.name = Some(value),
            "description" if !value.is_empty() => found.description = Some(value),
            "user-invocable" => found.user_invocable = !value.eq_ignore_ascii_case("false"),
            "disable-model-invocation" => found.user_only = value.eq_ignore_ascii_case("true"),
            "hooks" => found.hooks = sets_hooks(&value),
            _ => {}
        }
    }
    found
}

/// `value` as front matter is to hold it, whatever is in it: a JSON string, which is a YAML one too,
/// with every `---` in it escaped, as Claude Code ends the front matter at the first `---` it meets,
/// within a quoted value too (2.1.354, measured).
pub(super) fn front_matter_string(value: &str) -> String {
    serde_json::Value::from(value)
        .to_string()
        .replace("---", r"\u002d\u002d\u002d")
}

/// The skill file `text`, for a copy of it that lies elsewhere: stating `name` as its name where one is
/// given, and, where it refers to a directory above, where `dir`, the skill's own directory, is.
pub(super) fn skill_file_copied(text: &str, name: Option<&str>, dir: &Path) -> String {
    let text = text.trim_start_matches('\u{feff}');
    let body = front_matter(text).map_or(text, |(_, body)| body);
    let head = &text[..text.len() - body.len()];
    let mut copy = String::with_capacity(text.len());
    match name {
        None => copy.push_str(head),
        Some(name) => {
            copy.push_str(&format!("---\nname: {}\n", front_matter_string(name)));
            // What it stated goes, with the lines that belong to it.
            let mut dropped = false;
            for line in head.split_inclusive('\n').skip(1) {
                let is_key = !line.starts_with([' ', '\t', '-']) && !line.trim().is_empty();
                if is_key || line.trim_end() == "---" {
                    dropped = line
                        .split_once(':')
                        .is_some_and(|(key, _)| key.trim() == "name");
                }
                if !dropped {
                    copy.push_str(line);
                }
            }
            if head.is_empty() {
                copy.push_str("---\n");
            }
        }
    }
    if body.contains("../") {
        copy.push_str(&format!(
            "\nThis skill's own directory is `{}`. A path below that starts with `../` is relative to it.\n\n",
            dir.display()
        ));
    }
    copy.push_str(body);
    copy
}

/// Whether `hooks` with the value `value` sets any.
pub(super) fn sets_hooks(value: &str) -> bool {
    !matches!(value, "" | "{}" | "null" | "~")
}

/// A flow scalar as written on one line (continuation lines already joined): a quoted one without
/// its quotes, `''` inside single quotes standing for `'` and the escapes inside double quotes for
/// what they name; a plain one cut at a ` #` comment. A quoted value followed by a comment keeps its
/// quotes and the comment.
fn scalar(value: &str) -> String {
    if let Some(inner) = value
        .strip_prefix('"')
        .and_then(|rest| rest.strip_suffix('"'))
    {
        return unescaped(inner);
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

/// The text between the double quotes of a YAML string with its escapes decoded. One YAML does not
/// have stays as it is written.
fn unescaped(quoted: &str) -> String {
    let mut out = String::with_capacity(quoted.len());
    let mut rest = quoted;
    while let Some(at) = rest.find('\\') {
        out.push_str(&rest[..at]);
        rest = &rest[at + 1..];
        let Some(named) = rest.chars().next() else {
            out.push('\\');
            break;
        };
        let after = &rest[named.len_utf8()..];
        let one = match named {
            '0' => Some('\0'),
            'a' => Some('\u{7}'),
            'b' => Some('\u{8}'),
            't' | '\t' => Some('\t'),
            'n' => Some('\n'),
            'v' => Some('\u{b}'),
            'f' => Some('\u{c}'),
            'r' => Some('\r'),
            'e' => Some('\u{1b}'),
            ' ' | '"' | '/' | '\\' => Some(named),
            'N' => Some('\u{85}'),
            '_' => Some('\u{a0}'),
            'L' => Some('\u{2028}'),
            'P' => Some('\u{2029}'),
            _ => None,
        };
        if let Some(one) = one {
            out.push(one);
            rest = after;
            continue;
        }
        let numbered = match named {
            'x' => numbered(after, 2),
            'u' => numbered(after, 4),
            'U' => numbered(after, 8),
            _ => None,
        };
        match numbered {
            Some((one, after)) => {
                out.push(one);
                rest = after;
            }
            None => out.push('\\'),
        }
    }
    out.push_str(rest);
    out
}

/// The character whose number the first `digits` hexadecimal digits of `text` give, two such escapes
/// together where the first is half of a pair, as JSON writes them; and the text after it.
fn numbered(text: &str, digits: usize) -> Option<(char, &str)> {
    let number = |text: &str| u32::from_str_radix(text.get(..digits)?, 16).ok();
    let first = number(text)?;
    let after = &text[digits..];
    if let Some(one) = char::from_u32(first) {
        return Some((one, after));
    }
    let second = after.strip_prefix("\\u")?;
    let pair = [
        u16::try_from(first).ok()?,
        u16::try_from(number(second)?).ok()?,
    ];
    let one = char::decode_utf16(pair).next()?.ok()?;
    Some((one, &second[digits..]))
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

    /// A string written for a front matter holds no `---`, at which Claude Code ends it even within
    /// quotes, and reads back as it was; the escapes of double quotes are decoded, those of single
    /// quotes are not.
    #[test]
    fn a_quoted_front_matter_string_reads_back_as_it_was() {
        for text in [
            "a --- b",
            "x\n----- y",
            "tab\t \"q\" \\ é 日本 \u{7f}",
            "'s'",
        ] {
            let written = front_matter_string(text);
            assert!(!written.contains("---"), "{written}");
            let found = parse_front_matter(&format!("---\ndescription: {written}\n---\n"));
            assert_eq!(found.description.as_deref(), Some(text));
        }
        let found = parse_front_matter(
            "---\nname: 'a\\u002db'\ndescription: \"\\x41\\u00e9\\U0001F600\"\n---\n",
        );
        assert_eq!(found.name.as_deref(), Some("a\\u002db"));
        assert_eq!(found.description.as_deref(), Some("Aé😀"));
    }

    /// A copy keeps the file but for the name given, whatever form the old one takes, and tells where
    /// the skill's directory is only where it refers to one above.
    #[test]
    fn a_copied_skill_file_states_its_name_and_where_it_came_from() {
        let dir = Path::new("/lib/kit");
        let text = "---\nname: >-\n  old\n  name\ndescription: D\n---\nBody.\n";
        assert_eq!(skill_file_copied(text, None, dir), text);
        assert_eq!(
            skill_file_copied(text, Some("new"), dir),
            "---\nname: \"new\"\ndescription: D\n---\nBody.\n"
        );
        assert_eq!(
            skill_file_copied("Body.", Some("new"), dir),
            "---\nname: \"new\"\n---\nBody."
        );
        let above = skill_file_copied("---\nname: a\n---\nSee ../b.md", None, dir);
        assert!(above.starts_with("---\nname: a\n---\n\nThis skill's own directory is `/lib/kit`."));
        assert!(above.ends_with("See ../b.md"));
    }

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
