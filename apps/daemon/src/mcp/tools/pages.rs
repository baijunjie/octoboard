//! The tools with which a session that faces the user, a console session or a project session that
//! is unbound or a coordinator with a parent, reads up on the pages of its report panel,
//! `page_guide`, pushes and revises them, `show_page` and `update_page`, reads them, `list_pages`, and
//! withdraws them, `delete_pages`. A session manages only its own pages. A session that
//! becomes a worker has them all withdrawn ([`crate::coordinator::pages::withdraw_pages`]).

use std::sync::Arc;

use anyhow::{anyhow, bail, Result};
use serde_json::{json, Map, Value};
use uuid::Uuid;

use crate::coordinator::pages::announce_deleted;
use crate::protocol::{Event, Page, PageContentError, Session};
use crate::session_tools::page_guide as guide;
use crate::state::AppState;
use crate::time::now_millis;

use crate::mcp::lookup::{optional_bool, optional_string, optional_string_list, required_str};

mod images;
mod questions;

pub(in crate::mcp) async fn show_page(
    state: &Arc<AppState>,
    session: &Session,
    arguments: &Map<String, Value>,
) -> Result<Value> {
    let content = images::content(state, session, arguments.clone()).await?;
    let page = Page {
        id: Uuid::new_v4().to_string(),
        session_id: session.id.clone(),
        content,
        submission: None,
        content_revision: 0,
        submission_revision: 0,
        created_at: now_millis(),
    };
    // The role is checked in the insert itself: this call's `session` was read before a binding
    // that is being written now, and a page stored behind that binding would be offered, with its
    // form, by a session that has no tool to read what it sends.
    if !state.store.insert_page_unless_worker(&page)? {
        bail!("this session has the role of a worker, which pushes no pages to the report panel");
    }
    #[cfg(test)]
    BEFORE_PAGE_CREATED.with(|hook| {
        if let Some(hook) = hook.borrow().as_ref() {
            hook(state, &session.id);
        }
    });
    state.broadcast(Event::PageCreated { page: page.clone() });
    published(state, session, &page.id)
}

pub(in crate::mcp) async fn update_page(
    state: &Arc<AppState>,
    session: &Session,
    arguments: &Map<String, Value>,
) -> Result<Value> {
    let id = required_str(arguments, "page")?;
    let mut replacement = arguments.clone();
    replacement.remove("page");
    let content = images::content(state, session, replacement).await?;
    let page = state
        .store
        .update_page(&session.id, id, content)?
        .ok_or_else(|| {
            anyhow!("no unsubmitted page `{id}` of this session is available to update")
        })?;
    state.broadcast(Event::PageUpdated { page });
    published(state, session, id)
}

/// A binding or deletion may withdraw the page between writing and announcing it. Repeat the
/// withdrawal in that case so no panel keeps a ghost page. A failed check leaves the published
/// id available to the caller, since the page may still be live.
fn published(state: &Arc<AppState>, session: &Session, id: &str) -> Result<Value> {
    match state.store.get_page(id) {
        Ok(Some(_)) => {}
        Ok(None) => {
            announce_deleted(state, &session.id, &[id.to_owned()]);
            bail!(
                "the page was withdrawn while it was being pushed (this session became a worker, \
                 or its pages were deleted)"
            );
        }
        Err(err) => {
            tracing::warn!(
                page = %id,
                %err,
                "checking that a pushed page still exists failed"
            );
        }
    }
    Ok(json!({ "page": id }))
}

/// The refusal of a page: where it is wrong, and the schema of the part that is, so that the agent
/// can correct it without another call.
fn refused_page(error: PageContentError) -> anyhow::Error {
    let schema = serde_json::to_string_pretty(
        &guide::input_schema(error.schema_name()).unwrap_or_else(|| error.schema()),
    )
    .unwrap_or_default();
    let of = match error.kind {
        Some(kind) => format!("the `{kind}` component"),
        None => "the page object".to_string(),
    };
    anyhow!("the page was not pushed: {error}\n\nThe schema of {of}:\n{schema}")
}

/// What a test runs after `show_page` stores a page and before it announces it, in place of the
/// binding, transfer or `delete_pages` that would withdraw the session's pages at that point.
#[cfg(test)]
type BeforePageCreated = Box<dyn Fn(&Arc<AppState>, &str)>;

#[cfg(test)]
thread_local! {
    static BEFORE_PAGE_CREATED: std::cell::RefCell<Option<BeforePageCreated>> =
        const { std::cell::RefCell::new(None) };
}

/// What `page_guide` answers: the guide of the topic asked for and the schemas of the kinds of
/// component it covers.
pub(in crate::mcp) fn page_guide(arguments: &Map<String, Value>) -> Result<Value> {
    let wanted = required_str(arguments, "topic")?;
    let topic = guide::topic(wanted).ok_or_else(|| {
        let known: Vec<&str> = guide::TOPICS.iter().map(|topic| topic.name).collect();
        anyhow!("no topic `{wanted}`; the topics are {}", known.join(", "))
    })?;
    Ok(guide::read(topic))
}

/// The pages the caller pushed, oldest first, and only those: a page of another session is no more
/// readable here than it is in that session's report panel. Without `page` each is listed
/// by id, time, size and title, since a page carries a whole component tree; with it, that one
/// page in full, with its submission.
pub(in crate::mcp) fn list_pages(
    state: &Arc<AppState>,
    session: &Session,
    arguments: &Map<String, Value>,
) -> Result<Value> {
    if let Some(wanted) = optional_string(arguments, "page") {
        // A page of another session reads as no page at all, not as one that is not the caller's.
        let page = state
            .store
            .get_page(&wanted)?
            .filter(|page| page.session_id == session.id)
            .ok_or_else(|| anyhow!("you have pushed no page `{wanted}`"))?;
        return Ok(json!({
            "page": page.id,
            "created_at": page.created_at,
            "title": page.content.title,
            "content": page.content,
            "submission": page.submission,
        }));
    }
    let listed: Vec<Value> = state
        .store
        .list_pages(&session.id)?
        .iter()
        .map(|page| {
            json!({
                "page": page.id,
                "created_at": page.created_at,
                "content_bytes": serde_json::to_string(&page.content).map_or(0, |text| text.len()),
                "title": page.content.title,
            })
        })
        .collect();
    Ok(json!({ "pages": listed }))
}

/// Deletes pages the caller pushed, named in `pages` or all of them with `all`, and tells the
/// panel of the ones the store actually removed. Nothing is deleted when any named id is not the
/// caller's own: it reads as no page at all, as it does in `list_pages`, so the refusal does not
/// reveal another session's page.
pub(in crate::mcp) fn delete_pages(
    state: &Arc<AppState>,
    session: &Session,
    arguments: &Map<String, Value>,
) -> Result<Value> {
    let all = optional_bool(arguments, "all")?.unwrap_or(false);
    let named = optional_string_list(arguments, "pages")?;
    let result = match (all, named) {
        (true, None) => state.store.delete_pages(&session.id, None)?,
        (false, Some(ids)) if !ids.is_empty() => {
            state.store.delete_pages(&session.id, Some(&ids))?
        }
        _ => bail!("name the pages to delete in `pages`, or pass `all: true`, not both or neither"),
    };
    let deleted = result.map_err(|id| anyhow!("you have pushed no page `{id}`"))?;
    announce_deleted(state, &session.id, &deleted);
    Ok(json!({ "deleted": deleted }))
}

#[cfg(test)]
mod tests {
    use crate::mcp::dispatch::call;
    use crate::mcp::test_support::{arguments, bound_coordinator_state, peer_state};
    use crate::protocol::{Event, Role};
    use serde_json::{json, Map, Value};

    /// The arguments of a `show_page` of one Markdown component.
    fn page(text: &str) -> Value {
        json!({ "body": [{ "type": "markdown", "text": text }] })
    }

    /// A console session lists, and reads in full, the pages it pushed, and no other session's.
    #[tokio::test]
    async fn a_console_session_lists_only_its_own_pages() {
        let (state, _dir) = peer_state("peer-list-pages");
        let push = |caller: &'static str, args: Value| {
            let state = state.clone();
            async move {
                call(&state, caller, "show_page", &arguments(args))
                    .await
                    .unwrap()["page"]
                    .as_str()
                    .unwrap()
                    .to_string()
            }
        };
        let mut titled = page("plan");
        titled["title"] = json!("Plan b");
        let first = push("a", titled.clone()).await;
        let second = push("a", page("no title")).await;
        let other = push("b", page("b's")).await;

        let listed = call(&state, "a", "list_pages", &Map::new()).await.unwrap();
        let pages = listed["pages"].as_array().unwrap();
        let ids: Vec<&str> = pages
            .iter()
            .map(|page| page["page"].as_str().unwrap())
            .collect();
        // Pushed in the same millisecond they may tie, and then the order is the ids'.
        assert_eq!(ids.len(), 2);
        assert!(ids.contains(&first.as_str()) && ids.contains(&second.as_str()));
        let page_of = |id: &str| pages.iter().find(|page| page["page"] == id).unwrap();
        assert_eq!(page_of(&first)["title"], "Plan b");
        assert!(page_of(&second)["title"].is_null());
        assert_eq!(
            page_of(&second)["content_bytes"],
            page("no title").to_string().len()
        );
        assert!(page_of(&first).get("content").is_none());
        assert!(page_of(&first).get("html_bytes").is_none());

        let one = call(
            &state,
            "a",
            "list_pages",
            &arguments(json!({ "page": second })),
        )
        .await
        .unwrap();
        assert_eq!(one["content"], page("no title"));
        assert!(one["submission"].is_null());
        assert!(one["title"].is_null());
        let titled_page = call(
            &state,
            "a",
            "list_pages",
            &arguments(json!({ "page": first })),
        )
        .await
        .unwrap();
        assert_eq!(titled_page["title"], "Plan b");
        assert_eq!(titled_page["content"], titled);
        let err = call(
            &state,
            "a",
            "list_pages",
            &arguments(json!({ "page": other })),
        )
        .await
        .expect_err("another session's page");
        assert!(err.to_string().contains("no page"), "{err}");
    }

    /// A page of Markdown, a section and a form is stored as the content it was pushed with,
    /// announced to the panels with that content and no submission, and its id answered.
    #[tokio::test]
    async fn a_valid_page_is_stored_and_announced() {
        let (state, _dir) = peer_state("peer-show-page");
        let mut events = state.subscribe();
        let sent = json!({
            "title": "Decide",
            "body": [
                { "type": "markdown", "text": "## Pick" },
                { "type": "section", "children": [
                    { "type": "radio", "name": "color", "label": "Colour",
                      "options": [{ "value": "red" }, { "value": "blue", "label": "Blue" }] },
                ] },
                { "type": "choices", "name": "action", "options": [{ "value": "ok" }] },
            ],
        });
        let result = call(&state, "a", "show_page", &arguments(sent.clone()))
            .await
            .unwrap();
        let id = result["page"].as_str().unwrap();
        assert_eq!(result.as_object().unwrap().len(), 1);
        let stored = state.store.get_page(id).unwrap().unwrap();
        assert_eq!(serde_json::to_value(&stored.content).unwrap(), sent);
        assert!(stored.submission.is_none());
        let Event::PageCreated { page } = events.try_recv().unwrap() else {
            panic!("the panels must be told");
        };
        assert_eq!(page.id, id);
        assert_eq!(page.content, stored.content);
        assert!(events.try_recv().is_err());
    }

    #[tokio::test]
    async fn updating_a_page_replaces_it_in_place_and_announces_each_revision() {
        let (state, _dir) = peer_state("peer-update-page");
        for (id, at) in [("first", 1), ("last", 2)] {
            state
                .store
                .insert_page(&crate::test_support::test_page(id, "a", at))
                .unwrap();
        }
        let mut events = state.subscribe();
        let mut titled = page("draft");
        titled["title"] = json!("Plan");
        for (revision, replacement) in [(1, titled), (2, page("final"))] {
            let mut args = replacement.clone();
            args["page"] = json!("first");
            let updated = call(&state, "a", "update_page", &arguments(args))
                .await
                .unwrap();
            assert_eq!(updated, json!({ "page": "first" }));
            let Event::PageUpdated { page } = events.try_recv().unwrap() else {
                panic!("expected an update to the existing page");
            };
            assert_eq!(page.id, "first");
            assert_eq!(page.session_id, "a");
            assert_eq!(page.created_at, 1);
            assert_eq!(page.content_revision, revision);
            assert_eq!(page.submission_revision, 0);
            assert_eq!(serde_json::to_value(&page.content).unwrap(), replacement);
            let stored = state.store.list_pages("a").unwrap();
            assert_eq!(stored.len(), 2);
            assert_eq!(stored[0].id, "first");
            assert_eq!(stored[0].content, page.content);
            assert_eq!(stored[0].content_revision, revision);
            assert_eq!(stored[1].id, "last");
        }
        assert!(events.try_recv().is_err());
    }

    #[tokio::test]
    async fn only_the_owner_can_replace_an_unsubmitted_page_with_valid_content() {
        use crate::store::PageMark;

        let (state, _dir) = peer_state("peer-refuse-update");
        let form = json!({ "body": [{ "type": "submit" }] });
        let result = call(&state, "a", "show_page", &arguments(form))
            .await
            .unwrap();
        let id = result["page"].as_str().unwrap();
        let mut events = state.subscribe();
        let update = arguments(json!({
            "page": id, "title": "Revised", "body": [{"type": "submit"}]
        }));
        let unavailable = format!("no unsubmitted page `{id}` of this session");
        let foreign = call(&state, "b", "update_page", &update)
            .await
            .expect_err("another session's page");
        assert!(foreign.to_string().contains(&unavailable), "{foreign}");
        let invalid = call(
            &state,
            "a",
            "update_page",
            &arguments(json!({"page": id, "body": [{"type": "unknown"}]})),
        )
        .await
        .expect_err("invalid content");
        assert!(
            invalid
                .to_string()
                .contains("`body[0].type`: \"unknown\" is not a kind of component"),
            "{invalid}"
        );
        assert!(events.try_recv().is_err());
        call(&state, "a", "update_page", &update).await.unwrap();
        assert!(matches!(
            events.try_recv().unwrap(),
            Event::PageUpdated { .. }
        ));
        assert_eq!(
            state.store.mark_page_submitted(id, 0, &Map::new()).unwrap(),
            PageMark::NotCurrent
        );
        assert_eq!(
            state.store.mark_page_submitted(id, 1, &Map::new()).unwrap(),
            PageMark::Marked(1)
        );
        let submitted = call(&state, "a", "update_page", &update)
            .await
            .expect_err("submitted page");
        assert!(submitted.to_string().contains(&unavailable), "{submitted}");
        let stored = state.store.get_page(id).unwrap().unwrap();
        assert_eq!(stored.content_revision, 1);
        assert_eq!(stored.submission, Some(Map::new()));
        assert!(events.try_recv().is_err());
    }

    fn question(name: &str) -> Value {
        json!({
            "type": "question", "name": name, "label": "Which format?", "note_label": "Details",
            "options": [
                {"value": "pdf", "label": "PDF", "description": "Preserves layout."},
                {"value": "txt", "label": "Text", "description": "Easy to edit.", "recommended": true}
            ]
        })
    }

    async fn question_form(body: Value) -> crate::protocol::PageContent {
        let (state, _dir) = peer_state("peer-questions");
        let args = arguments(json!({"body": body}));
        let result = call(&state, "a", "show_page", &args).await.unwrap();
        state
            .store
            .get_page(result["page"].as_str().unwrap())
            .unwrap()
            .unwrap()
            .content
    }

    #[tokio::test]
    async fn each_question_has_an_optional_note_and_a_required_answer_for_other() {
        let single = question("primary");
        let mut multiple = question("copies");
        multiple["multiple"] = json!(true);
        let content = question_form(json!([single, multiple, {"type": "submit"}])).await;
        let body = serde_json::to_value(&content.body).unwrap();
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
        assert_eq!(body[6]["type"], "submit");
        for answers in [
            json!({"primary": "pdf", "primary_note": "For print", "copies": ["pdf", "txt"]}),
            json!({"primary": "txt", "copies": ["pdf"], "copies_note": "Two copies"}),
            json!({"primary": "__other__", "primary_answer": "HTML", "copies": ["__other__"], "copies_answer": "CSV"}),
        ] {
            assert_eq!(
                Value::Object(content.check_submission(&answers).unwrap()),
                answers
            );
        }
    }

    #[tokio::test]
    async fn a_question_triggered_by_empty_text_still_checks_other_when_the_text_is_omitted() {
        let mut item = question("q");
        item["visible_when"] = json!({"field": "x", "equals": ""});
        let content = question_form(json!([
            {"type": "text", "name": "x", "label": "Details"},
            item,
            {"type": "submit"}
        ]))
        .await;

        for data in [json!({}), json!({"q": "__other__", "q_answer": "OK"})] {
            assert_eq!(
                Value::Object(content.check_submission(&data).unwrap()),
                data
            );
        }
        let error = content
            .check_submission(&json!({"q": "__other__"}))
            .expect_err("Other without its answer");
        assert!(error.contains("`q_answer`"), "{error}");
    }

    #[tokio::test]
    async fn other_is_exclusive_and_requires_an_answer_instead_of_a_note() {
        for multiple in [false, true] {
            let mut item = question("format");
            item["multiple"] = json!(multiple);
            let content = question_form(json!([item, {"type": "submit"}])).await;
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

    #[tokio::test]
    async fn questions_need_complete_options_one_recommendation_and_distinct_field_names() {
        let (state, _dir) = peer_state("peer-invalid-questions");
        let refused = |body: Value| {
            let state = state.clone();
            async move {
                call(&state, "a", "show_page", &arguments(json!({"body": body})))
                    .await
                    .expect_err("invalid question form")
                    .to_string()
            }
        };
        let form = |item: Value| json!([item, {"type": "submit"}]);
        for key in ["name", "label", "note_label", "options"] {
            let mut item = question("format");
            item.as_object_mut().unwrap().remove(key);
            let error = refused(form(item)).await;
            assert!(
                error.contains(&format!("`body[0]`: missing required property `{key}`")),
                "{error}"
            );
        }
        for key in ["value", "label", "description"] {
            let mut item = question("format");
            item["options"][1].as_object_mut().unwrap().remove(key);
            let error = refused(form(item)).await;
            assert!(
                error.contains(&format!(
                    "`body[0].options[1]`: missing required property `{key}`"
                )),
                "{error}"
            );
        }
        for recommended in [false, true] {
            let mut item = question("format");
            for option in item["options"].as_array_mut().unwrap() {
                option["recommended"] = json!(recommended);
            }
            let error = refused(form(item)).await;
            assert!(
                error.contains("`body[0].options`: mark exactly one option"),
                "{error}"
            );
        }
        let error = refused(json!([question("format")])).await;
        assert!(error.contains("needs a `submit` or `choices`"), "{error}");
        for name in ["format_note", "format_answer"] {
            let error =
                refused(json!([question("format"), question(name), {"type": "submit"}])).await;
            assert!(
                error.contains(&format!("`{name}` is already the name of the input field")),
                "{error}"
            );
        }
        let mut reserved = question("format");
        reserved["options"][0]["value"] = json!("__other__");
        let error = refused(form(reserved)).await;
        assert!(
            error.contains("__other__") && error.contains("reserved"),
            "{error}"
        );
        let error = refused(form(
            json!({"type": "section", "children": [question("format")]}),
        ))
        .await;
        assert!(
            error.contains("`body[0].children[0].type`: \"question\" is not a kind of component"),
            "{error}"
        );
        assert!(state.store.list_pages("a").unwrap().is_empty());
    }

    #[tokio::test]
    async fn question_errors_name_the_original_component_and_its_input_schema() {
        let (state, _dir) = peer_state("peer-question-paths");
        let mut duplicate = question("copies");
        duplicate["options"][1]["value"] = json!("pdf");
        for (item, path, reason, kind) in [
            (
                json!({"type": "markdown"}),
                "body[1]",
                "missing required property `text`",
                "markdown",
            ),
            (
                duplicate,
                "body[1].options[1].value",
                "used by an earlier option",
                "question",
            ),
        ] {
            let args = arguments(json!({"body": [question("primary"), item, {"type": "submit"}]}));
            let error = call(&state, "a", "show_page", &args)
                .await
                .expect_err("invalid second component")
                .to_string();
            assert!(error.contains(&format!("`{path}`")), "{error}");
            assert!(error.contains(reason), "{error}");
            let (_, schema) = error
                .split_once(&format!("The schema of the `{kind}` component:\n"))
                .unwrap_or_else(|| panic!("{error}"));
            let schema: Value = serde_json::from_str(schema).unwrap();
            assert_eq!(schema["properties"]["type"]["const"], kind);
            if kind == "question" {
                assert!(schema["properties"]["note_label"].is_object());
            }
        }
    }

    /// A page that breaks the schemas is refused with the path of the failing part and the schema
    /// of its kind, whatever the arguments are, and nothing is stored or announced.
    #[tokio::test]
    async fn an_invalid_page_is_refused_with_its_path_and_schema_and_stores_nothing() {
        let (state, _dir) = peer_state("peer-refused-page");
        let mut events = state.subscribe();
        let refused = |args: Value| {
            let state = state.clone();
            async move {
                call(&state, "a", "show_page", &arguments(args))
                    .await
                    .expect_err("an invalid page")
                    .to_string()
            }
        };

        let message = refused(json!({ "body": [
            { "type": "section", "children": [
                { "type": "radio", "name": "c", "label": "C",
                  "options": [{ "value": "a" }, { "label": "no value" }] },
                ] },
            { "type": "submit" },
        ] }))
        .await;
        assert!(
            message.contains("`body[0].children[0].options[1]`"),
            "{message}"
        );
        assert!(
            message.contains("missing required property `value`"),
            "{message}"
        );
        assert!(
            message.contains("The schema of the `radio` component"),
            "{message}"
        );
        assert!(
            message.contains("\"additionalProperties\": false"),
            "{message}"
        );
        assert!(message.contains("\"options\""), "{message}");

        // A failure at the top is read against the page object's schema; the old `html` argument
        // is named as the unknown property it now is.
        let message = refused(json!({ "html": "<p>x</p>" })).await;
        assert!(message.contains("`html`: unknown property"), "{message}");
        assert!(
            message.contains("The schema of the page object"),
            "{message}"
        );
        let message = refused(json!({})).await;
        assert!(
            message.contains("missing required property `body`"),
            "{message}"
        );
        let message =
            refused(json!({ "body": [{ "type": "text", "name": "a", "label": "A" }] })).await;
        assert!(
            message.contains("needs a `submit` or `choices`"),
            "{message}"
        );

        let listed = call(&state, "a", "list_pages", &Map::new()).await.unwrap();
        assert_eq!(listed["pages"], json!([]));
        assert!(events.try_recv().is_err(), "nothing was announced");
    }

    /// `page_guide` answers each topic with its prose and schemas, and refuses one it has not.
    #[tokio::test]
    async fn the_page_guide_answers_by_topic() {
        let (state, _dir) = peer_state("peer-page-guide");
        let guide = |topic: &str| {
            let state = state.clone();
            let args = arguments(json!({ "topic": topic }));
            async move { call(&state, "a", "page_guide", &args).await }
        };
        let forms = guide("forms").await.unwrap();
        assert_eq!(forms["topic"], "forms");
        assert!(forms["guide"].as_str().unwrap().contains("# Forms"));
        assert!(forms["schemas"]["checkboxes"]["properties"]["options"].is_object());
        let pages = guide("pages").await.unwrap();
        assert!(pages["schemas"]["page"]["properties"]["body"].is_object());
        let bindings = &pages["schemas"]["markdown"]["properties"]["image_files"];
        assert_eq!(bindings["additionalProperties"]["type"], "string");
        let blocks = guide("report-components").await.unwrap();
        assert_eq!(
            blocks["schemas"]["callout"]["properties"]["image_files"],
            *bindings
        );
        let charts = guide("charts").await.unwrap();
        assert!(charts["schemas"]["chart"]["properties"]["option"].is_object());
        let err = guide("maps").await.expect_err("no such topic");
        assert!(
            err.to_string()
                .contains("the topics are pages, forms, report-components, charts"),
            "{err}"
        );
        let err = call(&state, "a", "page_guide", &Map::new())
            .await
            .expect_err("no topic");
        assert!(err.to_string().contains("topic"), "{err}");
    }

    /// A submitted page is listed with its submission when it is read in full.
    #[tokio::test]
    async fn a_page_read_in_full_carries_its_submission() {
        let (state, _dir) = peer_state("peer-page-submission");
        let id = call(&state, "a", "show_page", &arguments(page("x")))
            .await
            .unwrap()["page"]
            .as_str()
            .unwrap()
            .to_string();
        let submission = json!({ "who": "Ada", "topics": ["a", "b"] });
        state
            .store
            .mark_page_submitted(&id, 0, submission.as_object().unwrap())
            .unwrap();
        let read = call(&state, "a", "list_pages", &arguments(json!({ "page": id })))
            .await
            .unwrap();
        assert_eq!(read["submission"], submission);
    }

    /// A page withdrawn between its insert and its announcement, whose `pages_deleted` therefore
    /// reaches the panel before its `page_created`, is announced as deleted again and the push
    /// refused, so the panel does not keep a page that is gone and the session is not handed its
    /// id.
    #[tokio::test]
    async fn a_page_withdrawn_while_being_pushed_is_refused_and_announced_deleted() {
        let (state, _dir) = peer_state("peer-withdrawn-push");
        let mut events = state.subscribe();
        super::BEFORE_PAGE_CREATED.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(|state, session| {
                crate::coordinator::pages::withdraw_pages(state, session).unwrap();
            }));
        });
        let refused = call(&state, "starter", "show_page", &arguments(page("x"))).await;
        super::BEFORE_PAGE_CREATED.with(|hook| *hook.borrow_mut() = None);
        let err = refused.expect_err("the page was withdrawn");
        assert!(err.to_string().contains("was withdrawn while"), "{err}");
        let listed = call(&state, "starter", "list_pages", &Map::new())
            .await
            .unwrap();
        assert_eq!(listed["pages"], json!([]));

        let mut seen = Vec::new();
        while let Ok(event) = events.try_recv() {
            match event {
                Event::PageCreated { page } => seen.push(format!("created {}", page.id)),
                Event::PagesDeleted { pages, .. } => seen.push(format!("deleted {pages:?}")),
                _ => {}
            }
        }
        assert_eq!(seen.len(), 3, "{seen:?}");
        let id = seen[1].strip_prefix("created ").expect("created second");
        assert_eq!(seen[0], format!("deleted {:?}", [id]));
        assert_eq!(seen[2], seen[0]);
    }

    /// A project session that faces the user pushes, lists and deletes pages like a console
    /// session does, a coordinator with a parent included, and a session bound to another has none
    /// of the three tools.
    #[tokio::test]
    async fn only_a_project_session_facing_the_user_has_the_page_tools() {
        let (state, _dir) = bound_coordinator_state("peer-project-pages");
        let push = |caller: &'static str, text: &'static str| {
            let state = state.clone();
            async move { call(&state, caller, "show_page", &arguments(page(text))).await }
        };
        // `starter` is a coordinator with a parent, `other-project` an unbound one.
        for caller in ["starter", "other-project"] {
            let id = push(caller, "mine").await.unwrap()["page"]
                .as_str()
                .unwrap()
                .to_string();
            let listed = call(&state, caller, "list_pages", &Map::new())
                .await
                .unwrap();
            assert_eq!(listed["pages"][0]["page"], id.as_str());
            let page = state.store.get_page(&id).unwrap().unwrap();
            assert_eq!(page.session_id, caller);
        }
        let err = push("mine", "x").await.expect_err("bound");
        assert!(err.to_string().contains("is not a tool"), "{err}");
        for tool in ["list_pages", "update_page", "delete_pages"] {
            let err = call(&state, "mine", tool, &arguments(json!({ "all": true })))
                .await
                .expect_err("bound");
            assert!(err.to_string().contains("is not a tool"), "{err}");
        }
    }

    /// Deleting names pages or passes `all`; it takes only the caller's own pages, refuses a call
    /// naming any other (nothing is deleted then), says so to the panels, and moves "the newest"
    /// back to the page before.
    #[tokio::test]
    async fn a_session_deletes_only_its_own_pages() {
        let (state, _dir) = peer_state("peer-delete-pages");
        let mut events = state.subscribe();
        // Pages are ordered by the millisecond they were pushed at, so each push waits for the
        // millisecond clock to move on: three pushed within a millisecond would tie and fall back
        // to their random ids.
        let push = |caller: &'static str| {
            let state = state.clone();
            async move {
                crate::test_support::next_millisecond().await;
                call(&state, caller, "show_page", &arguments(page("x")))
                    .await
                    .unwrap()["page"]
                    .as_str()
                    .unwrap()
                    .to_string()
            }
        };
        let first = push("starter").await;
        let second = push("starter").await;
        let third = push("starter").await;
        let foreign = push("other-project").await;
        let delete = |caller: &'static str, args: serde_json::Value| {
            let state = state.clone();
            async move { call(&state, caller, "delete_pages", &arguments(args)).await }
        };
        while events.try_recv().is_ok() {}

        // One foreign id refuses the whole call, as an unknown one does, and deletes nothing.
        for unknown in [foreign.as_str(), "no-such-page"] {
            let err = delete("starter", json!({ "pages": [first, unknown] }))
                .await
                .expect_err("not the caller's");
            assert!(err.to_string().contains("no page"), "{err}");
        }
        assert_eq!(state.store.list_pages("starter").unwrap().len(), 3);
        assert!(events.try_recv().is_err());

        // Neither argument, both, an empty list and a malformed one are refused.
        for bad in [
            json!({}),
            json!({ "all": false }),
            json!({ "all": true, "pages": [first] }),
            json!({ "pages": [] }),
            json!({ "pages": "x" }),
            json!({ "pages": [1] }),
        ] {
            delete("starter", bad).await.expect_err("bad arguments");
        }
        assert_eq!(state.store.list_pages("starter").unwrap().len(), 3);

        // The newest goes, and the one before it is the newest: a form submits from that one.
        let done = delete("starter", json!({ "pages": [third, third] }))
            .await
            .unwrap();
        assert_eq!(done["deleted"], json!([third]));
        let Event::PagesDeleted { session_id, pages } = events.try_recv().unwrap() else {
            panic!("the panels must be told");
        };
        assert_eq!(session_id, "starter");
        assert_eq!(pages, std::slice::from_ref(&third));
        assert_eq!(
            state.store.newest_page_id("starter").unwrap().as_deref(),
            Some(second.as_str())
        );

        // `all` takes every page of the caller and none of another session's.
        let done = delete("starter", json!({ "all": true })).await.unwrap();
        assert_eq!(done["deleted"], json!([first, second]));
        assert!(state.store.list_pages("starter").unwrap().is_empty());
        assert_eq!(state.store.list_pages("other-project").unwrap().len(), 1);
        let Event::PagesDeleted { pages, .. } = events.try_recv().unwrap() else {
            panic!("the panels must be told");
        };
        assert_eq!(pages, [first, second]);

        // With nothing left it deletes nothing and says nothing.
        let done = delete("starter", json!({ "all": true })).await.unwrap();
        assert_eq!(done["deleted"], json!([]));
        assert!(events.try_recv().is_err());
    }

    /// A push whose caller was read before the session was bound stores no page: the role is
    /// checked where the page is written, so a binding that lands between the dispatcher's check
    /// and the insert cannot leave a page behind it.
    #[tokio::test]
    async fn a_push_racing_a_binding_leaves_no_page_behind() {
        let (state, _dir) = peer_state("peer-push-race");
        let before_binding = state.session_record("other-project").unwrap();
        state
            .store
            .set_binding("other-project", None, "starter", Role::Worker, true, false)
            .unwrap()
            .unwrap();
        let mut events = state.subscribe();

        let err = super::show_page(&state, &before_binding, &arguments(page("x")))
            .await
            .expect_err("bound by now");
        assert!(err.to_string().contains("role of a worker"), "{err}");
        assert!(state.store.list_pages("other-project").unwrap().is_empty());
        assert!(events.try_recv().is_err(), "no page was announced");

        // A coordinator with a parent is bound too, and keeps its pages.
        let (state, _dir) = bound_coordinator_state("peer-push-coordinator");
        let coordinator = state.session_record("starter").unwrap();
        super::show_page(&state, &coordinator, &arguments(page("x")))
            .await
            .unwrap();
        assert_eq!(state.store.list_pages("starter").unwrap().len(), 1);
    }

    /// At start the daemon withdraws the pages of every session with the role of a worker and of
    /// no other: those of a coordinator with a parent and of an unbound session stay.
    #[test]
    fn the_start_sweep_withdraws_the_pages_left_on_bound_sessions() {
        let (state, _dir) = bound_coordinator_state("peer-sweep-pages");
        // `starter` is a coordinator with a parent, `mine` is bound to it, `other-project` is
        // unbound.
        for (id, session) in [
            ("l-1", "starter"),
            ("b-1", "mine"),
            ("b-2", "mine"),
            ("u-1", "other-project"),
        ] {
            state
                .store
                .insert_page(&crate::test_support::test_page(id, session, 1))
                .unwrap();
        }
        let mut events = state.subscribe();

        crate::coordinator::pages::withdraw_stray_pages(&state).unwrap();

        assert!(state.store.list_pages("mine").unwrap().is_empty());
        assert_eq!(state.store.list_pages("starter").unwrap().len(), 1);
        assert_eq!(state.store.list_pages("other-project").unwrap().len(), 1);
        let Event::PagesDeleted { session_id, pages } = events.try_recv().unwrap() else {
            panic!("the panels must be told");
        };
        assert_eq!(session_id, "mine");
        assert_eq!(pages.len(), 2);
        assert!(events.try_recv().is_err());

        // Nothing left to withdraw: nothing said.
        crate::coordinator::pages::withdraw_stray_pages(&state).unwrap();
        assert!(events.try_recv().is_err());
    }
}
