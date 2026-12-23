//! The commands Claude Code would load, described for another agent (`FoundExtensions::commands`
//! and `CompatibilitySource::plugin_commands`).
//!
//! A command is one Markdown file whose text the user sends by naming it, with arguments put into it.
//! As Claude Code does it (its documentation, 2026-12, and measured on 2.1.354; the whole of it is in
//! `docs/agent-cli-reference.md`, "Custom commands"): it goes by its path below `commands/`, the
//! subdirectories joined by `:`, whatever its front matter calls it, a plugin's after the plugin's
//! name; a directory holding a `SKILL.md` is one command, of the directory's name; a plugin's manifest
//! may name other places, or commands one by one, in the place of `commands/`; `skillOverrides` turns
//! one off as it does a skill, and one with `user-invocable: false` is not the user's to run.
//!
//! The text is given as the file has it, with the directories Claude Code writes into it, and beside it
//! what is to be done to it once the arguments are known ([`reading`]): Claude Code does that itself,
//! another agent has to be told.

use std::path::Path;

use serde_json::Value;

use super::compatibility_files::{stem, FileWalk, MarkdownFile};
use super::compatibility_skills::runs_commands;
use super::places::{walk_budget, Place, Places};
use crate::adapter::files::read_text_of_owner;
use crate::adapter::skills::{
    front_matter, parse_front_matter, Budget, FRONT_MATTER_LIMIT, SKILL_FILE,
};
use crate::adapter::{ConfigLevel, FoundCommand, Hindrance};
use crate::extensions::launch::{plugin_manifest, with_plugin_root, PluginDir};

/// Where commands lie in a configuration directory and in a plugin, and the manifest field naming
/// others.
const COMMANDS: &str = "commands";

/// The commands Claude Code would have of `places`, for a session in `cwd`, those that win first; the
/// directories that were not entered, as they lead out of the project, come last.
pub(super) fn found(places: &Places, budget: &mut Budget, cwd: &Path) -> Vec<FoundCommand> {
    let walk = walk(places, budget, cwd);
    let mut found = walk.found;
    found.extend(walk.outside);
    found
}

/// [`found`] without the directories that were not entered: what the user can call by name.
pub(super) fn callable(places: &Places, budget: &mut Budget, cwd: &Path) -> Vec<FoundCommand> {
    walk(places, budget, cwd).found
}

fn walk<'a>(places: &Places, budget: &'a mut Budget, cwd: &'a Path) -> Walk<'a> {
    let mut walk = Walk::new(cwd, budget);
    for place in &places.places {
        match &place.level {
            ConfigLevel::Plugin(name) => walk.plugin(name, &place.root, &place.level),
            _ => walk.level(place, places),
        }
    }
    walk
}

/// The commands of a plugin of the extension library, none of whose links is followed out of it, for a
/// session in `cwd`.
pub(super) fn of_plugin(plugin: &PluginDir, cwd: &Path) -> Vec<FoundCommand> {
    let mut budget = walk_budget();
    let found = of_plugin_within(plugin, &mut budget, cwd);
    if budget.spent() {
        tracing::warn!(plugin = %plugin.name, "looking for a plugin's commands stopped at its limit");
    }
    found
}

/// [`of_plugin`], as a part of a search with other parts.
pub(super) fn of_plugin_within(
    plugin: &PluginDir,
    budget: &mut Budget,
    cwd: &Path,
) -> Vec<FoundCommand> {
    let mut walk = Walk::new(cwd, budget);
    let level = ConfigLevel::of_library(plugin);
    walk.plugin(&plugin.name, &plugin.dir, &level);
    walk.found
}

/// One search, across places.
struct Walk<'a> {
    files: FileWalk<'a>,
    /// The session's working directory, which a file reference is relative to.
    cwd: &'a Path,
    found: Vec<FoundCommand>,
    /// The directories that were not entered, each told of as one command.
    outside: Vec<FoundCommand>,
}

impl<'a> Walk<'a> {
    fn new(cwd: &'a Path, budget: &'a mut Budget) -> Self {
        Self {
            files: FileWalk::new(budget),
            cwd,
            found: Vec::new(),
            outside: Vec::new(),
        }
    }

    /// The commands of the user's configuration or the project's.
    fn level(&mut self, place: &Place, places: &Places) {
        let markdown = self
            .files
            .markdown_in(&place.root.join(COMMANDS), Some(place));
        for dir in markdown.outside {
            let mut name = dir.below;
            name.push(stem(&dir.path));
            let name = name.join(":");
            self.outside
                .push(hindered(name, &place.level, Hindrance::OutsideProject));
        }
        for (name, file) in named(markdown.files) {
            let turned_off = places.skill_override(&name) == Some("off");
            if place.leads_out(&file.path) {
                if !turned_off {
                    self.found
                        .push(hindered(name, &place.level, Hindrance::OutsideProject));
                }
                continue;
            }
            if self.files.first_seen(&file.path).is_none() || turned_off {
                continue;
            }
            match read_text_of_owner(&file.path, place.owner.as_deref(), FRONT_MATTER_LIMIT) {
                Ok(text) => self.add(name, &text, &file.path, place.level.clone(), None),
                Err(err) => {
                    tracing::warn!(path = %file.path.display(), %err, "could not read a Claude Code command");
                    self.found
                        .push(hindered(name, &place.level, Hindrance::Unreadable));
                }
            }
        }
    }

    /// The commands of the plugin `plugin` at `dir`, found at `level`; of the library's, only files that
    /// lie in it.
    fn plugin(&mut self, plugin: &str, dir: &Path, level: &ConfigLevel) {
        let declared = plugin_manifest(dir).and_then(|manifest| manifest.get(COMMANDS).cloned());
        let files = match declared {
            Some(Value::String(path)) => self.files.declared(dir, &[path]),
            Some(Value::Array(paths)) => {
                let paths: Vec<String> = paths
                    .iter()
                    .filter_map(|path| path.as_str().map(str::to_string))
                    .collect();
                self.files.declared(dir, &paths)
            }
            Some(Value::Object(entries)) => {
                for (name, entry) in &entries {
                    self.entry(plugin, dir, name, entry, level);
                }
                return;
            }
            _ => self.files.markdown_in(&dir.join(COMMANDS), None).files,
        };
        for (name, file) in named(files) {
            if self.files.first_seen(&file.path).is_some() {
                self.plugin_file(plugin, dir, &name, &file.path, None, level);
            }
        }
    }

    /// The command a plugin's manifest describes as `entry` under `name`: a file, or its text itself.
    fn entry(&mut self, plugin: &str, dir: &Path, name: &str, entry: &Value, level: &ConfigLevel) {
        let said = |key: &str| entry.get(key).and_then(Value::as_str);
        let description = said("description").map(str::to_string);
        if let Some(source) = said("source") {
            let files = self.files.declared(dir, &[source.to_string()]);
            if let Some(file) = files.first().filter(|_| !dir.join(source).is_dir()) {
                self.plugin_file(plugin, dir, name, &file.path, description, level);
            }
        } else if let Some(content) = said("content") {
            let name = format!("{plugin}:{name}");
            self.plugin_text(name, dir, content, dir, description, level);
        }
    }

    fn plugin_file(
        &mut self,
        plugin: &str,
        dir: &Path,
        name: &str,
        file: &Path,
        description: Option<String>,
        level: &ConfigLevel,
    ) {
        let confined = matches!(level, ConfigLevel::LibraryPlugin { .. });
        let canonical =
            |path: &Path| crate::hostfs::canonical(path).unwrap_or_else(|_| path.to_path_buf());
        if confined && !canonical(file).starts_with(canonical(dir)) {
            tracing::warn!(path = %file.display(), "a command of a plugin leads out of it; it is left out");
            return;
        }
        let name = format!("{plugin}:{name}");
        match read_text_of_owner(file, None, FRONT_MATTER_LIMIT) {
            Ok(text) => self.plugin_text(name, dir, &text, file, description, level),
            Err(err) => {
                tracing::warn!(path = %file.display(), %err, "could not read a plugin's command");
                self.found
                    .push(hindered(name, level, Hindrance::Unreadable));
            }
        }
    }

    /// Adds the command `name`, qualified, of the plugin at `dir`, as [`Self::add`] does.
    fn plugin_text(
        &mut self,
        name: String,
        dir: &Path,
        text: &str,
        file: &Path,
        description: Option<String>,
        level: &ConfigLevel,
    ) {
        let text = with_plugin_root(text, &dir.to_string_lossy());
        self.add(name, &text, file, level.clone(), description);
    }

    /// Adds the command whose file `file` holds `text`; `description` goes before what the file says.
    fn add(
        &mut self,
        name: String,
        text: &str,
        file: &Path,
        level: ConfigLevel,
        description: Option<String>,
    ) {
        let front = parse_front_matter(text);
        if !front.user_invocable {
            tracing::debug!(%name, "a command the user is not to run is not offered");
            return;
        }
        let (entries, body) = front_matter(text).unwrap_or((Vec::new(), text));
        let hindrance = if front.hooks {
            Some(Hindrance::OwnHooks)
        } else {
            runs_commands(body).then_some(Hindrance::RunsCommands)
        };
        let cwd = self.cwd.to_string_lossy();
        let mut body = body.trim().replace("${CLAUDE_PROJECT_DIR}", &cwd);
        let description = description
            .or(front.description)
            .or_else(|| first_line(&body));
        if let Some(dir) = file.parent().filter(|_| is_skill_file(file)) {
            let dir = dir.to_string_lossy();
            body = format!(
                "Base directory for this skill: {dir}\n\n{}",
                body.replace("${CLAUDE_SKILL_DIR}", &dir)
            );
        }
        let arguments: Vec<String> = entries
            .iter()
            .filter(|entry| entry.key == "arguments")
            .flat_map(|entry| entry.list())
            .flat_map(|names| {
                names
                    .split_whitespace()
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            // Claude Code passes over a name that is a number, and counts on without it.
            .filter(|name| !name.chars().all(|c| c.is_ascii_digit()))
            .collect();
        self.found.push(FoundCommand {
            description,
            reading: reading(&body, &arguments, self.cwd),
            name,
            text: body,
            level,
            hindrance,
        });
    }
}

/// The command `name` that is not read, for `hindrance`.
fn hindered(name: String, level: &ConfigLevel, hindrance: Hindrance) -> FoundCommand {
    FoundCommand {
        name,
        description: None,
        text: String::new(),
        reading: String::new(),
        level: level.clone(),
        hindrance: Some(hindrance),
    }
}

fn is_skill_file(file: &Path) -> bool {
    file.file_name().is_some_and(|name| name == SKILL_FILE)
}

/// Each of `files` with the command's name it makes below its place; of a subdirectory holding a
/// `SKILL.md`, that file alone, named as the directory.
fn named(files: Vec<MarkdownFile>) -> Vec<(String, MarkdownFile)> {
    let whole: Vec<Vec<String>> = files
        .iter()
        .filter(|file| is_skill_file(&file.path) && !file.below.is_empty())
        .map(|file| file.below.clone())
        .collect();
    files
        .into_iter()
        .filter_map(|file| {
            let within = whole.iter().find(|dir| file.below.starts_with(dir));
            let name = match within {
                Some(dir) if *dir == file.below && is_skill_file(&file.path) => dir.join(":"),
                Some(_) => return None,
                None => {
                    let mut name = file.below.clone();
                    name.push(stem(&file.path));
                    name.join(":")
                }
            };
            Some((name, file))
        })
        .collect()
}

/// The first line of `text` that says something, a heading without its marks: what Claude Code shows
/// for a command without a description.
fn first_line(text: &str) -> Option<String> {
    text.lines()
        .map(|line| line.trim_start_matches('#').trim())
        .find(|line| !line.is_empty())
        .map(str::to_string)
}

/// A place in a command's text that its arguments fill.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Placeholder {
    /// `$ARGUMENTS`.
    All,
    /// `$0` or `$ARGUMENTS[0]`, as written, and the argument's position, counted from 0.
    Indexed(String, usize),
    /// `$name`, as written, and the argument's position.
    Named(String, usize),
}

/// The placeholders of `text`, each once in the order they come, and whether it holds one kept from
/// being filled in by a `\` before it. `names` are the arguments' names in their order.
fn placeholders(text: &str, names: &[String]) -> (Vec<Placeholder>, bool) {
    let mut found = Vec::new();
    let mut escaped = false;
    for (at, _) in text.match_indices('$') {
        let Some(placeholder) = placeholder(&text[at + 1..], names) else {
            continue;
        };
        let backslashes = text[..at].len() - text[..at].trim_end_matches('\\').len();
        if backslashes % 2 == 1 {
            escaped = true;
        } else if !found.contains(&placeholder) {
            found.push(placeholder);
        }
    }
    (found, escaped)
}

/// The placeholder whose `$` stands before `rest`.
fn placeholder(rest: &str, names: &[String]) -> Option<Placeholder> {
    let in_word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    if let Some(after) = rest.strip_prefix("ARGUMENTS") {
        let index = after
            .strip_prefix('[')
            .and_then(|after| after.split_once(']'))
            .filter(|(digits, _)| digits.chars().all(|c| c.is_ascii_digit()))
            .and_then(|(digits, _)| digits.parse().ok());
        return Some(match index {
            Some(index) => Placeholder::Indexed(format!("$ARGUMENTS[{index}]"), index),
            None => Placeholder::All,
        });
    }
    let named = names.iter().position(|name| {
        rest.strip_prefix(name.as_str())
            .is_some_and(|after| !after.starts_with(in_word))
    });
    if let Some(position) = named {
        return Some(Placeholder::Named(
            format!("${}", names[position]),
            position,
        ));
    }
    let mut chars = rest.chars();
    let index = chars.next()?.to_digit(10)? as usize;
    let after = chars.as_str();
    // A price or a longer number is none.
    let decimal = after
        .strip_prefix('.')
        .is_some_and(|after| after.starts_with(|c: char| c.is_ascii_digit()));
    (!after.starts_with(in_word) && !decimal)
        .then(|| Placeholder::Indexed(format!("${index}"), index))
}

/// Whether `text` names a file with `@` where Claude Code would read it: at the start of a word.
fn names_files(text: &str) -> bool {
    text.split_whitespace()
        .any(|word| word.len() > 1 && word.starts_with('@'))
}

/// What is to be done to a command's `text` before it is acted on, told to the model: what Claude Code
/// does to it once it has the arguments, which are named `names`, for a session in `cwd`. It names the
/// placeholders this text has, so that no other `$` is taken for one.
fn reading(text: &str, names: &[String], cwd: &Path) -> String {
    const APPENDED: &str = "add one line after the end of the text: `ARGUMENTS: ` followed by all the arguments exactly as the user wrote them.";
    let (found, escaped) = placeholders(text, names);
    let mut steps = Vec::new();
    if found.is_empty() {
        steps.push(format!(
            "The text has no placeholder for arguments. If there are arguments, {APPENDED}"
        ));
    } else {
        let mut step = String::from("Fill in these placeholders with the arguments wherever they stand in the text, inside code too. Nothing else in it is a placeholder, whatever it looks like.");
        for placeholder in &found {
            let line = match placeholder {
                Placeholder::All => "`$ARGUMENTS`: all the arguments exactly as the user wrote them; nothing if there are none.".to_string(),
                Placeholder::Indexed(written, index) => format!(
                    "`{written}`: {}; if there is none, leave `{written}` as it is.",
                    nth_argument(*index)
                ),
                Placeholder::Named(written, index) => format!(
                    "`{written}`: {}; nothing if there is none.",
                    nth_argument(*index)
                ),
            };
            step.push_str("\n   - ");
            step.push_str(&line);
        }
        steps.push(step);
        if found.iter().any(|found| *found != Placeholder::All) {
            steps.push("Single arguments are separated by white space. A part in single or double quotes is one argument, and is filled in without the quotes.".to_string());
        }
        steps.push("Fill the text in once. An argument that itself looks like a placeholder stays as the user wrote it.".to_string());
        if !found.contains(&Placeholder::All) {
            steps.push(format!(
                "If there are arguments but no placeholder took one, {APPENDED}"
            ));
        }
    }
    if escaped {
        steps.push("A `\\` directly before `$ARGUMENTS`, `$0` or the like keeps it from being filled in: drop the `\\` and leave the rest as it is.".to_string());
    }
    if names_files(text) {
        steps.push(format!(
            "Then read what the filled-in text names with `@` at the start of a word, except inside inline code, before you act on it: `@notes.md` is a file to read in full, `@\"my notes.md\"` one with a space in its name, `@notes.md#L2-5` those lines of it, and a directory is to be listed. Paths are relative to `{}`, and `~/` is the home directory. Where nothing lies at the path, it is plain text.",
            cwd.display()
        ));
    }
    steps
        .iter()
        .enumerate()
        .map(|(number, step)| format!("{}. {step}", number + 1))
        .collect::<Vec<_>>()
        .join("\n")
}

fn nth_argument(index: usize) -> String {
    const NAMED: [&str; 5] = ["first", "second", "third", "fourth", "fifth"];
    match NAMED.get(index) {
        Some(named) => format!("the {named} argument"),
        None => format!("argument number {}, counting from 1", index + 1),
    }
}

#[cfg(test)]
mod tests;
