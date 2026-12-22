use super::*;
use crate::adapter::tests::spec_fixture;
use crate::adapter::ConfigLevel;
use crate::providers::{ProviderSettings, SettingKind, SettingValue};

/// Captured: Grok Build's own cache.
const CACHE: &str = include_str!("../../../../testdata/grok_models_cache.json");

fn agent(source: AgentId, model: RequestedModel, effort: Option<&str>) -> AgentDefinition {
    AgentDefinition {
        name: "a".to_string(),
        description: "A.".to_string(),
        instructions: String::new(),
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
        source,
        file: PathBuf::from("/a"),
        not_read: None,
    }
}

fn tier(tier: ModelTier, named: &str) -> RequestedModel {
    RequestedModel::Tier {
        tier,
        named: named.to_string(),
    }
}

/// What `agent` runs on where the settings are `chosen`, the cache lies `below` the scratch directory
/// and the session starts on `session`.
fn chosen_with(
    agent: &AgentDefinition,
    chosen: &[(&str, &str)],
    cached: bool,
    session: Option<&str>,
    pinned: Option<&str>,
) -> Chosen {
    let mut fixture = spec_fixture();
    fixture.settings = ProviderSettings::new(chosen.iter().map(|(id, value)| {
        (
            id.to_string(),
            Some(SettingValue::Choice(value.to_string())),
        )
    }));
    fixture.model = session.map(str::to_string);
    let home = fixture.scratch.join("grok");
    std::fs::create_dir_all(&home).unwrap();
    if cached {
        std::fs::write(home.join("models_cache.json"), CACHE).unwrap();
    }
    let spec = fixture.spec();
    Models::of(&spec, &home, None).choose(agent, &spec, pinned)
}

fn runs_on(agent: &AgentDefinition, chosen: &[(&str, &str)]) -> Chosen {
    chosen_with(agent, chosen, true, None, None)
}

/// Each tier of either agent's models goes by a setting of its own, by default that of the agent that
/// starts it, of which there is nothing to tell.
#[test]
fn each_kind_of_model_goes_by_its_own_setting() {
    for (source, kind, setting) in [
        (AgentId::CLAUDE, ModelTier::Light, "agent_model_haiku"),
        (AgentId::CLAUDE, ModelTier::Everyday, "agent_model_sonnet"),
        (AgentId::CLAUDE, ModelTier::Strong, "agent_model_opus"),
        (AgentId::CLAUDE, ModelTier::Strongest, "agent_model_fable"),
        (AgentId::CODEX, ModelTier::Light, "agent_model_luna"),
        (AgentId::CODEX, ModelTier::Everyday, "agent_model_terra"),
        (AgentId::CODEX, ModelTier::Strong, "agent_model_sol"),
        (AgentId::CODEX, ModelTier::Strongest, "agent_model_astra"),
    ] {
        let agent = agent(source, tier(kind, "x"), None);
        assert_eq!(runs_on(&agent, &[]), Chosen::default(), "{setting}");
        assert_eq!(
            runs_on(&agent, &[(setting, "newest")]).model.as_deref(),
            Some("grok-4.7"),
            "{setting}"
        );
        assert_eq!(
            runs_on(&agent, &[(setting, "fast")]).model.as_deref(),
            Some("grok-4.7-build-fast"),
            "{setting}"
        );
    }
}

/// Each of the eight settings offers the newest Grok, the newest fast one and the starting agent's
/// model, which is in effect until the user chooses, with nothing to tell of.
#[test]
fn until_the_user_chooses_an_agent_runs_on_its_starters_model() {
    let settings = AgentId::GROK.descriptor().settings;
    let in_effect: Vec<(String, Option<SettingValue>)> = settings
        .iter()
        .map(|setting| (setting.id.to_string(), setting.in_effect(None)))
        .collect();
    let in_effect: Vec<(&str, &str)> = in_effect
        .iter()
        .filter_map(|(id, value)| match value {
            Some(SettingValue::Choice(chosen)) if id.starts_with("agent_model_") => {
                Some((id.as_str(), chosen.as_str()))
            }
            _ => None,
        })
        .collect();
    assert_eq!(in_effect.len(), 8);
    for (id, chosen) in &in_effect {
        assert_eq!(*chosen, "parent", "{id}");
        let setting = settings.iter().find(|setting| setting.id == *id).unwrap();
        let SettingKind::Choice { choices, .. } = setting.kind else {
            panic!("{id} is no choice");
        };
        let offered: Vec<&str> = choices.iter().map(|choice| choice.value).collect();
        assert_eq!(offered, ["newest", "fast", "parent"], "{id}");
    }
    for source in [AgentId::CLAUDE, AgentId::CODEX] {
        for kind in [
            ModelTier::Light,
            ModelTier::Everyday,
            ModelTier::Strong,
            ModelTier::Strongest,
        ] {
            let agent = agent(source, tier(kind, "x"), None);
            assert_eq!(runs_on(&agent, &in_effect), Chosen::default());
        }
    }
}

/// With no model known nothing can be matched, which is told by the name the definition has.
#[test]
fn an_unmatched_model_is_told_by_its_name() {
    let haiku = agent(AgentId::CLAUDE, tier(ModelTier::Light, "haiku"), None);
    let chosen = chosen_with(&haiku, &[("agent_model_haiku", "fast")], false, None, None);
    assert_eq!(
        (chosen.model, chosen.unmatched.as_deref()),
        (None, Some("haiku"))
    );

    let other = agent(
        AgentId::CLAUDE,
        RequestedModel::Unknown("other-1".to_string()),
        None,
    );
    assert_eq!(runs_on(&other, &[]).unmatched.as_deref(), Some("other-1"));
}

/// A definition naming a model of Grok's runs on it; the user's own pin comes before anything.
#[test]
fn a_model_of_groks_own_and_the_users_pin_stay() {
    let own = |id: &str| {
        agent(
            AgentId::CLAUDE,
            RequestedModel::Unknown(id.to_string()),
            None,
        )
    };
    assert_eq!(
        runs_on(&own("grok-4.6"), &[]).model.as_deref(),
        Some("grok-4.6")
    );
    assert_eq!(
        runs_on(&own("grok-1"), &[]).unmatched.as_deref(),
        Some("grok-1")
    );
    let unlisted = chosen_with(&own("grok-1"), &[], false, None, None);
    assert_eq!(unlisted.model.as_deref(), Some("grok-1"));

    let opus = agent(
        AgentId::CLAUDE,
        tier(ModelTier::Strong, "opus"),
        Some("xhigh"),
    );
    let settings = [("agent_model_opus", "newest")];
    let pinned = chosen_with(&opus, &settings, true, None, Some("grok-4.5"));
    assert_eq!((pinned.model, pinned.unmatched), (None, None));
    assert_eq!(pinned.effort.as_deref(), Some("high"));
}

/// Grok sends an effort on to a model that does not take it, so it is brought to the nearest one the
/// model it runs on takes: grok-4.5 lists low to high, the others xhigh too.
#[test]
fn an_effort_is_brought_to_one_the_model_takes() {
    let effort = |wanted, session| {
        let agent = agent(AgentId::CLAUDE, RequestedModel::Inherited, Some(wanted));
        chosen_with(&agent, &[], true, Some(session), None).effort
    };
    for (wanted, session, taken) in [
        ("max", "grok-4.7", "xhigh"),
        ("max", "grok-4.5", "high"),
        ("ultra", "grok-4.7", "xhigh"),
        ("minimal", "grok-4.7", "low"),
        ("none", "grok-4.7", "low"),
        ("medium", "grok-4.7", "medium"),
        ("max", "not-listed", "xhigh"),
    ] {
        assert_eq!(
            effort(wanted, session).as_deref(),
            Some(taken),
            "{wanted} on {session}"
        );
    }
    assert_eq!(effort("7", "grok-4.7"), None);
}

/// The listing's own cache is newer than the one in the account's home, and comes first.
#[test]
fn the_cache_of_octoboards_listing_comes_first() {
    let mut fixture = spec_fixture();
    fixture.settings = ProviderSettings::new([(
        "agent_model_opus".to_string(),
        Some(SettingValue::Choice("newest".to_string())),
    )]);
    let home = fixture.scratch.join("grok");
    std::fs::create_dir_all(&home).unwrap();
    std::fs::write(
        home.join("models_cache.json"),
        CACHE.replace("grok-4.7", "grok-4.2"),
    )
    .unwrap();
    let listed = query_home::dir_for(&fixture.run_homes, BackgroundRun::ModelListing, &home);
    std::fs::create_dir_all(&listed).unwrap();
    std::fs::write(listed.join("models_cache.json"), CACHE).unwrap();
    let spec = fixture.spec();
    let opus = agent(AgentId::CLAUDE, tier(ModelTier::Strong, "opus"), None);
    let chosen = Models::of(&spec, &home, None).choose(&opus, &spec, None);
    assert_eq!(chosen.model.as_deref(), Some("grok-4.7"));
}

/// Versions compare number by number, and another variant is neither the newest nor the fast one.
#[test]
fn versions_compare_by_number() {
    assert!(version("grok-4.10", false) > version("grok-4.9", false));
    assert_eq!(version("grok-4.7-build-fast", false), None);
    assert_eq!(version("grok-4.7-mini", true), None);
    assert_eq!(version("other-4", false), None);
}
