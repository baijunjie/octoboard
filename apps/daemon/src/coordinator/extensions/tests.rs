//! The extension library's requests end to end: a skill and a plugin each imported from a folder
//! and from a zip archive, listed, read and deleted, and the imports refused.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use zip::write::SimpleFileOptions;

use crate::coordinator::handle;
use crate::protocol::{
    error_code, Code, Event, ExtensionFileKind, ExtensionKind, ExtensionOrigin, ExtensionPackage,
    RequestBody,
};
use crate::state::AppState;
use crate::test_support::{app_state, code_of, ScratchDir};

const SKILL_MD: &str =
    "---\nname: pdf-tools\ndescription: Reads PDFs.\n---\n# PDF tools\n\nRead the PDF.\n";
const PLUGIN_JSON: &str =
    r#"{"name":"review-kit","version":"1.4.0","description":"Review helpers."}"#;

/// The files of a skill package, by path below its top.
fn skill_files() -> Vec<(&'static str, &'static str)> {
    vec![
        ("SKILL.md", SKILL_MD),
        ("scripts/fill.py", "print('fill')\n"),
    ]
}

/// The files of a plugin package, by path below its top.
fn plugin_files() -> Vec<(&'static str, &'static str)> {
    vec![
        (".claude-plugin/plugin.json", PLUGIN_JSON),
        (
            "skills/review/SKILL.md",
            "---\nname: review\n---\nReview.\n",
        ),
        (".mcp.json", "{}"),
    ]
}

fn write_folder(dir: &Path, files: &[(&str, &str)]) -> PathBuf {
    for (path, content) in files {
        let path = dir.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, content).unwrap();
    }
    dir.to_path_buf()
}

/// A zip archive at `path` holding `files`, each below `prefix` (a folder name ending in `/`, or
/// empty).
fn write_zip(path: &Path, prefix: &str, files: &[(&str, &str)]) -> PathBuf {
    let mut zip = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
    // Named, since the default falls back to stored entries where deflate is not built.
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for (name, content) in files {
        zip.start_file(format!("{prefix}{name}"), options).unwrap();
        zip.write_all(content.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
    path.to_path_buf()
}

async fn import(state: &Arc<AppState>, path: &Path) -> anyhow::Result<ExtensionPackage> {
    let reply = handle(
        state,
        Some("r".to_string()),
        RequestBody::ImportExtension {
            path: path.to_string_lossy().into_owned(),
        },
    )
    .await?;
    match reply {
        Some(Event::ExtensionImported { extension, .. }) => Ok(extension),
        other => panic!("an import is answered with extension_imported, not {other:?}"),
    }
}

async fn refusal(state: &Arc<AppState>, path: &Path) -> Code {
    code_of(&import(state, path).await.unwrap_err())
}

async fn list(state: &Arc<AppState>) -> Vec<ExtensionPackage> {
    match handle(state, None, RequestBody::ListExtensions)
        .await
        .unwrap()
    {
        Some(Event::ExtensionList { extensions, .. }) => extensions,
        other => panic!("a list is answered with extension_list, not {other:?}"),
    }
}

async fn read(
    state: &Arc<AppState>,
    extension: &str,
    path: &str,
) -> anyhow::Result<Option<String>> {
    let file = read_content(state, extension, path).await?;
    assert!(!file.truncated);
    Ok(file.body.text)
}

async fn read_content(
    state: &Arc<AppState>,
    extension: &str,
    path: &str,
) -> anyhow::Result<crate::protocol::ExtensionFileContent> {
    let reply = handle(
        state,
        None,
        RequestBody::ReadExtensionFile {
            extension: extension.to_string(),
            path: path.to_string(),
        },
    )
    .await?;
    match reply {
        Some(Event::ExtensionFileRead { file, .. }) => Ok(file),
        other => panic!("a read is answered with extension_file_read, not {other:?}"),
    }
}

async fn delete(state: &Arc<AppState>, extension: &str) -> anyhow::Result<()> {
    let reply = handle(
        state,
        None,
        RequestBody::DeleteExtension {
            extension: extension.to_string(),
        },
    )
    .await?;
    assert!(reply.is_none(), "a delete is answered with ack");
    Ok(())
}

/// Every path below `dir`, files and directories, relative to it.
fn everything_below(dir: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut pending = vec![dir.to_path_buf()];
    while let Some(next) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(&next) else {
            continue;
        };
        for entry in entries {
            let path = entry.unwrap().path();
            found.push(path.strip_prefix(dir).unwrap().to_path_buf());
            if path.is_dir() {
                pending.push(path);
            }
        }
    }
    found.sort();
    found
}

/// The packages' files left in the library: anything but the empty origin directories.
fn library_files(state: &AppState) -> Vec<PathBuf> {
    everything_below(state.extensions.root())
        .into_iter()
        .filter(|path| path.components().count() > 1)
        .collect()
}

/// A skill and a plugin, each from a folder and from a zip archive, are listed with their kind,
/// origin and version, a file of each reads back, and each deleted leaves nothing behind.
#[tokio::test]
async fn packages_from_folders_and_archives_are_imported_listed_read_and_deleted() {
    let (state, dir) = app_state("extensions-import");
    let mut events = state.subscribe();
    let sources = [
        (
            "skill folder",
            write_folder(&dir.join("src/pdf-tools"), &skill_files()),
            ExtensionKind::Skill,
            "pdf-tools",
            None,
            ("scripts/fill.py", "print('fill')\n"),
        ),
        (
            "skill archive",
            // A folder at the archive's top, as a zipped folder is.
            write_zip(
                &dir.join("notes.zip"),
                "notes/",
                &[("SKILL.md", "---\ndescription: Notes.\n---\nTake notes.\n")],
            ),
            ExtensionKind::Skill,
            "notes",
            None,
            ("SKILL.md", "---\ndescription: Notes.\n---\nTake notes.\n"),
        ),
        (
            "plugin folder",
            write_folder(&dir.join("src/review"), &plugin_files()),
            ExtensionKind::Plugin,
            "review-kit",
            Some("1.4.0"),
            (".claude-plugin/plugin.json", PLUGIN_JSON),
        ),
        (
            "plugin archive",
            write_zip(
                &dir.join("deploy.zip"),
                "",
                &[
                    (
                        "plugin.json",
                        r#"{"name":"deploy","version":"2.0.0-beta.1"}"#,
                    ),
                    ("hooks/hooks.json", "{}"),
                ],
            ),
            ExtensionKind::Plugin,
            "deploy",
            Some("2.0.0-beta.1"),
            ("hooks/hooks.json", "{}"),
        ),
    ];
    let mut imported = Vec::new();
    for (what, source, kind, name, version, (file, content)) in &sources {
        let package = import(&state, source)
            .await
            .unwrap_or_else(|err| panic!("{what}: {err:#}"));
        assert_eq!(
            (
                package.kind,
                package.origin,
                package.name.as_str(),
                package.version.as_deref()
            ),
            (*kind, ExtensionOrigin::Import, *name, *version),
            "{what}"
        );
        assert!(!package.auto_update);
        assert_eq!(package.versions.len(), 1);
        assert_eq!(package.versions[0].id, package.current_version);
        let stored = PathBuf::from(&package.versions[0].path);
        assert_eq!(
            stored,
            state
                .extensions
                .version_dir(ExtensionOrigin::Import, name, *version),
            "{what}"
        );
        assert!(
            matches!(events.try_recv(), Ok(Event::ExtensionList { id: None, extensions }) if extensions.iter().any(|listed| listed.id == package.id)),
            "{what}: every client hears of the import"
        );
        assert_eq!(
            read(&state, &package.id, file).await.unwrap().as_deref(),
            Some(*content),
            "{what}"
        );
        imported.push(package);
    }
    // The source is copied, not moved.
    assert!(dir.join("src/pdf-tools/SKILL.md").is_file());
    assert_eq!(
        imported[1].description.as_deref(),
        Some("Notes."),
        "a skill's description is its front matter's"
    );

    let listed = list(&state).await;
    assert_eq!(listed.len(), 4);
    let mut names: Vec<_> = listed.iter().map(|package| package.name.as_str()).collect();
    names.sort();
    assert_eq!(names, ["deploy", "notes", "pdf-tools", "review-kit"]);

    let files = match handle(
        &state,
        None,
        RequestBody::ListExtensionFiles {
            extension: imported[2].id.clone(),
        },
    )
    .await
    .unwrap()
    {
        Some(Event::ExtensionFiles { files, .. }) => files,
        other => panic!("{other:?}"),
    };
    let tree: Vec<_> = files
        .iter()
        .map(|file| (file.path.as_str(), file.kind))
        .collect();
    assert_eq!(
        tree,
        [
            (".claude-plugin", ExtensionFileKind::Directory),
            (".claude-plugin/plugin.json", ExtensionFileKind::File),
            (".mcp.json", ExtensionFileKind::File),
            ("skills", ExtensionFileKind::Directory),
            ("skills/review", ExtensionFileKind::Directory),
            ("skills/review/SKILL.md", ExtensionFileKind::File),
        ]
    );
    assert_eq!(files[1].size, Some(PLUGIN_JSON.len() as u64));

    for package in &imported {
        delete(&state, &package.id).await.unwrap();
        assert!(matches!(
            events.try_recv(),
            Ok(Event::ExtensionList { id: None, extensions }) if extensions.iter().all(|listed| listed.id != package.id)
        ));
        assert!(!Path::new(&package.versions[0].path).exists());
    }
    assert!(list(&state).await.is_empty());
    assert_eq!(library_files(&state), Vec::<PathBuf>::new());
    assert_eq!(
        code_of(&delete(&state, &imported[0].id).await.unwrap_err()),
        error_code::UNKNOWN_EXTENSION
    );
    drop(dir);
}

/// What is no package, breaks a rule or clashes is refused, and leaves nothing in the library.
#[tokio::test]
async fn an_import_that_breaks_a_rule_is_refused_and_leaves_nothing() {
    let (state, dir) = app_state("extensions-refused");
    let cases: Vec<(&str, PathBuf, Code)> = vec![
        (
            "no manifest",
            write_folder(&dir.join("plain"), &[("README.md", "hi")]),
            error_code::EXTENSION_NOT_RECOGNISED,
        ),
        (
            "not an archive",
            write_folder(&dir.join("text"), &[("x.txt", "hi")]).join("x.txt"),
            error_code::EXTENSION_ARCHIVE_UNREADABLE,
        ),
        (
            "a missing path",
            dir.join("nowhere"),
            error_code::PATH_NOT_FOUND,
        ),
        (
            "an entry climbing out",
            write_zip(
                &dir.join("climb.zip"),
                "",
                &[("SKILL.md", SKILL_MD), ("../escape.txt", "x")],
            ),
            error_code::EXTENSION_PACKAGE_UNSAFE,
        ),
        (
            "an absolute entry",
            write_zip(
                &dir.join("absolute.zip"),
                "",
                &[("SKILL.md", SKILL_MD), ("/tmp/escape.txt", "x")],
            ),
            error_code::EXTENSION_PACKAGE_UNSAFE,
        ),
        (
            "a name that names no directory",
            write_folder(
                &dir.join("badname"),
                &[("plugin.json", r#"{"name":"../up"}"#)],
            ),
            error_code::EXTENSION_MANIFEST_INVALID,
        ),
        (
            "an unreadable manifest",
            write_folder(&dir.join("badjson"), &[("plugin.json", "{")]),
            error_code::EXTENSION_MANIFEST_INVALID,
        ),
    ];
    for (what, source, code) in cases {
        assert_eq!(refusal(&state, &source).await, code, "{what}");
        assert_eq!(library_files(&state), Vec::<PathBuf>::new(), "{what}");
    }
    assert_eq!(
        code_of(
            &handle(
                &state,
                None,
                RequestBody::ImportExtension {
                    path: "./relative/dir".to_string(),
                },
            )
            .await
            .unwrap_err()
        ),
        error_code::PATH_NOT_ABSOLUTE
    );
    assert!(list(&state).await.is_empty());
}

/// An archive's link entry is kept as a copy of the file it leads to inside the package; one
/// leading out of it is refused.
#[tokio::test]
async fn an_archive_link_is_copied_inside_and_refused_outside() {
    let (state, dir) = app_state("extensions-links");
    let options = SimpleFileOptions::default();
    let linked = |path: &Path, target: &str| {
        let mut zip = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
        zip.start_file("SKILL.md", options).unwrap();
        zip.write_all(SKILL_MD.as_bytes()).unwrap();
        zip.add_symlink("docs/guide.md", target, options).unwrap();
        zip.finish().unwrap();
        path.to_path_buf()
    };
    assert_eq!(
        refusal(&state, &linked(&dir.join("out.zip"), "../../etc/passwd")).await,
        error_code::EXTENSION_PACKAGE_UNSAFE
    );
    assert_eq!(library_files(&state), Vec::<PathBuf>::new());
    let package = import(&state, &linked(&dir.join("in.zip"), "../SKILL.md"))
        .await
        .unwrap();
    assert_eq!(
        read(&state, &package.id, "docs/guide.md")
            .await
            .unwrap()
            .as_deref(),
        Some(SKILL_MD)
    );
    let stored = Path::new(&package.versions[0].path).join("docs/guide.md");
    assert!(std::fs::symlink_metadata(stored).unwrap().is_file());
}

/// A package of the same name and origin is refused, without regard to case, and the first one
/// is kept as it was.
#[tokio::test]
async fn a_second_package_of_the_same_name_is_refused() {
    let (state, dir) = app_state("extensions-clash");
    let first = import(
        &state,
        &write_folder(&dir.join("a/pdf-tools"), &skill_files()),
    )
    .await
    .unwrap();
    let again = write_zip(
        &dir.join("again.zip"),
        "",
        &[("SKILL.md", "---\nname: PDF-Tools\n---\nOther.\n")],
    );
    let clash = import(&state, &again).await.unwrap_err();
    assert_eq!(code_of(&clash), error_code::EXTENSION_NAME_TAKEN);
    // The refusal names the kind of the package refused, which the wording of the message keys on.
    assert_eq!(crate::test_support::param_of(&clash, "kind"), "skill");
    assert_eq!(list(&state).await, vec![first.clone()]);
    assert_eq!(
        read(&state, &first.id, "SKILL.md")
            .await
            .unwrap()
            .as_deref(),
        Some(SKILL_MD)
    );
}

/// A read answers a file as a project file's body is read: text as text, a recognised image as base64
/// with its type, any other binary as base64 with none; a file past the read limit is cut to its
/// start as text, and gives no data when it is not text.
#[tokio::test]
async fn a_read_answers_text_an_image_and_other_binary_as_a_project_file_does() {
    use crate::protocol::{ContentKind, EXTENSION_MAX_READ_BYTES};
    let (state, dir) = app_state("extensions-read-kinds");
    let folder = write_folder(&dir.join("pdf-tools"), &skill_files());
    let png: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
    std::fs::write(folder.join("icon.png"), png).unwrap();
    std::fs::write(folder.join("blob.bin"), [0u8, 159, 146, 150]).unwrap();
    std::fs::write(
        folder.join("long.txt"),
        "a".repeat(EXTENSION_MAX_READ_BYTES + 10),
    )
    .unwrap();
    let mut big_png = png.to_vec();
    big_png.resize(EXTENSION_MAX_READ_BYTES + 10, 0);
    std::fs::write(folder.join("big.png"), &big_png).unwrap();
    let package = import(&state, &folder).await.unwrap();

    let text = read_content(&state, &package.id, "SKILL.md").await.unwrap();
    assert_eq!(
        (
            text.body.kind,
            text.body.text.as_deref(),
            text.body.data,
            text.body.media_type
        ),
        (ContentKind::Text, Some(SKILL_MD), None, None)
    );

    use base64::Engine as _;
    let image = read_content(&state, &package.id, "icon.png").await.unwrap();
    assert_eq!(
        (image.body.kind, image.body.media_type, image.truncated),
        (ContentKind::Binary, Some("image/png"), false)
    );
    assert_eq!(image.body.size, png.len() as u64);
    assert_eq!(image.body.text, None);
    assert_eq!(
        base64::engine::general_purpose::STANDARD
            .decode(image.body.data.unwrap())
            .unwrap(),
        png
    );

    let blob = read_content(&state, &package.id, "blob.bin").await.unwrap();
    assert_eq!(
        (blob.body.kind, blob.body.media_type),
        (ContentKind::Binary, None)
    );
    assert!(blob.body.data.is_some());

    let long = read_content(&state, &package.id, "long.txt").await.unwrap();
    assert!(long.truncated);
    assert_eq!(long.body.size, EXTENSION_MAX_READ_BYTES as u64 + 10);
    assert_eq!(long.body.text.unwrap().len(), EXTENSION_MAX_READ_BYTES);

    let big = read_content(&state, &package.id, "big.png").await.unwrap();
    assert!(big.truncated);
    assert_eq!(
        (big.body.kind, big.body.media_type, big.body.data),
        (ContentKind::Binary, Some("image/png"), None)
    );
}

/// A read names a regular file of the package; anything else is not found.
#[tokio::test]
async fn a_read_outside_the_packages_files_is_not_found() {
    let (state, dir) = app_state("extensions-read");
    let package = import(
        &state,
        &write_folder(&dir.join("pdf-tools"), &skill_files()),
    )
    .await
    .unwrap();
    std::fs::write(dir.join("secret.txt"), "secret").unwrap();
    for path in [
        "../secret.txt",
        "/etc/passwd",
        "scripts",
        "",
        "missing.md",
        "scripts/../SKILL.md",
    ] {
        assert_eq!(
            code_of(&read(&state, &package.id, path).await.unwrap_err()),
            error_code::EXTENSION_FILE_NOT_FOUND,
            "{path:?}"
        );
    }
    assert_eq!(
        code_of(&read(&state, "nope", "SKILL.md").await.unwrap_err()),
        error_code::UNKNOWN_EXTENSION
    );
}

/// What a crashed daemon left staged or half removed is cleared, and the packages stay.
#[tokio::test]
async fn leftovers_are_cleared_and_packages_kept() {
    let (state, dir) = app_state("extensions-leftovers");
    let package = import(
        &state,
        &write_folder(&dir.join("pdf-tools"), &skill_files()),
    )
    .await
    .unwrap();
    let root = state.extensions.root().to_path_buf();
    write_folder(&root.join(".staging/abc"), &[("SKILL.md", "x")]);
    write_folder(&root.join(".removing/def/0"), &[("SKILL.md", "x")]);
    state.extensions.clear_leftovers();
    assert!(!root.join(".staging").exists());
    assert!(!root.join(".removing").exists());
    assert!(Path::new(&package.versions[0].path)
        .join("SKILL.md")
        .is_file());
    let _keep: &ScratchDir = &dir;
}

/// An archive entry that would land outside the package, however it is spelled, is refused on
/// every host (a backslash is a separator on Windows, and a drive names another place), and the
/// refused archive leaves nothing in the library and nothing beside it.
#[tokio::test]
async fn an_archive_entry_leaving_the_package_by_any_spelling_is_refused() {
    let (state, dir) = app_state("extensions-unsafe-spellings");
    for (what, entry) in [
        ("climbing out from below a folder", "docs/../../escape.txt"),
        ("climbing out by backslashes", "..\\escape.txt"),
        ("a drive path with backslashes", "C:\\escape.txt"),
        ("a drive path with slashes", "C:/escape.txt"),
    ] {
        let archive = write_zip(
            &dir.join("spelling.zip"),
            "",
            &[("SKILL.md", SKILL_MD), (entry, "x")],
        );
        let refused = match import(&state, &archive).await {
            Ok(package) => panic!("{what}: imported as {package:?}"),
            Err(err) => code_of(&err),
        };
        assert_eq!(refused, error_code::EXTENSION_PACKAGE_UNSAFE, "{what}");
        assert_eq!(library_files(&state), Vec::<PathBuf>::new(), "{what}");
        assert!(!dir.join("escape.txt").exists(), "{what}");
    }
    assert!(list(&state).await.is_empty());
}

/// A link in an imported folder is kept as a copy of the file it leads to inside the package; one
/// leading out of it is refused, and the refused import leaves nothing behind.
#[cfg(unix)]
#[tokio::test]
async fn a_folder_link_is_copied_inside_and_refused_outside() {
    let (state, dir) = app_state("extensions-folder-links");
    std::fs::write(dir.join("secret.txt"), "secret").unwrap();
    let out = write_folder(&dir.join("out/pdf-tools"), &skill_files());
    std::os::unix::fs::symlink(dir.join("secret.txt"), out.join("docs-link.md")).unwrap();
    assert_eq!(
        refusal(&state, &out).await,
        error_code::EXTENSION_PACKAGE_UNSAFE
    );
    assert_eq!(library_files(&state), Vec::<PathBuf>::new());
    assert!(list(&state).await.is_empty());

    let inside = write_folder(&dir.join("in/pdf-tools"), &skill_files());
    std::os::unix::fs::symlink("SKILL.md", inside.join("guide.md")).unwrap();
    let package = import(&state, &inside).await.unwrap();
    assert_eq!(
        read(&state, &package.id, "guide.md")
            .await
            .unwrap()
            .as_deref(),
        Some(SKILL_MD)
    );
    let stored = Path::new(&package.versions[0].path).join("guide.md");
    assert!(std::fs::symlink_metadata(stored).unwrap().is_file());
}

/// Turning a package off and on is answered with `ack`, told to every client as the library as it
/// now stands, and refused for a package there is none of.
#[tokio::test]
async fn a_package_is_turned_off_and_on_and_every_client_hears_of_it() {
    let (state, dir) = app_state("extensions-enabled");
    let package = import(
        &state,
        &write_folder(&dir.join("src/pdf-tools"), &skill_files()),
    )
    .await
    .unwrap();
    assert!(package.enabled);
    let mut events = state.subscribe();
    for enabled in [false, true] {
        let reply = handle(
            &state,
            None,
            RequestBody::SetExtensionEnabled {
                extension: package.id.clone(),
                skill: None,
                server: None,
                enabled,
            },
        )
        .await
        .unwrap();
        assert!(
            reply.is_none(),
            "turning a package on or off is answered with ack"
        );
        match events.try_recv() {
            Ok(Event::ExtensionList { extensions, .. }) => {
                assert_eq!(extensions[0].enabled, enabled)
            }
            other => panic!("the library is announced, not {other:?}"),
        }
        assert_eq!(list(&state).await[0].enabled, enabled);
    }
    let err = handle(
        &state,
        None,
        RequestBody::SetExtensionEnabled {
            extension: "nope".to_string(),
            skill: None,
            server: None,
            enabled: false,
        },
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&err), error_code::UNKNOWN_EXTENSION);
}

/// One skill of a plugin is turned off and on on its own, and told to every client as the library
/// as it now stands; the list is kept sorted, and a skill the plugin does not hold, or a skill
/// package's, is refused as unknown.
#[tokio::test]
async fn a_plugins_skill_is_turned_off_and_on_on_its_own() {
    let (state, dir) = app_state("extensions-skill-enabled");
    let plugin = import(
        &state,
        &write_folder(&dir.join("src/review-kit"), &plugin_files()),
    )
    .await
    .unwrap();
    assert!(plugin.disabled_skills.is_empty());
    let toggle = |extension: &str, skill: &str, enabled: bool| RequestBody::SetExtensionEnabled {
        extension: extension.to_string(),
        skill: Some(skill.to_string()),
        server: None,
        enabled,
    };
    let mut events = state.subscribe();
    handle(&state, None, toggle(&plugin.id, "review", false))
        .await
        .unwrap();
    match events.try_recv() {
        Ok(Event::ExtensionList { extensions, .. }) => {
            assert_eq!(extensions[0].disabled_skills, ["review"]);
            assert!(extensions[0].enabled, "the plugin itself stays on");
        }
        other => panic!("the library is announced, not {other:?}"),
    }
    handle(&state, None, toggle(&plugin.id, "review", true))
        .await
        .unwrap();
    assert!(list(&state).await[0].disabled_skills.is_empty());

    let unknown = handle(&state, None, toggle(&plugin.id, "nope", false))
        .await
        .unwrap_err();
    assert_eq!(code_of(&unknown), error_code::UNKNOWN_EXTENSION);
    let skill = import(
        &state,
        &write_folder(&dir.join("src/pdf-tools"), &skill_files()),
    )
    .await
    .unwrap();
    let not_a_plugin = handle(&state, None, toggle(&skill.id, "pdf-tools", false))
        .await
        .unwrap_err();
    assert_eq!(code_of(&not_a_plugin), error_code::UNKNOWN_EXTENSION);
}

/// A plugin lists the MCP servers it declares, and one of them is turned off and on on its own,
/// the plugin itself staying on; a server the plugin does not declare, a skill package, and a
/// request naming both a skill and a server are refused.
#[tokio::test]
async fn a_plugins_server_is_listed_and_turned_off_and_on_on_its_own() {
    let (state, dir) = app_state("extensions-server-enabled");
    let mut files = plugin_files();
    files.retain(|(path, _)| *path != ".mcp.json");
    files.push((
        ".mcp.json",
        r#"{"mcpServers": {"beta": {"command": "b"}, "alpha": {"type": "http", "url": "https://a.test"}}}"#,
    ));
    let plugin = import(&state, &write_folder(&dir.join("src/review-kit"), &files))
        .await
        .unwrap();
    assert_eq!(plugin.servers, ["alpha", "beta"]);
    assert!(plugin.disabled_servers.is_empty());
    let toggle = |extension: &str, server: &str, enabled: bool| RequestBody::SetExtensionEnabled {
        extension: extension.to_string(),
        skill: None,
        server: Some(server.to_string()),
        enabled,
    };
    let mut events = state.subscribe();
    handle(&state, None, toggle(&plugin.id, "beta", false))
        .await
        .unwrap();
    match events.try_recv() {
        Ok(Event::ExtensionList { extensions, .. }) => {
            assert_eq!(extensions[0].disabled_servers, ["beta"]);
            assert!(extensions[0].enabled, "the plugin itself stays on");
            assert!(extensions[0].disabled_skills.is_empty());
        }
        other => panic!("the library is announced, not {other:?}"),
    }
    handle(&state, None, toggle(&plugin.id, "beta", true))
        .await
        .unwrap();
    assert!(list(&state).await[0].disabled_servers.is_empty());

    let unknown = handle(&state, None, toggle(&plugin.id, "nope", false))
        .await
        .unwrap_err();
    assert_eq!(code_of(&unknown), error_code::UNKNOWN_EXTENSION);
    let both = handle(
        &state,
        None,
        RequestBody::SetExtensionEnabled {
            extension: plugin.id.clone(),
            skill: Some("review".to_string()),
            server: Some("beta".to_string()),
            enabled: false,
        },
    )
    .await
    .unwrap_err();
    assert_eq!(code_of(&both), error_code::UNREADABLE_REQUEST);
    let skill = import(
        &state,
        &write_folder(&dir.join("src/pdf-tools"), &skill_files()),
    )
    .await
    .unwrap();
    assert!(skill.servers.is_empty());
    let not_a_plugin = handle(&state, None, toggle(&skill.id, "beta", false))
        .await
        .unwrap_err();
    assert_eq!(code_of(&not_a_plugin), error_code::UNKNOWN_EXTENSION);
    assert!(list(&state)
        .await
        .iter()
        .all(|package| package.disabled_servers.is_empty()));
}

/// An imported package is given the default rule, every console's console and project sessions of
/// every agent, so it reaches sessions without a rules dialog.
#[tokio::test]
async fn an_imported_package_is_given_the_default_rule() {
    let (state, dir) = app_state("extensions-default-rule");
    let package = import(
        &state,
        &write_folder(&dir.join("src/pdf-tools"), &skill_files()),
    )
    .await
    .unwrap();
    let rules = state.store.extension_rules(&package.id).unwrap();
    assert_eq!(rules.len(), 1);
    assert_eq!(rules[0].console_ids, None);
    assert_eq!(
        rules[0].session_kinds,
        crate::protocol::ExtensionSessionKinds::Both
    );
    assert_eq!(rules[0].agents, None);
}

/// A script a package ships stays runnable: the executable bit of a file in an imported folder or
/// of an archive entry (whatever host made the archive) is kept, and a file without it stays one
/// that cannot be run.
#[cfg(unix)]
#[tokio::test]
async fn an_imported_script_keeps_its_executable_bit() {
    use std::os::unix::fs::PermissionsExt;
    let (state, dir) = app_state("extensions-executable");
    let runs = |package: &ExtensionPackage, path: &str| {
        let mode = std::fs::metadata(Path::new(&package.versions[0].path).join(path))
            .unwrap()
            .permissions()
            .mode();
        mode & 0o111 != 0
    };

    let folder = write_folder(&dir.join("from-folder/pdf-tools"), &skill_files());
    std::fs::set_permissions(
        folder.join("scripts/fill.py"),
        std::fs::Permissions::from_mode(0o755),
    )
    .unwrap();
    std::fs::set_permissions(
        folder.join("SKILL.md"),
        std::fs::Permissions::from_mode(0o644),
    )
    .unwrap();
    let package = import(&state, &folder).await.unwrap();
    assert!(runs(&package, "scripts/fill.py"), "a folder's script");
    assert!(!runs(&package, "SKILL.md"), "a folder's document");
    delete(&state, &package.id).await.unwrap();

    let archive = dir.join("pdf-tools.zip");
    let mut zip = zip::ZipWriter::new(std::fs::File::create(&archive).unwrap());
    for (name, content, mode) in [
        ("SKILL.md", SKILL_MD, 0o644),
        ("scripts/fill.py", "print('fill')\n", 0o755),
    ] {
        zip.start_file(name, SimpleFileOptions::default().unix_permissions(mode))
            .unwrap();
        zip.write_all(content.as_bytes()).unwrap();
    }
    zip.finish().unwrap();
    let package = import(&state, &archive).await.unwrap();
    assert!(runs(&package, "scripts/fill.py"), "an archive's script");
    assert!(!runs(&package, "SKILL.md"), "an archive's document");
}
