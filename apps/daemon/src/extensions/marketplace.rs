//! A plugin marketplace's catalogue: the list of plugins it offers, in the marketplace format a
//! registered provider's agent defines (`crate::providers::MarketplaceFormat`, which says where
//! the catalogue lies), and where each plugin is fetched from. Every format is a JSON object with
//! a `name` and a `plugins` array of entries with a `name` and a `source`, written in one of these
//! ways (`docs/agent-cli-reference.md`, "Plugin marketplaces"):
//!
//! - a string is a path inside the marketplace, written `./…`; in a format whose
//!   `plugin_root` is set, a plain name is taken below `metadata.pluginRoot` where the catalogue
//!   sets one;
//! - an object tagged by `source`: `local` with a `path`, `github` with a `repo` (`owner/repo`),
//!   `url` with a git `url`, and `git-subdir` with a git `url` and the `path` of the plugin inside
//!   it, each optionally with a `ref` (a branch or tag) and a `sha` (a full commit id); any other
//!   kind (`npm`, `pip`) is listed but cannot be installed.
//!
//! An entry with no valid name is left out, as the agents skip it.

use std::io::Read;
use std::path::{Component, Path, PathBuf};

use anyhow::{Context, Result};
use serde_json::{Map, Value};

use super::manifest;
use crate::protocol::{error_code, AgentId, CodedError};
use crate::providers::MarketplaceFormat;

/// The most bytes of a catalogue read.
const MAX_CATALOGUE_BYTES: u64 = 4 * 1024 * 1024;

/// The most characters of a description kept.
const MAX_DESCRIPTION_CHARS: usize = 2000;

/// The marketplace format the provider `agent` declares; refused with `provider_unsupported`
/// (`marketplace_format`) for one that declares none.
pub fn format_of(agent: AgentId) -> Result<MarketplaceFormat> {
    CodedError::require_offered(
        agent,
        crate::protocol::ProviderOperation::MarketplaceFormat,
        agent.descriptor().extension_formats.marketplace,
    )
}

/// The path below a plugin's top of the manifest in the plugin format of the provider `agent`
/// whose marketplace format a catalogue is in; refused with `provider_unsupported`
/// (`marketplace_format`) for one that defines no plugin format.
pub fn plugin_manifest_of(agent: AgentId) -> Result<&'static str> {
    CodedError::require_offered(
        agent,
        crate::protocol::ProviderOperation::MarketplaceFormat,
        agent
            .descriptor()
            .extension_formats
            .plugin
            .map(|format| format.manifest),
    )
}

/// The provider whose format the catalogue of the marketplace at `root` is in: the first, in the
/// registry's order, whose catalogue is a file there.
pub fn detect(root: &Path) -> Option<AgentId> {
    crate::providers::marketplace_formats()
        .find(|(_, format)| is_file(&root.join(format.catalogue)))
        .map(|(agent, _)| agent)
}

/// Whether `path` is a regular file; a link is not followed.
fn is_file(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_file())
}

/// A marketplace's catalogue as read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Catalogue {
    pub name: String,
    pub plugins: Vec<Entry>,
}

impl Catalogue {
    /// The entry named `name`, compared without regard to case.
    pub fn entry(&self, name: &str) -> Option<&Entry> {
        self.plugins
            .iter()
            .find(|entry| entry.name.eq_ignore_ascii_case(name))
    }
}

/// One plugin of a catalogue.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub name: String,
    pub description: Option<String>,
    /// The version the catalogue states for it.
    pub version: Option<String>,
    pub source: PluginSource,
    /// Whether the plugin's own manifest, where it has one, is the whole of what it states; false
    /// for an entry that is the plugin's manifest itself (`strict: false`).
    pub strict: bool,
    /// The plugin-manifest fields the entry carries (`skills`, `mcpServers`, `author`, …): its
    /// object but the `name`, the `source`, the `strict` flag and the keys only a catalogue
    /// reads.
    pub manifest: Map<String, Value>,
}

/// Where a plugin is fetched from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PluginSource {
    /// A directory inside the marketplace, relative to its top, with no `..`.
    Path(PathBuf),
    /// A git repository, at `reference` (a branch or tag) or `sha` where given, the plugin at its
    /// top or in `subdir`.
    Git {
        url: String,
        reference: Option<String>,
        sha: Option<String>,
        subdir: Option<PathBuf>,
    },
    /// A source Octoboard does not install: `kind` is the catalogue's word for it.
    Unsupported { kind: String },
}

/// Reads the catalogue in the format of the provider `format` of the marketplace at `root`.
/// Refused with `provider_unsupported` for a provider that defines no format,
/// `extension_marketplace_not_recognised` (naming `shown_source`) where there is no catalogue,
/// and `extension_marketplace_manifest_invalid` where it cannot be read or its name is not valid.
pub fn read(root: &Path, format: AgentId, shown_source: &str) -> Result<Catalogue> {
    let format = format_of(format)?;
    let relative = format.catalogue;
    let file = root.join(relative);
    match std::fs::symlink_metadata(&file) {
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => return Err(not_recognised(shown_source)),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(not_recognised(shown_source))
        }
        Err(err) => {
            return Err(anyhow::Error::new(err).context(format!("looking at `{}`", file.display())))
        }
    }
    let mut bytes = Vec::new();
    std::fs::File::open(&file)
        .with_context(|| format!("opening `{}`", file.display()))?
        .take(MAX_CATALOGUE_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_CATALOGUE_BYTES {
        return Err(invalid(relative, "it is too large"));
    }
    let value: Value = serde_json::from_slice(&bytes)
        .map_err(|err| invalid(relative, &format!("it is not JSON: {err}")))?;
    parse(&value, &format).map_err(|why| invalid(relative, &why))
}

/// `extension_marketplace_not_recognised` for the source `source`.
pub fn not_recognised(source: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::EXTENSION_MARKETPLACE_NOT_RECOGNISED,
        format!("`{source}` holds no plugin marketplace catalogue"),
        &[("source", source)],
    )
}

fn invalid(manifest: &str, why: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::EXTENSION_MARKETPLACE_MANIFEST_INVALID,
        format!("the marketplace's catalogue `{manifest}` is not valid: {why}"),
        &[("manifest", manifest)],
    )
}

fn parse(value: &Value, format: &MarketplaceFormat) -> Result<Catalogue, String> {
    let object = value
        .as_object()
        .ok_or_else(|| "it is not a JSON object".to_string())?;
    let name = text(object, "name").unwrap_or_default();
    if !super::is_valid_name(&name) {
        return Err(format!("its name `{name}` is no valid name"));
    }
    let plugin_root = object
        .get("metadata")
        .and_then(Value::as_object)
        .and_then(|metadata| text(metadata, "pluginRoot"))
        .filter(|_| format.plugin_root);
    let plugins = object
        .get("plugins")
        .and_then(Value::as_array)
        .ok_or_else(|| "it has no `plugins` list".to_string())?
        .iter()
        .filter_map(|entry| entry_of(entry.as_object()?, plugin_root.as_deref(), format))
        .collect();
    Ok(Catalogue { name, plugins })
}

fn entry_of(
    object: &Map<String, Value>,
    plugin_root: Option<&str>,
    format: &MarketplaceFormat,
) -> Option<Entry> {
    let name = text(object, "name")?;
    if !super::is_valid_name(&name) {
        return None;
    }
    let version = text(object, "version").filter(|version| super::is_valid_version(version));
    let mut manifest: Map<String, Value> = object
        .iter()
        .filter(|(key, _)| {
            format.entry_manifest
                && !["name", "source", "strict"].contains(&key.as_str())
                && !format.catalogue_only_keys.contains(&key.as_str())
        })
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    // The entry's version, where valid, is the manifest's whatever the format says of the rest of
    // the entry, so that a manifest generated for a plugin holding none installs the version the
    // catalogue offers; one that is no valid version would fail the manifest built from the entry.
    match &version {
        Some(version) => {
            manifest.insert("version".to_string(), Value::from(version.as_str()));
        }
        None => {
            manifest.remove("version");
        }
    }
    Some(Entry {
        name,
        description: text(object, "description")
            .map(|text| text.chars().take(MAX_DESCRIPTION_CHARS).collect()),
        version,
        source: source_of(object.get("source"), plugin_root),
        strict: !format.entry_manifest
            || object.get("strict").and_then(Value::as_bool) != Some(false),
        manifest,
    })
}

fn source_of(source: Option<&Value>, plugin_root: Option<&str>) -> PluginSource {
    let unsupported = |kind: &str| PluginSource::Unsupported {
        kind: kind.to_string(),
    };
    match source {
        Some(Value::String(path)) => {
            let path = path.trim();
            if path.starts_with("./") || path == "." {
                inside(path).unwrap_or_else(|| unsupported("path"))
            } else if let Some(root) = plugin_root {
                inside(&format!("{}/{path}", root.trim_end_matches('/')))
                    .unwrap_or_else(|| unsupported("path"))
            } else {
                unsupported("path")
            }
        }
        Some(Value::Object(object)) => {
            let kind = text(object, "source").unwrap_or_default();
            let reference = text(object, "ref");
            let sha = text(object, "sha");
            // A commit that cannot be told is not guessed at: a clone without it would install
            // another version than the one the catalogue pins.
            if sha
                .as_deref()
                .is_some_and(|sha| !super::fetch::is_commit_id(sha))
            {
                return unsupported(if kind.is_empty() { "unknown" } else { &kind });
            }
            match kind.as_str() {
                "local" => text(object, "path")
                    .filter(|path| path.starts_with("./") || path == ".")
                    .and_then(|path| inside(&path))
                    .unwrap_or_else(|| unsupported("local")),
                "github" => match text(object, "repo").and_then(|repo| github_url(&repo)) {
                    Some(url) => PluginSource::Git {
                        url,
                        reference,
                        sha,
                        subdir: None,
                    },
                    None => unsupported("github"),
                },
                "url" => match text(object, "url").filter(|url| is_git_url(url)) {
                    Some(url) => PluginSource::Git {
                        url,
                        reference,
                        sha,
                        subdir: None,
                    },
                    None => unsupported("url"),
                },
                "git-subdir" => {
                    let url = text(object, "url").filter(|url| is_git_url(url));
                    let subdir = text(object, "path").and_then(|path| relative_inside(&path));
                    match (url, subdir) {
                        (Some(url), Some(subdir)) => PluginSource::Git {
                            url,
                            reference,
                            sha,
                            subdir: Some(subdir),
                        },
                        _ => unsupported("git-subdir"),
                    }
                }
                "" => unsupported("unknown"),
                other => unsupported(other),
            }
        }
        _ => unsupported("unknown"),
    }
}

/// `path` as a [`PluginSource::Path`], where it stays inside the marketplace.
fn inside(path: &str) -> Option<PluginSource> {
    relative_inside(path).map(PluginSource::Path)
}

/// `path` (`/`-separated) as a relative path with no `..` and nothing absolute; empty for the
/// top itself.
pub fn relative_inside(path: &str) -> Option<PathBuf> {
    let mut relative = PathBuf::new();
    for component in Path::new(path).components() {
        match component {
            Component::CurDir => {}
            Component::Normal(part) => relative.push(part),
            _ => return None,
        }
    }
    Some(relative)
}

fn text(object: &Map<String, Value>, key: &str) -> Option<String> {
    object
        .get(key)
        .and_then(Value::as_str)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// The `https://github.com/` URL of the GitHub repository `owner/repo`.
pub fn github_url(repo: &str) -> Option<String> {
    let repo = repo.trim().trim_end_matches(".git");
    let (owner, name) = repo.split_once('/')?;
    let fine = |part: &str| {
        !part.is_empty()
            && part
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
            && !part.starts_with('.')
    };
    (fine(owner) && fine(name)).then(|| format!("https://github.com/{owner}/{name}.git"))
}

/// Whether `url` names a git repository Octoboard may clone: an `https://`, `ssh://` or `file://`
/// URL, or an scp-like `user@host:path`. Never an option `git` would read, and never a plain
/// `http://` or `git://` URL, over which what is fetched (code an agent then runs) could be
/// changed on its way.
pub fn is_git_url(url: &str) -> bool {
    if url.starts_with('-') || url.chars().any(char::is_whitespace) {
        return false;
    }
    let schemes = ["https://", "ssh://", "file://"];
    if schemes.iter().any(|scheme| url.starts_with(scheme)) {
        return true;
    }
    match url.split_once(':') {
        Some((host, path)) => host.contains('@') && !host.contains('/') && !path.is_empty(),
        None => false,
    }
}

/// What the plugin at `dir` states of itself: its description and version, where its manifest
/// can be read. For listing a plugin that lies in the marketplace's own folder.
pub fn plugin_details(dir: &Path) -> (Option<String>, Option<String>) {
    let Ok(Some(found)) = manifest::find(dir) else {
        return (None, None);
    };
    match manifest::read(dir, found, None) {
        Ok(read) => (read.description, read.version),
        Err(_) => (None, None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_claude_code_catalogue_reads_each_kind_of_source() {
        let catalogue = parse(
            &json!({
                "name": "tools",
                "metadata": {"pluginRoot": "./plugins"},
                "plugins": [
                    {"name": "local", "source": "./plugins/local", "version": "1.0.0",
                     "description": " Local one "},
                    {"name": "rooted", "source": "rooted"},
                    {"name": "hub", "source": {"source": "github", "repo": "owner/hub", "ref": "v2"}},
                    {"name": "url", "source": {"source": "url", "url": "https://example.com/u.git", "sha": "abc1234"}},
                    {"name": "pinned-oddly", "source": {"source": "url", "url": "https://example.com/u.git", "sha": "--orphan"}},
                    {"name": "sub", "source": {"source": "git-subdir", "url": "git@host:x/y.git", "path": "p/q"}},
                    {"name": "npm", "source": {"source": "npm", "package": "x"}},
                    {"name": "out", "source": "./../elsewhere"},
                    {"name": "bad name!", "source": "./x"},
                    {"source": "./nameless"}
                ]
            }),
            &format_of(AgentId::CLAUDE).unwrap(),
        )
        .unwrap();
        assert_eq!(catalogue.name, "tools");
        let sources: Vec<_> = catalogue
            .plugins
            .iter()
            .map(|entry| (entry.name.as_str(), entry.source.clone()))
            .collect();
        assert_eq!(
            sources,
            vec![
                ("local", PluginSource::Path(PathBuf::from("plugins/local"))),
                (
                    "rooted",
                    PluginSource::Path(PathBuf::from("plugins/rooted"))
                ),
                (
                    "hub",
                    PluginSource::Git {
                        url: "https://github.com/owner/hub.git".to_string(),
                        reference: Some("v2".to_string()),
                        sha: None,
                        subdir: None,
                    }
                ),
                (
                    "url",
                    PluginSource::Git {
                        url: "https://example.com/u.git".to_string(),
                        reference: None,
                        sha: Some("abc1234".to_string()),
                        subdir: None,
                    }
                ),
                (
                    "pinned-oddly",
                    PluginSource::Unsupported {
                        kind: "url".to_string()
                    }
                ),
                (
                    "sub",
                    PluginSource::Git {
                        url: "git@host:x/y.git".to_string(),
                        reference: None,
                        sha: None,
                        subdir: Some(PathBuf::from("p/q")),
                    }
                ),
                (
                    "npm",
                    PluginSource::Unsupported {
                        kind: "npm".to_string()
                    }
                ),
                (
                    "out",
                    PluginSource::Unsupported {
                        kind: "path".to_string()
                    }
                ),
            ]
        );
        assert_eq!(catalogue.plugins[0].version.as_deref(), Some("1.0.0"));
        assert_eq!(
            catalogue.plugins[0].description.as_deref(),
            Some("Local one")
        );
    }

    #[test]
    fn a_codex_catalogue_takes_local_paths_only_written_from_its_top() {
        let catalogue = parse(
            &json!({
                "name": "probe",
                "plugins": [
                    {"name": "alpha", "source": {"source": "local", "path": "./plugins/alpha"}},
                    {"name": "beta", "source": "./plugins/beta"},
                    {"name": "gamma", "source": {"source": "local", "path": "plugins/gamma"}},
                    {"name": "remote", "source": {"source": "url", "url": "https://h/r.git", "ref": "main"}}
                ]
            }),
            &format_of(AgentId::CODEX).unwrap(),
        )
        .unwrap();
        let kinds: Vec<_> = catalogue
            .plugins
            .iter()
            .map(|entry| match &entry.source {
                PluginSource::Path(path) => format!("path {}", path.display()),
                PluginSource::Git { url, .. } => format!("git {url}"),
                PluginSource::Unsupported { kind } => format!("unsupported {kind}"),
            })
            .collect();
        assert_eq!(
            kinds,
            vec![
                format!("path {}", Path::new("plugins").join("alpha").display()),
                format!("path {}", Path::new("plugins").join("beta").display()),
                "unsupported local".to_string(),
                "git https://h/r.git".to_string()
            ]
        );
        assert!(parse(&json!({"plugins": []}), &format_of(AgentId::CODEX).unwrap()).is_err());
        assert!(parse(&json!({"name": "x"}), &format_of(AgentId::CODEX).unwrap()).is_err());
    }

    #[test]
    fn only_a_git_url_or_a_github_repository_is_cloned() {
        assert!(is_git_url("https://github.com/a/b.git"));
        assert!(is_git_url("git@github.com:a/b.git"));
        assert!(is_git_url("file:///tmp/repo"));
        assert!(!is_git_url("--upload-pack=x"));
        assert!(!is_git_url("http://example.com/a.git"));
        assert!(!is_git_url("git://example.com/a.git"));
        assert!(!is_git_url("/tmp/repo"));
        assert!(!is_git_url("a/b"));
        assert_eq!(
            github_url("owner/repo").as_deref(),
            Some("https://github.com/owner/repo.git")
        );
        assert_eq!(github_url("owner"), None);
        assert_eq!(github_url("../x"), None);
    }

    /// Writes the catalogue of every format in `agents` (a name and no plugins) into a fresh folder.
    fn folder_with(label: &str, agents: &[AgentId]) -> crate::test_support::ScratchDir {
        let dir = crate::test_support::ScratchDir::new(label);
        for agent in agents {
            let file = dir.join(format_of(*agent).unwrap().catalogue);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, r#"{"name":"probe","plugins":[]}"#).unwrap();
        }
        dir
    }

    /// The format of a catalogue is the provider that declares it: with one catalogue in the folder
    /// the first provider, in the registry's order, declaring that path; with several, the first
    /// provider in that order whose catalogue is there; with none, nothing.
    #[test]
    fn a_marketplaces_format_is_detected_in_the_registrys_order() {
        let declared: Vec<_> = crate::providers::marketplace_formats().collect();
        assert!(
            declared.len() >= 2,
            "a registry with two marketplace formats"
        );
        for (agent, format) in &declared {
            let only = folder_with("marketplace-detect-one", &[*agent]);
            let first_with_path = declared
                .iter()
                .find(|(_, other)| other.catalogue == format.catalogue)
                .map(|(first, _)| *first);
            assert_eq!(detect(&only), first_with_path, "{agent:?} alone");
        }
        let every: Vec<_> = declared.iter().map(|(agent, _)| *agent).collect();
        let all = folder_with("marketplace-detect-all", &every);
        assert_eq!(detect(&all), Some(declared[0].0));
        assert_eq!(
            detect(&crate::test_support::ScratchDir::new(
                "marketplace-detect-none"
            )),
            None
        );
    }

    /// A provider that declares no marketplace format cannot be asked to read one: the refusal is
    /// `provider_unsupported` for `marketplace_format`, whichever of `format_of` and `read` meets it,
    /// and one that declares it gets it.
    #[test]
    fn a_provider_with_no_marketplace_format_is_refused_and_one_with_it_reads() {
        let declares: Vec<_> = crate::providers::marketplace_formats()
            .map(|(agent, _)| agent)
            .collect();
        let dir = folder_with("marketplace-format-of", &declares);
        let mut refused = 0;
        for agent in AgentId::ALL {
            if declares.contains(&agent) {
                assert!(format_of(agent).is_ok(), "{agent:?}");
                assert_eq!(
                    read(&dir, agent, "probe").unwrap().name,
                    "probe",
                    "{agent:?}"
                );
                continue;
            }
            refused += 1;
            for err in [
                format_of(agent).map(|_| ()).unwrap_err(),
                read(&dir, agent, "probe").map(|_| ()).unwrap_err(),
            ] {
                assert_eq!(
                    crate::test_support::code_of(&err),
                    error_code::PROVIDER_UNSUPPORTED,
                    "{agent:?}"
                );
                assert_eq!(
                    crate::test_support::param_of(&err, "operation"),
                    "marketplace_format",
                    "{agent:?}"
                );
            }
        }
        assert!(
            refused > 0,
            "a registered provider with no marketplace format"
        );
    }

    /// A catalogue read in another provider's format than the one it is in is not recognised.
    #[test]
    fn a_catalogue_is_read_only_where_its_own_formats_path_holds_it() {
        let declared: Vec<_> = crate::providers::marketplace_formats().collect();
        let (first, _) = declared[0];
        let dir = folder_with("marketplace-wrong-format", &[first]);
        for (agent, format) in &declared {
            if format.catalogue == declared[0].1.catalogue {
                continue;
            }
            let err = read(&dir, *agent, "probe").map(|_| ()).unwrap_err();
            assert_eq!(
                crate::test_support::code_of(&err),
                error_code::EXTENSION_MARKETPLACE_NOT_RECOGNISED,
                "{agent:?}"
            );
        }
    }

    #[test]
    fn an_entry_keeps_its_manifest_fields_and_its_strict_flag() {
        let catalogue = parse(
            &json!({
                "name": "tools",
                "plugins": [
                    {"name": "bare", "source": "./", "strict": false, "category": "dev",
                     "tags": ["x"], "version": "1.2.0", "skills": ["./a", "./b"]},
                    {"name": "plain", "source": "./p", "version": "not a version?"}
                ]
            }),
            &format_of(AgentId::CLAUDE).unwrap(),
        )
        .unwrap();
        let bare = &catalogue.plugins[0];
        assert!(!bare.strict);
        assert_eq!(
            Value::Object(bare.manifest.clone()),
            json!({"version": "1.2.0", "skills": ["./a", "./b"]})
        );
        let plain = &catalogue.plugins[1];
        assert!(plain.strict);
        assert_eq!(plain.version, None);
        assert!(
            plain.manifest.is_empty(),
            "an invalid version is not carried"
        );
    }

    /// Where the format lets an entry be the plugin's manifest the entry's fields are kept; where it
    /// does not, they are not, and `strict` is not read.
    #[test]
    fn only_a_format_that_allows_it_lets_an_entry_be_the_manifest() {
        let value = json!({
            "name": "tools",
            "plugins": [{"name": "p", "source": "./", "strict": false, "category": "dev",
                         "skills": ["./a"]}]
        });
        let claude = &parse(&value, &format_of(AgentId::CLAUDE).unwrap())
            .unwrap()
            .plugins[0];
        assert!(!claude.strict);
        assert_eq!(
            Value::Object(claude.manifest.clone()),
            json!({"skills": ["./a"]})
        );
        let codex = &parse(&value, &format_of(AgentId::CODEX).unwrap())
            .unwrap()
            .plugins[0];
        assert!(codex.strict);
        assert!(codex.manifest.is_empty());
    }

    /// A valid version of an entry is in its manifest in every format, so that a manifest generated
    /// for a plugin that holds none installs the version the catalogue offers.
    #[test]
    fn an_entrys_valid_version_is_its_manifest_in_every_format() {
        let value = json!({
            "name": "tools",
            "plugins": [{"name": "p", "source": "./p", "version": "2.0.0"},
                        {"name": "q", "source": "./q", "version": "not a version?"}]
        });
        for agent in [AgentId::CLAUDE, AgentId::CODEX] {
            let plugins = parse(&value, &format_of(agent).unwrap()).unwrap().plugins;
            assert_eq!(
                Value::Object(plugins[0].manifest.clone()),
                json!({"version": "2.0.0"}),
                "{agent:?}"
            );
            assert!(plugins[1].manifest.is_empty(), "{agent:?}");
        }
    }
}
