//! The assignment rules of the extension library's packages: which sessions a package reaches. A
//! package has zero or more rules, and reaches a session when any of them matches it; a package
//! with none reaches no session. A rule is matched at every launch, so a change reaches new and
//! restarted sessions only. Clients read a package's rules with `get_extension_rules` and replace
//! them with `set_extension_rules`; every client hears of a change from an `extension_rules`
//! broadcast. The rules are the store's `extension_rules`; resolving them at a launch is
//! `crate::extensions::launch`.

use serde::{Deserialize, Serialize};

use super::{error_code, AgentId, CodedError, SessionKind};

/// The most rules one package has.
pub const EXTENSION_MAX_RULES: usize = 32;

/// Which kind of session a rule matches.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExtensionSessionKinds {
    /// Console sessions only.
    Console,
    /// Project sessions only.
    Project,
    /// Console and project sessions.
    Both,
}

impl ExtensionSessionKinds {
    /// Whether a session of `kind` is one of these.
    pub fn matches(self, kind: SessionKind) -> bool {
        matches!(
            (self, kind),
            (Self::Both, _)
                | (Self::Console, SessionKind::Console)
                | (Self::Project, SessionKind::Project)
        )
    }
}

/// One assignment rule of a package: the sessions it reaches, in three dimensions.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionRule {
    /// The consoles whose sessions the rule matches, so that the package stays invisible to every
    /// other console; absent for every console. A list names each console once and is never
    /// empty. A console is taken out of the rule when it is deleted, and the rule goes with its
    /// last one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub console_ids: Option<Vec<String>>,
    /// The kind of session the rule matches.
    pub session_kinds: ExtensionSessionKinds,
    /// The agents whose sessions the rule matches; absent for every agent. An empty list matches
    /// none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub agents: Option<Vec<AgentId>>,
}

impl ExtensionRule {
    /// Whether the rule matches a session of `kind` and `agent` in the console `console_id`.
    pub fn matches(&self, console_id: &str, kind: SessionKind, agent: AgentId) -> bool {
        self.console_ids
            .as_ref()
            .is_none_or(|own| own.iter().any(|own| own == console_id))
            && self.session_kinds.matches(kind)
            && self
                .agents
                .as_ref()
                .is_none_or(|agents| agents.contains(&agent))
    }

    /// The rule with each of its consoles named once, in the order they were first named. Refused
    /// with `field_required` (`field` `console_ids`) when it names an empty list, since a rule for
    /// no console matches nothing.
    pub fn checked_consoles(mut self) -> anyhow::Result<Self> {
        if let Some(consoles) = &mut self.console_ids {
            if consoles.is_empty() {
                return Err(CodedError::raised(
                    error_code::FIELD_REQUIRED,
                    "a rule that names consoles names at least one; leave `console_ids` out for \
                     every console",
                    &[("field", "console_ids")],
                ));
            }
            let mut seen = std::collections::HashSet::new();
            consoles.retain(|console| seen.insert(console.clone()));
        }
        Ok(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{Event, RequestBody};

    #[test]
    fn the_requests_read_as_the_protocol_names_them() {
        let body: RequestBody =
            serde_json::from_str(r#"{"type":"get_extension_rules","extension":"e"}"#).unwrap();
        assert!(matches!(body, RequestBody::GetExtensionRules { extension } if extension == "e"));
        let agent = AgentId::ALL
            .into_iter()
            .find(|agent| *agent != AgentId::TEST)
            .expect("a registered provider beside the test one");
        let body: RequestBody = serde_json::from_str(&format!(
            r#"{{"type":"set_extension_rules","extension":"e","rules":[
                {{"session_kinds":"both"}},
                {{"console_ids":["c1","c2"],"session_kinds":"project","agents":["{}"]}}
            ]}}"#,
            agent.wire_name()
        ))
        .unwrap();
        let RequestBody::SetExtensionRules {
            extension,
            rules,
            base_revision,
        } = body
        else {
            panic!("{body:?}");
        };
        assert_eq!(extension, "e");
        assert_eq!(base_revision, None);
        assert_eq!(
            rules,
            vec![
                ExtensionRule {
                    console_ids: None,
                    session_kinds: ExtensionSessionKinds::Both,
                    agents: None,
                },
                ExtensionRule {
                    console_ids: Some(vec!["c1".to_string(), "c2".to_string()]),
                    session_kinds: ExtensionSessionKinds::Project,
                    agents: Some(vec![agent]),
                },
            ]
        );
        let body: RequestBody = serde_json::from_str(
            r#"{"type":"set_extension_rules","extension":"e","rules":[],"base_revision":3}"#,
        )
        .unwrap();
        assert!(matches!(
            body,
            RequestBody::SetExtensionRules {
                base_revision: Some(3),
                ..
            }
        ));
    }

    #[test]
    fn a_rule_is_written_without_its_absent_fields() {
        let json = serde_json::to_value(Event::ExtensionRules {
            id: None,
            extension: "e".to_string(),
            rules: vec![ExtensionRule {
                console_ids: None,
                session_kinds: ExtensionSessionKinds::Console,
                agents: None,
            }],
            revision: 2,
            max_rules: EXTENSION_MAX_RULES,
        })
        .unwrap();
        assert_eq!(json["type"], "extension_rules");
        assert_eq!(json["revision"], 2);
        assert_eq!(json["max_rules"], EXTENSION_MAX_RULES);
        assert_eq!(
            json["rules"][0],
            serde_json::json!({"session_kinds": "console"})
        );
    }

    /// A rule names each console once, keeping the order they were first named, and a list with no
    /// console is refused.
    #[test]
    fn a_rule_names_each_console_once_and_never_none() {
        let rule = |consoles: &[&str]| ExtensionRule {
            console_ids: Some(consoles.iter().map(|id| id.to_string()).collect()),
            session_kinds: ExtensionSessionKinds::Both,
            agents: None,
        };
        let distinct = rule(&["b", "a", "b", "c", "a"]).checked_consoles().unwrap();
        assert_eq!(distinct, rule(&["b", "a", "c"]));
        let every = ExtensionRule {
            console_ids: None,
            ..distinct
        };
        assert_eq!(every.clone().checked_consoles().unwrap(), every);
        let error = rule(&[]).checked_consoles().unwrap_err();
        assert_eq!(
            crate::test_support::code_of(&error),
            error_code::FIELD_REQUIRED
        );
        assert!(error.to_string().contains("`console_ids`"), "{error}");
    }

    /// A rule matches by all three dimensions at once: its console (or every console), its kind of
    /// session, and its agents (or every agent).
    #[test]
    fn a_rule_matches_by_console_session_kind_and_agent() {
        let every = ExtensionRule {
            console_ids: None,
            session_kinds: ExtensionSessionKinds::Both,
            agents: None,
        };
        assert!(every.matches("c1", SessionKind::Console, AgentId::TEST));
        assert!(every.matches("c2", SessionKind::Project, AgentId::TEST));

        let one_console = ExtensionRule {
            console_ids: Some(vec!["c1".to_string()]),
            ..every.clone()
        };
        assert!(one_console.matches("c1", SessionKind::Project, AgentId::TEST));
        assert!(!one_console.matches("c2", SessionKind::Project, AgentId::TEST));
        let two_consoles = ExtensionRule {
            console_ids: Some(vec!["c1".to_string(), "c2".to_string()]),
            ..every.clone()
        };
        assert!(two_consoles.matches("c1", SessionKind::Project, AgentId::TEST));
        assert!(two_consoles.matches("c2", SessionKind::Project, AgentId::TEST));
        assert!(!two_consoles.matches("c3", SessionKind::Project, AgentId::TEST));

        let projects = ExtensionRule {
            session_kinds: ExtensionSessionKinds::Project,
            ..every.clone()
        };
        assert!(projects.matches("c1", SessionKind::Project, AgentId::TEST));
        assert!(!projects.matches("c1", SessionKind::Console, AgentId::TEST));
        let consoles = ExtensionRule {
            session_kinds: ExtensionSessionKinds::Console,
            ..every.clone()
        };
        assert!(consoles.matches("c1", SessionKind::Console, AgentId::TEST));
        assert!(!consoles.matches("c1", SessionKind::Project, AgentId::TEST));

        let other = AgentId::ALL
            .into_iter()
            .find(|agent| *agent != AgentId::TEST)
            .expect("a registered provider beside the test one");
        let some_agents = ExtensionRule {
            agents: Some(vec![other]),
            ..every.clone()
        };
        assert!(some_agents.matches("c1", SessionKind::Console, other));
        assert!(!some_agents.matches("c1", SessionKind::Console, AgentId::TEST));
        let no_agent = ExtensionRule {
            agents: Some(Vec::new()),
            ..every
        };
        assert!(!no_agent.matches("c1", SessionKind::Console, other));
    }
}
