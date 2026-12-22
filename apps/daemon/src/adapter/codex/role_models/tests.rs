use std::path::PathBuf;

use super::*;
use crate::adapter::ConfigLevel;
use crate::protocol::AgentId;
use crate::providers::SettingValue;

fn agent(name: &str, model: RequestedModel, effort: Option<&str>) -> AgentDefinition {
    AgentDefinition {
        name: name.to_string(),
        description: format!("Does {name}."),
        instructions: format!("Be {name}."),
        model,
        effort: effort.map(str::to_string),
        allowed_tools: None,
        disallowed_tools: Vec::new(),
        read_only: false,
        no_commands: false,
        own_limits: Vec::new(),
        own_hooks: false,
        skills: Vec::new(),
        origin: ConfigLevel::User,
        source: AgentId::CLAUDE,
        file: PathBuf::from("/a.md"),
        not_read: None,
    }
}

fn tier(tier: ModelTier) -> RequestedModel {
    RequestedModel::Tier {
        tier,
        named: "claude-x".to_string(),
    }
}

fn model(id: &str, efforts: &[&str], default_effort: Option<&str>) -> CachedModel {
    CachedModel {
        id: id.to_string(),
        efforts: efforts.iter().map(|effort| effort.to_string()).collect(),
        default_effort: default_effort.map(str::to_string),
    }
}

fn models(offered: Vec<CachedModel>) -> Models {
    Models {
        offered,
        session_model: None,
        session_effort: None,
    }
}

fn set_family(id: &str, family: &str) -> ProviderSettings {
    ProviderSettings::new([(
        id.to_string(),
        Some(SettingValue::Choice(family.to_string())),
    )])
}

/// Codex's settings as they are until the user chooses.
fn default_settings() -> ProviderSettings {
    let settings = AgentId::CODEX.descriptor().settings;
    ProviderSettings::new(
        settings
            .iter()
            .map(|setting| (setting.id.to_string(), setting.in_effect(None))),
    )
}

/// The highest version is taken by its numbers, whatever order the models come in, and only from
/// the family itself.
#[test]
fn the_newest_model_of_a_family_is_told_by_its_version() {
    let offered = [
        "gpt-6.2-sol",
        "gpt-6.10-sol",
        "gpt-6-sol",
        "gpt-7-solar",
        "gpt-8-terra",
        "codex-sol",
        "gpt-next-sol",
    ];
    let models = models(offered.iter().map(|id| model(id, &[], None)).collect());
    let newest = |family: &str| models.newest_of(family).map(|model| model.id.as_str());
    assert_eq!(newest("sol"), Some("gpt-6.10-sol"));
    assert_eq!(newest("terra"), Some("gpt-8-terra"));
    assert_eq!(newest("luna"), None);
}

/// Each tier runs on the family its setting names; one set to the starter's model says nothing, and
/// a family the account does not offer, or a model of no tier, leaves the starter's model and is told
/// of. No other family steps in.
#[test]
fn a_tier_runs_on_its_family_or_on_the_starters_model() {
    let efforts = &["low", "high"][..];
    let ids = ["gpt-6-luna", "gpt-6-sol", "gpt-6-astra"];
    let models = models(ids.iter().map(|id| model(id, efforts, None)).collect());
    let chosen = |requested, settings: &ProviderSettings| {
        let chosen = models.choose(&agent("a", requested, None), settings);
        (chosen.model, chosen.unmatched)
    };
    let on = |id: &str| (Some(id.to_string()), None);
    let default = default_settings();
    assert_eq!(chosen(tier(ModelTier::Light), &default), on("gpt-6-luna"));
    assert_eq!(chosen(tier(ModelTier::Everyday), &default), on("gpt-6-sol"));
    assert_eq!(chosen(tier(ModelTier::Strong), &default), on("gpt-6-astra"));
    assert_eq!(
        chosen(tier(ModelTier::Strongest), &default),
        on("gpt-6-astra")
    );
    assert_eq!(chosen(RequestedModel::Inherited, &default), (None, None));
    let parent = set_family(codex::AGENT_MODEL_OPUS, AGENT_MODEL_PARENT);
    assert_eq!(chosen(tier(ModelTier::Strong), &parent), (None, None));
    let told = |named: &str| (None, Some(named.to_string()));
    let terra = set_family(codex::AGENT_MODEL_OPUS, "terra");
    assert_eq!(chosen(tier(ModelTier::Strong), &terra), told("claude-x"));
    let unknown = RequestedModel::Unknown("glm-9".to_string());
    assert_eq!(chosen(unknown, &default), told("glm-9"));
}

/// An effort is stated only where the model takes it. Without one, a mapped agent whose starter may
/// run at an effort its model refuses has one the model takes, so that it can be started at all.
#[test]
fn a_stated_effort_is_one_the_model_takes() {
    let all = &["low", "medium", "high", "max", "ultra"][..];
    let small = &["low", "medium", "high"][..];
    let settings = set_family(codex::AGENT_MODEL_HAIKU, "luna");
    let effort = |session: Option<&str>, wanted: Option<&str>, luna: &[&str]| {
        let mut models = models(vec![
            model("gpt-6-sol", all, Some("low")),
            model("gpt-6-luna", luna, Some("medium")),
        ]);
        models.session_effort = session.map(str::to_string);
        let agent = agent("a", tier(ModelTier::Light), wanted);
        models.choose(&agent, &settings).effort
    };
    assert_eq!(effort(None, Some("high"), small).as_deref(), Some("high"));
    assert_eq!(effort(None, Some("max"), small).as_deref(), Some("medium"));
    assert_eq!(effort(Some("low"), None, small).as_deref(), Some("low"));
    assert_eq!(effort(Some("ultra"), None, small).as_deref(), Some("high"));
    // The nearest the model takes, the lower of two as near, not its highest.
    let upper = &["medium", "high"][..];
    assert_eq!(effort(Some("low"), None, upper).as_deref(), Some("medium"));
    let around = &["low", "high"][..];
    assert_eq!(effort(Some("medium"), None, around).as_deref(), Some("low"));
    assert_eq!(effort(Some("new"), None, small).as_deref(), Some("medium"));
    // Whatever the starter runs at, the model takes it.
    assert_eq!(effort(Some("ultra"), None, all), None);
}

/// On the starter's model an agent's effort is stated where that model takes it, or, where it is not
/// known, where every offered one does.
#[test]
fn an_effort_on_the_starters_model_is_one_that_model_takes() {
    let settings = ProviderSettings::default();
    let effort = |session: Option<&str>, wanted: &str, offered: bool| {
        let mut models = models(vec![
            model("gpt-6-sol", &["low", "max"], None),
            model("gpt-5.5", &["low"], None),
        ]);
        if !offered {
            models.offered.clear();
        }
        models.session_model = session.map(str::to_string);
        let agent = agent("a", RequestedModel::Inherited, Some(wanted));
        models.choose(&agent, &settings).effort
    };
    assert_eq!(
        effort(Some("gpt-6-sol"), "max", true).as_deref(),
        Some("max")
    );
    assert_eq!(effort(Some("gpt-5.5"), "max", true), None);
    assert_eq!(effort(None, "max", true), None);
    assert_eq!(effort(None, "low", true).as_deref(), Some("low"));
    assert_eq!(effort(Some("gpt-6-sol"), "max", false), None);
}
