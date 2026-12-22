//! What an agent another agent's definition describes runs on in Codex: the model of the family the
//! user chose for its tier, and an effort that model takes.

use std::path::Path;

use super::models::{cached_models, CachedModel};
use super::role_sources::Layer;
use crate::adapter::agent_choice::{nearest_effort, Chosen};
use crate::adapter::{AgentDefinition, LaunchSpec, ModelTier, RequestedModel};
use crate::providers::{codex, ProviderSettings, AGENT_MODEL_PARENT};

/// The models the launch's account offers, with what the session itself starts on.
pub(super) struct Models {
    /// Empty where Codex has cached none.
    offered: Vec<CachedModel>,
    session_model: Option<String>,
    session_effort: Option<String>,
}

impl Models {
    /// Read from the cache Codex keeps in its home: asking Codex would start a process on every
    /// launch. What the launch does not set is what the nearest of `layers` that Codex trusts sets.
    pub(super) fn of(spec: &LaunchSpec<'_>, home: &Path, layers: &[Layer]) -> Self {
        let configured = |key: &str| {
            let mut nearest_first = layers.iter().rev().filter(|layer| layer.trusted);
            nearest_first.find_map(|layer| layer.setting(key))
        };
        Self {
            offered: cached_models(home),
            session_model: spec
                .model
                .map(str::to_string)
                .or_else(|| configured("model")),
            session_effort: spec
                .effort
                .map(str::to_string)
                .or_else(|| configured("model_reasoning_effort")),
        }
    }

    pub(super) fn choose(&self, agent: &AgentDefinition, settings: &ProviderSettings) -> Chosen {
        let (tier, named) = match &agent.model {
            RequestedModel::Inherited => return self.on_starters_model(agent, None),
            RequestedModel::Unknown(named) => {
                return self.on_starters_model(agent, Some(named.clone()))
            }
            RequestedModel::Tier { tier, named } => (*tier, named),
        };
        let family = settings
            .choice(family_setting(tier))
            .filter(|family| *family != AGENT_MODEL_PARENT);
        // The user's own choice for the tier, which there is nothing to tell of.
        let Some(family) = family else {
            return self.on_starters_model(agent, None);
        };
        match self.newest_of(family) {
            Some(model) => Chosen {
                model: Some(model.id.clone()),
                effort: self.effort_on(model, agent.effort.as_deref()),
                unmatched: None,
            },
            None => self.on_starters_model(agent, Some(named.clone())),
        }
    }

    /// An agent on the model of whoever starts it, with its own effort where that model is known to
    /// take it.
    fn on_starters_model(&self, agent: &AgentDefinition, unmatched: Option<String>) -> Chosen {
        let known = self
            .session_model
            .as_ref()
            .and_then(|id| self.offered.iter().find(|model| model.id == *id));
        let effort = agent.effort.clone().filter(|effort| match known {
            Some(model) => model.takes(effort),
            None => {
                !self.offered.is_empty() && self.offered.iter().all(|model| model.takes(effort))
            }
        });
        Chosen {
            model: None,
            effort,
            unmatched,
        }
    }

    /// The effort to state for an agent on `model` that asks for `wanted`. Without one the starter's
    /// is in effect, and starting the agent is refused where `model` does not take that: so where
    /// some offered model, or the session, runs at an effort this one does not take, one is stated:
    /// the session's if the model takes it, else the nearest to it the model takes, else, with none
    /// known, the model's default.
    fn effort_on(&self, model: &CachedModel, wanted: Option<&str>) -> Option<String> {
        if let Some(wanted) = wanted.filter(|wanted| model.takes(wanted)) {
            return Some(wanted.to_string());
        }
        let any_fits = self
            .offered
            .iter()
            .flat_map(|other| &other.efforts)
            .chain(&self.session_effort)
            .all(|effort| model.takes(effort));
        if any_fits {
            return None;
        }
        match &self.session_effort {
            Some(effort) if model.takes(effort) => Some(effort.clone()),
            Some(effort) => nearest_effort(model.efforts.iter().map(String::as_str), effort)
                .or_else(|| model.default_effort.clone()),
            None => model.default_effort.clone(),
        }
    }

    /// The offered model of `family` with the highest version: its id is `<maker>-<version>-<family>`.
    fn newest_of(&self, family: &str) -> Option<&CachedModel> {
        self.offered
            .iter()
            .filter_map(|model| Some((version_in_family(&model.id, family)?, model)))
            .max_by(|(a, _), (b, _)| a.cmp(b))
            .map(|(_, model)| model)
    }
}

/// The setting saying which family a tier runs on.
fn family_setting(tier: ModelTier) -> &'static str {
    match tier {
        ModelTier::Light => codex::AGENT_MODEL_HAIKU,
        ModelTier::Everyday => codex::AGENT_MODEL_SONNET,
        ModelTier::Strong => codex::AGENT_MODEL_OPUS,
        ModelTier::Strongest => codex::AGENT_MODEL_FABLE,
    }
}

/// The version of the model `id` where it is one of `family`, number by number.
pub(super) fn version_in_family(id: &str, family: &str) -> Option<Vec<u64>> {
    let (_, rest) = id.split_once('-')?;
    let (version, named) = rest.split_once('-')?;
    if named != family {
        return None;
    }
    version.split('.').map(|part| part.parse().ok()).collect()
}

#[cfg(test)]
mod tests;
