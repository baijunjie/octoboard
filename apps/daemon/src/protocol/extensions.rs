//! The extension library: the skill and plugin packages Octoboard keeps under
//! `~/.octoboard/extensions/` and hands to the sessions it launches. A package is recorded once,
//! with one or more stored versions side by side, each a directory of its own that is never
//! edited. Clients import a package from a folder or a zip archive, list the library, read a
//! package's files and delete a package as a whole, with the requests of those names; every
//! client hears of a change to the library from an `extension_list` broadcast. The library itself
//! is `crate::extensions`; its records are the store's `extension_packages` and
//! `extension_versions`.

use serde::{Deserialize, Serialize};

use super::{AgentId, FileContent};

/// The most bytes a package holds, all its files together, unpacked.
pub const EXTENSION_MAX_BYTES: u64 = 64 * 1024 * 1024;
/// The most files and directories a package holds.
pub const EXTENSION_MAX_ENTRIES: usize = 10_000;
/// The most bytes of a file `read_extension_file` returns; a longer file is cut there.
pub const EXTENSION_MAX_READ_BYTES: usize = 512 * 1024;
/// The most characters of a package's name.
pub const EXTENSION_MAX_NAME_CHARS: usize = 64;

/// What a package is: a skill (a directory with a `SKILL.md`) or a plugin (a directory with a
/// `plugin.json` manifest, which may hold skills, MCP servers, hooks, agents and commands).
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExtensionKind {
    Skill,
    Plugin,
}

/// Where a package came from: installed from a marketplace, imported by the user from a folder
/// or an archive, or shipped with Octoboard. A package's name is unique within its origin.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExtensionOrigin {
    Marketplace,
    Import,
    BuiltIn,
}

/// One stored version of a package: a directory of the library, never edited.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionVersion {
    /// The id the daemon gave this stored version.
    pub id: String,
    /// The version its manifest states; absent where it states none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub version: Option<String>,
    /// The absolute path of the version's directory on the daemon's host.
    pub path: String,
    /// Milliseconds since the epoch.
    pub installed_at: i64,
}

/// One skill a package holds: the skill of a skill package, or one of the skills a plugin keeps in
/// its `skills/` directory.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionSkill {
    /// The name its `SKILL.md` states, else its directory's name for a plugin's skill and the
    /// package's for a skill package's.
    pub name: String,
    /// The skill's directory, which holds its `SKILL.md` and the files it keeps beside it: its path
    /// below the package's directory, `/`-separated in the wire form of paths
    /// (`list_extension_files` lists them under it); empty for a skill package's skill, whose
    /// directory is the package's.
    #[serde(default)]
    pub dir: String,
    /// The description its `SKILL.md` states; absent where it states none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
}

/// A package of the library, with every version it has stored.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionPackage {
    /// The id the daemon gave the package.
    pub id: String,
    pub kind: ExtensionKind,
    pub origin: ExtensionOrigin,
    /// The name its manifest states, else the name of the folder or archive it came from;
    /// unique within its origin, compared without regard to case.
    pub name: String,
    /// The description its manifest states; absent where it states none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
    /// The skills the current version holds, recorded when it was stored: a skill package's one
    /// skill, or those of a plugin's `skills/` directory; empty for a plugin with none.
    #[serde(default)]
    pub skills: Vec<ExtensionSkill>,
    /// The version of the current stored version, as in [`ExtensionVersion::version`]; absent
    /// where it states none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub version: Option<String>,
    /// Whether the package is brought up to date by itself. Only a marketplace's package is ever
    /// updated; an imported one keeps the version it was imported with.
    pub auto_update: bool,
    /// Whether the package is turned on. A package that is turned off reaches no session, whatever
    /// its rules say, and keeps its rules for when it is turned on again; a change reaches new and
    /// restarted sessions only. Every package, a built-in one included, can be turned off.
    pub enabled: bool,
    /// The names of a plugin's skills turned off on their own, sorted. A skill listed here reaches
    /// no session while the plugin is on; a name no skill of the current version bears is kept
    /// (it applies again to a later version that has one) and does nothing. A plugin's update
    /// keeps the list. Absent where none is off, always for a skill package, which is turned off as
    /// a whole.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub disabled_skills: Vec<String>,
    /// Milliseconds since the epoch.
    pub created_at: i64,
    /// The id of the version new sessions are given, one of `versions`.
    pub current_version: String,
    /// Every stored version, the oldest first. A version older than the current one is kept only
    /// while a session its launch was given to is not archived.
    pub versions: Vec<ExtensionVersion>,
    /// The id of the marketplace a marketplace's package was installed from, while that
    /// marketplace is recorded; absent for any other package, and once the marketplace is
    /// removed, which leaves the package in place but no longer updatable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub marketplace: Option<String>,
    /// The name of the marketplace a marketplace's package was installed from, kept after the
    /// marketplace is removed; absent for any other package. A marketplace's package is named
    /// uniquely within its marketplace, so two marketplaces may each hold a package of one name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub marketplace_name: Option<String>,
}

/// A plugin marketplace Octoboard installs packages from: a catalogue of plugins in a local
/// folder or a git repository, read in the format an agent defines.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionMarketplace {
    /// The id the daemon gave the marketplace.
    pub id: String,
    /// The name its catalogue states; unique among the marketplaces, compared without regard to
    /// case.
    pub name: String,
    /// The id of the provider whose agent defines the format its catalogue is read in, one whose
    /// `ProviderInfo::marketplace_format` is set.
    pub format: AgentId,
    /// Where it is read from, as it was added: an absolute folder on the daemon's host, or a git
    /// repository's URL (a GitHub `owner/repo` written out as its `https://github.com/` URL).
    pub source: String,
    /// The git commit of the catalogue as last read; absent for a folder that is no git
    /// repository.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub revision: Option<String>,
    /// When the catalogue was last read, in milliseconds since the epoch.
    pub refreshed_at: i64,
    /// Milliseconds since the epoch.
    pub created_at: i64,
}

/// One plugin a marketplace's catalogue offers.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MarketplacePlugin {
    /// The name the catalogue gives it, which the installed package takes.
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
    /// The version the catalogue states, else the one the plugin's own manifest states where the
    /// plugin lies in the marketplace's folder; absent where neither is known without fetching it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub version: Option<String>,
    /// Whether Octoboard can install it: its source is a path inside the marketplace, a GitHub
    /// repository or a git URL (an npm package, say, is not).
    pub installable: bool,
    /// The id of the library's package installed from this entry, if there is one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub extension: Option<String>,
}

/// A marketplace's package whose marketplace offers a version other than the one installed.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionUpdate {
    /// The package's id.
    pub extension: String,
    /// The version installed now; absent where it states none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub version: Option<String>,
    /// The version the marketplace offers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub latest_version: Option<String>,
}

/// What an entry of a package's file tree is.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExtensionFileKind {
    File,
    Directory,
}

/// One entry of a package's file tree.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionFile {
    /// The entry's path below the package's directory, `/`-separated, in the wire form of paths.
    pub path: String,
    pub kind: ExtensionFileKind,
    /// The file's size in bytes; absent for a directory.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub size: Option<u64>,
}

/// The content of one file of a package, as `read_extension_file` answers it: the file's body as a
/// project file's is read (`FileContent`: its `kind`, `size`, an image's `media_type`, and its `text`
/// or base64 `data`) with the file's `path`. A file over [`EXTENSION_MAX_READ_BYTES`] is read in part:
/// its start as `text` where that is text (`truncated` is set, and `size` is still the file's), and
/// without `data` where it is not.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize)]
pub struct ExtensionFileContent {
    /// The file's path below the package's directory, as the request named it.
    pub path: String,
    /// Whether `text` stops short of the file's end, at [`EXTENSION_MAX_READ_BYTES`].
    pub truncated: bool,
    #[serde(flatten)]
    #[cfg_attr(test, ts(flatten))]
    pub body: FileContent,
}

/// What a `session_request` for a change to the extension library asks for, in the event's
/// `extension` field. Every field is left out where the request does not carry it, so a client
/// reads only what is there.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct ExtensionAsked {
    /// The package an approval updates, turns automatic updates or the package itself on or off,
    /// deletes or gives new rules; left out for a marketplace change, an install and an import.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub extension: Option<String>,
    /// The name of the package `extension`, or of the plugin `install_marketplace_plugin`
    /// installs, as the library or the catalogue gives it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub name: Option<String>,
    /// The kind of the package `extension`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub kind: Option<ExtensionKind>,
    /// The marketplace a plugin is installed from, or that is removed; for a package `extension`
    /// installed from a marketplace, that marketplace while it is recorded.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub marketplace: Option<String>,
    /// The name of the marketplace `marketplace`, or of the one the package `extension` came from.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub marketplace_name: Option<String>,
    /// The plugin to install, by its name in the marketplace's catalogue.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub plugin: Option<String>,
    /// For a marketplace to add, its source as the call gave it; for an import, the folder or zip
    /// archive to import, as the call gave it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub source: Option<String>,
    /// For a marketplace to add, the format the call asked its catalogue to be read in, named by
    /// the provider whose agent defines it; left out where it asked for none.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub format: Option<AgentId>,
    /// For `set_extension_auto_update`, whether automatic updates are turned on.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub auto_update: Option<bool>,
    /// For `set_extension_enabled`, the name of the one skill of the plugin it turns on or off;
    /// absent for the package as a whole.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub skill: Option<String>,
    /// For `set_extension_enabled`, whether the package, or its skill `skill`, is turned on.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub enabled: Option<bool>,
    /// For `set_extension_rules`, the rules that would replace the package's, in order; empty
    /// leaves the package reaching no session. For an install or an import, the rules the new
    /// package will be given: those the call named, else the default ones (every console's
    /// console and project sessions, of every agent).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub rules: Option<Vec<super::ExtensionRule>>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{Event, RequestBody};

    fn body(json: &str) -> RequestBody {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn the_requests_read_as_the_protocol_names_them() {
        match body(r#"{"type":"import_extension","path":"/tmp/pkg.zip"}"#) {
            RequestBody::ImportExtension { path } => assert_eq!(path, "/tmp/pkg.zip"),
            other => panic!("{other:?}"),
        }
        assert!(matches!(
            body(r#"{"type":"list_extensions"}"#),
            RequestBody::ListExtensions
        ));
        assert!(matches!(
            body(r#"{"type":"list_extension_files","extension":"e"}"#),
            RequestBody::ListExtensionFiles { .. }
        ));
        match body(r#"{"type":"read_extension_file","extension":"e","path":"SKILL.md"}"#) {
            RequestBody::ReadExtensionFile { extension, path } => {
                assert_eq!((extension.as_str(), path.as_str()), ("e", "SKILL.md"))
            }
            other => panic!("{other:?}"),
        }
        assert!(matches!(
            body(r#"{"type":"delete_extension","extension":"e"}"#),
            RequestBody::DeleteExtension { .. }
        ));
    }

    #[test]
    fn a_package_is_written_with_snake_case_values_and_no_absent_fields() {
        let package = ExtensionPackage {
            id: "e1".to_string(),
            kind: ExtensionKind::Plugin,
            origin: ExtensionOrigin::BuiltIn,
            name: "tools".to_string(),
            description: None,
            skills: Vec::new(),
            version: None,
            auto_update: false,
            enabled: true,
            disabled_skills: Vec::new(),
            created_at: 5,
            current_version: "v1".to_string(),
            versions: vec![ExtensionVersion {
                id: "v1".to_string(),
                version: None,
                path: "/x".to_string(),
                installed_at: 5,
            }],
            marketplace: None,
            marketplace_name: None,
        };
        let json = serde_json::to_value(Event::ExtensionList {
            id: None,
            extensions: vec![package],
        })
        .unwrap();
        assert_eq!(json["type"], "extension_list");
        let written = &json["extensions"][0];
        assert_eq!(written["kind"], "plugin");
        assert_eq!(written["origin"], "built_in");
        assert_eq!(written["enabled"], true);
        assert!(written.get("version").is_none());
        assert!(written["versions"][0].get("version").is_none());
    }
}
