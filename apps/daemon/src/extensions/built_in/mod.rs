//! The packages Octoboard ships in the library itself, versioned with the application: their files
//! are compiled into the daemon and written out as a package the library stages and installs like
//! any other (`coordinator::extensions::built_in` installs them at startup). A built-in package
//! cannot be deleted; its rules can be changed or removed like any package's.
//!
//! The one built-in package is the orchestration plugin, whose skill tells a session that
//! coordinates child sessions how to gather their work on a temporary integration branch. Its
//! files live beside this module, under `orchestration/`, as the package holds them; its manifest
//! is written here, so that its version is always the application's.

use std::path::Path;

use anyhow::{Context, Result};

/// The orchestration plugin's name in the library.
pub const ORCHESTRATION: &str = "octoboard-orchestration";

/// What the orchestration plugin's manifest says it is.
const ORCHESTRATION_DESCRIPTION: &str = "Octoboard's built-in guidance for a session that \
    coordinates child sessions: their branches are gathered on a temporary integration branch, \
    which is delivered into the target branch once all their work is in.";

/// The orchestration plugin's files other than its manifest, by path below the package's top.
const ORCHESTRATION_FILES: &[(&str, &str)] = &[(
    "skills/orchestrate-child-sessions/SKILL.md",
    include_str!("orchestration/skills/orchestrate-child-sessions/SKILL.md"),
)];

/// Writes the orchestration plugin as of the version `version` into the empty or absent directory
/// `dir`, for [`super::Library::stage`] to take. Its manifest is written where every registered
/// provider's plugin format keeps one (`crate::providers::plugin_manifests`), so that an agent
/// loading the plugin whole finds it in the place its own format looks.
pub fn write_orchestration(dir: &Path, version: &str) -> Result<()> {
    let manifest = serde_json::to_string_pretty(&serde_json::json!({
        "name": ORCHESTRATION,
        "version": version,
        "description": ORCHESTRATION_DESCRIPTION,
    }))
    .expect("a JSON value serializes");
    let manifests = crate::providers::plugin_manifests()
        .into_iter()
        .map(|path| (path, manifest.as_str()));
    for (path, content) in manifests.chain(ORCHESTRATION_FILES.iter().copied()) {
        let path = dir.join(path);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("creating `{}`", parent.display()))?;
        }
        std::fs::write(&path, content).with_context(|| format!("writing `{}`", path.display()))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
