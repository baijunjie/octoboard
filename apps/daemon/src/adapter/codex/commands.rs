//! The commands a launch gives Codex: those of the Claude Code configuration it reads (its
//! `claude_compatibility` setting) and those of the extension library's plugins, each written as a
//! skill in the session's scratch directory, which joins the launch's other skills
//! ([`super::private_server::NativeSkills`]) as one only the user invokes.
//!
//! Codex has no way in for a command with arguments, and gives a skill's file to the model as it is
//! when the user's message names it, beside the message. So the skill tells the model what the
//! arguments are and what to do with the command's text, and holds that text.
//!
//! Codex reads the name after `$` up to the first character that is no ASCII letter or digit, `_`, `-`
//! or `:`, and then loads no skill, whether the name was typed or picked in its own picker (0.175.0,
//! measured). A command whose name holds another goes by one with `-` in its place.

use std::path::Path;

use super::private_server::NativeSkill;
use crate::adapter::skills::front_matter_string;
use crate::adapter::FoundCommand;
use crate::extensions::launch::LaunchSkill;
use crate::protocol::{system_words, AgentId, SkipReason, SkippedItemKind};

/// The directory of the generated skills in the session's scratch directory.
pub(super) const COMMANDS_DIR: &str = "octoboard-commands";

/// Writes a skill for each of `commands` below `dir`, which is made afresh, in their order. One Codex
/// cannot run is not written and says why.
pub(super) fn skills(commands: Vec<FoundCommand>, dir: &Path) -> Vec<NativeSkill> {
    // An earlier plan of this launch may have written others.
    if let Err(err) = crate::hostfs::remove_any(dir) {
        tracing::warn!(path = %dir.display(), %err, "could not clear the generated commands");
    }
    commands
        .into_iter()
        .enumerate()
        .map(|(position, command)| {
            let given = callable(&command.name);
            let mut skill = NativeSkill {
                kind: SkippedItemKind::Command,
                user_only: true,
                renamed: false,
                source: command.level.source(AgentId::CLAUDE),
                unusable: command.hindrance.map(|hindrance| (hindrance.into(), None)),
                skill: LaunchSkill {
                    name: given.clone().unwrap_or_else(|| command.name.clone()),
                    description: command.description.clone(),
                    dir: dir.join((position + 1).to_string()),
                    plugin: None,
                },
            };
            if skill.unusable.is_some() {
                return skill;
            }
            let Some(given) = given else {
                skill.unusable = Some((SkipReason::NameUnusable, None));
                return skill;
            };
            let written = std::fs::create_dir_all(&skill.skill.dir)
                .and_then(|()| std::fs::write(skill.skill.skill_file(), text(&command, &given)));
            if let Err(err) = written {
                tracing::warn!(command = %command.name, %err, "could not write a command as a skill");
                skill.unusable = Some((SkipReason::NotPrepared, system_words(&err)));
            }
            skill
        })
        .collect()
}

/// The name the user calls the command or the user's own skill `name` by; `None` where nothing of
/// a part of it is left that Codex would read.
pub(super) fn callable(name: &str) -> Option<String> {
    let readable = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | ':');
    let given: String = name
        .chars()
        .map(|c| if readable(c) { c } else { '-' })
        .collect();
    given
        .split(':')
        .all(|part| part.contains(|c: char| c.is_ascii_alphanumeric()))
        .then_some(given)
}

/// The skill file of `command`, which the user calls as `given`.
fn text(command: &FoundCommand, given: &str) -> String {
    let FoundCommand {
        name,
        description,
        text,
        reading,
        ..
    } = command;
    let described = description
        .clone()
        .unwrap_or_else(|| format!("The command {name}."));
    format!(
        "---\nname: {}\ndescription: {}\n---\n\n\
The user called the command `{name}` by writing `${given}` in their message. The text of the command is below the line. Do what it says as if the user had written it there, after these steps, which you do not mention. The arguments are everything the user wrote after `${given}` in that message, without the white space around it; there are none if nothing follows.\n\n\
{reading}\n\n---\n\n{text}\n",
        front_matter_string(given),
        front_matter_string(&described),
    )
}

#[cfg(test)]
mod tests;
