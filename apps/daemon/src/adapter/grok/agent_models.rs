//! What an agent another agent's definition describes runs on in Grok Build: the model the user chose
//! for its tier, and an effort that model takes.
//!
//! Grok's models are versions of one family (`grok-<version>`), at times with a faster variant
//! (`grok-<version>-…fast`), so a tier has no family of its own to be matched to: the settings offer
//! the newest of either. Grok runs an agent whose model it does not know on that of whoever starts it,
//! silently, and sends an effort on to a model that does not list it (1.0.92, measured), so both are
//! checked here against the catalogue Grok caches.

use std::path::{Path, PathBuf};

use super::models::{cached, GROK_EFFORTS};
use super::query_home;
use crate::adapter::account_cli::BackgroundRun;
use crate::adapter::agent_choice::{nearest_effort, Chosen};
use crate::adapter::{AgentDefinition, LaunchSpec, ModelTier, RequestedModel};
use crate::protocol::{AgentId, AgentModel};
use crate::providers::{grok, AGENT_MODEL_PARENT};

/// The ids of Grok's own models start with this.
const OWN_MODEL: &str = "grok-";

/// The models the launch's account offers, with the one the session itself starts on.
pub(super) struct Models {
    /// Empty where Grok has cached none.
    offered: Vec<AgentModel>,
    session_model: Option<String>,
}

impl Models {
    /// Read from the catalogue Grok cached when Octoboard last listed the account's models, else in
    /// the account's own home: asking Grok would start a process on every launch.
    /// `configured_model` is the default model of the session's configuration.
    pub(super) fn of(
        spec: &LaunchSpec<'_>,
        source_home: &Path,
        configured_model: Option<String>,
    ) -> Self {
        let listed = query_home::dir_for(spec.run_homes, BackgroundRun::ModelListing, source_home);
        let homes: [PathBuf; 2] = [listed, source_home.to_path_buf()];
        Self {
            offered: homes
                .iter()
                .map(|home| cached(home))
                .find(|models| !models.is_empty())
                .unwrap_or_default(),
            session_model: spec.model.map(str::to_string).or(configured_model),
        }
    }

    /// What `agent` runs on; `pinned` is the model the user's own configuration gives it, which stays.
    pub(super) fn choose(
        &self,
        agent: &AgentDefinition,
        spec: &LaunchSpec<'_>,
        pinned: Option<&str>,
    ) -> Chosen {
        let (model, unmatched) = match &agent.model {
            _ if pinned.is_some() => (None, None),
            RequestedModel::Inherited => (None, None),
            RequestedModel::Unknown(named) if self.is_own(named) => (Some(named.clone()), None),
            RequestedModel::Unknown(named) => (None, Some(named.clone())),
            RequestedModel::Tier { tier, named } => {
                match spec.settings.choice(model_setting(agent.source, *tier)) {
                    // The user's own choice, which there is nothing to tell of.
                    None | Some(AGENT_MODEL_PARENT) => (None, None),
                    Some(choice) => match self.newest(choice == "fast") {
                        Some(model) => (Some(model.id.clone()), None),
                        None => (None, Some(named.clone())),
                    },
                }
            }
        };
        let runs_on = pinned
            .or(model.as_deref())
            .or(self.session_model.as_deref());
        let effort = agent
            .effort
            .as_deref()
            .and_then(|effort| self.effort_on(runs_on, effort));
        Chosen {
            model,
            effort,
            unmatched,
        }
    }

    /// Whether `named` is a model of Grok's: an offered one, or where none is known, one named so.
    fn is_own(&self, named: &str) -> bool {
        if self.offered.is_empty() {
            named.starts_with(OWN_MODEL)
        } else {
            self.offered.iter().any(|model| model.id == named)
        }
    }

    /// The offered model of the highest version, of the faster variants or of the others.
    fn newest(&self, fast: bool) -> Option<&AgentModel> {
        self.offered
            .iter()
            .filter_map(|model| Some((version(&model.id, fast)?, model)))
            .max_by(|(a, _), (b, _)| a.cmp(b))
            .map(|(_, model)| model)
    }

    /// The effort the model `id` takes that is nearest to `wanted`, the lower of two as near; `None`
    /// for an effort that is none, or a model that takes none. A model that is not known is taken to
    /// have the efforts Grok Build itself accepts.
    fn effort_on(&self, id: Option<&str>, wanted: &str) -> Option<String> {
        let known = id.and_then(|id| self.offered.iter().find(|model| model.id == id));
        let taken: Vec<&str> = match known {
            Some(model) => model.efforts.iter().map(String::as_str).collect(),
            None => GROK_EFFORTS.to_vec(),
        };
        nearest_effort(taken, wanted)
    }
}

/// The version of the model `id`, number by number, where it is a faster variant (`fast`) or is not;
/// `None` for any other variant too.
fn version(id: &str, fast: bool) -> Option<Vec<u64>> {
    let rest = id.strip_prefix(OWN_MODEL)?;
    let (version, variant) = rest.split_once('-').unwrap_or((rest, ""));
    let wanted = if fast {
        variant.rsplit('-').next() == Some("fast")
    } else {
        variant.is_empty()
    };
    if !wanted {
        return None;
    }
    version.split('.').map(|part| part.parse().ok()).collect()
}

/// The setting saying what an agent written for `source` that names a model of `tier` runs on.
fn model_setting(source: AgentId, tier: ModelTier) -> &'static str {
    let of_codex = source == AgentId::CODEX;
    match tier {
        ModelTier::Light if of_codex => grok::AGENT_MODEL_LUNA,
        ModelTier::Everyday if of_codex => grok::AGENT_MODEL_TERRA,
        ModelTier::Strong if of_codex => grok::AGENT_MODEL_SOL,
        ModelTier::Strongest if of_codex => grok::AGENT_MODEL_ASTRA,
        ModelTier::Light => grok::AGENT_MODEL_HAIKU,
        ModelTier::Everyday => grok::AGENT_MODEL_SONNET,
        ModelTier::Strong => grok::AGENT_MODEL_OPUS,
        ModelTier::Strongest => grok::AGENT_MODEL_FABLE,
    }
}

#[cfg(test)]
mod tests;
