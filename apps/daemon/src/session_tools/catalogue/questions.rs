//! The tools with which a session asks the user a set of questions and takes an unanswered set back.

use serde_json::{json, Value};

use crate::protocol::schema_named;

use super::schemas::object_schema;
use super::ToolDef;

/// The most questions one call asks.
pub(crate) const MAX_QUESTIONS: usize = 50;

/// The most fields one call asks for, over all its questions: a choice question, or a choice
/// field, counts as one.
pub(crate) const MAX_FIELDS: usize = 200;

/// The most images one call attaches, over all its questions: the limit `show_page` has on a page.
pub(crate) const MAX_IMAGES: usize = 30;

/// The report form's field types a question may hold, besides `choice`: every input kind.
pub(crate) const FIELD_TYPES: [&str; 11] = crate::protocol::INPUT_KINDS;

/// The `type` of a question's choice field: a decision with presets, a note and the app's Other.
pub(crate) const CHOICE_FIELD: &str = "choice";

pub(super) const ASK_QUESTIONS: ToolDef = ToolDef {
    name: "ask_questions",
    description: "Ask the user a set of questions. They show in the Questions card, one \
                  question to a page, and the session shows as waiting for the user until they \
                  are answered. Use it for all user input, including feedback, decisions and values. \
                  For UI review or sign-off, give each independent item its own question. \
                  Put its screenshots together in `images` (label before and after views). Use a \
                  `textarea` alone for free feedback or a `choice` with `note_label` for a decision \
                  with room for change requests. The call returns at \
                  once with `question_set`, the id of the set: do not wait in it. The answers \
                  arrive later as one message that begins \"Questions card answers — question \
                  set <id>\", then a blank line and one `<name>: <value>` line per answered \
                  field, in the order of the set (a multiple choice joined by \", \", a toggle as \
                  true or false, a number as itself); a field the user left empty has no line. A \
                  question is a `title`, an optional Markdown `description` and optional `images` \
                  over its `fields`, one or more, which the user fills in together on the \
                  question's page: give each decision its own question, put related values in \
                  one question (a release's version and channel), and ask what several buttons \
                  would have asked (approve or reject, say) as one single-choice question. A field \
                  can be `text`, `textarea`, `number`, `date`, `time`, `datetime`, `radio`, `select`, \
                  `checkboxes`, `toggle`, `slider` or `choice`, a decision with \
                  `options` (at least two, each with a short `label` and a concrete \
                  `description` of what changes, who it suits and its trade-off; exactly one with \
                  `recommended: true`, the reason in its description), a `note_label` for the \
                  optional note shown after a preset is chosen, and `multiple` for several \
                  choices. The app draws the Recommended badge, so do not type it in a label, and \
                  adds to a choice an exclusive Other option that requires a written answer, so \
                  do not add one: its value `__other__` is reserved. A choice's note comes back \
                  as the line `<name>_note` and the written answer of its Other as \
                  `<name>_answer`. A question that is one decision may also be given in the short \
                  form, without `title` and `fields`: the choice's own `name`, `label` (the \
                  question the user reads), `description`, `options`, `note_label`, `multiple` \
                  and `images`. Every field `name` is the key its answer comes back under, unique \
                  over the whole set, and not one the app uses for a note or a written answer \
                  (`<name>_note`, `<name>_answer` of a choice). A `textarea` is written in a rich \
                  text input, so its answer may name files the user attached, as their paths on \
                  this machine, and may carry images, which reach you as images where your agent \
                  takes them in a message and as paths otherwise; its length limits count only \
                  the text. A `text` is a plain one-line input. A question, or a field, may take \
                  `visible_when` (`{ \"field\": <name>, \"equals\": <value> }`) to be shown only \
                  for the answers that need it: a question's condition names a field of an \
                  earlier question, a field's one of an earlier question or another field of its \
                  own; a question whose condition is not met is skipped, and a hidden field or a \
                  skipped question is neither checked nor answered. The \
                  `description` of a question, in either form, and of a field is Markdown, \
                  tables, headings, quotes and code blocks included, with every line break kept. \
                  The other texts the user reads take a small \
                  part of it: bold, italic, strikethrough, inline code and links everywhere \
                  (an option shows a link as its text), and line breaks and lists in an option's \
                  `description`; anything else in \
                  them, such as a heading or a table, shows as typed. Values are never read as \
                  Markdown. Write everything in the user's \
                  language. A set is answered once. To change the questions while the set is \
                  unanswered, call this again with the whole new set: it replaces the old one \
                  under a new id, the result then carries `replaced`, the id of the set it \
                  withdrew, and what the user had already entered is kept for the fields that \
                  keep their `name` and kind (and, in a choice, the options that still exist). \
                  Remove questions the user has answered or that must wait for further work. \
                  If none remain, call `withdraw_questions` before starting that work. \
                  Ask deferred questions again only when needed. \
                  An unanswered set is withdrawn when this session is archived. \
                  Images are local files, each with a `description` of what it shows, embedded \
                  when you ask, so a later change of the file shows nothing new: PNG, JPEG, GIF, \
                  WebP, BMP, ICO, AVIF or SVG, identified from their contents. A `file` that is \
                  an absolute path, or one starting with `~/`, names a file anywhere on this \
                  machine; a relative one starts at this session's working directory (the \
                  project directory, or the workspace's own), not your shell's, so name a file in a \
                  worktree by absolute path. A file reached through a network or device path is \
                  refused, and one under a shared temporary directory such as `/tmp` is accepted \
                  only when it, and every folder below that directory leading to it, is yours and \
                  only you can write to it. A set holds up to 50 questions, 200 fields over all \
                  its questions and 30 images, and must fit in a 2 MiB MCP request. A question \
                  that breaks these rules, or a file that cannot be read, refuses the whole call, \
                  naming where.",
    schema: || {
        object_schema(
            json!({
                "questions": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": MAX_QUESTIONS,
                    "description": "The questions, in the order the user answers them.",
                    "items": {
                        "anyOf": [general_question_schema(), question_schema()],
                    },
                },
            }),
            &["questions"],
        )
    },
};

pub(super) const WITHDRAW_QUESTIONS: ToolDef = ToolDef {
    name: "withdraw_questions",
    description: "Withdraw the set of questions this session has asked with `ask_questions` and \
                  the user has not answered, so that the Questions card drops it and what the \
                  user had entered into it. Call it immediately if the user answered the set or \
                  no decision is needed yet. For example, withdraw a merge question before \
                  making requested changes and ask again after the work and checks are complete if still needed. \
                  If some questions still apply, update the set with `ask_questions` instead. \
                  It takes no input. The result carries `withdrawn`, the id of the set; \
                  with no unanswered set it says so and changes nothing. It is refused while the \
                  user's answers to the set are on their way to you as a message.",
    schema: || object_schema(json!({}), &[]),
};

/// A condition on a question or on a field of one: `visible_when` as a page has it, naming a field
/// of an earlier question (for a field, also another field of its own question).
fn condition_schema(what: &str, may_name: &str) -> Value {
    json!({
        "type": "object",
        "description": format!(
            "Shows {what} only while the field named `field`, {may_name}, is shown and holds \
             `equals`: for a `checkboxes` or a multiple choice, while its selection contains it; \
             for a `toggle`, the boolean; for a choice, one of its option values (`__other__` for \
             its Other). Hidden, it is neither checked nor answered, and what depends on its \
             fields is hidden too."
        ),
        "properties": {
            "field": {
                "type": "string",
                "minLength": 1,
                "description": "The `name` of the field the condition reads.",
            },
            "equals": {
                "type": ["string", "number", "boolean"],
                "description": "The value that shows it.",
            },
        },
        "required": ["field", "equals"],
        "additionalProperties": false,
    })
}

/// The condition of a whole question.
fn question_condition_schema() -> Value {
    condition_schema("the question", "a field of an earlier question")
}

/// The condition of a field of a question.
fn field_condition_schema() -> Value {
    condition_schema(
        "the field",
        "a field of an earlier question or another field of this question",
    )
}

/// The images a question shows.
fn images_schema() -> Value {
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
    })
}

/// The schema of a question in its short form, one decision: a radio field's options, with the
/// notes and the rules a decision has. A decision has a recommendation, presets that allow a note,
/// and the app's Other option, which requires a written answer; there is no `type`, and its
/// `visible_when` is the question's.
pub(crate) fn question_schema() -> Value {
    let mut schema = choice_field_schema();
    schema["description"] = json!("A question that is one decision, in the short form: one recommendation; presets allow a note; the built-in Other option requires a written answer.");
    let props = schema["properties"]
        .as_object_mut()
        .expect("field properties");
    props.remove("type");
    props["label"]["description"] = json!("The question the user reads.");
    props.insert("images".into(), images_schema());
    props.insert("visible_when".into(), question_condition_schema());
    schema["required"] = json!(["name", "label", "options", "note_label"]);
    schema
}

/// The schema of a question's `choice` field: a decision with one recommendation, presets that
/// allow a note, and the app's Other option, which requires a written answer.
pub(crate) fn choice_field_schema() -> Value {
    let mut schema = schema_named("radio").expect("radio is a report field");
    schema["description"] = json!("A decision with one recommendation. Presets allow a note. The built-in Other option requires a written answer.");
    let props = schema["properties"]
        .as_object_mut()
        .expect("field properties");
    for key in ["default", "required"] {
        props.remove(key);
    }
    props.insert("visible_when".into(), field_condition_schema());
    props["type"] = json!({ "const": CHOICE_FIELD });
    props["name"]["description"] = json!("The key the answer comes back under; unique over the set, and not the name of another choice's `_note` or `_answer`.");
    props["label"]["description"] = json!("What the user is asked to decide.");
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
    schema["required"] = json!(["type", "name", "label", "options", "note_label"]);
    schema
}

/// The schema of a field of type `kind` in a question: the report form's field of that kind, with
/// no Other option of its own and a condition read over the set, or the choice field. `None` for a
/// type that is no field of a question.
pub(crate) fn field_schema(kind: &str) -> Option<Value> {
    if kind == CHOICE_FIELD {
        return Some(choice_field_schema());
    }
    if !FIELD_TYPES.contains(&kind) {
        return None;
    }
    let mut schema = schema_named(kind)?;
    let props = schema["properties"]
        .as_object_mut()
        .expect("field properties");
    props.insert("visible_when".into(), field_condition_schema());
    props["name"]["description"] =
        json!("The key the answer comes back under; unique over the set.");
    if let Some(option) = props
        .get_mut("options")
        .and_then(|options| options.get_mut("items"))
        .and_then(|item| item.get_mut("properties"))
        .and_then(Value::as_object_mut)
    {
        option.remove("other");
    }
    Some(schema)
}

/// The schema of a question in its general form: a title, a description and images over its
/// fields.
pub(crate) fn general_question_schema() -> Value {
    let mut kinds: Vec<&str> = FIELD_TYPES.to_vec();
    kinds.push(CHOICE_FIELD);
    json!({
        "type": "object",
        "description": "A question: a title, a description and images over the fields the user fills in on its page.",
        "properties": {
            "title": {
                "type": "string",
                "minLength": 1,
                "description": "The question the user reads, as the page's heading.",
            },
            "description": {
                "type": "string",
                "minLength": 1,
                "description": "Markdown under the title: the context the user needs to answer.",
            },
            "images": images_schema(),
            "visible_when": question_condition_schema(),
            "fields": {
                "type": "array",
                "minItems": 1,
                "description": "The fields of the question, in the order the user fills them in.",
                "items": {
                    "type": "object",
                    "description": "A field: an object whose `type` names its kind, with that kind's properties.",
                    "properties": { "type": { "enum": kinds } },
                    "required": ["type"],
                },
            },
        },
        "required": ["title", "fields"],
        "additionalProperties": false,
    })
}
