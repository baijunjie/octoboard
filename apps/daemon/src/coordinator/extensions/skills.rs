//! Importing skills straight from a source that holds several: `inspect_extension_source` lists
//! what a folder, an archive or a git source holds, and `import_extension_skills` imports the
//! skills picked from it, each as a skill package of its own. The source is read where it is, or
//! from the clone or unpacked archive [`super::source::prepare`] hands over.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::Result;

use super::source::{self, Forms};
use super::{
    announce, give_default_rules, install_staged, lock_library_writes, on_own_thread,
    refuse_name_taken, replied,
};
use crate::extensions::{inspect, SKILL_MANIFEST};
use crate::host_tools::Pace;
use crate::protocol::{
    error_code, CodedError, Event, ExtensionKind, ExtensionPackage, InspectedPackage,
    InspectedSkill,
};
use crate::state::AppState;
use crate::wire_path::RelPath;

/// `inspect_extension_source`: answers with what `given` holds.
pub async fn inspect(
    state: &Arc<AppState>,
    request_id: Option<String>,
    given: String,
    pace: Pace,
) -> Result<Option<Event>> {
    let located = source::parse(&given, Forms::Package)?;
    let state = state.clone();
    let inspection = on_own_thread("extension-source-inspect", move || {
        let prepared = source::prepare(&state, &located, pace)?;
        inspect::inspect(
            &prepared.root,
            prepared.fallback_name.as_deref(),
            Path::new(&given),
            source::takes_marketplace(&located),
        )
    })
    .await?;
    Ok(Some(Event::ExtensionSourceInspected {
        id: request_id,
        package: inspection.package.map(|package| InspectedPackage {
            kind: package.kind,
            name: package.name,
            description: package.description,
        }),
        skills: inspection
            .skills
            .into_iter()
            .map(|skill| InspectedSkill {
                path: skill.path.to_wire(),
                name: skill.name,
                description: skill.description,
            })
            .collect(),
        truncated: inspection.truncated,
        marketplace: inspection.marketplace,
    }))
}

/// `import_extension_skills`: imports each of `skills`, folders of the source `given`, as a skill
/// package of its own, all or none, and answers with the packages recorded.
pub async fn import(
    state: &Arc<AppState>,
    request_id: Option<String>,
    given: String,
    skills: Vec<String>,
    pace: Pace,
) -> Result<Option<Event>> {
    if skills.is_empty() {
        return Err(super::super::validate::field_required("skills"));
    }
    let located = source::parse(&given, Forms::Package)?;
    let imported = {
        let state = state.clone();
        on_own_thread("extension-skills-import", move || {
            import_blocking(&state, &located, &skills, pace)
        })
        .await?
    };
    Ok(Some(Event::ExtensionSkillsImported {
        id: request_id,
        extensions: imported
            .into_iter()
            .map(|package| replied(state, package))
            .collect(),
    }))
}

fn import_blocking(
    state: &Arc<AppState>,
    located: &source::Located,
    skills: &[String],
    pace: Pace,
) -> Result<Vec<ExtensionPackage>> {
    let prepared = source::prepare(state, located, pace)?;
    let top = crate::hostfs::canonical(&prepared.root)?;
    let origin = crate::protocol::ExtensionOrigin::Import;
    // Everything is staged and checked before anything is installed.
    let mut staged = Vec::new();
    let mut names = HashSet::new();
    for path in skills {
        let dir = skill_dir(&top, path)?;
        let one = state.extensions.stage_named(&dir, None)?;
        let manifest = one.manifest();
        if manifest.kind != ExtensionKind::Skill {
            return Err(not_a_skill(path));
        }
        refuse_name_taken(state, origin, manifest)?;
        if !names.insert(manifest.name.to_lowercase()) {
            return Err(CodedError::raised(
                error_code::EXTENSION_NAME_TAKEN,
                format!("the request names a skill {} more than once", manifest.name),
                &[("name", &manifest.name), ("kind", manifest.kind.as_str())],
            ));
        }
        staged.push(one);
    }
    let _writes = lock_library_writes();
    // The library may have changed since each was checked.
    for one in &staged {
        refuse_name_taken(state, origin, one.manifest())?;
    }
    let mut installed: Vec<(ExtensionPackage, PathBuf)> = Vec::new();
    for one in staged {
        match install_staged(state, one, origin) {
            Ok(package) => {
                let dir = PathBuf::from(&package.versions[0].path);
                installed.push((package, dir));
            }
            Err(err) => {
                for (package, dir) in installed.iter().rev() {
                    if let Err(undo) = state.store.delete_extension(&package.id) {
                        tracing::warn!("could not take back the skill {}: {undo}", package.name);
                    }
                    state.extensions.discard(dir);
                }
                return Err(err);
            }
        }
    }
    for (package, _) in &installed {
        give_default_rules(state, &package.id);
    }
    announce(state);
    Ok(installed.into_iter().map(|(package, _)| package).collect())
}

/// The folder `path` of the source whose canonical top is `top`, which `inspect_extension_source`
/// would list: below the top, with no `..`, and a folder holding a `SKILL.md`.
fn skill_dir(top: &Path, path: &str) -> Result<PathBuf> {
    let unsafe_path = || {
        CodedError::raised(
            error_code::EXTENSION_PACKAGE_UNSAFE,
            format!("the skill `{path}` is not a folder inside the source"),
            &[("entry", path)],
        )
    };
    let rel = RelPath::parse(path)
        .filter(|rel| !rel.is_root())
        .ok_or_else(unsafe_path)?;
    let joined = top.join(rel.host_path().ok_or_else(unsafe_path)?);
    let dir = match crate::hostfs::canonical(&joined) {
        Ok(dir) => dir,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(CodedError::raised(
                error_code::PATH_NOT_FOUND,
                format!("`{path}` is no folder of the source"),
                &[("path", path)],
            ));
        }
        Err(err) => {
            return Err(anyhow::Error::new(err).context(format!("resolving `{path}`")));
        }
    };
    if !dir.starts_with(top) || !dir.is_dir() {
        return Err(unsafe_path());
    }
    let has_manifest = std::fs::symlink_metadata(dir.join(SKILL_MANIFEST))
        .is_ok_and(|metadata| metadata.is_file());
    if !has_manifest {
        return Err(not_a_skill(path));
    }
    Ok(dir)
}

fn not_a_skill(path: &str) -> anyhow::Error {
    CodedError::raised(
        error_code::EXTENSION_NOT_RECOGNISED,
        format!("`{path}` holds no SKILL.md"),
        &[("path", path)],
    )
}

#[cfg(test)]
mod tests;
