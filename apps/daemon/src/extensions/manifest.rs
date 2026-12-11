//! What a package says of itself: its kind, told by which manifest it has, and the name,
//! description and version the manifest states. A plugin's manifest is the `plugin.json` of a
//! plugin format a registered provider's agent defines (`crate::providers::plugin_manifests`), at
//! the path that format keeps it; a skill's is the front matter of its `SKILL.md`.

use std::io::Read;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};

use crate::protocol::{error_code, CodedError, ExtensionKind, ExtensionSkill};

/// A skill's manifest, at the package's top.
pub const SKILL_MANIFEST: &str = "SKILL.md";

/// The most bytes of a manifest read.
const MAX_MANIFEST_BYTES: u64 = 1024 * 1024;

/// The most characters of a description kept.
const MAX_DESCRIPTION_CHARS: usize = 2000;

/// What a package's manifest states, checked against the library's rules.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Manifest {
    pub kind: ExtensionKind,
    pub name: String,
    pub description: Option<String>,
    pub version: Option<String>,
    /// The skills the package holds: a skill package's own, or those of a plugin's `skills/`
    /// directory.
    pub skills: Vec<ExtensionSkill>,
    /// The names of the MCP servers a plugin declares, sorted; empty for a skill package.
    pub servers: Vec<String>,
}

/// The manifest found below a package's top: the kind of package it makes and its path below the
/// top.
#[derive(Debug, Clone, Copy)]
pub(super) struct Found {
    files: FoundKind,
    path: &'static str,
}

/// The kinds of package a folder or an archive can be: the kinds with files.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FoundKind {
    Skill,
    Plugin,
}

impl Found {
    /// The plugin manifest at `path` below the package's top.
    pub(super) fn plugin(path: &'static str) -> Self {
        Self {
            files: FoundKind::Plugin,
            path,
        }
    }

    pub(super) fn kind(&self) -> ExtensionKind {
        match self.files {
            FoundKind::Skill => ExtensionKind::Skill,
            FoundKind::Plugin => ExtensionKind::Plugin,
        }
    }
}

/// The manifest of the package at `root`, if it has one; a plugin's wins over a skill's.
pub(super) fn find(root: &Path) -> Result<Option<Found>> {
    for path in crate::providers::plugin_manifests() {
        if is_file(&root.join(path))? {
            return Ok(Some(Found {
                files: FoundKind::Plugin,
                path,
            }));
        }
    }
    if is_file(&root.join(SKILL_MANIFEST))? {
        return Ok(Some(Found {
            files: FoundKind::Skill,
            path: SKILL_MANIFEST,
        }));
    }
    Ok(None)
}

fn is_file(path: &Path) -> Result<bool> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) => Ok(metadata.is_file()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(err) => {
            Err(anyhow::Error::new(err).context(format!("looking at `{}`", path.display())))
        }
    }
}

/// Reads the manifest `found` of the package at `root`, its name falling back to `fallback_name`
/// (the name of the folder or archive it came from).
pub(super) fn read(root: &Path, found: Found, fallback_name: Option<&str>) -> Result<Manifest> {
    let file: PathBuf = root.join(found.path);
    let mut bytes = Vec::new();
    std::fs::File::open(&file)
        .with_context(|| format!("opening `{}`", file.display()))?
        .take(MAX_MANIFEST_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_MANIFEST_BYTES {
        return Err(invalid(found.path, None, "it is too large"));
    }
    let Ok(text) = String::from_utf8(bytes) else {
        return Err(invalid(found.path, None, "it is not UTF-8 text"));
    };
    let stated = match found.files {
        FoundKind::Plugin => plugin_fields(&text).map_err(|why| invalid(found.path, None, &why))?,
        FoundKind::Skill => skill_fields(&text),
    };
    let name = stated
        .name
        .or_else(|| fallback_name.map(str::to_string))
        .unwrap_or_default();
    if !super::is_valid_name(&name) {
        return Err(invalid(
            found.path,
            Some("name"),
            &format!("`{name}` is no valid name"),
        ));
    }
    if let Some(version) = &stated.version {
        if !super::is_valid_version(version) {
            return Err(invalid(
                found.path,
                Some("version"),
                &format!("`{version}` is no valid version"),
            ));
        }
    }
    let description = stated
        .description
        .map(|text| {
            text.trim()
                .chars()
                .take(MAX_DESCRIPTION_CHARS)
                .collect::<String>()
        })
        .filter(|text| !text.is_empty());
    let skills = match found.files {
        FoundKind::Skill => vec![ExtensionSkill {
            name: name.clone(),
            dir: String::new(),
            description: description.clone(),
        }],
        FoundKind::Plugin => super::launch::plugin_skills(root)
            .into_iter()
            .map(|skill| ExtensionSkill {
                name: skill.name,
                dir: relative_dir(root, &skill.dir),
                description: skill
                    .description
                    .map(|text| text.chars().take(MAX_DESCRIPTION_CHARS).collect()),
            })
            .collect(),
    };
    let servers = match found.files {
        FoundKind::Skill => Vec::new(),
        FoundKind::Plugin => {
            let mut names: Vec<String> = super::launch::plugin_servers(root)
                .into_iter()
                .map(|(name, _)| name)
                .collect();
            names.sort();
            names
        }
    };
    Ok(Manifest {
        kind: found.kind(),
        name,
        description,
        version: stated.version,
        skills,
        servers,
    })
}

/// `dir`'s path below `root`, `/`-separated.
fn relative_dir(root: &Path, dir: &Path) -> String {
    dir.strip_prefix(root)
        .unwrap_or(dir)
        .components()
        .map(|part| part.as_os_str().to_string_lossy())
        .collect::<Vec<_>>()
        .join("/")
}

fn invalid(manifest: &str, field: Option<&str>, why: &str) -> anyhow::Error {
    let mut params = vec![("manifest", manifest)];
    if let Some(field) = field {
        params.push(("field", field));
    }
    CodedError::raised(
        error_code::EXTENSION_MANIFEST_INVALID,
        format!("the package's manifest `{manifest}` is not valid: {why}"),
        &params,
    )
}

/// The fields a manifest states, unchecked; a blank one is not stated.
#[derive(Debug, Default, PartialEq, Eq)]
struct Stated {
    name: Option<String>,
    description: Option<String>,
    version: Option<String>,
}

fn stated(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// The fields of a `plugin.json`: a JSON object, whose `name`, `description` and `version` are
/// read where they are strings.
fn plugin_fields(text: &str) -> Result<Stated, String> {
    let value: serde_json::Value =
        serde_json::from_str(text).map_err(|err| format!("it is not JSON: {err}"))?;
    let Some(object) = value.as_object() else {
        return Err("it is not a JSON object".to_string());
    };
    let field = |key: &str| {
        stated(
            object
                .get(key)
                .and_then(|value| value.as_str())
                .map(str::to_string),
        )
    };
    Ok(Stated {
        name: field("name"),
        description: field("description"),
        version: field("version"),
    })
}

/// The fields of a `SKILL.md`'s YAML front matter, between a first line `---` and the next: the
/// top-level `name`, `description` and `version` keys, each a plain or quoted scalar on its line
/// or a folded or literal block (`>`, `|`) on the indented lines after it. A file with no front
/// matter states nothing.
fn skill_fields(text: &str) -> Stated {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines = text.lines();
    if lines.next().map(str::trim_end) != Some("---") {
        return Stated::default();
    }
    let front: Vec<&str> = lines.take_while(|line| line.trim_end() != "---").collect();
    let mut fields = Stated::default();
    let mut index = 0;
    while index < front.len() {
        let line = front[index];
        index += 1;
        if line.starts_with([' ', '\t']) {
            continue;
        }
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let value = value.trim();
        let value = if value.is_empty() || value.starts_with(['>', '|']) {
            let literal = value.starts_with('|');
            let mut block = Vec::new();
            while index < front.len()
                && (front[index].starts_with([' ', '\t']) || front[index].trim().is_empty())
            {
                block.push(front[index].trim());
                index += 1;
            }
            block.join(if literal { "\n" } else { " " })
        } else {
            unquoted(value)
        };
        let slot = match key.trim() {
            "name" => &mut fields.name,
            "description" => &mut fields.description,
            "version" => &mut fields.version,
            _ => continue,
        };
        *slot = stated(Some(value));
    }
    fields
}

/// The `name` and `description` a `SKILL.md`'s front matter states, for the skill index a launch
/// gives (`super::launch`).
pub(super) fn skill_summary(text: &str) -> (Option<String>, Option<String>) {
    let fields = skill_fields(text);
    (fields.name, fields.description)
}

fn unquoted(value: &str) -> String {
    for quote in ['"', '\''] {
        if let Some(inner) = value
            .strip_prefix(quote)
            .and_then(|rest| rest.strip_suffix(quote))
        {
            return inner.to_string();
        }
    }
    value.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A version may carry a semantic version's build metadata after `+`; a name may not, and
    /// neither may start with anything but a letter or a digit.
    #[test]
    fn a_version_takes_build_metadata_and_a_name_does_not() {
        use crate::extensions::{is_valid_name, is_valid_version};
        assert!(is_valid_version("1.2.0+build.5"));
        assert!(is_valid_version("2.0.0-beta.1"));
        assert!(!is_valid_version("+1.0.0"));
        assert!(!is_valid_version("1.0/2"));
        assert!(is_valid_name("pdf-tools"));
        assert!(!is_valid_name("pdf+tools"));
        assert!(!is_valid_name("CON"));
    }

    #[test]
    fn a_skills_front_matter_states_its_fields() {
        let fields = skill_fields(
            "---\nname: pdf-tools\ndescription: >\n  Reads PDFs\n  and fills forms.\nversion: \"1.2.0\"\nmetadata:\n  name: nested\n---\n# PDF\n",
        );
        assert_eq!(
            fields,
            Stated {
                name: Some("pdf-tools".to_string()),
                description: Some("Reads PDFs and fills forms.".to_string()),
                version: Some("1.2.0".to_string()),
            }
        );
        assert_eq!(
            skill_fields("# No front matter\nname: x\n"),
            Stated::default()
        );
    }

    #[test]
    fn a_package_lists_the_skills_it_holds() {
        let dir = std::env::temp_dir().join(format!("octoboard-manifest-{}", uuid::Uuid::new_v4()));
        let skills = dir.join("skills");
        std::fs::create_dir_all(skills.join("pdf")).unwrap();
        std::fs::create_dir_all(skills.join("notes")).unwrap();
        std::fs::write(
            skills.join("pdf").join("SKILL.md"),
            "---\nname: pdf-tools\ndescription: Reads PDFs.\n---\n",
        )
        .unwrap();
        std::fs::write(skills.join("notes").join("SKILL.md"), "# Notes\n").unwrap();
        std::fs::write(dir.join("plugin.json"), r#"{"name":"office"}"#).unwrap();
        let plugin = read(&dir, find(&dir).unwrap().unwrap(), None).unwrap();
        assert_eq!(
            plugin.skills,
            vec![
                ExtensionSkill {
                    name: "notes".to_string(),
                    dir: "skills/notes".to_string(),
                    description: None
                },
                ExtensionSkill {
                    name: "pdf-tools".to_string(),
                    dir: "skills/pdf".to_string(),
                    description: Some("Reads PDFs.".to_string())
                },
            ]
        );
        std::fs::remove_dir_all(skills).unwrap();
        std::fs::remove_file(dir.join("plugin.json")).unwrap();
        std::fs::write(
            dir.join("SKILL.md"),
            "---\nname: solo\ndescription: One.\n---\n",
        )
        .unwrap();
        let skill = read(&dir, find(&dir).unwrap().unwrap(), None).unwrap();
        assert_eq!(
            skill.skills,
            vec![ExtensionSkill {
                name: "solo".to_string(),
                dir: String::new(),
                description: Some("One.".to_string())
            }]
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_plugins_manifest_states_the_string_fields_it_has() {
        assert_eq!(
            plugin_fields(
                r#"{"name":"tools","version":"0.3.1","description":" Does it ","author":{}}"#
            ),
            Ok(Stated {
                name: Some("tools".to_string()),
                description: Some("Does it".to_string()),
                version: Some("0.3.1".to_string()),
            })
        );
        assert_eq!(plugin_fields(r#"{"name":3}"#), Ok(Stated::default()));
        assert!(plugin_fields("[1]").is_err());
        assert!(plugin_fields("{").is_err());
    }

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    /// A package holding the manifest of any registered provider's plugin format is a plugin, found
    /// at that path; a plugin's manifest wins over a skill's, and a folder with neither is none.
    #[test]
    fn every_provider_plugin_format_is_recognised_and_beats_a_skill_manifest() {
        use crate::test_support::ScratchDir;
        let declared: Vec<&str> = crate::providers::plugin_manifests();
        assert!(!declared.is_empty());
        let scratch = ScratchDir::new("manifest-find");
        for (position, manifest) in declared.iter().enumerate() {
            let package = scratch.join(format!("plugin-{position}"));
            write(&package.join(manifest), r#"{"name":"tool-kit"}"#);
            let found = find(&package).unwrap().expect(manifest);
            assert_eq!(found.kind(), ExtensionKind::Plugin, "{manifest}");
            assert_eq!(found.path, *manifest);
            // A skill manifest beside it changes nothing.
            write(&package.join("SKILL.md"), "---\nname: other\n---\n");
            assert_eq!(
                find(&package).unwrap().unwrap().kind(),
                ExtensionKind::Plugin,
                "{manifest}"
            );
            let read_back =
                read(&package, find(&package).unwrap().unwrap(), Some("folder")).unwrap();
            assert_eq!(read_back.name, "tool-kit", "{manifest}");
        }
        let skill = scratch.join("skill");
        write(&skill.join("SKILL.md"), "# a skill\n");
        assert_eq!(find(&skill).unwrap().unwrap().kind(), ExtensionKind::Skill);
        let empty = scratch.join("empty");
        std::fs::create_dir_all(&empty).unwrap();
        assert!(find(&empty).unwrap().is_none());
    }

    /// A manifest that states no name leaves the package named after the folder or archive it came
    /// from; with neither a stated name nor a fallback, the package is refused, naming the manifest.
    #[test]
    fn a_package_stating_no_name_is_named_after_where_it_came_from() {
        use crate::protocol::error_code;
        use crate::test_support::{code_of, param_of, ScratchDir};
        let scratch = ScratchDir::new("manifest-name");
        let skill = scratch.join("skill");
        write(&skill.join("SKILL.md"), "# no front matter\n");
        let found = || find(&skill).unwrap().unwrap();
        let named = read(&skill, found(), Some("pdf-tools")).unwrap();
        assert_eq!(named.name, "pdf-tools");
        assert_eq!(named.skills.len(), 1);
        assert_eq!(named.skills[0].name, "pdf-tools");
        // What the front matter states wins over where the package came from.
        write(&skill.join("SKILL.md"), "---\nname: stated\n---\n");
        assert_eq!(
            read(&skill, found(), Some("pdf-tools")).unwrap().name,
            "stated"
        );

        write(&skill.join("SKILL.md"), "# no front matter\n");
        let refused = read(&skill, found(), None).unwrap_err();
        assert_eq!(code_of(&refused), error_code::EXTENSION_MANIFEST_INVALID);
        assert_eq!(param_of(&refused, "manifest"), "SKILL.md");
        assert_eq!(param_of(&refused, "field"), "name");
        let unfit = read(&skill, found(), Some("bad name")).unwrap_err();
        assert_eq!(code_of(&unfit), error_code::EXTENSION_MANIFEST_INVALID);
    }

    /// A plugin's package lists the MCP servers it declares by name, sorted, as it lists its
    /// skills, whether its manifest gives them itself, names the file of them, or leaves them to
    /// `.mcp.json`; a name an MCP server cannot bear is not listed, and a skill package lists none.
    #[test]
    fn a_plugin_package_lists_the_servers_it_declares_sorted() {
        use crate::test_support::ScratchDir;
        let manifest = crate::providers::plugin_manifests()[0];
        let scratch = ScratchDir::new("manifest-servers");
        let read_plugin = |name: &str, manifest_text: &str, files: &[(&str, &str)]| {
            let root = scratch.join(name);
            write(&root.join(manifest), manifest_text);
            for (path, text) in files {
                write(&root.join(path), text);
            }
            read(&root, find(&root).unwrap().unwrap(), None)
                .unwrap()
                .servers
        };
        let inline = r#"{"name":"inline","mcpServers":{"zeta":{"command":"z"},"alpha":{"command":"a"},"bad name":{"command":"b"}}}"#;
        assert_eq!(read_plugin("inline", inline, &[]), ["alpha", "zeta"]);
        let by_file = r#"{"name":"by-file","mcpServers":"./servers.json"}"#;
        assert_eq!(
            read_plugin(
                "by-file",
                by_file,
                &[(
                    "servers.json",
                    r#"{"beta":{"command":"b"},"alpha":{"command":"a"}}"#
                )]
            ),
            ["alpha", "beta"]
        );
        assert_eq!(
            read_plugin(
                "dot-mcp",
                r#"{"name":"dot-mcp"}"#,
                &[(".mcp.json", r#"{"mcpServers":{"gamma":{"command":"g"}}}"#)]
            ),
            ["gamma"]
        );
        assert!(read_plugin("none", r#"{"name":"none"}"#, &[]).is_empty());

        let skill = scratch.join("skill");
        write(&skill.join("SKILL.md"), "---\nname: lone\n---\n");
        write(
            &skill.join(".mcp.json"),
            r#"{"mcpServers":{"gamma":{"command":"g"}}}"#,
        );
        let held = read(&skill, find(&skill).unwrap().unwrap(), None).unwrap();
        assert!(held.servers.is_empty());
    }
}
