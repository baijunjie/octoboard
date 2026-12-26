//! The developer instructions of a launch: the role description and, beside it, the compatibility
//! section, in the form the host's command line has room for ([`Parts`]), with the skill index
//! shortened as far as that takes.

use super::private_server::replace_instructions;
use super::COMMAND_LINE_ROOM;
use crate::adapter::{fits_beside, GivenNatively, LaunchSpec};
use crate::protocol::AgentId;
use crate::session_tools::role::{role_description, RoleOptions};
use crate::session_tools::skill_index::SKILL_INDEX_LIMIT;

/// How many bytes the skill index gives up at a time where the command line has no room for it:
/// about one skill with a long description.
const SKILL_INDEX_STEP: usize = 512;

/// Where the parts of the developer instructions that can give way are: the memory section and the
/// compatibility section.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Parts {
    /// In the instructions.
    Whole,
    /// Left to a context hook ([`super::context_hook`]).
    InContext,
    /// In the instructions, cut to what names where to look: the memory without its index, and the
    /// source's text for a started agent in the compatibility section's place.
    Cut,
}

/// Words the developer instructions of one launch.
pub(super) struct Instructions<'a> {
    spec: &'a LaunchSpec<'a>,
    /// What of the compatibility source binds an agent the session's agent starts.
    pub source_rules: Option<String>,
}

impl<'a> Instructions<'a> {
    pub fn new(spec: &'a LaunchSpec<'a>) -> Self {
        Self {
            spec,
            source_rules: spec
                .compatibility_source(AgentId::CLAUDE)
                .and_then(|source| source.child_instructions(spec.shell_env)),
        }
    }

    /// The compatibility section, where the launch reads a source. `given`: what of the source
    /// goes to Codex as its own.
    pub fn compatibility(&self, given: GivenNatively) -> Option<String> {
        self.spec
            .compatibility_source(AgentId::CLAUDE)
            .map(|source| {
                source.instructions_beside(AgentId::CODEX.label(), self.spec.shell_env, given)
            })
    }

    /// The instructions for `options`, with `parts` where it says.
    pub fn text(&self, options: &RoleOptions<'_>, given: GivenNatively, parts: Parts) -> String {
        let mut options = *options;
        match parts {
            Parts::Whole => {}
            Parts::InContext => options.memory_enabled = false,
            Parts::Cut => options.memory_unlisted = true,
        }
        let mut text = role_description(
            self.spec.kind,
            self.spec.owner.as_ref(),
            AgentId::CODEX,
            &options,
        );
        if given.skills
            || self
                .spec
                .extensions
                .skills
                .iter()
                .any(|skill| skill.plugin.is_some())
        {
            text.push_str("\n\nPlugin skills are listed as `plugin:skill` where possible. When a plugin skill refers to another skill by its short name, look for it under the same plugin prefix first. Use the name and path in the available skills list.");
        }
        let beside = match parts {
            Parts::Whole => self.compatibility(given),
            Parts::InContext => None,
            Parts::Cut => self.source_rules.clone(),
        };
        if let Some(beside) = beside {
            text.push_str("\n\n");
            text.push_str(&beside);
        }
        text
    }

    /// Gives `args` the instructions for `options`, their skill index shortened for as long as
    /// `args` leave less than [`COMMAND_LINE_ROOM`] of the command line and it has more to give;
    /// the instructions given.
    pub fn fit(
        &self,
        args: &mut [String],
        mut options: RoleOptions<'_>,
        given: GivenNatively,
        parts: Parts,
    ) -> String {
        loop {
            let text = self.text(&options, given, parts);
            replace_instructions(args, &text);
            let room = options.skill_index_room.unwrap_or(SKILL_INDEX_LIMIT);
            if fits_beside(args, COMMAND_LINE_ROOM) || options.skills.is_empty() || room == 0 {
                return text;
            }
            options.skill_index_room = Some(room.saturating_sub(SKILL_INDEX_STEP));
        }
    }
}
