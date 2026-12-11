//! Looking at a source and importing skills from it, end to end: a folder with nested skills, a
//! package, a refused import that leaves nothing, and a git repository cloned once for the
//! requests that follow on it.

use std::path::Path;
use std::sync::Arc;

use crate::coordinator::handle;
use crate::protocol::{
    error_code, Code, Event, ExtensionKind, ExtensionOrigin, ExtensionPackage, InspectedPackage,
    InspectedSkill, RequestBody,
};
use crate::state::AppState;
use crate::test_support::{app_state, code_of, git, ScratchDir};

fn skill(name: &str, description: &str) -> String {
    format!("---\nname: {name}\ndescription: {description}\n---\n# {name}\n")
}

fn write(dir: &Path, files: &[(&str, &str)]) {
    for (path, content) in files {
        let path = dir.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    }
}

struct Inspected {
    package: Option<InspectedPackage>,
    skills: Vec<InspectedSkill>,
    marketplace: bool,
}

async fn inspect(state: &Arc<AppState>, source: &str) -> anyhow::Result<Inspected> {
    let reply = handle(
        state,
        Some("r".to_string()),
        RequestBody::InspectExtensionSource {
            source: source.to_string(),
        },
    )
    .await?;
    match reply {
        Some(Event::ExtensionSourceInspected {
            package,
            skills,
            marketplace,
            ..
        }) => Ok(Inspected {
            package,
            skills,
            marketplace,
        }),
        other => panic!("an inspection is answered with extension_source_inspected, not {other:?}"),
    }
}

async fn import_skills(
    state: &Arc<AppState>,
    source: &str,
    skills: &[&str],
) -> anyhow::Result<Vec<ExtensionPackage>> {
    let reply = handle(
        state,
        Some("r".to_string()),
        RequestBody::ImportExtensionSkills {
            source: source.to_string(),
            skills: skills.iter().map(|skill| skill.to_string()).collect(),
        },
    )
    .await?;
    match reply {
        Some(Event::ExtensionSkillsImported { extensions, .. }) => Ok(extensions),
        other => panic!("an import is answered with extension_skills_imported, not {other:?}"),
    }
}

async fn refusal(state: &Arc<AppState>, source: &str, skills: &[&str]) -> Code {
    code_of(&import_skills(state, source, skills).await.unwrap_err())
}

fn library(state: &AppState) -> Vec<ExtensionPackage> {
    state.store.list_extensions().unwrap()
}

/// A folder holding the skills `alpha` and `beta` (the second inside a folder of its own), and
/// what a search must pass over.
fn skills_folder(label: &str) -> ScratchDir {
    let dir = ScratchDir::new(label);
    write(
        &dir,
        &[
            ("alpha/SKILL.md", &skill("alpha", "The first.")),
            ("alpha/inner/SKILL.md", &skill("inner", "Inside a skill.")),
            ("group/beta/SKILL.md", "# No front matter\n"),
            (".hidden/gamma/SKILL.md", &skill("gamma", "Hidden.")),
            ("node_modules/delta/SKILL.md", &skill("delta", "Vendored.")),
            ("notes/README.md", "not a skill"),
        ],
    );
    dir
}

#[tokio::test]
async fn a_folder_of_skills_lists_each_below_its_top_and_skips_what_is_not_one() {
    let (state, _dir) = app_state("skills-inspect-folder");
    let folder = skills_folder("skills-inspect-folder-source");
    write(
        &folder,
        &[(
            ".claude-plugin/marketplace.json",
            r#"{"name":"m","plugins":[]}"#,
        )],
    );
    let inspected = inspect(&state, &folder.to_string_lossy()).await.unwrap();
    assert_eq!(inspected.package, None);
    assert!(inspected.marketplace, "a catalogue at the top is reported");
    let listed: Vec<_> = inspected
        .skills
        .iter()
        .map(|skill| {
            (
                skill.path.as_str(),
                skill.name.as_str(),
                skill.description.as_deref(),
            )
        })
        .collect();
    assert_eq!(
        listed,
        [
            ("alpha", "alpha", Some("The first.")),
            ("group/beta", "beta", None),
        ]
    );
}

#[tokio::test]
async fn skills_deeper_than_six_folders_are_not_listed() {
    let (state, _dir) = app_state("skills-inspect-depth");
    let folder = ScratchDir::new("skills-inspect-depth-source");
    write(
        &folder,
        &[
            ("a/b/c/d/e/six/SKILL.md", &skill("six", "")),
            ("a/b/c/d/e/f/seven/SKILL.md", &skill("seven", "")),
        ],
    );
    let inspected = inspect(&state, &folder.to_string_lossy()).await.unwrap();
    let paths: Vec<_> = inspected.skills.iter().map(|s| s.path.as_str()).collect();
    assert_eq!(paths, ["a/b/c/d/e/six"]);
    assert!(!inspected.marketplace);
}

#[tokio::test]
async fn a_source_that_is_a_package_names_it_and_lists_no_skills() {
    let (state, _dir) = app_state("skills-inspect-package");
    let folder = ScratchDir::new("skills-inspect-package-source");
    write(
        &folder,
        &[
            ("SKILL.md", &skill("whole", "All of it.")),
            ("inner/SKILL.md", &skill("inner", "")),
        ],
    );
    let inspected = inspect(&state, &folder.to_string_lossy()).await.unwrap();
    let package = inspected.package.expect("the folder is a package");
    assert_eq!(
        (
            package.kind,
            package.name.as_str(),
            package.description.as_deref()
        ),
        (ExtensionKind::Skill, "whole", Some("All of it."))
    );
    assert!(inspected.skills.is_empty());
}

#[tokio::test]
async fn a_source_with_neither_a_package_nor_a_skill_is_not_recognised() {
    let (state, _dir) = app_state("skills-inspect-nothing");
    let folder = ScratchDir::new("skills-inspect-nothing-source");
    write(&folder, &[("notes/README.md", "nothing")]);
    let err = inspect(&state, &folder.to_string_lossy())
        .await
        .err()
        .unwrap();
    assert_eq!(code_of(&err), error_code::EXTENSION_NOT_RECOGNISED);
}

#[tokio::test]
async fn a_source_that_is_only_a_marketplace_is_answered_as_one_but_not_imported() {
    let (state, _dir) = app_state("skills-inspect-marketplace");
    let folder = ScratchDir::new("skills-inspect-marketplace-source");
    write(
        &folder,
        &[(
            ".claude-plugin/marketplace.json",
            r#"{"name":"m","plugins":[]}"#,
        )],
    );
    let inspected = inspect(&state, &folder.to_string_lossy()).await.unwrap();
    assert_eq!(inspected.package, None);
    assert!(inspected.skills.is_empty());
    assert!(inspected.marketplace);
    assert_eq!(
        refusal(&state, &folder.to_string_lossy(), &["x"]).await,
        error_code::PATH_NOT_FOUND
    );
    let err = handle(
        &state,
        None,
        RequestBody::ImportExtension {
            path: folder.to_string_lossy().into_owned(),
        },
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&err), error_code::EXTENSION_NOT_RECOGNISED);
}

#[tokio::test]
async fn the_skills_picked_are_each_imported_as_a_package_of_their_own() {
    let (state, _dir) = app_state("skills-import");
    let folder = skills_folder("skills-import-source");
    let imported = import_skills(&state, &folder.to_string_lossy(), &["group/beta", "alpha"])
        .await
        .unwrap();
    let names: Vec<_> = imported
        .iter()
        .map(|package| package.name.as_str())
        .collect();
    assert_eq!(names, ["beta", "alpha"]);
    for package in &imported {
        assert_eq!(package.kind, ExtensionKind::Skill);
        assert_eq!(package.origin, ExtensionOrigin::Import);
        assert!(Path::new(&package.versions[0].path)
            .join("SKILL.md")
            .is_file());
    }
    assert_eq!(library(&state).len(), 2);
}

#[tokio::test]
async fn a_name_taken_refuses_the_whole_request_and_installs_nothing() {
    let (state, _dir) = app_state("skills-import-taken");
    let folder = skills_folder("skills-import-taken-source");
    import_skills(&state, &folder.to_string_lossy(), &["group/beta"])
        .await
        .unwrap();
    let before = library(&state);
    assert_eq!(
        refusal(&state, &folder.to_string_lossy(), &["alpha", "group/beta"]).await,
        error_code::EXTENSION_NAME_TAKEN
    );
    assert_eq!(library(&state), before, "alpha was not installed");
    assert!(
        !state
            .extensions
            .package_dir(ExtensionOrigin::Import, "alpha")
            .exists(),
        "and left no files"
    );
}

#[tokio::test]
async fn one_name_twice_in_a_request_refuses_it() {
    let (state, _dir) = app_state("skills-import-twice");
    let folder = skills_folder("skills-import-twice-source");
    assert_eq!(
        refusal(&state, &folder.to_string_lossy(), &["alpha", "alpha"]).await,
        error_code::EXTENSION_NAME_TAKEN
    );
    assert!(library(&state).is_empty());
}

#[tokio::test]
async fn a_request_that_names_no_skill_or_a_path_that_is_none_is_refused() {
    let (state, _dir) = app_state("skills-import-refused");
    let folder = skills_folder("skills-import-refused-source");
    let source = folder.to_string_lossy().into_owned();
    assert_eq!(
        refusal(&state, &source, &[]).await,
        error_code::FIELD_REQUIRED
    );
    assert_eq!(
        refusal(&state, &source, &["../elsewhere"]).await,
        error_code::EXTENSION_PACKAGE_UNSAFE
    );
    assert_eq!(
        refusal(&state, &source, &["notes"]).await,
        error_code::EXTENSION_NOT_RECOGNISED
    );
    assert_eq!(
        refusal(&state, &source, &["absent"]).await,
        error_code::PATH_NOT_FOUND
    );
    assert!(library(&state).is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn a_link_out_of_the_source_is_neither_listed_nor_imported() {
    let (state, _dir) = app_state("skills-import-link");
    let outside = ScratchDir::new("skills-import-link-outside");
    write(&outside, &[("SKILL.md", &skill("outside", ""))]);
    let folder = skills_folder("skills-import-link-source");
    std::os::unix::fs::symlink(&*outside, folder.join("linked")).unwrap();
    let inspected = inspect(&state, &folder.to_string_lossy()).await.unwrap();
    assert!(inspected.skills.iter().all(|skill| skill.path != "linked"));
    assert_eq!(
        refusal(&state, &folder.to_string_lossy(), &["linked"]).await,
        error_code::EXTENSION_PACKAGE_UNSAFE
    );
}

/// A zip archive at `path` holding `files`.
fn write_zip(path: &Path, files: &[(&str, &str)]) {
    use std::io::Write;
    let mut zip = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
    let options = zip::write::SimpleFileOptions::default();
    for (name, content) in files {
        zip.start_file(*name, options).unwrap();
        zip.write_all(content.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
}

#[tokio::test]
async fn a_zip_archive_of_skills_is_looked_through_and_imported_from() {
    let (state, _dir) = app_state("skills-zip");
    let dir = ScratchDir::new("skills-zip-source");
    let archive = dir.join("skills.zip");
    write_zip(
        &archive,
        &[
            ("pack/one/SKILL.md", &skill("one", "First.")),
            ("pack/group/two/SKILL.md", &skill("two", "Second.")),
            ("pack/notes/README.md", "not a skill"),
        ],
    );
    let source = archive.to_string_lossy().into_owned();
    let inspected = inspect(&state, &source).await.unwrap();
    assert_eq!(inspected.package, None);
    let listed: Vec<_> = inspected
        .skills
        .iter()
        .map(|skill| (skill.path.as_str(), skill.name.as_str()))
        .collect();
    // Paths are below the archive's top, the zipped folder included.
    assert_eq!(listed, [("pack/group/two", "two"), ("pack/one", "one")]);
    let imported = import_skills(&state, &source, &["pack/group/two"])
        .await
        .unwrap();
    assert_eq!(imported.len(), 1);
    assert_eq!(imported[0].name, "two");
    assert_eq!(imported[0].kind, ExtensionKind::Skill);
}

#[tokio::test]
async fn a_zip_archive_that_is_a_package_names_it() {
    let (state, _dir) = app_state("skills-zip-package");
    let dir = ScratchDir::new("skills-zip-package-source");
    let archive = dir.join("whole.zip");
    write_zip(&archive, &[("SKILL.md", &skill("whole", "All of it."))]);
    let inspected = inspect(&state, &archive.to_string_lossy()).await.unwrap();
    let package = inspected.package.expect("the archive is a package");
    assert_eq!(
        (package.kind, package.name.as_str()),
        (ExtensionKind::Skill, "whole")
    );
    assert!(inspected.skills.is_empty());
}

#[tokio::test]
async fn at_most_the_first_five_hundred_skills_by_path_are_listed() {
    let (state, _dir) = app_state("skills-inspect-cap");
    let folder = ScratchDir::new("skills-inspect-cap-source");
    let total = crate::extensions::inspect::MAX_SKILLS + 1;
    for index in 0..total {
        write(
            &folder,
            &[(&format!("s{index:04}/SKILL.md"), &skill("s", ""))],
        );
    }
    let inspected = inspect(&state, &folder.to_string_lossy()).await.unwrap();
    assert_eq!(
        inspected.skills.len(),
        crate::extensions::inspect::MAX_SKILLS
    );
    assert_eq!(inspected.skills[0].path.as_str(), "s0000");
    assert!(
        inspected
            .skills
            .iter()
            .all(|skill| skill.path != format!("s{:04}", total - 1)),
        "the last by path is the one left out"
    );
}

#[tokio::test]
async fn a_relative_path_starting_with_a_dot_is_refused_as_not_absolute() {
    let (state, _dir) = app_state("skills-relative");
    assert_eq!(
        code_of(&inspect(&state, "./skills").await.err().unwrap()),
        error_code::PATH_NOT_ABSOLUTE
    );
    assert_eq!(
        refusal(&state, "../skills", &["a"]).await,
        error_code::PATH_NOT_ABSOLUTE
    );
}

/// A git repository in a scratch directory holding `files`, committed.
fn repository(label: &str, files: &[(&str, &str)]) -> ScratchDir {
    let dir = ScratchDir::new(label);
    git(&dir, &["init", "-q"]);
    write(&dir, files);
    git(&dir, &["add", "-A"]);
    git(&dir, &["commit", "-q", "-m", "skills"]);
    dir
}

fn file_url(dir: &Path) -> String {
    format!("file://{}", dir.to_string_lossy())
}

#[tokio::test]
async fn a_git_source_is_cloned_once_for_the_requests_that_follow_on_it() {
    let (state, _dir) = app_state("skills-git");
    let repo = repository(
        "skills-git-source",
        &[
            ("skills/alpha/SKILL.md", &skill("alpha", "The first.")),
            ("skills/beta/SKILL.md", &skill("beta", "The second.")),
        ],
    );
    let url = file_url(&repo);
    let inspected = inspect(&state, &url).await.unwrap();
    let paths: Vec<_> = inspected.skills.iter().map(|s| s.path.as_str()).collect();
    assert_eq!(paths, ["skills/alpha", "skills/beta"]);
    // The repository is gone: the next request can only be served from the kept clone.
    drop(repo);
    let imported = import_skills(&state, &url, &["skills/beta"]).await.unwrap();
    assert_eq!(imported.len(), 1);
    assert_eq!(imported[0].name, "beta");
    assert!(
        !Path::new(&imported[0].versions[0].path)
            .join(".git")
            .exists(),
        "the package holds no repository records"
    );
}

#[tokio::test]
async fn a_repository_that_cannot_be_cloned_is_refused_as_a_failed_fetch() {
    let (state, dir) = app_state("skills-git-missing");
    let url = file_url(&dir.join("no-such-repository"));
    let err = inspect(&state, &url).await.err().unwrap();
    assert_eq!(
        code_of(&err),
        error_code::EXTENSION_MARKETPLACE_FETCH_FAILED
    );
}

#[tokio::test]
async fn a_package_imported_from_a_git_source_is_named_for_its_repository_where_it_has_no_name() {
    let (state, _dir) = app_state("skills-git-import");
    let repo = repository(
        "skills-git-import-source",
        &[("SKILL.md", "# A skill with no front matter\n")],
    );
    let reply = handle(
        &state,
        Some("r".to_string()),
        RequestBody::ImportExtension {
            path: file_url(&repo),
        },
    )
    .await
    .unwrap();
    let Some(Event::ExtensionImported { extension, .. }) = reply else {
        panic!("an import is answered with extension_imported, not {reply:?}");
    };
    let repository_name = repo.file_name().unwrap().to_string_lossy().into_owned();
    assert_eq!(extension.name, repository_name);
    assert_eq!(library(&state).len(), 1);
}
