//! An agent defined in one agent's configuration, described so that another agent can be given it: what
//! the source's adapter reads out of its own format and the consumer's writes in its own. Neither
//! knows the other's files.

use std::path::PathBuf;

use super::{ConfigLevel, Hindrance};
use crate::protocol::{AgentId, ItemSource, SkipReason, SkippedItem, SkippedItemKind};

/// One agent another can start for a task.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentDefinition {
    /// The name the source's agent starts it by, a plugin's with the plugin's name before it.
    pub name: String,
    /// When to start it. Never empty.
    pub description: String,
    /// Its own instructions; may be empty.
    pub instructions: String,
    pub model: RequestedModel,
    /// The reasoning effort it is to run at, as the source spells it.
    pub effort: Option<String>,
    /// The only tools it may use, as the source names them; `None` where it is not limited to any.
    pub allowed_tools: Option<Vec<String>>,
    /// The tools it may not use, as the source names them.
    pub disallowed_tools: Vec<String>,
    /// It is to look and plan, and to change nothing.
    pub read_only: bool,
    /// It is to run no command.
    pub no_commands: bool,
    /// What else it is limited to, each a sentence to the agent that names no tool.
    pub own_limits: Vec<String>,
    /// It sets hooks of its own, in its [`Self::file`].
    pub own_hooks: bool,
    /// The skills it is to have read before it starts, by name.
    pub skills: Vec<String>,
    pub origin: ConfigLevel,
    /// The agent whose format it is written in, whose tools and hooks its fields name.
    pub source: AgentId,
    /// The file that defines it.
    pub file: PathBuf,
    /// Why its file was not read: it then has a name after its file, and nothing else.
    pub not_read: Option<Hindrance>,
}

/// Which of a definition's limits and requests its consumer sees to by itself for the agent at hand,
/// so that they need no words; by default none.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Upheld {
    pub allowed_tools: bool,
    pub disallowed_tools: bool,
    pub read_only: bool,
    pub no_commands: bool,
    pub own_hooks: bool,
    pub skills: bool,
}

impl AgentDefinition {
    /// Where it comes from, as the user is told.
    pub fn told_source(&self) -> ItemSource {
        self.origin.source(self.source)
    }

    /// It as left out of a session for `reason`.
    pub fn skipped(&self, reason: SkipReason) -> SkippedItem {
        SkippedItem::new(SkippedItemKind::Agent, self.name.as_str(), reason).of(self.told_source())
    }

    /// What the definition limits the agent to and asks of it beside its own instructions, in words,
    /// for `consumer`, whose tools go by other names and which enforces none of it but what is
    /// `upheld`; `None` where there is nothing to say.
    pub fn limits(&self, consumer: AgentId, upheld: Upheld) -> Option<String> {
        let source = self.source.label();
        let consumer = consumer.label();
        let mut limits = Vec::new();
        let allowed = self.allowed_tools.as_ref();
        if let Some(allowed) = allowed.filter(|_| !upheld.allowed_tools) {
            limits.push(if allowed.is_empty() {
                "Use no tools at all.".to_string()
            } else {
                format!(
                    "You may do only what these tools of {source} do: {}. Do nothing else, by \
                     whatever tool; where none of them changes files, change none.",
                    listed(allowed)
                )
            });
        }
        if !self.disallowed_tools.is_empty() && !upheld.disallowed_tools {
            limits.push(format!(
                "Do not do what these tools of {source} do: {}.",
                listed(&self.disallowed_tools)
            ));
        }
        if self.read_only && !upheld.read_only {
            limits.push("Only read and plan: change no file and no other state.".to_string());
        }
        if self.no_commands && !upheld.no_commands {
            limits.push("Run no command, in a shell or otherwise.".to_string());
        }
        limits.extend(self.own_limits.iter().cloned());
        if !limits.is_empty() {
            let shell = if self.no_commands {
                ""
            } else {
                " Using the shell only to do what is allowed, such as reading and searching files, is \
                 within them."
            };
            limits.push(format!(
                "These limits go by what an operation does, not by the name of a tool: {consumer} \
                 does not enforce them, and an operation they rule out stays ruled out when a shell \
                 command would do it.{shell} If the task cannot be done within them, say so in your \
                 result."
            ));
        }
        if self.own_hooks && !upheld.own_hooks {
            limits.push(format!(
                "Your definition, `{}`, sets hooks of {source}, which do not run in {consumer}. \
                 Read them there before you start, and do not do what one of them would block.",
                self.file.display()
            ));
        }
        if !self.skills.is_empty() && !upheld.skills {
            limits.push(format!(
                "Before you start, read these skills in full and follow them: {}. If you cannot \
                 find one, say so in your result.",
                listed(&self.skills)
            ));
        }
        (!limits.is_empty()).then(|| limits.join("\n\n"))
    }
}

fn listed(names: &[String]) -> String {
    let names: Vec<String> = names.iter().map(|name| format!("`{name}`")).collect();
    names.join(", ")
}

/// The model a definition asks for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RequestedModel {
    /// That of the agent that starts it.
    Inherited,
    /// One of a tier, as `named` in the definition.
    Tier { tier: ModelTier, named: String },
    /// One whose tier is not known, as named in the definition.
    Unknown(String),
}

/// Which of its own agent's kinds of model a definition names, by what each may do and cost, the
/// least first. Which models make up a tier is the source's to say, and what an agent of a tier runs
/// on the consumer's: the same tier of two agents need not be alike.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum ModelTier {
    Light,
    Everyday,
    Strong,
    Strongest,
}

/// What one of the tools a definition names does, for a consumer that limits its agent's tools by
/// itself (`CompatibilitySource::tool`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NamedTool {
    pub kind: ToolKind,
    /// The definition means everything such a tool does; `false` where it means a part only, such as
    /// some commands or files of one format.
    pub whole: bool,
}

/// The kinds of tool the agents have in common, by what a tool does.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ToolKind {
    Read,
    /// Finds files by name.
    FindFiles,
    /// Finds text in files.
    SearchFiles,
    /// Changes or writes files.
    Edit,
    Command,
    FetchPage,
    SearchWeb,
    /// Starts another agent.
    StartAgent,
    Skill,
    /// Keeps the agent's list of what is to be done.
    TaskList,
    /// One of an MCP server, or, without `tool`, all of them.
    Mcp {
        server: String,
        tool: Option<String>,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    fn definition() -> AgentDefinition {
        AgentDefinition {
            name: "a".to_string(),
            description: "D".to_string(),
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
            file: PathBuf::from("/agents/a.md"),
            not_read: None,
        }
    }

    /// A definition's restrictions are said in words, with what they mean for a shell; one that has
    /// none says nothing.
    #[test]
    fn limits_are_said_in_words() {
        assert_eq!(definition().limits(AgentId::CODEX, Upheld::default()), None);
        let limited = AgentDefinition {
            allowed_tools: Some(vec!["Read".to_string(), "Grep".to_string()]),
            disallowed_tools: vec!["Write".to_string()],
            ..definition()
        };
        let text = limited.limits(AgentId::CODEX, Upheld::default()).unwrap();
        assert!(text.contains("only what these tools of Claude Code do: `Read`, `Grep`"));
        assert!(text.contains("Do not do what these tools of Claude Code do: `Write`"));
        assert!(text.contains("Codex does not enforce them") && text.contains("shell"));

        let none = AgentDefinition {
            allowed_tools: Some(Vec::new()),
            ..definition()
        };
        assert!(none
            .limits(AgentId::CODEX, Upheld::default())
            .unwrap()
            .starts_with("Use no tools"));

        let asking = AgentDefinition {
            own_hooks: true,
            skills: vec!["lint".to_string()],
            ..definition()
        };
        let text = asking.limits(AgentId::CODEX, Upheld::default()).unwrap();
        assert!(text.contains("`/agents/a.md`") && text.contains("`lint`"));
        assert!(!text.contains("These limits"));
    }

    /// What the consumer sees to by itself is not said; the rest is, and nothing at all once
    /// everything is seen to.
    #[test]
    fn what_the_consumer_upholds_needs_no_words() {
        let limited = AgentDefinition {
            allowed_tools: Some(vec!["Read".to_string()]),
            disallowed_tools: vec!["Write".to_string()],
            read_only: true,
            no_commands: true,
            own_hooks: true,
            skills: vec!["lint".to_string()],
            ..definition()
        };
        let some = Upheld {
            allowed_tools: true,
            read_only: true,
            own_hooks: true,
            ..Upheld::default()
        };
        let text = limited.limits(AgentId::GROK, some).unwrap();
        assert!(!text.contains("`Read`") && !text.contains("Only read") && !text.contains("hooks"));
        assert!(text.contains("`Write`") && text.contains("Run no command"));
        assert!(text.contains("Grok Build does not enforce them") && text.contains("`lint`"));
        let all = Upheld {
            disallowed_tools: true,
            no_commands: true,
            skills: true,
            ..some
        };
        assert_eq!(limited.limits(AgentId::GROK, all), None);
    }
}
