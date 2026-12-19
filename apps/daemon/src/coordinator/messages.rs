//! The user's own writes of a message into a session.

use std::sync::Arc;

use anyhow::Result;

use crate::messaging::{delivery, texts};
use crate::protocol::{
    error_code, normalised_segments, segments_images, segments_text, CodedError, MessageSegment,
    ProviderOperation,
};
use crate::session::term::{self, Piece, Shape};
use crate::session_tools::catalogue::qualified_tool_name;
use crate::state::AppState;

/// The user's own write into a session. Refused rather than queued while the session is waiting for
/// them: they are the one who has to answer the prompt that is blocking it, and they can be told so.
/// Not held back by a hold for the account's usage limit, which keeps only Octoboard's own writes.
/// Off the runtime, because the write blocks on the PTY and on the wait for the agent to send it.
///
/// `segments` are the message in order. With images, each the path of an image saved for this
/// session (`save_pasted_image`), the text may be empty; a provider that declares no
/// `message_images` refuses them. Every refusal of what the segments hold names the field
/// `segments`.
pub(super) async fn send_message(
    state: &Arc<AppState>,
    id: &str,
    segments: Vec<MessageSegment>,
) -> Result<()> {
    let segments = normalised_segments(segments);
    let images = segments_images(&segments);
    // Refused here, naming the request's own field, before delivery refuses it as a tool's.
    if images.is_empty() && term::is_blank_once_stripped(&segments_text(&segments)) {
        return Err(delivery::blank_text("segments"));
    }
    let (text, shape) = shaped_message(&with_unanswered_note(state, id, segments));
    let Some(shape) = shape else {
        delivery::write_users_message_off_runtime(state, id, text).await?;
        return Ok(());
    };
    require_message_images(state.session_record(id)?.agent, images.len())?;
    let checking = state.clone();
    let session = id.to_string();
    tokio::task::spawn_blocking(move || {
        crate::session::pasted_image::require_saved_for(&checking, &session, &images)
    })
    .await??;
    delivery::write_users_shaped_off_runtime(state, id, text, shape).await?;
    Ok(())
}

/// `segments`, a message of the user's own about to be written into session `id`, with the note
/// of [`texts::unanswered_questions_note`] after it where the session has a question set whose
/// answers are not being delivered: the user may have answered it in the message. Left as they are
/// for a message whose first segment but for images is a text beginning with `/`, which the agent
/// would no longer read as a command; one that begins with a file or a mention is no command. The
/// note is a text segment of its own at the end, after a blank line, so that the message begins with the
/// user's own text and its images and files keep their places.
pub(super) fn with_unanswered_note(
    state: &Arc<AppState>,
    id: &str,
    mut segments: Vec<MessageSegment>,
) -> Vec<MessageSegment> {
    let first_text = segments
        .iter()
        .find(|segment| !matches!(segment, MessageSegment::Image { .. }));
    if matches!(first_text, Some(MessageSegment::Text { text }) if text.starts_with('/')) {
        return segments;
    }
    let Some((set_id, false)) = state.pending_question_set(id) else {
        return segments;
    };
    let Ok(session) = state.session_record(id) else {
        return segments;
    };
    let note = texts::unanswered_questions_note(
        &set_id,
        &qualified_tool_name(session.agent, "withdraw_questions"),
        &qualified_tool_name(session.agent, "ask_questions"),
    );
    segments.push(MessageSegment::Text {
        text: format!("\n\n{note}"),
    });
    segments
}

/// Refuses `count` images in a message to `agent` with `provider_unsupported` where its provider
/// declares no `message_images`. Nothing is refused for no image, and no count is too many: the
/// agent takes as many as its own input box does.
pub(super) fn require_message_images(agent: crate::protocol::AgentId, count: usize) -> Result<()> {
    if count == 0 {
        return Ok(());
    }
    if !agent.descriptor().capabilities.message_images {
        return Err(CodedError::provider_unsupported(
            agent,
            ProviderOperation::MessageImages,
        ));
    }
    Ok(())
}

/// The text a message of `segments` is written as, each file as its path where it stands, and,
/// for a message with images, its pieces in order ([`Shape::Images`]); generic delivery hands
/// them to the session's provider, which decides how they reach its agent.
pub(super) fn shaped_message(segments: &[MessageSegment]) -> (String, Option<Shape>) {
    let text = segments_text(segments);
    if segments_images(segments).is_empty() {
        return (text, None);
    }
    let mut pieces: Vec<Piece> = Vec::new();
    for segment in segments {
        match segment {
            MessageSegment::Image { path } => pieces.push(Piece::Image(path.clone())),
            other => match pieces.last_mut() {
                Some(Piece::Text(piece)) => piece.push_str(&other.sent()),
                _ => pieces.push(Piece::Text(other.sent().into_owned())),
            },
        }
    }
    pieces.retain(|piece| !matches!(piece, Piece::Text(text) if text.is_empty()));
    (text, Some(Shape::Images(pieces)))
}

/// The user's slash command, written for the session's agent to run as one of its own: one line
/// beginning with `/`, for a provider that declares `slash_commands`, written without the guard a
/// message's leading slash gets and always through the terminal. Refused as a message is, with
/// `command_not_recognised` where the agent would run another command in its place, and with
/// `command_not_found` where its list says it has no such command.
pub(super) async fn send_command(state: &Arc<AppState>, id: &str, command: String) -> Result<()> {
    let command = checked_command(state, id, &command)?;
    delivery::write_users_shaped_off_runtime(state, id, command, Shape::Command).await?;
    Ok(())
}

/// `command` as [`send_command`] writes it into the session `id`, trimmed, once it is checked to
/// be one the session's agent can be given: refused as `send_command` refuses it before writing.
pub(super) fn checked_command(state: &Arc<AppState>, id: &str, command: &str) -> Result<String> {
    let agent = state.session_record(id)?.agent;
    if !agent.descriptor().capabilities.slash_commands {
        return Err(CodedError::provider_unsupported(
            agent,
            ProviderOperation::SlashCommands,
        ));
    }
    let command = term::stripped(command).trim().to_string();
    let named = command
        .strip_prefix('/')
        .is_some_and(|rest| !rest.is_empty() && !rest.starts_with(char::is_whitespace));
    if !named || command.contains('\n') {
        return Err(CodedError::raised(
            error_code::UNREADABLE_REQUEST,
            "a command is one line beginning with `/` and the command's name",
            &[("field", "command")],
        ));
    }
    // A completion offered for a lone `/word` that is not the word written is cleared from the
    // input box after it is seen. A provider with no measured way to clear the box (Ctrl-U, or a
    // key that empties it at the idle prompt) cannot take that back, so a command that may bring a
    // completion up is not written to it at all. That holds for a lone command that gets a space
    // typed after it too (`ScreenReader::writes_lone_command_with_trailing_space`): it is pasted
    // bare and its completion looked at first.
    let bare = !command.contains(char::is_whitespace);
    if bare && !crate::session::screen::clears_input_box(crate::adapter::provider(agent).screen()) {
        return Err(CodedError::provider_unsupported(
            agent,
            ProviderOperation::SlashCommands,
        ));
    }
    Ok(command)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::protocol::{AgentId, SessionStatus};
    use crate::state::test_support::insert_record;
    use crate::test_support::composer_agent::{agent, Agent};
    use crate::test_support::{app_state, code_of, param_of, until};

    /// A session `s` of the test provider, at `status`, with an agent of its own drawing its input
    /// box, completing a slash command as `complete` says.
    fn session(
        label: &str,
        status: SessionStatus,
        complete: &str,
    ) -> (Arc<AppState>, Agent, crate::test_support::ScratchDir) {
        let (state, dir) = app_state(label);
        insert_record(&state, &dir, "s", status);
        let mut record = state.session_record("s").unwrap();
        record.agent = AgentId::TEST;
        state.save_session(&record).unwrap();
        let agent = agent("s", "yes", "0", complete);
        state.register_live(agent.live.clone());
        (state, agent, dir)
    }

    fn text(text: &str) -> MessageSegment {
        MessageSegment::Text {
            text: text.to_string(),
        }
    }

    fn image(path: &str) -> MessageSegment {
        MessageSegment::Image {
            path: path.to_string(),
        }
    }

    /// The unanswered-questions note goes before a user's message as a segment of its own, naming
    /// the set and the session's tool names, and only for a message that is not a slash command,
    /// while the session has a set whose answers are not being delivered; the message reads the
    /// same after it, and the note opens no message Octoboard writes.
    #[test]
    fn a_users_message_gets_the_note_of_an_unanswered_set_before_it() {
        let (state, _agent, _dir) = session("messages-note", SessionStatus::Idle, "");
        let message = vec![text("it is 7"), image("/run/1.png")];
        assert_eq!(
            with_unanswered_note(&state, "s", message.clone()),
            message,
            "no set, no note"
        );
        state
            .store
            .replace_question_set(&crate::test_support::test_question_set("set-7", "s", 1))
            .unwrap();
        let noted = with_unanswered_note(&state, "s", message.clone());
        let tool = |name| qualified_tool_name(AgentId::TEST, name);
        let note = texts::unanswered_questions_note(
            "set-7",
            &tool("withdraw_questions"),
            &tool("ask_questions"),
        );
        assert!(
            note.contains("set-7") && note.contains("withdraw_questions"),
            "{note}"
        );
        assert_eq!(noted.last(), Some(&text(&format!("\n\n{note}"))));
        assert_eq!(
            noted[..message.len()],
            message[..],
            "the message keeps its segments in place"
        );

        assert_eq!(
            with_unanswered_note(&state, "s", vec![text("/status")]),
            vec![text("/status")]
        );
        let slash_after_image = vec![image("/run/1.png"), text("/status")];
        assert_eq!(
            with_unanswered_note(&state, "s", slash_after_image.clone()),
            slash_after_image
        );
        let after_file = vec![
            MessageSegment::File {
                path: "/etc/hosts".to_string(),
            },
            text(" is 7"),
        ];
        let noted = with_unanswered_note(&state, "s", after_file.clone());
        assert_eq!(
            noted.len(),
            3,
            "a message that begins with a file is no command"
        );
        assert_eq!(noted[..2], after_file[..]);
        state.store.mark_question_set_submitting("set-7").unwrap();
        assert_eq!(with_unanswered_note(&state, "s", message.clone()), message);
    }

    /// The legacy `send_message` request writes the note too, as the last lines of the text.
    #[tokio::test]
    async fn send_message_writes_the_note_after_the_text() {
        let (state, agent, _dir) = session("messages-note-sent", SessionStatus::Idle, "");
        state
            .store
            .replace_question_set(&crate::test_support::test_question_set("set-7", "s", 1))
            .unwrap();
        send_message(&state, "s", vec![text("it is 7")])
            .await
            .unwrap();
        // The stand-in logs what it was given from its own thread, a moment after the write.
        until("the stand-in logs the message", || {
            !agent.logged().is_empty()
        })
        .await;
        let logged = agent.logged();
        assert!(
            logged[0].starts_with(
                "PASTE it is 7\\n\\nOctoboard: your question set set-7 is still unanswered"
            ) && logged[0].ends_with("are kept)."),
            "{logged:?}"
        );
    }

    /// A message with no image is written as text, with no shape of its own to be delivered in.
    #[test]
    fn a_message_without_images_is_written_as_its_text_alone() {
        let segments = [
            text("see "),
            MessageSegment::Mention {
                mention: crate::protocol::MentionKind::File,
                label: "a.rs".to_string(),
                content: "'src/my dir/a.rs'".to_string(),
            },
            text(" and "),
            MessageSegment::File {
                path: "/run/n b.md".to_string(),
            },
        ];
        let (written, shape) = shaped_message(&segments);
        assert_eq!(written, "see 'src/my dir/a.rs' and '/run/n b.md'");
        assert_eq!(shape, None);
    }

    /// With images, the pieces keep the order the user placed them in, each file and mention
    /// written where it stands among the text around it, and the text is still the whole of it.
    #[test]
    fn a_message_with_images_has_its_pieces_in_the_order_they_were_placed() {
        let segments = [
            text("look at "),
            image("/run/1.png"),
            MessageSegment::Mention {
                mention: crate::protocol::MentionKind::Session,
                label: "Title".to_string(),
                content: "s-9".to_string(),
            },
            text(" and "),
            MessageSegment::File {
                path: "/run/f.md".to_string(),
            },
            image("/run/2.png"),
            text(" done"),
        ];
        let (written, shape) = shaped_message(&segments);
        assert_eq!(written, "look at s-9 and /run/f.md done");
        assert_eq!(
            shape,
            Some(Shape::Images(vec![
                Piece::Text("look at ".to_string()),
                Piece::Image("/run/1.png".to_string()),
                Piece::Text("s-9 and /run/f.md".to_string()),
                Piece::Image("/run/2.png".to_string()),
                Piece::Text(" done".to_string()),
            ]))
        );
    }

    /// Images next to each other have no text piece between them, and one at either end none
    /// before or after it.
    #[test]
    fn a_message_of_images_alone_has_no_text_piece() {
        let (written, shape) = shaped_message(&[image("/run/1.png"), image("/run/2.png")]);
        assert_eq!(written, "");
        assert_eq!(
            shape,
            Some(Shape::Images(vec![
                Piece::Image("/run/1.png".to_string()),
                Piece::Image("/run/2.png".to_string()),
            ]))
        );
    }

    /// A command is one line that begins with a slash and names a command.
    #[tokio::test]
    async fn a_command_that_is_not_one_line_beginning_with_a_slash_is_unreadable() {
        let (state, agent, _dir) = session("messages-command-shape", SessionStatus::Idle, "");
        for command in ["status", "/", "  ", "/a\n/b", "\u{200B}status", "/ status"] {
            let refused = send_command(&state, "s", command.to_string())
                .await
                .unwrap_err();
            assert_eq!(
                code_of(&refused),
                error_code::UNREADABLE_REQUEST,
                "{command:?}"
            );
            assert_eq!(param_of(&refused, "field"), "command");
        }
        assert!(agent.logged().is_empty());
    }

    /// Both are the user's own writes: refused while the session waits for them, with nothing
    /// written.
    #[tokio::test]
    async fn a_command_and_images_are_refused_while_the_session_waits_for_the_user() {
        let (state, agent, _dir) = session("messages-waiting", SessionStatus::WaitingUser, "");
        let refused = send_command(&state, "s", "/status".to_string())
            .await
            .unwrap_err();
        assert_eq!(code_of(&refused), error_code::SESSION_WAITING_FOR_USER);
        let image = saved_image(&state);
        let refused = send_message(&state, "s", vec![MessageSegment::Image { path: image }])
            .await
            .unwrap_err();
        assert_eq!(code_of(&refused), error_code::SESSION_WAITING_FOR_USER);
        assert!(agent.logged().is_empty());
    }

    /// An image saved for session `s`, as `save_pasted_image` leaves it.
    fn saved_image(state: &Arc<AppState>) -> String {
        crate::session::pasted_image::save_bytes(state, "s", b"\x89PNG\r\n\x1a\nrest of the image")
            .unwrap()
            .to_string_lossy()
            .into_owned()
    }

    /// Images are a message without text, or with it: each saved image is pasted alone, then the
    /// text if there is any, and the message is sent.
    #[tokio::test]
    async fn a_message_of_saved_images_is_sent_with_or_without_text() {
        let (state, agent, _dir) = session("messages-images", SessionStatus::Idle, "");
        let image = saved_image(&state);
        send_message(
            &state,
            "s",
            vec![MessageSegment::Image {
                path: image.clone(),
            }],
        )
        .await
        .unwrap();
        assert_eq!(
            agent.logged(),
            [format!("PASTE {image}"), "SENT [Image #1]".to_string()]
        );
        send_message(
            &state,
            "s",
            vec![
                MessageSegment::Image {
                    path: image.clone(),
                },
                MessageSegment::Text {
                    text: "look".to_string(),
                },
            ],
        )
        .await
        .unwrap();
        let logged = agent.logged();
        assert_eq!(
            logged[2..4],
            [format!("PASTE {image}"), "PASTE look".to_string()]
        );
        // The stand-in numbers its placeholders from the start of its run, so only the shape counts.
        assert!(
            logged[4].starts_with("SENT [Image #") && logged[4].ends_with("]look"),
            "{logged:?}"
        );
        assert_eq!(logged.len(), 5);
    }

    /// A message with images whose files are gone by the time it is written is refused with
    /// `message_not_written`, and nothing reaches the agent.
    #[tokio::test]
    async fn a_message_whose_images_are_gone_when_written_is_refused() {
        let (state, agent, _dir) = session("messages-images-gone", SessionStatus::Idle, "");
        let refused = delivery::write_users_shaped_off_runtime(
            &state,
            "s",
            "look".to_string(),
            Shape::Images(vec![Piece::Image(
                "/no/such/directory/paste-1.png".to_string(),
            )]),
        )
        .await
        .unwrap_err();
        assert_eq!(code_of(&refused), error_code::MESSAGE_NOT_WRITTEN);
        assert!(agent.logged().is_empty());
        assert_eq!(state.outbox.len("s"), 0);
    }

    /// A message with nothing but whitespace and invisible characters is refused naming its
    /// `segments`, with nothing written.
    #[tokio::test]
    async fn a_blank_message_is_refused_naming_its_segments() {
        let (state, agent, _dir) = session("messages-blank", SessionStatus::Idle, "");
        let blank = vec![MessageSegment::Text {
            text: " \u{200B} ".to_string(),
        }];
        let refused = send_message(&state, "s", blank).await.unwrap_err();
        assert_eq!(code_of(&refused), error_code::FIELD_REQUIRED);
        assert_eq!(param_of(&refused, "field"), "segments");
        assert!(agent.logged().is_empty());
    }

    /// The note is not content: a message with nothing but whitespace stays refused while the
    /// session has an unanswered set, and nothing is written.
    #[tokio::test]
    async fn a_blank_message_stays_refused_with_an_unanswered_set() {
        let (state, agent, _dir) = session("messages-blank-note", SessionStatus::Idle, "");
        state
            .store
            .replace_question_set(&crate::test_support::test_question_set("set-7", "s", 1))
            .unwrap();
        let refused = send_message(&state, "s", vec![text(" \u{200B} ")])
            .await
            .unwrap_err();
        assert_eq!(code_of(&refused), error_code::FIELD_REQUIRED);
        assert_eq!(param_of(&refused, "field"), "segments");
        assert!(agent.logged().is_empty());
    }

    /// A message that has an image gets the note too, after its text; the image is still sent
    /// (where it stands against the text is the provider's way of writing a message with images).
    #[tokio::test]
    async fn a_message_with_an_image_gets_the_note_after_its_text() {
        let (state, agent, _dir) = session("messages-note-image", SessionStatus::Idle, "");
        state
            .store
            .replace_question_set(&crate::test_support::test_question_set("set-7", "s", 1))
            .unwrap();
        let image = saved_image(&state);
        send_message(
            &state,
            "s",
            vec![
                MessageSegment::Image {
                    path: image.clone(),
                },
                text("look"),
            ],
        )
        .await
        .unwrap();
        until("the stand-in logs the text and the image", || {
            let logged = agent.logged().join("\n");
            logged.contains("is still unanswered") && logged.contains(&image)
        })
        .await;
        let logged = agent.logged();
        let joined = logged.join("\n");
        let at = |needle: &str| {
            joined
                .find(needle)
                .unwrap_or_else(|| panic!("{needle}: {logged:?}"))
        };
        assert!(
            at("look") < at("your question set set-7 is still unanswered"),
            "{logged:?}"
        );
        at(&image);
    }

    /// An image path that is not one saved for the session is unreadable, however it is spelt.
    #[tokio::test]
    async fn an_image_that_was_not_saved_for_the_session_is_unreadable() {
        let (state, _agent, _dir) = session("messages-foreign-image", SessionStatus::Idle, "");
        for path in ["/etc/passwd", "relative.png", "/tmp/pasted/../paste-1.png"] {
            let image = vec![MessageSegment::Image {
                path: path.to_string(),
            }];
            let refused = send_message(&state, "s", image).await.unwrap_err();
            assert_eq!(code_of(&refused), error_code::UNREADABLE_REQUEST, "{path}");
            assert_eq!(param_of(&refused, "field"), "segments");
        }
    }

    /// A command goes through the queue into the agent's terminal and is run by its Enter.
    #[tokio::test]
    async fn a_command_is_written_into_the_agent_and_run() {
        let (state, agent, _dir) = session("messages-command-run", SessionStatus::Idle, "");
        send_command(&state, "s", "/status".to_string())
            .await
            .unwrap();
        assert_eq!(agent.logged(), ["PASTE /status", "SENT /status"]);
    }

    /// A command the agent would run as another is refused to the sender with the command it
    /// offered, slash included, and its input box is left empty.
    #[tokio::test]
    async fn a_command_the_agent_would_run_as_another_is_refused_with_the_one_offered() {
        let (state, agent, _dir) =
            session("messages-command-other", SessionStatus::Idle, "probecmd");
        let mut events = state.subscribe();
        let refused = send_command(&state, "s", "/probe".to_string())
            .await
            .unwrap_err();
        // The session is told as well, whether or not a sender waits.
        let mut notice = None;
        while let Ok(event) = events.try_recv() {
            if let crate::protocol::Event::SessionNotice { code, params, .. } = event {
                if code == crate::protocol::notice_code::COMMAND_NOT_RECOGNISED {
                    notice = Some(params);
                }
            }
        }
        let params = notice.expect("a command_not_recognised notice");
        assert_eq!(params["offered"], "/probecmd");
        assert_eq!(code_of(&refused), error_code::COMMAND_NOT_RECOGNISED);
        assert_eq!(param_of(&refused, "command"), "/probe");
        assert_eq!(param_of(&refused, "offered"), "/probecmd");
        assert_eq!(agent.logged(), ["PASTE /probe", "CLEARED"]);
        assert_eq!(state.outbox.len("s"), 0);
    }

    /// A message takes any number of images: eleven distinct saved images pass every check on the
    /// images, so that the one refusal left is the waiting session's, which comes after them and
    /// writes nothing.
    #[tokio::test]
    async fn many_images_pass_the_image_checks_and_only_a_waiting_session_refuses() {
        let (state, agent, _dir) = session("messages-many-images", SessionStatus::WaitingUser, "");
        let images = (0..11u8)
            .map(|n| {
                let bytes = [b"\x89PNG\r\n\x1a\n".as_slice(), &[n]].concat();
                let path = crate::session::pasted_image::save_bytes(&state, "s", &bytes)
                    .unwrap()
                    .to_string_lossy()
                    .into_owned();
                MessageSegment::Image { path }
            })
            .collect();
        let refused = send_message(&state, "s", images).await.unwrap_err();
        assert_eq!(code_of(&refused), error_code::SESSION_WAITING_FOR_USER);
        assert!(agent.logged().is_empty());
    }

    /// Only a provider that takes no images refuses them, and it refuses any number; none is
    /// never refused, and no count is too many for one that takes them.
    #[test]
    fn images_are_refused_only_for_a_provider_that_takes_none() {
        for count in [0, 1, 10, 11, 1000, usize::MAX] {
            assert!(
                require_message_images(AgentId::TEST, count).is_ok(),
                "{count}"
            );
        }
        let _plain = crate::providers::test_provider::without_message_images();
        assert!(require_message_images(AgentId::TEST, 0).is_ok());
        for count in [1, 11] {
            let refused = require_message_images(AgentId::TEST, count).unwrap_err();
            assert_eq!(
                code_of(&refused),
                error_code::PROVIDER_UNSUPPORTED,
                "{count}"
            );
        }
    }
}
