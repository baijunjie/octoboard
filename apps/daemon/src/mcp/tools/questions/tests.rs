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
            Value::Object(
                set.content
                    .check_answers(&answers, &Default::default())
                    .unwrap()
            ),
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
                .check_answers(&data, &Default::default())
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
        state.pending_question_set_id("starter"),
        second["question_set"].as_str().map(str::to_owned)
    );
    assert!(state
        .store
        .question_set(first["question_set"].as_str().unwrap())
        .unwrap()
        .is_none());
    assert!(state.store.list_pages("starter").unwrap().is_empty());
}

async fn withdraw(
    state: &std::sync::Arc<crate::state::AppState>,
    caller: &str,
) -> anyhow::Result<Value> {
    call(state, caller, "withdraw_questions", &arguments(json!({}))).await
}

/// The agent withdraws its unanswered set, which is then gone; with none it is told so, and while
/// the set's answers are on their way the call is refused in words and the set stays.
#[tokio::test]
async fn withdrawing_takes_the_pending_set_and_is_refused_while_it_is_submitting() {
    let (state, _dir) = peer_state("withdraw-questions");
    let none = withdraw(&state, "starter").await.unwrap();
    assert_eq!(none["withdrawn"], Value::Null);
    assert!(none["message"]
        .as_str()
        .unwrap()
        .contains("no question set"));

    let asked = ask(&state, "starter", json!([question("q")]))
        .await
        .unwrap();
    let id = asked["question_set"].as_str().unwrap();
    state.store.mark_question_set_submitting(id).unwrap();
    let refused = withdraw(&state, "starter").await.unwrap_err().to_string();
    assert!(refused.contains("on their way as a message"), "{refused}");
    assert!(state.store.question_set(id).unwrap().is_some());

    state.store.release_question_set(id).unwrap();
    assert_eq!(
        withdraw(&state, "starter").await.unwrap(),
        json!({ "withdrawn": id })
    );
    assert_eq!(state.pending_question_set_id("starter"), None);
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
            fixture.state.pending_question_set_id(caller),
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
    // A page's `type` is not a question's.
    let mut typed = question("format");
    typed["type"] = json!("question");
    assert!(refused(json!([typed])).await.contains("unknown property"));
    for count in [0usize, 51] {
        let questions: Vec<Value> = (0..count).map(|i| question(&format!("q{i}"))).collect();
        let error = refused(json!(questions)).await;
        assert!(error.contains("1–50"), "{error}");
    }
    let fifty: Vec<Value> = (0..50).map(|i| question(&format!("q{i}"))).collect();
    ask(&state, "starter", json!(fifty)).await.unwrap();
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
        .split_once("The schema of a question in its short form:\n")
        .unwrap_or_else(|| panic!("{error}"));
    let schema: Value = serde_json::from_str(schema).unwrap();
    assert!(schema["properties"]["note_label"].is_object());
    assert!(schema["properties"]["images"].is_object());
    assert_eq!(
        state.pending_question_set_id("starter"),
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
    for (image, file) in set.images["first"].iter().zip(["shot.gif", "shape.svg"]) {
        let origin = image.source.as_ref().unwrap();
        let path = crate::hostfs::canonical(fixture.repo.join(file)).unwrap();
        assert_eq!(origin.path, path.to_str().unwrap());
        assert_eq!(origin.project.as_deref(), Some("repo"));
        assert!(!origin.launchable);
    }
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

#[test]
fn a_stored_question_image_without_an_origin_still_round_trips() {
    let old = json!({"url": format!("data:image/gif;base64,{GIF}"), "description": "First"});
    let image: crate::protocol::QuestionImage = serde_json::from_value(old.clone()).unwrap();
    assert!(image.source.is_none());
    assert_eq!(serde_json::to_value(image).unwrap(), old);
}

#[tokio::test]
async fn a_caller_cannot_set_the_origin_of_a_question_image() {
    let fixture = RepoState::new("ask-image-origin");
    std::fs::write(fixture.repo.join("shot.gif"), STANDARD.decode(GIF).unwrap()).unwrap();
    let mut item = with_images("first", &[("shot.gif", "First")]);
    item["images"][0]["source"] = json!({"path": "/fake.gif", "launchable": false});
    let error = ask(&fixture.state, "coordinator", json!([item]))
        .await
        .unwrap_err()
        .to_string();
    assert!(
        error.contains("source") && error.contains("unknown property"),
        "{error}"
    );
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
        fixture.state.pending_question_set_id("coordinator"),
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

/// A question of several fields, each a report form field with its properties or a choice.
fn release(first: &str) -> Value {
    json!({
        "title": "Release",
        "description": "Pick what ships **next**.",
        "fields": [
            {"type": "text", "name": first, "label": "Version", "required": true, "pattern": "\\d+\\.\\d+", "max_length": 10},
            {"type": "choice", "name": "channel", "label": "Channel", "note_label": "Why?", "multiple": true,
             "options": [
                {"value": "beta", "label": "Beta", "description": "Early.", "recommended": true},
                {"value": "stable", "label": "Stable", "description": "Safe."}
             ]},
            {"type": "textarea", "name": "notes", "label": "Notes", "max_length": 200, "rows": 3},
            {"type": "number", "name": "count", "label": "Count", "min": 1, "max": 3, "step": 1},
            {"type": "date", "name": "day", "label": "Day", "min": "2026-01-01"},
            {"type": "time", "name": "at", "label": "At"},
            {"type": "datetime", "name": "stamp", "label": "Stamp"},
            {"type": "radio", "name": "mode", "label": "Mode", "required": true,
             "options": [{"value": "fast"}, {"value": "safe"}]},
            {"type": "select", "name": "region", "label": "Region", "options": [{"value": "eu"}, {"value": "us"}]},
            {"type": "checkboxes", "name": "extras", "label": "Extras", "max_selected": 1,
             "options": [{"value": "docs"}, {"value": "logs"}]},
            {"type": "toggle", "name": "notify", "label": "Notify"},
            {"type": "slider", "name": "level", "label": "Level", "min": 0, "max": 4},
        ],
    })
}

/// A question of several fields is a section headed by its title, its description a leading
/// Markdown and its fields in order, a choice among them expanded as a short question is; it sits
/// beside short questions, and its answers are checked field by field.
#[tokio::test]
async fn a_question_of_several_fields_is_a_section_of_its_fields() {
    let (state, _dir) = peer_state("ask-fields");
    let set = stored(
        &state,
        "starter",
        json!([question("format"), release("version")]),
    )
    .await;
    let body = serde_json::to_value(&set.content.body).unwrap();
    let body = body.as_array().unwrap();
    assert_eq!(body.len(), 5);
    assert_eq!(body[0]["type"], "radio");
    let section = &body[3];
    assert_eq!(section["type"], "section");
    assert_eq!(section["heading"], "Release");
    let children = section["children"].as_array().unwrap();
    assert_eq!(
        children[0],
        json!({"type": "markdown", "text": "Pick what ships **next**."})
    );
    let kinds: Vec<&str> = children[1..]
        .iter()
        .map(|child| child["type"].as_str().unwrap())
        .collect();
    assert_eq!(
        kinds,
        [
            "text",
            "checkboxes",
            "textarea",
            "textarea",
            "textarea",
            "number",
            "date",
            "time",
            "datetime",
            "radio",
            "select",
            "checkboxes",
            "toggle",
            "slider"
        ]
    );
    assert_eq!(children[2]["name"], "channel");
    assert_eq!(
        children[2]["options"][2],
        json!({"value": "__other__", "other": true})
    );
    assert_eq!(children[3]["name"], "channel_note");
    assert_eq!(children[3]["label"], "Why?");
    assert_eq!(children[4]["name"], "channel_answer");
    assert_eq!(children[1]["pattern"], "\\d+\\.\\d+");
    assert_eq!(body[4]["type"], "submit");

    let answers = json!({
        "format": "txt", "version": "1.2", "channel": ["__other__"], "channel_answer": "Nightly",
        "notes": "Fixes", "count": 2, "day": "2026-12-24", "at": "09:30", "stamp": "2026-12-24T09:30",
        "mode": "safe", "region": "eu", "extras": ["logs"], "notify": true, "level": 3,
    });
    assert_eq!(
        Value::Object(
            set.content
                .check_answers(&answers, &Default::default())
                .unwrap()
        ),
        answers
    );
    for (wrong, field) in [
        (json!({"count": 4}), "count"),
        (json!({"count": 1.5}), "count"),
        (json!({"day": "2025-12-31"}), "day"),
        (json!({"day": "2026-02-30"}), "day"),
        (json!({"at": "25:00"}), "at"),
        (json!({"mode": "slow"}), "mode"),
        (json!({"region": "asia"}), "region"),
        (json!({"extras": ["docs", "logs"]}), "extras"),
        (json!({"notify": "yes"}), "notify"),
        (json!({"level": 5}), "level"),
        (json!({"version": "12345678901"}), "version"),
    ] {
        let mut given = answers.clone();
        for (key, value) in wrong.as_object().unwrap() {
            given[key] = value.clone();
        }
        let error = set
            .content
            .check_answers(&given, &Default::default())
            .expect_err(&wrong.to_string());
        assert!(error.contains(&format!("`{field}`")), "{error}");
    }
    let mut missing = answers.clone();
    missing.as_object_mut().unwrap().remove("mode");
    assert!(set
        .content
        .check_answers(&missing, &Default::default())
        .unwrap_err()
        .contains("`mode`"));
    // A written answer's length counts what the caller says its text is.
    let mut long = answers.clone();
    long["notes"] = json!("x".repeat(300));
    let lengths = [("notes".to_string(), 10usize)].into();
    set.content.check_answers(&long, &lengths).unwrap();
    assert!(set
        .content
        .check_answers(&long, &Default::default())
        .is_err());
}

/// A refusal in a question of several fields names the question and the field by their place in
/// the arguments, and quotes the schema of what is wrong.
#[tokio::test]
async fn a_refusal_in_a_question_of_several_fields_names_its_field() {
    let (state, _dir) = peer_state("ask-fields-invalid");
    let refused = |questions: Value| {
        let state = state.clone();
        async move {
            ask(&state, "starter", questions)
                .await
                .expect_err("invalid questions")
                .to_string()
        }
    };
    let mut no_title = release("version");
    no_title.as_object_mut().unwrap().remove("title");
    let error = refused(json!([no_title])).await;
    assert!(
        error.contains("`questions[0]`: missing required property `title`"),
        "{error}"
    );
    assert!(error.contains("The schema of a question:"), "{error}");

    let mut unknown = release("version");
    unknown["fields"][1] = json!({"type": "submit"});
    let error = refused(json!([unknown])).await;
    assert!(error.contains("`questions[0].fields[1].type`"), "{error}");

    let mut conditional = release("version");
    conditional["fields"][0]["visible_when"] = json!({"field": "mode", "equals": "fast", "or": 1});
    let error = refused(json!([conditional])).await;
    assert!(
        error.contains("`questions[0].fields[0].visible_when.or`: unknown property"),
        "{error}"
    );
    assert!(error.contains("The schema of a `text` field:"), "{error}");

    let mut range = release("version");
    range["fields"][3]["min"] = json!(5);
    let error = refused(json!([range])).await;
    assert!(error.contains("`questions[0].fields[3].min`"), "{error}");

    let mut choice = release("version");
    choice["fields"][1]["options"][1]["recommended"] = json!(true);
    let error = refused(json!([choice])).await;
    assert!(
        error.contains("`questions[0].fields[1].options`: mark exactly one"),
        "{error}"
    );
    assert!(error.contains("The schema of a `choice` field:"), "{error}");

    let mut label = release("version");
    label["fields"][1]["note_label"] = json!("  ");
    let error = refused(json!([label])).await;
    assert!(
        error.contains("`questions[0].fields[1].note_label`"),
        "{error}"
    );

    let mut empty = release("version");
    empty["fields"] = json!([]);
    assert!(refused(json!([empty]))
        .await
        .contains("`questions[0].fields`"));

    // Names are unique over the set: across questions, and against a choice's note.
    let error = refused(json!([question("format"), release("format")])).await;
    assert!(error.contains("`questions[1].fields[0].name`"), "{error}");
    assert!(error.contains("at `questions[0]`"), "{error}");
    let error = refused(json!([release("channel_note")])).await;
    assert!(error.contains("`channel_note`"), "{error}");
}

/// A set holds at most 200 fields over its questions, a choice counting as one.
#[tokio::test]
async fn a_set_holds_at_most_two_hundred_fields() {
    let (state, _dir) = peer_state("ask-field-limit");
    let many = |count: usize, offset: usize| {
        json!({
            "title": "Many",
            "fields": (0..count)
                .map(|i| json!({"type": "toggle", "name": format!("f{}", i + offset), "label": "On"}))
                .collect::<Vec<_>>(),
        })
    };
    ask(
        &state,
        "starter",
        json!([many(100, 0), many(99, 100), question("last")]),
    )
    .await
    .unwrap();
    let error = ask(
        &state,
        "starter",
        json!([many(100, 0), many(100, 100), question("last")]),
    )
    .await
    .expect_err("too many fields")
    .to_string();
    assert!(error.contains("at most 200 fields"), "{error}");
}

/// A question of several fields keeps its images under the name of its first field.
#[tokio::test]
async fn a_question_of_several_fields_keeps_its_images_by_its_first_field() {
    let fixture = RepoState::new("ask-fields-images");
    std::fs::write(fixture.repo.join("shot.gif"), STANDARD.decode(GIF).unwrap()).unwrap();
    let mut item = release("version");
    item["images"] = json!([{"file": "shot.gif", "description": "The plan"}]);
    let set = stored(&fixture.state, "coordinator", json!([item])).await;
    assert_eq!(set.images.keys().collect::<Vec<_>>(), ["version"]);
    assert_eq!(set.images["version"][0].description, "The plan");
}

/// Conditions: a question's is its section's, or a short question's choice's and note's; a field's
/// is its own. A question's names an earlier question's field, a field's an earlier question's or
/// one of its own; anything else, or a field the set does not have, refuses the call.
#[tokio::test]
async fn conditions_name_an_earlier_answer_and_show_or_skip_by_it() {
    let (state, _dir) = peer_state("ask-conditions");
    let mut shade = release("version");
    shade["visible_when"] = json!({"field": "format", "equals": "pdf"});
    shade["fields"][3]["visible_when"] = json!({"field": "notify", "equals": true});
    let mut later = question("later");
    later["visible_when"] = json!({"field": "notify", "equals": false});
    let set = stored(&state, "starter", json!([question("format"), shade, later])).await;
    let body = serde_json::to_value(&set.content.body).unwrap();
    assert_eq!(
        body[3]["visible_when"],
        json!({"field": "format", "equals": "pdf"})
    );
    assert_eq!(
        body[3]["children"][6]["visible_when"],
        json!({"field": "notify", "equals": true})
    );
    assert_eq!(
        body[4]["visible_when"],
        json!({"field": "notify", "equals": false})
    );
    assert_eq!(body[5]["name"], "later_note");
    assert_eq!(
        body[5]["visible_when"],
        json!({"field": "notify", "equals": false})
    );

    let refused = |questions: Value| {
        let state = state.clone();
        async move {
            ask(&state, "starter", questions)
                .await
                .expect_err("refused")
                .to_string()
        }
    };
    // A question's condition on its own field, or a later question's.
    let mut own = release("version");
    own["visible_when"] = json!({"field": "notify", "equals": true});
    let error = refused(json!([own])).await;
    assert!(
        error.contains("`questions[0].visible_when.field`"),
        "{error}"
    );
    let mut early = question("early");
    early["visible_when"] = json!({"field": "version", "equals": "1"});
    let error = refused(json!([early, release("version")])).await;
    assert!(
        error.contains("`questions[0].visible_when.field`") && error.contains("earlier question"),
        "{error}"
    );
    // A field's condition on a later question's field.
    let mut ahead = release("version");
    ahead["fields"][0]["visible_when"] = json!({"field": "format", "equals": "pdf"});
    let error = refused(json!([ahead, question("format")])).await;
    assert!(
        error.contains("`questions[0].fields[0].visible_when.field`")
            && error.contains("later question"),
        "{error}"
    );
    // A field the set does not have, or a value the field cannot hold, as the page rules say.
    let mut missing = release("version");
    missing["visible_when"] = json!({"field": "nope", "equals": "x"});
    let error = refused(json!([question("format"), missing])).await;
    assert!(
        error.contains("`questions[1].visible_when.field`")
            && error.contains("no input field named `nope`"),
        "{error}"
    );
    // A name given twice keeps its first owner: the call is refused as a duplicate, not as a
    // condition naming a later question.
    let mut reads = question("reads");
    reads["visible_when"] = json!({"field": "format", "equals": "pdf"});
    let error = refused(json!([question("format"), reads, question("format")])).await;
    assert!(
        error.contains("`questions[2].name`: `format` is already the name of the input field"),
        "{error}"
    );
    let mut wrong = release("version");
    wrong["fields"][3]["visible_when"] = json!({"field": "mode", "equals": "slow"});
    let error = refused(json!([wrong])).await;
    assert!(
        error.contains("`questions[0].fields[3].visible_when.equals`"),
        "{error}"
    );
}

/// The answers to a set with conditions: a skipped question's fields and a hidden field are neither
/// required nor taken, and a value for one is refused.
#[tokio::test]
async fn a_skipped_question_and_a_hidden_field_are_neither_checked_nor_taken() {
    let (state, _dir) = peer_state("ask-conditions-answers");
    let mut shade = release("version");
    shade["visible_when"] = json!({"field": "format", "equals": "pdf"});
    shade["fields"][3]["visible_when"] = json!({"field": "notify", "equals": true});
    shade["fields"][3]["required"] = json!(true);
    let set = stored(&state, "starter", json!([question("format"), shade])).await;
    let check = |data: Value| set.content.check_answers(&data, &Default::default());

    // Skipped: nothing of it is required, and nothing of it is taken.
    check(json!({"format": "txt"})).unwrap();
    for skipped in [
        json!({"format": "txt", "version": "1.2"}),
        json!({"format": "txt", "channel": ["beta"]}),
        json!({"format": "txt", "notify": true}),
    ] {
        let error = check(skipped.clone()).expect_err(&skipped.to_string());
        assert!(error.contains("hidden"), "{error}");
    }
    // Shown: its required fields are, and the field behind the toggle only while it is on.
    let shown = json!({"format": "pdf", "version": "1.2", "channel": ["beta"], "mode": "fast"});
    check(shown.clone()).unwrap();
    let mut counted = shown.clone();
    counted["count"] = json!(2);
    assert!(check(counted.clone())
        .unwrap_err()
        .contains("`count` is a hidden field"));
    counted["notify"] = json!(true);
    check(counted).unwrap();
    let mut needed = shown.clone();
    needed["notify"] = json!(true);
    assert!(check(needed).unwrap_err().contains("`count` needs a value"));
    let mut unanswered = shown;
    unanswered.as_object_mut().unwrap().remove("version");
    assert!(check(unanswered).unwrap_err().contains("`version`"));
}

/// A set holds one to fifty questions, a short question counting as one like any other.
#[tokio::test]
async fn a_set_holds_between_one_and_fifty_questions() {
    let (state, _dir) = peer_state("ask-question-limit");
    let many = |count: usize| {
        Value::Array(
            (0..count)
                .map(|i| question(&format!("q{i}")))
                .collect::<Vec<_>>(),
        )
    };
    ask(&state, "starter", many(50)).await.unwrap();
    for count in [0, 51] {
        let error = ask(&state, "starter", many(count))
            .await
            .expect_err("a set outside its limits")
            .to_string();
        assert!(error.contains("50 questions"), "{count}: {error}");
    }
}

/// One question holding a field of every kind, each with limits the daemon enforces on the
/// answers, and a text with a pattern, which the card alone tests.
fn limited() -> Value {
    json!({
        "title": "Limits",
        "fields": [
            {"type": "text", "name": "name", "label": "Name", "min_length": 2, "max_length": 4, "pattern": "^a+$"},
            {"type": "textarea", "name": "story", "label": "Story", "min_length": 3},
            {"type": "number", "name": "count", "label": "Count", "min": 0, "max": 10, "step": 5},
            {"type": "date", "name": "day", "label": "Day", "min": "2026-01-01", "max": "2026-12-31"},
            {"type": "time", "name": "at", "label": "At", "min": "09:00", "max": "17:00"},
            {"type": "datetime", "name": "stamp", "label": "Stamp", "min": "2026-01-01T00:00", "max": "2026-12-31T23:59"},
            {"type": "radio", "name": "mode", "label": "Mode", "options": [{"value": "fast"}, {"value": "safe"}]},
            {"type": "select", "name": "region", "label": "Region", "required": true,
             "options": [{"value": "eu"}, {"value": "us"}]},
            {"type": "checkboxes", "name": "extras", "label": "Extras", "min_selected": 2, "max_selected": 2,
             "options": [{"value": "docs"}, {"value": "logs"}, {"value": "tips"}]},
            {"type": "toggle", "name": "notify", "label": "Notify"},
            {"type": "slider", "name": "level", "label": "Level", "min": 0, "max": 10, "step": 5},
        ],
    })
}

/// What the daemon checks of an answer to each kind of field, from the field's own properties: a
/// value on the edge of a limit is taken and one beyond it is refused, naming the field. A text's
/// pattern is not the daemon's to test, and a name the set does not have is no field.
#[tokio::test]
async fn each_kind_of_field_checks_its_answer_against_its_limits() {
    let (state, _dir) = peer_state("ask-field-limits");
    let set = stored(&state, "starter", json!([limited()])).await;
    let base = json!({
        "name": "aa", "story": "abc", "count": 5, "day": "2026-06-15", "at": "12:00",
        "stamp": "2026-06-15T12:00", "mode": "fast", "region": "eu", "extras": ["docs", "logs"],
        "notify": false, "level": 5,
    });
    let check = |data: &Value| {
        set.content
            .check_answers(data, &[("story".to_string(), 3usize)].into())
    };
    check(&base).expect("the base answers fit");

    for (change, field) in [
        (json!({"name": "a"}), "name"),
        (json!({"name": "aaaaa"}), "name"),
        (json!({"count": 7}), "count"),
        (json!({"count": -5}), "count"),
        (json!({"count": 15}), "count"),
        (json!({"day": "2025-12-31"}), "day"),
        (json!({"day": "2027-01-01"}), "day"),
        (json!({"day": "15/06/2026"}), "day"),
        (json!({"at": "08:59"}), "at"),
        (json!({"at": "17:01"}), "at"),
        (json!({"at": "9am"}), "at"),
        (json!({"stamp": "2025-12-31T23:59"}), "stamp"),
        (json!({"stamp": "2027-01-01T00:00"}), "stamp"),
        (json!({"stamp": "2026-06-15 12:00"}), "stamp"),
        (json!({"stamp": "2026-06-15"}), "stamp"),
        (json!({"mode": "slow"}), "mode"),
        (json!({"region": "asia"}), "region"),
        (json!({"extras": ["docs"]}), "extras"),
        (json!({"extras": ["docs", "logs", "tips"]}), "extras"),
        (json!({"extras": ["nope"]}), "extras"),
        (json!({"notify": "true"}), "notify"),
        (json!({"notify": 1}), "notify"),
        (json!({"level": 3}), "level"),
        (json!({"level": 15}), "level"),
        (json!({"level": "5"}), "level"),
    ] {
        let mut data = base.clone();
        for (key, value) in change.as_object().unwrap() {
            data[key] = value.clone();
        }
        let error = check(&data).expect_err(&change.to_string());
        assert!(error.contains(&format!("`{field}`")), "{change}: {error}");
    }

    // On the edge of every limit.
    for edge in [
        json!({"name": "aaaa"}),
        json!({"count": 0}),
        json!({"count": 10}),
        json!({"day": "2026-01-01"}),
        json!({"day": "2026-12-31"}),
        json!({"at": "09:00"}),
        json!({"at": "17:00"}),
        json!({"stamp": "2026-01-01T00:00"}),
        json!({"stamp": "2026-12-31T23:59"}),
        json!({"extras": ["docs", "tips"]}),
        json!({"level": 0}),
        json!({"level": 10}),
    ] {
        let mut data = base.clone();
        for (key, value) in edge.as_object().unwrap() {
            data[key] = value.clone();
        }
        check(&data).unwrap_or_else(|error| panic!("{edge}: {error}"));
    }

    // A text area's length is its text's, as the caller counts it, not its value's.
    let short = [("story".to_string(), 2usize)].into();
    let error = set.content.check_answers(&base, &short).unwrap_err();
    assert!(error.contains("`story`"), "{error}");

    // A required select is asked for; the optional fields are not.
    let mut bare = base.clone();
    bare.as_object_mut()
        .unwrap()
        .retain(|name, _| name == "region" || name == "extras");
    check(&bare).expect("only the required fields");
    bare.as_object_mut().unwrap().remove("region");
    assert!(check(&bare).unwrap_err().contains("`region`"));

    // The pattern is the card's to test: the daemon takes a value that does not match it.
    let mut unmatched = base.clone();
    unmatched["name"] = json!("bb");
    check(&unmatched).expect("a pattern is not checked by the daemon");

    let mut unknown = base.clone();
    unknown["elsewhere"] = json!("x");
    let error = check(&unknown).unwrap_err();
    assert!(error.contains("`elsewhere`"), "{error}");
}
