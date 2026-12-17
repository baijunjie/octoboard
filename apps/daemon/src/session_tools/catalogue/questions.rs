//! The tool with which a session asks the user a set of decision questions.

use serde_json::{json, Value};

use crate::protocol::schema_named;

use super::schemas::object_schema;
use super::ToolDef;

/// The most questions one call asks.
pub(crate) const MAX_QUESTIONS: usize = 20;

/// The most images one call attaches, over all its questions: the limit `show_page` has on a page.
pub(crate) const MAX_IMAGES: usize = 30;

pub(super) const ASK_QUESTIONS: ToolDef = ToolDef {
    name: "ask_questions",
    description: "Ask the user a set of decision questions. They show in the Questions panel, \
                  one question to a page, and the session shows as waiting \
                  for the user until they are answered. Use it for any decision with options, even \
                  a simple choice. The call returns at once with `question_set`, the id of the \
                  set: do not wait in it. The answers arrive later as one message that begins \
                  \"Questions panel answers — question set <id>\", then a blank line and one \
                  `<name>: <value>` line per answered question (a multiple choice joined by \", \"), \
                  where `name` is the question's `name`; the note, where the user wrote one, is \
                  the line `<name>_note`, and the written answer of an Other choice the line \
                  `<name>_answer`. A written answer may name files the user attached, as their paths on this \
                  machine, and may carry images, which reach you as images where your agent takes \
                  them in a message and as paths otherwise. A set is answered once. Asking again while the set is \
                  unanswered replaces it, and what the user had typed into it is lost: the result \
                  then carries `replaced`, the id of the set it withdrew, so put every open \
                  question into one call. An unanswered set is withdrawn when this session is \
                  archived. Each question has a `name` (the key its answer comes back under, unique over the set, \
                  and not one the app uses for a note or a written answer: `<name>_note`, \
                  `<name>_answer`), its `label`, an optional `description`, `options` (at least two, each with a \
                  short `label` and a concrete `description` of what changes, who it suits and its \
                  trade-off; exactly one with `recommended: true`, the reason in its description), \
                  a `note_label` for the optional note shown after a preset is chosen, `multiple` \
                  for several choices, and optionally `images`. Write them in the user's language. \
                  The app draws the Recommended badge, so do not type it in a label, and adds an \
                  exclusive Other option that requires a written answer, so do not add one: its \
                  value `__other__` is reserved. Images are local files, each with a `description` \
                  of what it shows, embedded when you ask, so a later change of the file shows \
                  nothing new: PNG, JPEG, GIF, WebP, BMP, ICO, AVIF or SVG, identified from their \
                  contents. A `file` that is an absolute path, or one starting with `~/`, names a \
                  file anywhere on this machine; a relative one starts at this session's working \
                  directory (the project directory, or the console's own), not your shell's, so \
                  name a file in a worktree by absolute path. A file reached through a network or \
                  device path is refused, and one under a shared temporary directory such as \
                  `/tmp` is accepted only when it, and every folder below that directory leading \
                  to it, is yours and only you can write to it. A set holds up to 20 questions and \
                  30 images, and must fit in a 2 MiB MCP request. A question that breaks these \
                  rules, or a file that cannot be read, refuses the whole call, naming where.",
    schema: || {
        object_schema(
            json!({
                "questions": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": MAX_QUESTIONS,
                    "description": "The questions, in the order the user answers them.",
                    "items": question_schema(),
                },
            }),
            &["questions"],
        )
    },
};

/// The schema of one question: a radio field's options, with the notes and the rules a decision
/// has. A decision has a recommendation, presets that allow a note, and the app's Other option,
/// which requires a written answer; there is no `type`, and no `visible_when`, since a question is
/// a page of its own and conditional questions are not offered.
pub(crate) fn question_schema() -> Value {
    let mut schema = schema_named("radio").expect("radio is a report field");
    schema["description"] = json!("A decision with one recommendation. Presets allow a note. The built-in Other option requires a written answer.");
    let props = schema["properties"]
        .as_object_mut()
        .expect("field properties");
    for key in ["type", "default", "required", "visible_when"] {
        props.remove(key);
    }
    props["name"]["description"] = json!("The key the answer comes back under; unique over the set, and not the name of another question's `_note` or `_answer`.");
    props["label"]["description"] = json!("The question the user reads.");
    props.insert(
        "multiple".into(),
        json!({ "type": "boolean", "description": "Whether several presets may be chosen." }),
    );
    props.insert(
        "note_label".into(),
        json!({
            "type": "string",
            "minLength": 1,
            "description": "The label of the note the user may write after choosing a preset.",
        }),
    );
    props.insert(
        "images".into(),
        json!({
            "type": "array",
            "minItems": 1,
            "maxItems": MAX_IMAGES,
            "description": "Local image files shown with the question, in this order.",
            "items": {
                "type": "object",
                "properties": {
                    "file": {
                        "type": "string",
                        "minLength": 1,
                        "description": "The image file: an absolute path, one starting with `~/`, or one relative to this session's working directory.",
                    },
                    "description": {
                        "type": "string",
                        "minLength": 1,
                        "description": "What the image shows: its accessible name.",
                    },
                },
                "required": ["file", "description"],
                "additionalProperties": false,
            },
        }),
    );
    props["options"]["minItems"] = json!(2);
    let option = &mut props["options"]["items"];
    option["properties"]
        .as_object_mut()
        .expect("option properties")
        .remove("other");
    option["required"] = json!(["value", "label", "description"]);
    for key in ["label", "description"] {
        option["properties"][key]["minLength"] = json!(1);
    }
    schema["required"] = json!(["name", "label", "options", "note_label"]);
    schema
}
