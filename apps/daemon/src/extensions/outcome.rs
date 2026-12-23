//! What came of giving a session the skills and agents its launch had for it: the skills the session's
//! agent took, where it is asked and can refuse some, what was left out and why, and the agents given
//! on another model than theirs. Neutral, so that whatever agent answered,
//! the skills a client lists and the notice of what was left out are made from it alike.

use crate::protocol::{Notice, SessionSkill, SkipReason, SkippedItem};

/// The outcome of one launch.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GivenExtensions {
    /// The skills the agent has, named as the user invokes them.
    pub skills: Vec<SessionSkill>,
    /// What was left out.
    pub skipped: Vec<SkippedItem>,
    /// The agents that were given, but run on the model of the agent that starts them, as none could be
    /// matched to the one they ask for.
    pub on_starters_model: Vec<UnmatchedModel>,
}

/// An agent whose model could not be matched to one of the session's agent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnmatchedModel {
    /// The agent's name.
    pub agent: String,
    /// The model it asks for, as its definition names it.
    pub model: String,
}

impl GivenExtensions {
    /// The outcome of a launch: what the agent's own server took of what it was offered (`taken`,
    /// `None` where none ran or it took none), then what the plan gave by itself (`planned`).
    pub fn of_launch(planned: Option<Self>, taken: Option<Self>) -> Self {
        let mut all = taken.unwrap_or_default();
        let planned = planned.unwrap_or_default();
        all.skills.extend(planned.skills);
        all.skipped.extend(planned.skipped);
        all.on_starters_model.extend(planned.on_starters_model);
        all.forget_kept_that_was_left_out();
        all
    }

    /// An item that came first for its name may have been left out after another was for having it: that
    /// other is then no longer told of it as the one in use.
    fn forget_kept_that_was_left_out(&mut self) {
        let left_out: Vec<SkippedItem> = self
            .skipped
            .iter()
            .filter(|item| item.reason != SkipReason::NameRepeated)
            .cloned()
            .collect();
        for item in &mut self.skipped {
            let is_it = |other: &SkippedItem| {
                other.kind == item.kind
                    && other.name.to_lowercase() == item.name.to_lowercase()
                    && other.source == item.kept
            };
            if item.kept.is_some() && left_out.iter().any(is_it) {
                item.kept = None;
            }
        }
    }

    /// Logs the outcome for session `session`, where there is any.
    pub fn log(&self, session: &str) {
        if *self == Self::default() {
            return;
        }
        tracing::info!(session = %session, skills = self.skills.len(), skipped = self.skipped.len(), "the agent was given the launch's skills and agents");
        for unmatched in &self.on_starters_model {
            tracing::warn!(session = %session, agent = %unmatched.agent, model = %unmatched.model, "an agent runs on its starter's model, as none could be matched to its own");
        }
        for item in &self.skipped {
            tracing::warn!(session = %session, kind = ?item.kind, name = %item.name, reason = ?item.reason, detail = item.detail.as_deref(), source = ?item.source, kept = ?item.kept, "left out of the session");
        }
    }

    /// The standing notices for a session of the agent named `agent`: of the agents running on their
    /// starter's model, then of what was left out, the greater loss, as a client puts the newest
    /// first; none where there is nothing to tell.
    pub fn notices(&self, agent: &str) -> Vec<Notice> {
        let skipped =
            (!self.skipped.is_empty()).then(|| Notice::items_skipped(agent, self.skipped.clone()));
        let unmatched = (!self.on_starters_model.is_empty()).then(|| {
            let agents: Vec<String> = self
                .on_starters_model
                .iter()
                .map(|unmatched| format!("{} ({})", unmatched.agent, unmatched.model))
                .collect();
            Notice::agent_models_unmatched(agent, &agents.join(", "))
        });
        unmatched.into_iter().chain(skipped).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{notice_code, ItemPlace, ItemSource, SkippedItemKind};

    /// The notice stands, carries each item left out with its reason, and says them in English for
    /// a client that does not know the code; with nothing left out there is none.
    #[test]
    fn a_notice_is_raised_only_when_something_was_left_out() {
        let mut given = GivenExtensions::default();
        assert!(given.notices("Codex").is_empty());
        given.skipped = vec![
            SkippedItem::new(SkippedItemKind::Skill, "taken", SkipReason::NameTaken),
            SkippedItem::new(SkippedItemKind::Skill, "mute", SkipReason::NotAccepted)
                .saying(Some("missing description".to_string())),
        ];
        let notice = given.notices("Codex").remove(0);
        assert_eq!(notice.code, notice_code::ITEMS_SKIPPED);
        assert!(notice.standing);
        assert_eq!(notice.params["agent"], "Codex");
        let kept = notice.kept_at(7);
        assert_eq!(kept.skipped, given.skipped);
        assert_eq!(
            kept.message,
            "This session runs without some of what it was to be given: taken (the agent or \
             the project has one of that name), mute (the agent did not accept it: missing description)."
        );
    }

    /// Agents given on their starter's model are told of apart from what was left out, each with the
    /// model it asks for.
    #[test]
    fn agents_on_their_starters_model_have_a_notice_of_their_own() {
        let unmatched = |agent: &str, model: &str| UnmatchedModel {
            agent: agent.to_string(),
            model: model.to_string(),
        };
        let given = GivenExtensions {
            on_starters_model: vec![unmatched("reviewer", "opus"), unmatched("kit:x", "gpt-4")],
            ..Default::default()
        };
        let notices = given.notices("Codex");
        assert_eq!(notices.len(), 1);
        assert_eq!(notices[0].code, notice_code::AGENT_MODELS_UNMATCHED);
        assert!(notices[0].standing && notices[0].skipped.is_empty());
        assert_eq!(notices[0].params["agent"], "Codex");
        assert_eq!(
            notices[0].params["agents"],
            "reviewer (opus), kit:x (gpt-4)"
        );
    }
    /// What the agent's server took and left out, and what the plan did, make one outcome, whichever of
    /// them there is: the session's skills are the server's, and one notice tells of all left out.
    #[test]
    fn a_launchs_outcome_is_the_servers_and_the_plans_in_one() {
        let skipped =
            |name: &str| SkippedItem::new(SkippedItemKind::Skill, name, SkipReason::NameTaken);
        let taken = GivenExtensions {
            skills: vec![SessionSkill {
                name: "lint".to_string(),
                description: None,
            }],
            skipped: vec![skipped("from-server")],
            ..Default::default()
        };
        let planned = GivenExtensions {
            skipped: vec![skipped("from-plan")],
            ..Default::default()
        };
        let both = GivenExtensions::of_launch(Some(planned.clone()), Some(taken.clone()));
        assert_eq!(both.skills, taken.skills);
        let notices = both.notices("Codex");
        assert_eq!(notices.len(), 1);
        let names: Vec<_> = notices[0].skipped.iter().map(|item| &item.name).collect();
        assert_eq!(names, ["from-server", "from-plan"]);

        let of = GivenExtensions::of_launch;
        assert_eq!(of(Some(planned.clone()), None), planned);
        assert_eq!(of(None, Some(taken.clone())), taken);
        let none = of(None, None);
        assert!(none.skills.is_empty() && none.notices("Codex").is_empty());
    }

    /// What was left out comes last, the newest, and a long list is cut, saying how many more there
    /// are.
    #[test]
    fn what_was_left_out_is_raised_last_and_its_list_is_bounded() {
        let item = |n: usize| {
            SkippedItem::new(
                SkippedItemKind::Command,
                format!("c{n}"),
                SkipReason::Unreadable,
            )
        };
        let given = GivenExtensions {
            skipped: (0..53).map(item).collect(),
            on_starters_model: vec![UnmatchedModel {
                agent: "a".to_string(),
                model: "m".to_string(),
            }],
            ..Default::default()
        };
        let notices = given.notices("Codex");
        let codes: Vec<_> = notices.iter().map(|notice| notice.code).collect();
        let expected = [
            notice_code::AGENT_MODELS_UNMATCHED,
            notice_code::ITEMS_SKIPPED,
        ];
        assert_eq!(codes, expected);
        assert_eq!(notices[1].skipped, given.skipped[..50]);
        assert_eq!(notices[1].params["more"], "3");
        assert_eq!(notices[1].params["count"], "53");
        assert!(notices[1].message.ends_with(", and 3 more."));
    }

    /// The notice says how many were left out and of which kind all of them are, those beyond the
    /// ones it lists included, or that they are of several.
    #[test]
    fn the_notice_names_the_kind_and_count_of_all_that_was_left_out() {
        use SkippedItemKind::{Agent, Command, Skill};
        let mut one_beyond_the_listed = vec![Skill; 50];
        one_beyond_the_listed.push(Agent);
        let cases = [
            (vec![Skill], "skill", "1"),
            (vec![Agent, Agent], "agent", "2"),
            (vec![Command, Command], "command", "2"),
            (vec![Skill, Command], "mixed", "2"),
            (one_beyond_the_listed, "mixed", "51"),
        ];
        for (kinds, kind, count) in cases {
            let skipped = kinds
                .into_iter()
                .map(|kind| SkippedItem::new(kind, "x", SkipReason::Unreadable))
                .collect();
            let notice = Notice::items_skipped("Codex", skipped);
            assert_eq!(notice.params["kind"], kind);
            assert_eq!(notice.params["count"], count, "{kind}");
        }
    }

    /// An item given the name of another is told of that other as in use only while it was not left
    /// out itself: the same item is one of its kind, its name whatever the case, and its source.
    #[test]
    fn an_item_that_was_left_out_after_all_is_not_told_of_as_the_one_in_use() {
        use SkippedItemKind::{Command, Skill};
        let from = |plugin: &str| ItemSource::library(Some(plugin.to_string()));
        let repeated = |name: &str, source: &str, kept: &str| {
            SkippedItem::new(Skill, name, SkipReason::NameRepeated)
                .of(from(source))
                .beside(Some(from(kept)))
        };
        let refused = |kind, name: &str, source: &str| {
            SkippedItem::new(kind, name, SkipReason::NotAccepted).of(from(source))
        };
        let project = ItemSource {
            place: ItemPlace::Project,
            agent: Some("Codex".to_string()),
            plugin: None,
        };
        let planned = GivenExtensions {
            skipped: vec![
                repeated("Lint", "b", "a"),
                repeated("other-kind", "b", "a"),
                repeated("other-source", "b", "a"),
                // Left out for its name alone, as the one it repeats is in use.
                repeated("twice", "a", "a"),
                repeated("twice", "b", "a"),
                SkippedItem::new(Skill, "elsewhere", SkipReason::NameRepeated)
                    .beside(Some(project.clone())),
            ],
            ..Default::default()
        };
        let taken = GivenExtensions {
            skipped: vec![
                refused(Skill, "lint", "a"),
                refused(Command, "other-kind", "a"),
                refused(Skill, "other-source", "c"),
                refused(Skill, "elsewhere", "a"),
            ],
            ..Default::default()
        };
        let all = GivenExtensions::of_launch(Some(planned), Some(taken));
        let kept: Vec<_> = all
            .skipped
            .into_iter()
            .filter(|item| item.reason == SkipReason::NameRepeated)
            .map(|item| (item.name, item.kept))
            .collect();
        let named = |name: &str, kept| (name.to_string(), kept);
        assert_eq!(
            kept,
            [
                named("Lint", None),
                named("other-kind", Some(from("a"))),
                named("other-source", Some(from("a"))),
                named("twice", Some(from("a"))),
                named("twice", Some(from("a"))),
                named("elsewhere", Some(project)),
            ]
        );
    }
}
