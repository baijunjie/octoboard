use crate::coordinator::handle;
use crate::coordinator::test_support::{console, console_workdir_in};
use crate::protocol::{error_code, AgentId, Event, RequestBody, SessionKind};
use crate::test_support::code_of;
use crate::test_support::{bare_session, idle_stand_in};

/// A console session's pages are listed per session, a project session's too; only a session
/// that does not exist is refused.
#[tokio::test]
async fn pages_are_listed_per_session() {
    let (state, dir) = crate::test_support::app_state("coordinator-list-pages");
    let workdir = console_workdir_in(&dir);
    state
        .store
        .insert_console(&console(AgentId::CLAUDE, &workdir))
        .unwrap();
    for (id, kind) in [
        ("owner-a", SessionKind::Console),
        ("owner-b", SessionKind::Console),
        ("project", SessionKind::Project),
    ] {
        state.store.insert_session(&bare_session(id, kind)).unwrap();
    }
    for (id, session, at) in [
        ("a-1", "owner-a", 1),
        ("a-2", "owner-a", 2),
        ("b-1", "owner-b", 3),
        ("p-1", "project", 4),
    ] {
        state
            .store
            .insert_page(&crate::test_support::test_page(id, session, at))
            .unwrap();
    }
    let listing = |session: &str| {
        handle(
            &state,
            None,
            RequestBody::ListPages {
                session: session.to_string(),
            },
        )
    };
    assert!(matches!(
        listing("owner-a").await.unwrap(),
        Some(Event::PageList { ref pages, .. }) if pages.len() == 2
    ));
    assert!(matches!(
        listing("project").await.unwrap(),
        Some(Event::PageList { ref pages, .. }) if pages.len() == 1
    ));
    let refused = listing("nobody").await.expect_err("no such session");
    assert_eq!(code_of(&refused), error_code::UNKNOWN_SESSION);
}

/// A page stored with a form before pages became read-only: a name, a choice and a button.
fn form_page(id: &str, session: &str, created_at: i64) -> crate::protocol::Page {
    let content = crate::protocol::PageContent::parse(&serde_json::json!({
        "body": [
            { "type": "text", "name": "who", "label": "Who" },
            { "type": "checkboxes", "name": "topics", "label": "Topics",
              "options": [{ "value": "rust" }, { "value": "sql" }] },
            { "type": "choices", "name": "action", "options": [{ "value": "ok" }] },
        ],
    }))
    .expect("a valid form");
    crate::protocol::Page {
        content,
        ..crate::test_support::test_page(id, session, created_at)
    }
}

/// `submit_page` takes no submission: the newest page of a running console session, with a form
/// and valid data, is refused as no longer current, as is a stored page of decision questions, and
/// an unknown page as unknown. Nothing is stored, announced or written to the session.
#[tokio::test]
async fn submit_page_refuses_every_submission() {
    let (state, dir) = crate::test_support::app_state("coordinator-submit-page-refused");
    let workdir = console_workdir_in(&dir);
    state
        .store
        .insert_console(&console(AgentId::CLAUDE, &workdir))
        .unwrap();
    state
        .store
        .insert_session(&bare_session("owner", SessionKind::Console))
        .unwrap();
    let live = idle_stand_in("owner");
    state.register_live(live.clone());
    state
        .store
        .insert_page(&form_page("form", "owner", 1))
        .unwrap();
    state
        .store
        .insert_page(&crate::protocol::Page {
            content: crate::test_support::test_question_set("set", "owner", 2).content,
            ..crate::test_support::test_page("ask", "owner", 2)
        })
        .unwrap();
    let mut events = state.subscribe();

    let submit = |page: &str, data: serde_json::Value| {
        handle(
            &state,
            None,
            RequestBody::SubmitPage {
                page: page.to_string(),
                content_revision: 0,
                data,
            },
        )
    };
    let answer = serde_json::json!({ "who": "Ada", "topics": ["rust"], "action": "ok" });
    for (page, data) in [("form", answer), ("ask", serde_json::json!({ "q": "b" }))] {
        let refused = submit(page, data).await.expect_err("no page takes a form");
        assert_eq!(code_of(&refused), error_code::PAGE_NOT_CURRENT, "{page}");
        assert!(state
            .store
            .get_page(page)
            .unwrap()
            .unwrap()
            .submission
            .is_none());
    }
    let refused = submit("nope", serde_json::json!({}))
        .await
        .expect_err("an unknown page");
    assert_eq!(code_of(&refused), error_code::UNKNOWN_PAGE);
    assert!(events.try_recv().is_err(), "nothing was announced");
    assert_eq!(live.input_writes(), 0);
}
