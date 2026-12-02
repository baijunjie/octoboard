//! What a caller can attach and what the panel can read back after a push.

use anyhow::Result;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Map, Value};

use crate::mcp::dispatch::call;
use crate::mcp::test_support::{arguments, console, console_session, project_session, RepoState};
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
    let pair = content
        .pointer("/body/0/children/0/tabs/0/children/0/children")
        .unwrap();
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
    }
    push(&fixture, "coordinator", content.clone())
        .await
        .expect("snapshot is self-contained");
}

/// Identical names in a console and a project resolve at each caller's working directory.
#[tokio::test]
async fn attaching_files_obeys_the_calling_sessions_directory() {
    let fixture = fixture("report-images-scope");
    let console_root = ScratchDir::new("report-images-console");
    let svg = "<svg xmlns='http://www.w3.org/2000/svg'/>";
    std::fs::write(console_root.join("shot.gif"), svg).unwrap();
    let own_console = crate::protocol::Console {
        id: "image-console".into(),
        workdir: console_root.to_str().unwrap().into(),
        ..console()
    };
    fixture.state.store.insert_console(&own_console).unwrap();
    fixture
        .state
        .store
        .insert_session(&crate::protocol::Session {
            console_id: own_console.id,
            ..console_session("image-session")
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

/// A nested checkout is inside the project. A linked checkout elsewhere is its own scope:
/// a caller can attach its images only through a project registered at that directory.
#[tokio::test]
async fn worktree_images_use_registered_project_directories_as_the_boundary() {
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
    let err = push(&fixture, "coordinator", json!({"body":[block]}))
        .await
        .unwrap_err();
    assert!(format!("{err:#}").contains("directory"), "{err:#}");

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
            ..project_session("side-session", "console-1", None)
        })
        .unwrap();
    block["image_files"]["shot"] = json!("result");
    push(&fixture, "side-session", json!({"body":[block]}))
        .await
        .unwrap();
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
