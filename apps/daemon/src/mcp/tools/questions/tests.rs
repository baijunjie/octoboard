use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};

use crate::mcp::dispatch::call;
use crate::mcp::test_support::{arguments, peer_state, RepoState};
use crate::protocol::PageContent;

const GIF: &str = "R0lGODdhAQABAIEAAAAAAAAAAAAAAAAAACwAAAAAAQABAAAIBAABBAQAOw==";

fn question(name: &str) -> Value {
    json!({
        "name": name, "label": "Which format?", "note_label": "Details",
        "options": [
            {"value": "pdf", "label": "PDF", "description": "Preserves layout."},
            {"value": "txt", "label": "Text", "description": "Easy to edit.", "recommended": true}
        ]
    })
}

async fn ask(
    state: &std::sync::Arc<crate::state::AppState>,
    caller: &str,
    questions: Value,
) -> anyhow::Result<Value> {
    call(
        state,
        caller,
        "ask_questions",
        &arguments(json!({ "questions": questions })),
    )
    .await
}

/// The set a successful call stored, read back by the id it answered.
async fn stored(
    state: &std::sync::Arc<crate::state::AppState>,
    caller: &str,
    questions: Value,
) -> crate::protocol::QuestionSet {
    let result = ask(state, caller, questions).await.unwrap();
    state
        .store
        .question_set(result["question_set"].as_str().unwrap())
        .unwrap()
        .expect("the set is stored")
}

/// Each question becomes a required choice whose last option is the generated Other, an optional
/// note labelled with the question's `note_label`, and a required answer for Other, in the order
/// asked, then one `submit`; a `multiple` question is a `checkboxes`, and answers read as the page
/// rules read them.
#[tokio::test]
async fn each_question_has_an_optional_note_and_a_required_answer_for_other() {
    let (state, _dir) = peer_state("ask-expansion");
    let single = question("primary");
    let mut multiple = question("copies");
    multiple["multiple"] = json!(true);
    multiple["description"] = json!("How many?");
    let set = stored(&state, "starter", json!([single, multiple])).await;

    assert_eq!(set.session_id, "starter");
    assert!(set.images.is_empty());
    let body = serde_json::to_value(&set.content.body).unwrap();
    assert_eq!(body.as_array().unwrap().len(), 7);
    for (i, kind, name) in [(0usize, "radio", "primary"), (3, "checkboxes", "copies")] {
        let field = &body[i];
        assert_eq!(field["type"], kind);
        assert_eq!(field["name"], name);
        assert_eq!(field["label"], single["label"]);
        assert_eq!(field["required"], true);
        let mut options = single["options"].clone();
        options
            .as_array_mut()
            .unwrap()
            .push(json!({"value": "__other__", "other": true}));
        assert_eq!(field["options"], options);
        assert!(field["default"].is_null());
        assert!(field.get("multiple").is_none() && field.get("images").is_none());
        let note = &body[i + 1];
        assert_eq!(note["type"], "textarea");
        assert_eq!(note["name"], format!("{name}_note"));
        assert_eq!(note["label"], single["note_label"]);
        assert_ne!(note["required"], true);
        let answer = &body[i + 2];
        assert_eq!(answer["type"], "textarea");
        assert_eq!(answer["name"], format!("{name}_answer"));
        assert_eq!(answer["label"], single["label"]);
        assert_eq!(answer["required"], true);
        assert_eq!(
            answer["visible_when"],
            json!({"field": name, "equals": "__other__"})
        );
    }
    assert_eq!(body[3]["description"], "How many?");
    assert_eq!(body[6]["type"], "submit");
    assert!(set.content.title.is_none() && set.content.holds_question());
    for answers in [
        json!({"primary": "pdf", "primary_note": "For print", "copies": ["pdf", "txt"]}),
        json!({"primary": "txt", "copies": ["pdf"], "copies_note": "Two copies"}),
        json!({"primary": "__other__", "primary_answer": "HTML", "copies": ["__other__"], "copies_answer": "CSV"}),
    ] {
        assert_eq!(
            Value::Object(set.content.check_submission(&answers).unwrap()),
            answers
        );
    }
}

/// Other is exclusive and asks for a written answer in place of a note.
#[tokio::test]
async fn other_is_exclusive_and_requires_an_answer_instead_of_a_note() {
    let (state, _dir) = peer_state("ask-other");
    for multiple in [false, true] {
        let mut item = question("format");
        item["multiple"] = json!(multiple);
        let content: PageContent = stored(&state, "starter", json!([item])).await.content;
        let choice = |value: &str| {
            if multiple {
                json!([value])
            } else {
                json!(value)
            }
        };
        let other = choice("__other__");
        let mut invalid = vec![
            (json!({}), "format"),
            (json!({"format": choice("missing")}), "format"),
            (json!({"format": other}), "format_answer"),
            (
                json!({"format": other, "format_answer": "  "}),
                "format_answer",
            ),
            (
                json!({"format": other, "format_answer": "HTML", "format_note": "Hidden"}),
                "format_note",
            ),
            (
                json!({"format": choice("pdf"), "format_answer": "Hidden"}),
                "format_answer",
            ),
        ];
        if multiple {
            invalid.push((
                json!({"format": ["txt", "__other__"], "format_answer": "HTML"}),
                "format",
            ));
        }
        for (data, field) in invalid {
            let error = content
                .check_submission(&data)
                .expect_err("invalid question response");
            assert!(error.contains(&format!("`{field}`")), "{data}: {error}");
        }
    }
}

/// A call answers the new set's id, adds `replaced` with the id of an unanswered set it took the
/// place of, and the session record then names the new one.
#[tokio::test]
async fn asking_again_replaces_the_set_and_says_which() {
    let (state, _dir) = peer_state("ask-replaced");
    let first = ask(&state, "starter", json!([question("q")]))
        .await
        .unwrap();
    assert!(first.get("replaced").is_none(), "{first}");
    let second = ask(&state, "starter", json!([question("q")]))
        .await
        .unwrap();
    assert_eq!(second["replaced"], first["question_set"]);
    assert_ne!(second["question_set"], first["question_set"]);
    assert_eq!(
        state.store.pending_question_set_id("starter").unwrap(),
        second["question_set"].as_str().map(str::to_owned)
    );
    assert!(state
        .store
        .question_set(first["question_set"].as_str().unwrap())
        .unwrap()
        .is_none());
    assert!(state.store.list_pages("starter").unwrap().is_empty());
}

/// Every role asks: a console session, a coordinator and a worker.
#[tokio::test]
async fn every_role_can_ask() {
    let fixture = RepoState::new("ask-every-role");
    for caller in ["a", "coordinator", "kid"] {
        let result = ask(&fixture.state, caller, json!([question("q")]))
            .await
            .unwrap_or_else(|error| panic!("{caller}: {error:#}"));
        assert_eq!(
            fixture.state.store.pending_question_set_id(caller).unwrap(),
            result["question_set"].as_str().map(str::to_owned),
            "{caller}"
        );
    }
}

/// A set needs 1 to 20 questions, each with its required parts, options with theirs, exactly one
/// recommendation, no Other of its own, and names that stay distinct across the set, notes and
/// answers included; nothing is stored for a refusal.
#[tokio::test]
async fn questions_need_complete_options_one_recommendation_and_distinct_field_names() {
    let (state, _dir) = peer_state("ask-invalid");
    let refused = |questions: Value| {
        let state = state.clone();
        async move {
            ask(&state, "starter", questions)
                .await
                .expect_err("invalid questions")
                .to_string()
        }
    };
    for key in ["name", "label", "note_label", "options"] {
        let mut item = question("format");
        item.as_object_mut().unwrap().remove(key);
        let error = refused(json!([item])).await;
        assert!(
            error.contains(&format!(
                "`questions[0]`: missing required property `{key}`"
            )),
            "{error}"
        );
    }
    for key in ["value", "label", "description"] {
        let mut item = question("format");
        item["options"][1].as_object_mut().unwrap().remove(key);
        let error = refused(json!([item])).await;
        assert!(
            error.contains(&format!(
                "`questions[0].options[1]`: missing required property `{key}`"
            )),
            "{error}"
        );
    }
    for recommended in [false, true] {
        let mut item = question("format");
        for option in item["options"].as_array_mut().unwrap() {
            option["recommended"] = json!(recommended);
        }
        let error = refused(json!([item])).await;
        assert!(
            error.contains("`questions[0].options`: mark exactly one option"),
            "{error}"
        );
    }
    let mut single = question("format");
    single["options"].as_array_mut().unwrap().pop();
    assert!(refused(json!([single]))
        .await
        .contains("`questions[0].options`"));
    for name in ["format_note", "format_answer"] {
        let error = refused(json!([question("format"), question(name)])).await;
        assert!(
            error.contains(&format!("`{name}` is already the name of the input field")),
            "{error}"
        );
        assert!(error.contains("`questions[1]"), "{error}");
    }
    let error = refused(json!([question("format"), question("format")])).await;
    assert!(error.contains("`questions[1]"), "{error}");
    let mut reserved = question("format");
    reserved["options"][0]["value"] = json!("__other__");
    let error = refused(json!([reserved])).await;
    assert!(
        error.contains("`questions[0].options[0].value`") && error.contains("reserved"),
        "{error}"
    );
    // A page's `type` and its conditional display are not a question's.
    for (key, value) in [("type", json!("question")), ("visible_when", json!({}))] {
        let mut item = question("format");
        item[key] = value;
        let error = refused(json!([item])).await;
        assert!(error.contains("unknown property"), "{error}");
    }
    for count in [0usize, 21] {
        let questions: Vec<Value> = (0..count).map(|i| question(&format!("q{i}"))).collect();
        let error = refused(json!(questions)).await;
        assert!(error.contains("1–20"), "{error}");
    }
    let twenty: Vec<Value> = (0..20).map(|i| question(&format!("q{i}"))).collect();
    ask(&state, "starter", json!(twenty)).await.unwrap();
}

/// A refusal names the question it comes from, quotes the question's schema, and leaves the set the
/// session has as it was.
#[tokio::test]
async fn a_refusal_names_the_question_and_keeps_the_set() {
    let (state, _dir) = peer_state("ask-refusal-paths");
    let kept = ask(&state, "starter", json!([question("kept")]))
        .await
        .unwrap();
    let mut duplicate = question("copies");
    duplicate["options"][1]["value"] = json!("pdf");
    let error = ask(&state, "starter", json!([question("primary"), duplicate]))
        .await
        .expect_err("a duplicate option value")
        .to_string();
    assert!(error.contains("`questions[1].options[1].value`"), "{error}");
    assert!(error.contains("used by an earlier option"), "{error}");
    let (_, schema) = error
        .split_once("The schema of a question:\n")
        .unwrap_or_else(|| panic!("{error}"));
    let schema: Value = serde_json::from_str(schema).unwrap();
    assert!(schema["properties"]["note_label"].is_object());
    assert!(schema["properties"]["images"].is_object());
    assert_eq!(
        state.store.pending_question_set_id("starter").unwrap(),
        kept["question_set"].as_str().map(str::to_owned)
    );
}

fn with_images(name: &str, files: &[(&str, &str)]) -> Value {
    let mut item = question(name);
    item["images"] = Value::Array(
        files
            .iter()
            .map(|(file, description)| json!({"file": file, "description": description}))
            .collect(),
    );
    item
}

/// Each image is a local file embedded as a `data:` address when asked, kept with its description
/// under its question's name in the order asked, so that the file can go and the set stays whole.
#[tokio::test]
async fn images_are_embedded_per_question_in_order() {
    let fixture = RepoState::new("ask-images");
    let svg = r#"<svg xmlns="http://www.w3.org/2000/svg"/>"#;
    std::fs::write(fixture.repo.join("shot.gif"), STANDARD.decode(GIF).unwrap()).unwrap();
    std::fs::write(fixture.repo.join("shape.svg"), svg).unwrap();
    let absolute = fixture.repo.join("shape.svg");
    let set = stored(
        &fixture.state,
        "coordinator",
        json!([
            with_images(
                "first",
                &[
                    ("shot.gif", "A screenshot"),
                    (absolute.to_str().unwrap(), "A shape")
                ]
            ),
            question("second"),
            with_images("third", &[("shot.gif", "Again")]),
        ]),
    )
    .await;
    std::fs::remove_file(fixture.repo.join("shot.gif")).unwrap();

    let gif_url = format!("data:image/gif;base64,{GIF}");
    let svg_url = format!("data:image/svg+xml;base64,{}", STANDARD.encode(svg));
    assert_eq!(set.images.keys().collect::<Vec<_>>(), ["first", "third"]);
    let described = |name: &str| -> Vec<(&str, &str)> {
        set.images[name]
            .iter()
            .map(|image| (image.url.as_str(), image.description.as_str()))
            .collect()
    };
    assert_eq!(
        described("first"),
        [
            (gif_url.as_str(), "A screenshot"),
            (svg_url.as_str(), "A shape")
        ]
    );
    assert_eq!(described("third"), [(gif_url.as_str(), "Again")]);
}

/// A console session's relative path starts at its console's directory, and a file that cannot be
/// read refuses the whole call naming it, leaving the set the session has.
#[tokio::test]
async fn a_failed_image_refuses_the_call_and_keeps_the_set() {
    let fixture = RepoState::new("ask-image-failure");
    let kept = ask(&fixture.state, "coordinator", json!([question("kept")]))
        .await
        .unwrap();
    let error = ask(
        &fixture.state,
        "coordinator",
        json!([with_images("q", &[("missing.gif", "Nothing")])]),
    )
    .await
    .expect_err("a missing file");
    let message = format!("{error:#}");
    assert!(
        message.contains("question `q`")
            && message.contains("images[0].file")
            && message.contains("missing.gif"),
        "{message}"
    );
    assert_eq!(
        fixture
            .state
            .store
            .pending_question_set_id("coordinator")
            .unwrap(),
        kept["question_set"].as_str().map(str::to_owned)
    );
}

/// A set attaches at most 30 images over all its questions, and what the images and the questions
/// take stays within a request.
#[tokio::test]
async fn images_are_limited_in_count_and_size() {
    let fixture = RepoState::new("ask-image-limits");
    std::fs::write(fixture.repo.join("shot.gif"), STANDARD.decode(GIF).unwrap()).unwrap();
    let thirty: Vec<(&str, &str)> = (0..30).map(|_| ("shot.gif", "Shot")).collect();
    let set = stored(
        &fixture.state,
        "coordinator",
        json!([with_images("one", &thirty)]),
    )
    .await;
    assert_eq!(set.images["one"].len(), 30);

    let error = ask(
        &fixture.state,
        "coordinator",
        json!([
            with_images("one", &thirty),
            with_images("two", &[("shot.gif", "x")])
        ]),
    )
    .await
    .expect_err("31 images")
    .to_string();
    assert!(error.contains("at most 30"), "{error}");

    // The questions alone can fill the request: nothing is left for a file.
    let mut huge = question("huge");
    huge["description"] = json!("x".repeat(crate::request_body::REQUEST_BODY_LIMIT));
    let error = ask(&fixture.state, "coordinator", json!([huge]))
        .await
        .expect_err("a set over 2 MiB");
    assert!(format!("{error:#}").contains("2 MiB"), "{error:#}");
}
