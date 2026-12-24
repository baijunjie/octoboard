//! The session's composer queue: the user's messages waiting to be sent into a session, as every
//! client sees them. See "The composer queue" in `apps/daemon/PROTOCOL.md`.

use serde::{Deserialize, Serialize};

use super::errors::Params;

/// How a new message of the session's composer is sent: the session's default (`Session.send_mode`)
/// and the mode `create_queued_message` takes.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SendMode {
    /// Handed to the session's message delivery at once.
    #[default]
    Now,
    /// Sent by the daemon once the session is idle, one message per idle, in queue order.
    WhenIdle,
    /// Never sent automatically: it waits in the queue until the user sends it.
    Manual,
}

/// The mode a queued message waits in. Sending now is an action (`send_queued_message`), not a
/// stored mode.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QueuedMode {
    WhenIdle,
    Manual,
}

/// Where a queued message stands.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum QueuedMessageState {
    /// In the queue, waiting by its mode.
    Waiting,
    /// Handed to the session's message delivery and not yet written, or waiting for the session a
    /// send now resumed to be able to take it. It cannot be edited. It can be withdrawn while it
    /// waits on the resume or delivery holds it queued, not while it is being handed over or
    /// written.
    Sending,
}

/// Why a queued message is back in the queue.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QueuedMessageFailureKind {
    /// The session's delivery wrote the message and reported it as not carried out: the message
    /// is back in its place and switched to `manual`, since the agent may have taken it after all.
    NotDelivered,
    /// Sending it was refused, nothing of it sent. Refused before delivery held it (a send now
    /// refused at the hand-over), it keeps its mode; refused once delivery held it, or a message
    /// the daemon sent at an idle refused for good, it is switched to `manual`.
    Refused,
}

/// What became of the last attempt to send a queued message, until it is edited or sent again.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct QueuedMessageFailure {
    pub kind: QueuedMessageFailureKind,
    /// The code of the delivery's notice (`not_delivered`) or of the refusal (`refused`), read as
    /// the `session_notice` or `error` of that code is.
    pub code: String,
    pub params: Params,
    /// The daemon's English text, for the log and an alert's details.
    pub message: String,
}

/// What a mention in a message's composer names.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MentionKind {
    File,
    Directory,
    Session,
}

/// One piece of a message, in the order the user wrote it: text; a mention, shown as a chip by its
/// `label` (a file's name, a session's title) and sent as its `content` (the full path, quoted
/// where it holds whitespace; a session's id); an image placed in the text, by the path
/// `save_pasted_image` answered for the session (in its composer directory once queued), for a
/// provider that declares `message_images`; or a file placed in the text, sent as its path, bare
/// or quoted as a POSIX shell quotes it.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MessageSegment {
    Text {
        text: String,
    },
    Mention {
        mention: MentionKind,
        label: String,
        content: String,
    },
    Image {
        path: String,
    },
    File {
        path: String,
    },
}

impl MessageSegment {
    /// What the segment adds to the message's text: none for an image, which goes as an image.
    pub fn sent(&self) -> std::borrow::Cow<'_, str> {
        match self {
            Self::Text { text } => text.into(),
            Self::Mention { content, .. } => content.into(),
            Self::Image { .. } => "".into(),
            Self::File { path } => quoted_path(path).into(),
        }
    }
}

/// `path` bare, or in single quotes where it holds whitespace, a single quote inside written
/// `'\''`, as a dropped file's path is pasted (the UI's `pastedPath`, which an empty path passes
/// bare too).
pub fn quoted_path(path: &str) -> String {
    if path.chars().any(char::is_whitespace) {
        format!("'{}'", path.replace('\'', "'\\''"))
    } else {
        path.to_string()
    }
}

/// The text `segments` send, each image left out: what is written of the message as text.
pub fn segments_text(segments: &[MessageSegment]) -> String {
    segments.iter().map(MessageSegment::sent).collect()
}

/// The paths of the images among `segments`, in their order.
pub fn segments_images(segments: &[MessageSegment]) -> Vec<String> {
    segments
        .iter()
        .filter_map(|segment| match segment {
            MessageSegment::Image { path } => Some(path.clone()),
            _ => None,
        })
        .collect()
}

/// The paths of the files among `segments`, in their order.
pub fn segments_files(segments: &[MessageSegment]) -> Vec<String> {
    segments
        .iter()
        .filter_map(|segment| match segment {
            MessageSegment::File { path } => Some(path.clone()),
            _ => None,
        })
        .collect()
}

/// `segments` with each image's and each file's path replaced, in order, by the next of `images`
/// and `files` (as many as `segments` hold of each).
pub fn segments_with_paths(
    segments: &[MessageSegment],
    images: &[String],
    files: &[String],
) -> Vec<MessageSegment> {
    let (mut images, mut files) = (images.iter(), files.iter());
    segments
        .iter()
        .map(|segment| match segment {
            MessageSegment::Image { path } => MessageSegment::Image {
                path: images.next().unwrap_or(path).clone(),
            },
            MessageSegment::File { path } => MessageSegment::File {
                path: files.next().unwrap_or(path).clone(),
            },
            other => other.clone(),
        })
        .collect()
}

/// `segments` as a message keeps them: empty texts dropped and neighbouring texts joined.
pub fn normalised_segments(segments: Vec<MessageSegment>) -> Vec<MessageSegment> {
    let mut kept: Vec<MessageSegment> = Vec::with_capacity(segments.len());
    for segment in segments {
        match (kept.last_mut(), segment) {
            (_, MessageSegment::Text { text }) if text.is_empty() => {}
            (Some(MessageSegment::Text { text: last }), MessageSegment::Text { text }) => {
                last.push_str(&text);
            }
            (_, segment) => kept.push(segment),
        }
    }
    kept
}

/// The queued content the client started editing, before any changes to its text or attachments.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct QueuedMessageBase {
    pub segments: Vec<MessageSegment>,
    pub command: bool,
}

/// One of the user's messages waiting in a session's composer queue.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct QueuedMessage {
    pub id: String,
    /// The message in order ([`MessageSegment`]), never empty: its images and files each an
    /// absolute path in the session's composer directory (a file attached from elsewhere keeps
    /// its own path). Neighbouring texts are joined, and an empty one is left out. A message an
    /// earlier daemon stored with its images apart from its text was given segments by the
    /// store's migration: its images first, then its text, then its files on a line of their own,
    /// as it would have been sent.
    pub segments: Vec<MessageSegment>,
    /// Whether the message is a slash command for the session's agent to run as one of its own,
    /// sent as `send_command` sends one: then its one segment is the command's text.
    pub command: bool,
    pub mode: QueuedMode,
    pub state: QueuedMessageState,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub failure: Option<QueuedMessageFailure>,
    pub created_at: i64,
    /// The message's wait on the session's input box, while delivery holds it for one: absent on
    /// a message that is not being sent, one waiting on something else, and one whose wait is
    /// still too short to tell.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub wait: Option<BoxWait>,
}

/// What a message that delivery holds for the session's input box waits for.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BoxWaitReason {
    /// The box holds text that is not the message's.
    Text,
    /// The box cannot be read; a list or another view may cover it.
    Unreadable,
    /// On its way in: the user ended the wait (`send_queued_message`, `send_waiting_message`) of it
    /// or of one behind it, or it has gone in and its outcome is not known yet.
    Sending,
    /// A message written before this one waits on the box.
    Behind,
}

/// A message's wait on the session's input box.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BoxWait {
    pub reason: BoxWaitReason,
    /// The message's place, from 0, in the order the messages waiting on the box are written in,
    /// the composer queue's and the held ones ([`HeldMessage`]) together.
    pub place: u32,
    /// How long from now, at the latest, the message is written into the box as it stands, in
    /// milliseconds: a length and not a time, as the client's clock may differ. Only for `text`
    /// and `unreadable`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub within_ms: Option<u32>,
}

/// Who wrote a held message.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum HeldSource {
    /// Another session: an instruction, a report or information.
    Session { session: String },
    /// Octoboard itself: a notice, the answers to a question set.
    Octoboard,
    /// The user, by a way other than the composer queue, or in a message the queue wrote already
    /// and delivery writes again.
    User,
    /// Another session, which the daemon can no longer name.
    Unknown,
}

/// A message on no composer queue that delivery holds for the session's input box, for clients to
/// show among the session's waiting messages. It cannot be edited, moved, transferred or withdrawn;
/// `send_waiting_message` ends its wait.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct HeldMessage {
    pub id: String,
    pub source: HeldSource,
    /// Its whole text, without the header that names a sending session to the agent.
    pub text: String,
    pub wait: BoxWait,
}

/// The messages of a session held for its input box, in the order they are written in.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SessionHeldMessages {
    pub session: String,
    pub messages: Vec<HeldMessage>,
}

/// A session's composer queue, in queue order.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SessionMessageQueue {
    pub session: String,
    pub messages: Vec<QueuedMessage>,
}

/// `text` as a message's segments: one text, none for empty text.
#[cfg(test)]
pub fn text_segments(text: &str) -> Vec<MessageSegment> {
    normalised_segments(vec![MessageSegment::Text {
        text: text.to_string(),
    }])
}

#[cfg(test)]
mod tests {
    use super::{
        normalised_segments, quoted_path, segments_files, segments_images, segments_text,
        segments_with_paths, text_segments, MentionKind, MessageSegment,
    };
    use serde_json::json;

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

    fn file(path: &str) -> MessageSegment {
        MessageSegment::File {
            path: path.to_string(),
        }
    }

    fn mention(kind: MentionKind, label: &str, content: &str) -> MessageSegment {
        MessageSegment::Mention {
            mention: kind,
            label: label.to_string(),
            content: content.to_string(),
        }
    }

    #[test]
    fn a_segment_travels_in_the_documented_shape() {
        let wire = serde_json::to_value(vec![
            text("see "),
            mention(MentionKind::Session, "Fix the build", "0b1c-22"),
            image("/run/s/pasted/a.png"),
            file("/run/s/attachments/b.md"),
        ])
        .unwrap();
        assert_eq!(
            wire,
            json!([
                {"kind": "text", "text": "see "},
                {"kind": "mention", "mention": "session", "label": "Fix the build", "content": "0b1c-22"},
                {"kind": "image", "path": "/run/s/pasted/a.png"},
                {"kind": "file", "path": "/run/s/attachments/b.md"},
            ])
        );
        let back: Vec<MessageSegment> = serde_json::from_value(wire).unwrap();
        assert_eq!(back.len(), 4);
        assert_eq!(
            back[1],
            mention(MentionKind::Session, "Fix the build", "0b1c-22")
        );
    }

    #[test]
    fn a_mention_names_a_file_a_directory_or_a_session() {
        for (kind, wire) in [
            (MentionKind::File, "file"),
            (MentionKind::Directory, "directory"),
            (MentionKind::Session, "session"),
        ] {
            assert_eq!(serde_json::to_value(kind).unwrap(), json!(wire));
        }
    }

    #[test]
    fn a_path_is_quoted_as_a_posix_shell_quotes_it_only_where_it_holds_whitespace() {
        assert_eq!(quoted_path("/a/b.txt"), "/a/b.txt");
        assert_eq!(quoted_path(""), "");
        assert_eq!(quoted_path("/a b/c.txt"), "'/a b/c.txt'");
        assert_eq!(quoted_path("/a\tb"), "'/a\tb'");
        assert_eq!(quoted_path("/o'neil x/c"), "'/o'\\''neil x/c'");
        // A quote alone does not need quoting, as the UI's `pastedPath` leaves it.
        assert_eq!(quoted_path("/o'neil/c"), "/o'neil/c");
    }

    #[test]
    fn a_segment_sends_its_text_its_mentions_content_and_its_files_path_but_no_image() {
        assert_eq!(text("hi ").sent(), "hi ");
        assert_eq!(
            mention(MentionKind::File, "app.ts", "'src/my dir/app.ts'").sent(),
            "'src/my dir/app.ts'"
        );
        assert_eq!(mention(MentionKind::Session, "Title", "s-1").sent(), "s-1");
        assert_eq!(image("/run/a.png").sent(), "");
        assert_eq!(file("/run/a b.md").sent(), "'/run/a b.md'");
        assert_eq!(file("/run/a.md").sent(), "/run/a.md");
    }

    #[test]
    fn what_is_written_of_a_message_is_its_pieces_in_order_with_no_image() {
        let segments = vec![
            text("look at "),
            mention(MentionKind::File, "a.rs", "src/a.rs"),
            text(" and "),
            image("/run/1.png"),
            text(" then "),
            file("/run/n b.md"),
        ];
        assert_eq!(
            segments_text(&segments),
            "look at src/a.rs and  then '/run/n b.md'"
        );
        assert_eq!(segments_images(&segments), vec!["/run/1.png"]);
        assert_eq!(segments_files(&segments), vec!["/run/n b.md"]);
        assert_eq!(segments_text(&[]), "");
        assert!(segments_images(&[text("x")]).is_empty());
        assert!(segments_files(&[text("x")]).is_empty());
    }

    #[test]
    fn the_paths_of_images_and_files_are_each_taken_in_order() {
        let segments = vec![
            image("/old/1.png"),
            text("x"),
            file("/old/f1"),
            image("/old/2.png"),
            file("/old/f2"),
        ];
        let moved = segments_with_paths(
            &segments,
            &["/new/1.png".to_string(), "/new/2.png".to_string()],
            &["/new/f1".to_string(), "/new/f2".to_string()],
        );
        assert_eq!(
            moved,
            vec![
                image("/new/1.png"),
                text("x"),
                file("/new/f1"),
                image("/new/2.png"),
                file("/new/f2"),
            ]
        );
    }

    #[test]
    fn a_path_with_no_replacement_left_stays_as_it_was() {
        let segments = vec![image("/old/1.png"), image("/old/2.png"), file("/old/f")];
        let moved = segments_with_paths(&segments, &["/new/1.png".to_string()], &[]);
        assert_eq!(
            moved,
            vec![image("/new/1.png"), image("/old/2.png"), file("/old/f")]
        );
    }

    #[test]
    fn a_message_keeps_no_empty_text_and_joins_the_texts_that_touch() {
        assert_eq!(
            normalised_segments(vec![
                text(""),
                text("a"),
                text(""),
                text("b"),
                image("/x.png"),
                text("c"),
                text("d"),
                text(""),
            ]),
            vec![text("ab"), image("/x.png"), text("cd")]
        );
        assert!(normalised_segments(vec![text(""), text("")]).is_empty());
        assert!(normalised_segments(Vec::new()).is_empty());
    }

    #[test]
    fn a_mention_or_an_image_between_texts_keeps_them_apart() {
        let kept = normalised_segments(vec![
            text("a"),
            mention(MentionKind::Directory, "src", "src/"),
            text("b"),
        ]);
        assert_eq!(kept.len(), 3);
    }

    #[test]
    fn text_is_one_segment_and_empty_text_none() {
        assert_eq!(text_segments("hello"), vec![text("hello")]);
        assert!(text_segments("").is_empty());
    }
}
