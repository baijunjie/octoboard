//! The skills a launch gives Codex through its private server, put together in the order that decides
//! a name: those of the Claude Code configuration it reads, then the extension library's, in each the
//! commands, written as skills ([`super::commands`]), after the skills, as a skill wins over a command
//! of its name.

use super::commands::{self, COMMANDS_DIR};
use super::private_server::NativeSkill;
use crate::adapter::{FoundCommand, FoundSkill, LaunchSpec};
use crate::protocol::AgentId;

/// The skills for the launch `spec`, `skills` and `commands` being those of the configuration it reads.
/// The commands' files are written into the session's scratch directory.
pub(super) fn assemble(
    spec: &LaunchSpec<'_>,
    skills: Vec<FoundSkill>,
    mut commands: Vec<FoundCommand>,
) -> Vec<NativeSkill> {
    let of_source = commands.len();
    // A plugin's are written in Claude Code's format, as its agents are.
    if let Some(format) = crate::adapter::provider(AgentId::CLAUDE).compatibility_source() {
        for plugin in &spec.extensions.command_plugins {
            commands.extend(format.plugin_commands(plugin, spec.cwd));
        }
    }
    let mut commands = commands::skills(commands, &spec.scratch.join(COMMANDS_DIR));
    let library_commands = commands.split_off(of_source);
    let library = spec.extensions.skills.iter().cloned();
    skills
        .into_iter()
        .map(NativeSkill::from)
        .chain(commands)
        .chain(library.map(|skill| NativeSkill::library(skill, &spec.extensions.command_plugins)))
        .chain(library_commands)
        .collect()
}
