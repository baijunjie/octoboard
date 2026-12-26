//! What a caller can attach and what the panel can read back after a push.

use anyhow::Result;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Map, Value};

use crate::mcp::dispatch::call;
use crate::mcp::test_support::{arguments, hub_session, project_session, workspace, RepoState};
use crate::protocol::{error_code, CodedError};
use crate::request_body::REQUEST_BODY_LIMIT;
use crate::test_support::{git, ScratchDir};

const GIF: &str = "R0lGODdhAQABAIEAAAAAAAAAAAAAAAAAACwAAAAAAQABAAAIBAABBAQAOw==";

fn image() -> Value {
    json!({"type": "markdown", "text": "![Preview][shot]", "image_files": {"shot": "shot.gif"}})
}

fn fixture(name: &str) -> RepoState {
    let fixture = RepoState::new(name);
    std::fs::write(fixture.repo.join("shot.gif"), STANDARD.decode(GIF).unwrap()).unwrap();
    fixture
}

async fn push(fixture: &RepoState, caller: &str, page: Value) -> Result<Value> {
    call(&fixture.state, caller, "show_page", &arguments(page)).await
}

/// A file binding is local to its Markdown block (including callouts inside a layout).
/// The saved page can be republished and the original file can disappear.
#[tokio::test]
async fn embedded_images_survive_source_removal_and_a_second_push() {
    let fixture = fixture("report-images-snapshot");
    let svg = r#"<svg xmlns="http://www.w3.org/2000/svg"/>"#;
    std::fs::write(fixture.repo.join("other.svg"), svg).unwrap();
    let body = json!([{"type": "section", "children": [
        {"type": "tabs", "tabs": [
            {"label": "Images", "children": [
                {"type": "columns", "children": [image(),
                    {"type": "callout", "text": "![Shape][shot]", "image_files": {"shot": "other.svg"}}
                ]}
            ]},
            {"label": "Notes", "children": [{"type": "markdown", "text": "No screenshots"}]}
        ]}
    ]}]);
    let answer = push(&fixture, "coordinator", json!({"body": body}))
        .await
        .unwrap();
    let stored = fixture
        .state
        .store
        .get_page(answer["page"].as_str().unwrap())
        .unwrap()
        .unwrap();
    let snapshot = serde_json::to_value(stored.content).unwrap();
    let blocks = "/body/0/children/0/tabs/0/children/0/children";
    let attached = snapshot.pointer(blocks).unwrap();
    for (block, file) in [(&attached[0], "shot.gif"), (&attached[1], "other.svg")] {
        let path = crate::hostfs::canonical(fixture.repo.join(file)).unwrap();
        assert_eq!(
            block["image_sources"]["shot"],
            json!({"path": path, "project": "repo", "launchable": false})
        );
    }
    std::fs::remove_file(fixture.repo.join("shot.gif")).unwrap();
    std::fs::remove_file(fixture.repo.join("other.svg")).unwrap();
    let saved = call(
        &fixture.state,
        "coordinator",
        "list_pages",
        &arguments(answer),
    )
    .await
    .unwrap();
    let content = &saved["content"];
    let pair = content.pointer(blocks).unwrap();
    for (block, text, url) in [
        (
            &pair[0],
            "![Preview][shot]",
            format!("data:image/gif;base64,{GIF}"),
        ),
        (
            &pair[1],
            "![Shape][shot]",
            format!("data:image/svg+xml;base64,{}", STANDARD.encode(svg)),
        ),
    ] {
        assert_eq!(block["text"], format!("[shot]: {url}\n\n{text}"));
        assert!(block.get("image_files").is_none());
        assert!(block.get("image_sources").is_none());
    }
    push(&fixture, "coordinator", content.clone())
        .await
        .expect("snapshot is self-contained");
}

#[tokio::test]
async fn callers_cannot_supply_the_image_origin_of_a_stored_snapshot() {
    let fixture = fixture("report-images-private-origin");
    for kind in ["markdown", "callout"] {
        let block = json!({
            "type": kind,
            "text": format!("[shot]: data:image/gif;base64,{GIF}\n\n![Preview][shot]"),
            "image_sources": {"shot": {"path": "/fake.gif", "launchable": false}}
        });
        let error = push(&fixture, "coordinator", json!({"body": [block]}))
            .await
            .unwrap_err()
            .to_string();
        assert!(
            error.contains("image_sources") && error.contains("unknown property"),
            "{error}"
        );
    }
}

// APFS cannot create the non-UTF-8 target this test needs.
#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_link_to_a_non_utf8_image_keeps_the_snapshot_without_a_lossy_origin() {
    use std::os::unix::ffi::OsStrExt;

    let fixture = fixture("report-image-non-utf8");
    let target = fixture
        .repo
        .join(std::ffi::OsStr::from_bytes(b"shot-\xff.gif"));
    std::fs::write(&target, STANDARD.decode(GIF).unwrap()).unwrap();
    crate::test_support::symlink(&target, fixture.repo.join("preview.gif")).unwrap();
    let answer = push(
        &fixture,
        "coordinator",
        json!({"body": [bound_to("preview.gif")]}),
    )
    .await
    .unwrap();
    let page = fixture
        .state
        .store
        .get_page(answer["page"].as_str().unwrap())
        .unwrap()
        .unwrap();
    let stored = serde_json::to_value(page.content).unwrap();
    let block = &stored["body"][0];
    assert_eq!(
        block["text"],
        format!("[shot]: data:image/gif;base64,{GIF}\n\n![Preview][shot]")
    );
    assert!(block.get("image_sources").is_none());
}

/// Identical names in a workspace and a project resolve at each caller's working directory.
#[tokio::test]
async fn attaching_files_obeys_the_calling_sessions_directory() {
    let fixture = fixture("report-images-scope");
    let workspace_root = ScratchDir::new("report-images-workspace");
    let svg = "<svg xmlns='http://www.w3.org/2000/svg'/>";
    std::fs::write(workspace_root.join("shot.gif"), svg).unwrap();
    close_to_others(&workspace_root);
    close_to_others(&workspace_root.join("shot.gif"));
    let own_workspace = crate::protocol::Workspace {
        id: "image-workspace".into(),
        workdir: workspace_root.to_str().unwrap().into(),
        ..workspace()
    };
    fixture
        .state
        .store
        .insert_workspace(&own_workspace)
        .unwrap();
    fixture
        .state
        .store
        .insert_session(&crate::protocol::Session {
            workspace_id: own_workspace.id,
            ..hub_session("image-session")
        })
        .unwrap();
    for (caller, media) in [
        ("image-session", "image/svg+xml"),
        ("coordinator", "image/gif"),
    ] {
        let page = push(&fixture, caller, json!({"body":[image()]}))
            .await
            .unwrap();
        let saved = call(&fixture.state, caller, "list_pages", &arguments(page))
            .await
            .unwrap();
        assert!(saved["content"]["body"][0]["text"]
            .as_str()
            .unwrap()
            .contains(&format!("data:{media};base64,")));
        for selector in ["project", "worktree"] {
            let mut selected = json!({"body":[image()]});
            selected[selector] = json!("repo");
            let err = push(&fixture, caller, selected).await.unwrap_err();
            assert!(
                err.to_string().contains(selector) && err.to_string().contains("unknown property"),
                "{err:#}"
            );
        }
    }
}

/// A relative path starts at the caller's registered directory, and an absolute one is read
/// wherever it lies, inside a nested checkout or a linked checkout elsewhere.
#[tokio::test]
async fn worktree_images_resolve_relative_paths_at_the_registered_directory() {
    let fixture = fixture("report-images-worktree");
    let checkouts = ScratchDir::new("report-images-checkouts");
    let outside = checkouts.join("external");
    let nested = fixture.repo.join(".worktrees/side");
    std::fs::create_dir(nested.parent().unwrap()).unwrap();
    for path in [&outside, &nested] {
        git(
            &fixture.repo,
            &["worktree", "add", "-q", "--detach", path.to_str().unwrap()],
        );
        std::fs::write(path.join("result"), STANDARD.decode(GIF).unwrap()).unwrap();
    }
    let mut block = image();
    block["image_files"]["shot"] = json!(".worktrees/side/result");
    push(&fixture, "coordinator", json!({"body":[block]}))
        .await
        .unwrap();
    block["image_files"]["shot"] = json!(outside.join("result"));
    push(&fixture, "coordinator", json!({"body":[block]}))
        .await
        .unwrap();

    let own = fixture.state.store.require_project("repo").unwrap();
    fixture
        .state
        .store
        .insert_project(&crate::protocol::Project {
            id: "side-project".to_owned(),
            name: "Side project".to_owned(),
            path: outside.to_str().unwrap().to_owned(),
            ..own
        })
        .unwrap();
    fixture
        .state
        .store
        .insert_session(&crate::protocol::Session {
            project_id: Some("side-project".into()),
            ..project_session("side-session", "workspace-1", None)
        })
        .unwrap();
    block["image_files"]["shot"] = json!("result");
    push(&fixture, "side-session", json!({"body":[block]}))
        .await
        .unwrap();
}

/// The text of the first block of the page `show_page` answered with, as stored.
async fn stored_text(fixture: &RepoState, caller: &str, answer: Value) -> String {
    let saved = call(&fixture.state, caller, "list_pages", &arguments(answer))
        .await
        .unwrap();
    saved["content"]["body"][0]["text"]
        .as_str()
        .unwrap()
        .to_owned()
}

/// Closes `path` to everyone but its owner. A file outside the project that lies in a shared
/// temporary directory is read only when no one else can change it, which a permissive umask would
/// otherwise decide.
fn close_to_others(path: &std::path::Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = if path.is_dir() { 0o700 } else { 0o600 };
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    }
    #[cfg(not(unix))]
    let _ = path;
}

/// The error a push was refused with, which names the coded refusal beneath the label it adds.
fn refusal(err: &anyhow::Error) -> &CodedError {
    err.downcast_ref::<CodedError>()
        .unwrap_or_else(|| panic!("a coded refusal: {err:#}"))
}

fn bound_to(path: impl AsRef<std::path::Path>) -> Value {
    let mut block = image();
    block["image_files"]["shot"] = json!(path.as_ref());
    block
}

/// An image file is attached from anywhere on the machine, not only from the project: named
/// absolute, or relative to the working directory by leaving it with `..`.
#[tokio::test]
async fn images_outside_the_project_are_attached() {
    let fixture = fixture("report-images-anywhere");
    let elsewhere = ScratchDir::new("report-images-elsewhere");
    let svg = "<svg xmlns='http://www.w3.org/2000/svg'/>";
    std::fs::write(elsewhere.join("pic.svg"), svg).unwrap();
    close_to_others(&elsewhere);
    close_to_others(&elsewhere.join("pic.svg"));
    let mut spellings = vec![bound_to(elsewhere.join("pic.svg"))];
    // A relative spelling can leave the working directory by `..` only on a host without drives.
    // More `..` than the repository has components: leaving the root stays at the root.
    if cfg!(unix) {
        let ups = "../".repeat(fixture.repo.components().count());
        let target = crate::hostfs::canonical(elsewhere.join("pic.svg")).unwrap();
        let target = target.to_str().unwrap().trim_start_matches('/');
        spellings.push(bound_to(format!("{ups}{target}")));
    }
    for block in spellings {
        let answer = push(&fixture, "coordinator", json!({"body": [block]}))
            .await
            .unwrap();
        let text = stored_text(&fixture, "coordinator", answer).await;
        assert!(
            text.contains(&format!(
                "[shot]: data:image/svg+xml;base64,{}",
                STANDARD.encode(svg)
            )),
            "{text}"
        );
    }
}

/// A link to an image outside the project, to the file or to a directory holding it, is followed.
#[tokio::test]
async fn links_to_images_outside_the_project_are_followed() {
    let fixture = fixture("report-images-links");
    let elsewhere = ScratchDir::new("report-images-link-target");
    std::fs::create_dir(elsewhere.join("gallery")).unwrap();
    let pic = elsewhere.join("gallery/pic.gif");
    std::fs::write(&pic, STANDARD.decode(GIF).unwrap()).unwrap();
    close_to_others(&elsewhere);
    close_to_others(&elsewhere.join("gallery"));
    close_to_others(&pic);
    crate::platform::fs::alias_file(&pic, &fixture.repo.join("file-link.gif")).unwrap();
    crate::platform::fs::alias_dir(&elsewhere.join("gallery"), &fixture.repo.join("dir-link"))
        .unwrap();
    for path in ["file-link.gif", "dir-link/pic.gif"] {
        let answer = push(&fixture, "coordinator", json!({"body": [bound_to(path)]}))
            .await
            .unwrap_or_else(|err| panic!("{path}: {err:#}"));
        let text = stored_text(&fixture, "coordinator", answer).await;
        assert!(
            text.contains(&format!("[shot]: data:image/gif;base64,{GIF}")),
            "{path}: {text}"
        );
    }
}

/// A relative path is read at the caller's working directory even where the same relative path
/// exists in a worktree of the project too: it is not refused as ambiguous, nor read from there.
#[tokio::test]
async fn a_relative_path_is_not_ambiguous_with_the_same_path_in_a_worktree() {
    let fixture = fixture("report-images-worktree-twin");
    let checkouts = ScratchDir::new("report-images-twin-checkouts");
    let linked = checkouts.join("linked");
    let nested = fixture.repo.join(".worktrees/twin");
    std::fs::create_dir(nested.parent().unwrap()).unwrap();
    for path in [&linked, &nested] {
        git(
            &fixture.repo,
            &["worktree", "add", "-q", "--detach", path.to_str().unwrap()],
        );
        std::fs::write(
            path.join("shot.gif"),
            "<svg xmlns='http://www.w3.org/2000/svg'/>",
        )
        .unwrap();
    }
    let answer = push(&fixture, "coordinator", json!({"body": [image()]}))
        .await
        .unwrap();
    let text = stored_text(&fixture, "coordinator", answer).await;
    assert!(
        text.contains(&format!("[shot]: data:image/gif;base64,{GIF}")),
        "{text}"
    );
}

/// `~/` starts at the home directory, not at the working directory: a directory named `~` in the
/// project is not what `~/name` reaches.
#[tokio::test]
async fn a_tilde_path_is_not_read_relative_to_the_working_directory() {
    let fixture = fixture("report-images-tilde");
    let name = "octoboard-report-images-no-such-file.gif";
    std::fs::create_dir(fixture.repo.join("~")).unwrap();
    std::fs::write(
        fixture.repo.join("~").join(name),
        STANDARD.decode(GIF).unwrap(),
    )
    .unwrap();
    let err = push(
        &fixture,
        "coordinator",
        json!({"body": [bound_to(format!("~/{name}"))]}),
    )
    .await
    .unwrap_err();
    let coded = refusal(&err);
    assert_eq!(coded.code, error_code::FILE_NOT_FOUND, "{err:#}");
    assert_eq!(coded.params["path"], format!("~/{name}"));
    assert!(fixture
        .state
        .store
        .list_pages("coordinator")
        .unwrap()
        .is_empty());
}

/// A directory is no image, however it is named.
#[tokio::test]
async fn a_directory_named_as_an_image_is_refused() {
    let fixture = fixture("report-images-directory");
    std::fs::create_dir(fixture.repo.join("folder.png")).unwrap();
    // A folder of a project kept in a shared temporary directory is shown only when it and
    // the project's own directory are closed.
    close_to_others(&fixture.repo);
    close_to_others(&fixture.repo.join("folder.png"));
    let err = push(
        &fixture,
        "coordinator",
        json!({"body": [bound_to("folder.png")]}),
    )
    .await
    .unwrap_err();
    assert!(format!("{err:#}").contains("shot"), "{err:#}");
    let coded = refusal(&err);
    assert_eq!(coded.code, error_code::UNSUPPORTED_FILE_TYPE, "{err:#}");
    assert_eq!(coded.params["file_type"], "directory");
    assert!(fixture
        .state
        .store
        .list_pages("coordinator")
        .unwrap()
        .is_empty());
}

/// A network place is refused before it is touched, as written or through a link, and the page
/// holding it is refused with the rest.
#[cfg(unix)]
#[tokio::test]
async fn network_places_are_refused_as_written_and_through_a_link() {
    let fixture = fixture("report-images-network");
    let place = "/net/octoboard-no-such-host/pic.png";
    crate::test_support::symlink(place, fixture.repo.join("net-link.png")).unwrap();
    for path in [place, "net-link.png"] {
        let mut events = fixture.state.subscribe();
        let err = push(
            &fixture,
            "coordinator",
            json!({"body": [image(), bound_to(path)]}),
        )
        .await
        .unwrap_err();
        let coded = refusal(&err);
        assert_eq!(coded.code, error_code::PATH_LINK_REFUSED, "{err:#}");
        assert_eq!(coded.params["cause"], "other", "{err:#}");
        assert!(fixture
            .state
            .store
            .list_pages("coordinator")
            .unwrap()
            .is_empty());
        assert!(events.try_recv().is_err());
    }
}

/// If one attachment fails, its label identifies the problem and the earlier successful read
/// leaves no page in history and no event for the panel.
#[tokio::test]
async fn a_bad_attachment_refuses_the_entire_page() {
    let fixture = fixture("report-images-refused");
    std::fs::write(fixture.repo.join("wrong.png"), "ordinary text").unwrap();
    let mut bad = image();
    bad["image_files"] = json!({"bad": "wrong.png"});
    let mut events = fixture.state.subscribe();
    let err = push(&fixture, "coordinator", json!({"body": [image(), bad]}))
        .await
        .unwrap_err();
    let message = format!("{err:#}");
    assert!(
        message.contains("bad") && message.contains("image"),
        "{message}"
    );
    assert!(fixture
        .state
        .store
        .list_pages("coordinator")
        .unwrap()
        .is_empty());
    assert!(events.try_recv().is_err());
}

/// Labels from agent input cannot become arbitrary Markdown when definitions are written.
#[tokio::test]
async fn invalid_bindings_are_rejected_at_the_component() {
    let fixture = fixture("report-images-bindings");
    for mapping in [
        json!("shot.gif"),
        json!({}),
        json!({"a\nb":"shot.gif"}),
        json!({"shot":null}),
    ] {
        let mut block = image();
        block["image_files"] = mapping;
        let err = push(&fixture, "coordinator", json!({"body": [block]}))
            .await
            .unwrap_err();
        let detail = err.to_string();
        assert!(
            detail.contains("body[0].image_files") || detail.contains("/body/0/image_files"),
            "{detail}"
        );
        assert!(
            detail.contains("schema of the `markdown` component")
                && detail.contains("\"image_files\""),
            "{detail}"
        );
    }
}

/// The count applies across blocks and the byte ceiling includes the expanded, JSON-escaped
/// content. Exactly the byte limit fits; the next byte does not.
#[tokio::test]
async fn images_have_a_page_wide_count_and_expanded_byte_limit() {
    let fixture = fixture("report-images-limits");
    let mut many = image();
    many["image_files"] = Value::Object(
        (0..super::MAX_FILES)
            .map(|i| (format!("f{i}"), json!("shot.gif")))
            .collect::<Map<_, _>>(),
    );
    push(&fixture, "coordinator", json!({"body":[many]}))
        .await
        .unwrap();
    let err = push(&fixture, "coordinator", json!({"body":[many, image()]}))
        .await
        .unwrap_err();
    assert!(
        err.to_string().contains(&super::MAX_FILES.to_string()),
        "{err:#}"
    );

    let previous = push(&fixture, "coordinator", json!({"body":[image()]}))
        .await
        .unwrap();
    let saved = call(
        &fixture.state,
        "coordinator",
        "list_pages",
        &arguments(previous),
    )
    .await
    .unwrap();
    let envelope = |content: &Value| json!({"tool": "show_page", "arguments": content});
    let size = serde_json::to_vec(&envelope(&saved["content"]))
        .unwrap()
        .len();
    let mut block = image();
    let original = block["text"].as_str().unwrap();
    let filled = format!("{original}{}", "x".repeat(REQUEST_BODY_LIMIT - size));
    block["text"] = json!(filled);
    let exact = push(&fixture, "coordinator", json!({"body":[block]}))
        .await
        .expect("exactly the limit");
    let saved = call(
        &fixture.state,
        "coordinator",
        "list_pages",
        &arguments(exact),
    )
    .await
    .unwrap();
    let payload = &saved["content"];
    assert_eq!(
        serde_json::to_vec(&envelope(payload)).unwrap().len(),
        REQUEST_BODY_LIMIT
    );
    push(&fixture, "coordinator", payload.clone())
        .await
        .expect("a maximal snapshot can be republished");
    block["text"] = json!(format!("{filled}x"));
    let err = push(&fixture, "coordinator", json!({"body":[block]}))
        .await
        .unwrap_err();
    assert!(format!("{err:#}").contains("2 MiB"), "{err:#}");
}
