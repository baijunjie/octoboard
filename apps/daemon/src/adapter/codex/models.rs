//! Codex's model catalogue. Codex answers `codex debug models` with its catalogue as JSON: the
//! models whose `visibility` is `list`, ordered by ascending `priority`. The measurements are in
//! `docs/agent-cli-reference.md`, section "Codex".

use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

use serde_json::Value;

use crate::adapter::files::read_regular_text;
use crate::agents::models::{
    entry_efforts, levels, run_catalogue_command, unreadable, Listing, ModelCatalogue,
};
use crate::protocol::{AgentId, AgentModel};
use crate::providers::codex::CODEX_MODELS_CACHE;
use crate::records::line_file::JSON_FILE_LIMIT;

/// Codex's models, asked of its CLI.
pub(crate) struct CodexCatalogue;

impl ModelCatalogue for CodexCatalogue {
    fn list(
        &self,
        shell_env: &HashMap<String, String>,
        config_dir: Option<&Path>,
        _run_homes: &Path,
        timeout: Duration,
    ) -> Listing {
        run_catalogue_command(
            AgentId::CODEX,
            shell_env,
            config_dir,
            &["debug", "models"],
            timeout,
        )
        .and_then(|stdout| parse(&stdout).map_err(|()| unreadable(AgentId::CODEX)))
        .map_or_else(Listing::unavailable, Listing::found)
    }
}

/// What Codex's `model_reasoning_effort` parser accepts, measured on 0.160.0: the levels offered
/// for a model whose catalogue entry gives none.
const CODEX_EFFORTS: [&str; 6] = ["low", "medium", "high", "xhigh", "max", "ultra"];

/// Codex's `debug models` JSON: the entries whose `visibility` is `list`, by ascending `priority`
/// (the server sorts them; the bundled fallback does not, so this does), as slug, display name
/// and the efforts of `supported_reasoning_levels`, or Codex's whole set where the entry gives
/// none that can be read. `Err` when there is no `models` array or no
/// listed model in it.
fn parse(stdout: &str) -> Result<Vec<AgentModel>, ()> {
    let catalogue: Value = serde_json::from_str(stdout).map_err(|_| ())?;
    let entries = catalogue
        .get("models")
        .and_then(Value::as_array)
        .ok_or(())?;
    let mut listed: Vec<(i64, AgentModel)> = entries
        .iter()
        .filter(|entry| entry.get("visibility").and_then(Value::as_str) == Some("list"))
        .filter_map(|entry| {
            let slug = entry.get("slug").and_then(Value::as_str)?.trim();
            if slug.is_empty() {
                return None;
            }
            let name = entry
                .get("display_name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .unwrap_or(slug);
            let efforts = entry_efforts(entry, "supported_reasoning_levels", "effort")
                .unwrap_or_else(|| levels(&CODEX_EFFORTS));
            let priority = entry
                .get("priority")
                .and_then(Value::as_i64)
                .unwrap_or(i64::MAX);
            Some((
                priority,
                AgentModel {
                    id: slug.to_string(),
                    name: name.to_string(),
                    efforts,
                    version: None,
                    available: None,
                },
            ))
        })
        .collect();
    if listed.is_empty() {
        return Err(());
    }
    // Stable, so models of equal priority keep the order the catalogue gave them.
    listed.sort_by_key(|(priority, _)| *priority);
    Ok(listed.into_iter().map(|(_, model)| model).collect())
}

/// A model of the catalogue Codex caches in its home.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct CachedModel {
    pub id: String,
    /// The efforts it takes, from the lowest up.
    pub efforts: Vec<String>,
    /// The effort it runs at where none is chosen.
    pub default_effort: Option<String>,
}

impl CachedModel {
    pub(super) fn takes(&self, effort: &str) -> bool {
        self.efforts.iter().any(|taken| taken == effort)
    }
}

/// The models Codex last found its account offers, hidden ones left out, from the cache in
/// `codex_home`, which has the form of `debug models`; empty where there is none to read.
pub(super) fn cached_models(codex_home: &Path) -> Vec<CachedModel> {
    let path = codex_home.join(CODEX_MODELS_CACHE);
    let Ok(text) = read_regular_text(&path, JSON_FILE_LIMIT as usize) else {
        return Vec::new();
    };
    let cache: Value = serde_json::from_str(&text).unwrap_or_default();
    let default_effort = |id: &str| {
        let entries = cache.get("models")?.as_array()?;
        let entry = entries
            .iter()
            .find(|entry| entry.get("slug").and_then(Value::as_str) == Some(id))?;
        Some(entry.get("default_reasoning_level")?.as_str()?.to_string())
    };
    parse(&text)
        .unwrap_or_default()
        .into_iter()
        .map(|model| CachedModel {
            default_effort: default_effort(&model.id)
                .filter(|effort| model.efforts.contains(effort)),
            id: model.id,
            efforts: model.efforts,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::models::{list, COMMAND_TIMEOUT};
    use crate::protocol::models_unavailable_code as code;
    use crate::test_support::{fake_agent, ScratchDir};

    const CODEX_CATALOGUE: &str = include_str!("../../../testdata/codex_debug_models.json");

    fn ids(models: &[AgentModel]) -> Vec<&str> {
        models.iter().map(|model| model.id.as_str()).collect()
    }

    fn reason(listing: &Listing) -> crate::protocol::Code {
        listing.unavailable.as_ref().expect("a reason").code
    }

    /// What an agent's model is picked from: the visible models of the cache, each with its default
    /// effort where it is one the model takes; nothing without a cache that can be read.
    #[test]
    fn the_cached_models_are_the_visible_ones_and_none_without_a_readable_cache() {
        let home = ScratchDir::new("codex-cached-models");
        assert!(cached_models(&home).is_empty());
        let cache = home.join(CODEX_MODELS_CACHE);
        std::fs::write(&cache, "not json").unwrap();
        assert!(cached_models(&home).is_empty());
        std::fs::write(
            &cache,
            r#"{"models":[
                {"slug":"gpt-6-sol","visibility":"list","priority":1,
                 "default_reasoning_level":"high",
                 "supported_reasoning_levels":[{"effort":"low"},{"effort":"high"}]},
                {"slug":"gpt-9-sol","visibility":"hide","priority":2},
                {"slug":"gpt-6-luna","visibility":"list","priority":3,
                 "default_reasoning_level":"max",
                 "supported_reasoning_levels":[{"effort":"low"}]}]}"#,
        )
        .unwrap();
        let models: Vec<_> = cached_models(&home)
            .into_iter()
            .map(|model| (model.id, model.default_effort))
            .collect();
        assert_eq!(
            models,
            [
                ("gpt-6-sol".to_string(), Some("high".to_string())),
                ("gpt-6-luna".to_string(), None),
            ]
        );
    }

    #[test]
    fn codex_keeps_the_listed_models_by_ascending_priority() {
        let models = parse(CODEX_CATALOGUE).expect("parses");
        // The fixture is in the bundled catalogue's order, which is not priority order, and holds
        // two hidden entries.
        assert_eq!(
            ids(&models),
            ["gpt-6.1-sol", "gpt-6-astra", "gpt-6-luna", "gpt-5.5"]
        );
        assert_eq!(models[0].name, "GPT-6.1-Sol");
        assert_eq!(
            models[3].efforts,
            ["low", "medium", "high", "xhigh"].map(String::from)
        );
        assert_eq!(models[1].efforts.len(), 6);
    }

    #[test]
    fn codex_entries_without_a_name_degrade_and_without_levels_take_codexs_whole_set() {
        let models = parse(
            r#"{"models":[{"slug":"a","visibility":"list"},{"visibility":"list"},
                {"slug":"b","display_name":" ","visibility":"list","priority":-1}]}"#,
        )
        .expect("parses");
        assert_eq!(ids(&models), ["b", "a"]);
        assert_eq!(models[0].name, "b");
        assert_eq!(models[0].efforts, levels(&CODEX_EFFORTS));
        assert_eq!(models[0].efforts.last().map(String::as_str), Some("ultra"));
    }

    #[test]
    fn codex_levels_are_the_models_own_none_or_the_agents_set() {
        let models = parse(
            r#"{"models":[
                {"slug":"own","visibility":"list","priority":1,
                 "supported_reasoning_levels":[{"effort":"low"},{"effort":"high"}]},
                {"slug":"none","visibility":"list","priority":2,"supported_reasoning_levels":[]},
                {"slug":"junk","visibility":"list","priority":3,
                 "supported_reasoning_levels":[{"label":"x"},7]}]}"#,
        )
        .expect("parses");
        assert_eq!(models[0].efforts, ["low", "high"]);
        assert_eq!(models[1].efforts, Vec::<String>::new());
        assert_eq!(models[2].efforts, levels(&CODEX_EFFORTS));
    }

    #[test]
    fn codex_output_with_no_listed_model_or_no_json_is_unreadable() {
        assert!(parse("not json").is_err());
        assert!(parse(r#"{"data":[]}"#).is_err());
        assert!(parse(r#"{"models":[{"slug":"x","visibility":"hide"}]}"#).is_err());
    }

    /// The command runs from the environment given, with the account's directory exported, and its
    /// stdout is parsed end to end. The fake agent prints the fixture only when `CODEX_HOME` is
    /// the directory the account names.
    #[test]
    fn codex_is_run_with_the_accounts_directory_and_its_output_parsed() {
        let dir = ScratchDir::new("agent-models-codex");
        let fixture = dir.join("catalogue.json");
        std::fs::write(&fixture, CODEX_CATALOGUE).unwrap();
        let account = dir.join("account");
        std::fs::create_dir(&account).unwrap();
        let env = fake_agent(
            &dir,
            "codex",
            &format!(
                "[ \"$1 $2\" = 'debug models' ] && [ \"$CODEX_HOME\" = '{}' ] && cat '{}'",
                account.display(),
                fixture.display()
            ),
        );

        let scoped = list(AgentId::CODEX, &env, Some(&account), COMMAND_TIMEOUT);
        assert_eq!(scoped.unavailable, None);
        assert_eq!(scoped.models.len(), 4);
        // Another directory is another account: the same command finds nothing to print.
        let other = list(AgentId::CODEX, &env, None, COMMAND_TIMEOUT);
        assert_eq!(reason(&other), code::COMMAND_FAILED);
    }
}
