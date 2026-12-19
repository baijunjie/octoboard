//! `ask_questions`: the tool with which any session asks the user a set of questions, which the
//! daemon stores as the session's unanswered set (`crate::coordinator::questions`) and the
//! Questions card shows, one question to a page. The set is stored as the fields of a page, so
//! that it is checked and answered by the page rules (asking again while a set is unanswered
//! replaces it, and the new set records the one it superseded):
//!
//! - a question in its short form, one decision, is its choice field at the top of the page;
//! - a question in its general form is a `section` whose `heading` is the question's title, whose
//!   first child is a `markdown` with its description where it has one, and whose other children
//!   are its fields in order.
//!
//! A choice field, in either form, expands into a choice, an optional note for its presets and a
//! required answer for Other; storing all three keeps their draft lifetime and submission order
//! together.
//!
//! A condition (`visible_when`) is the page's: a general question's is its section's, a short
//! question's is its choice's and its note's, and a field's is its own. A question's condition
//! names a field of an earlier question, a field's one of an earlier question or of its own, so
//! that the card never shows a question that depends on one the user has not reached.
//!
//! `withdraw_questions` takes the caller's unanswered set back, as a message the user typed may
//! already have answered it.

use std::collections::BTreeMap;
use std::sync::Arc;

use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Map, Value};

use super::local_images::{envelope_bytes, ImageSource};
use crate::coordinator::questions::{ask, withdraw_pending};
use crate::protocol::{
    check_page_node, PageContent, PageContentError, QuestionImage, Session, QUESTION_OTHER,
};
use crate::request_body::REQUEST_BODY_LIMIT;
use crate::session_tools::catalogue::{
    field_schema, general_question_schema, question_schema, CHOICE_FIELD, FIELD_TYPES, MAX_FIELDS,
    MAX_IMAGES, MAX_QUESTIONS,
};
use crate::state::AppState;
use crate::store::QuestionSetWithdrawn;

/// An image a question asks for, before its file is read.
struct ImageRequest {
    file: String,
    description: String,
}

/// What the arguments come to before any file is read: the set's content, as the fields of a page,
/// the images each question asks for, by the name of its first field, and where each part of the
/// page came from in the arguments.
struct Expanded {
    page: Value,
    images: Vec<(String, Vec<ImageRequest>)>,
    origins: Vec<Origin>,
}

/// Which schema a part of the arguments is read against, and so which one a refusal quotes.
#[derive(Clone, Copy)]
enum Shape {
    /// A question in its short form.
    Short,
    /// A question in its general form.
    General,
    /// A field of a question in its general form, of the kind named.
    Field(&'static str),
}

impl Shape {
    fn schema(self) -> (String, Value) {
        match self {
            Shape::Short => ("a question in its short form".into(), question_schema()),
            Shape::General => ("a question".into(), general_question_schema()),
            Shape::Field(kind) => (
                format!("a `{kind}` field"),
                field_schema(kind).unwrap_or_else(general_question_schema),
            ),
        }
    }
}

/// What a component of the page is of the arguments.
#[derive(Clone, Copy, PartialEq)]
enum Role {
    /// A question's field, or a short question's choice: read as it was given.
    Field,
    /// A choice's generated note, whose label is the choice's `note_label`.
    Note,
    /// A general question's section, whose heading is its `title`.
    Section,
    /// A general question's description, the text of a `markdown`.
    Description,
}

/// One component of the expanded page, at `page`, as the part of the arguments at `asked`.
struct Origin {
    page: String,
    asked: String,
    role: Role,
    shape: Shape,
}

pub(in crate::mcp) async fn ask_questions(
    state: &Arc<AppState>,
    session: &Session,
    arguments: &Map<String, Value>,
) -> Result<Value> {
    let questions = arguments
        .get("questions")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("`questions` is required: a list of questions"))?;
    let Expanded {
        page,
        images,
        origins,
    } = expand(questions)?;
    // The set as given may already fill the request, leaving no room to embed a file.
    let remaining = (REQUEST_BODY_LIMIT - envelope_bytes("ask_questions"))
        .checked_sub(serde_json::to_vec(&page)?.len())
        .ok_or_else(too_large)?;
    let content = parse(&page, &origins)?;
    let embedded = if images.is_empty() {
        BTreeMap::new()
    } else {
        // Nothing is stored before every file has been read, so that a refusal leaves the set
        // the session already has as it was.
        ImageSource::of(state, session)?
            .run(move |source| embed(images, source, remaining))
            .await?
    };
    let asked = ask(state, &session.id, content, embedded)?;
    let mut result = json!({ "question_set": asked.id });
    if let Some(replaced) = asked.replaced {
        result["replaced"] = json!(replaced);
    }
    Ok(result)
}

/// `withdraw_questions`: withdraws the caller's unanswered set, which is what a message the user
/// typed may have answered. Refused in words while the set's answers are being delivered, since
/// they reach the agent as a message of their own; a session with no set is told so, not refused.
pub(in crate::mcp) fn withdraw_questions(
    state: &Arc<AppState>,
    session: &Session,
) -> Result<Value> {
    match withdraw_pending(state, &session.id)? {
        QuestionSetWithdrawn::Withdrawn(id) => Ok(json!({ "withdrawn": id })),
        QuestionSetWithdrawn::Submitting(id) => bail!(
            "question set {id} was not withdrawn: the user's answers to it are on their way as a \
             message"
        ),
        QuestionSetWithdrawn::None => {
            Ok(json!({ "withdrawn": null, "message": "no question set is pending" }))
        }
    }
}

/// Checks the questions against their schemas and the rules they cannot state, and expands each
/// into the components of a page, followed by one `submit`.
fn expand(questions: &[Value]) -> Result<Expanded> {
    if questions.is_empty() || questions.len() > MAX_QUESTIONS {
        bail!(
            "`questions` must hold 1–{MAX_QUESTIONS} questions, not {}",
            questions.len()
        );
    }
    let mut expanded = Expanded {
        page: Value::Null,
        images: Vec::new(),
        origins: Vec::new(),
    };
    let mut body = Vec::with_capacity(questions.len() * 3 + 1);
    let mut fields = 0usize;
    for (i, question) in questions.iter().enumerate() {
        let path = format!("questions[{i}]");
        let (first, requested) = if is_general(question) {
            fields += question["fields"].as_array().map_or(0, Vec::len);
            general_question(question, &path, &mut body, &mut expanded.origins)?
        } else {
            fields += 1;
            short_question(question, &path, &mut body, &mut expanded.origins)?
        };
        if let Some(requested) = requested {
            expanded.images.push((first, image_requests(&requested)));
        }
    }
    check_conditions(questions)?;
    if fields > MAX_FIELDS {
        bail!("a set of questions can hold at most {MAX_FIELDS} fields over all its questions, not {fields}");
    }
    if expanded
        .images
        .iter()
        .map(|(_, requests)| requests.len())
        .sum::<usize>()
        > MAX_IMAGES
    {
        bail!("a set of questions can attach at most {MAX_IMAGES} local images");
    }
    body.push(json!({ "type": "submit" }));
    expanded.page = json!({ "body": body });
    Ok(expanded)
}

/// Whether `question`, which its schema has passed, is in the general form.
fn is_general(question: &Value) -> bool {
    question
        .as_object()
        .is_some_and(|object| object.contains_key("fields") || object.contains_key("title"))
}

/// Refuses a condition that names a field it may not: a question's names a field of an earlier
/// question, a field's one of an earlier question or of its own. A name that is no field of the set
/// is left to the page rules, which refuse it.
fn check_conditions(questions: &[Value]) -> Result<()> {
    let mut owners = BTreeMap::new();
    let mut own = |name: &Value, choice: bool, at: usize| {
        let Some(name) = name.as_str() else { return };
        // The first owner of a name keeps it: a name given twice is the page rules' duplicate, not
        // a condition naming a later question.
        owners.entry(name.to_owned()).or_insert(at);
        if choice {
            owners.entry(format!("{name}_note")).or_insert(at);
            owners.entry(format!("{name}_answer")).or_insert(at);
        }
    };
    for (at, question) in questions.iter().enumerate() {
        if is_general(question) {
            for field in question["fields"].as_array().into_iter().flatten() {
                own(&field["name"], field["type"] == CHOICE_FIELD, at);
            }
        } else {
            own(&question["name"], true, at);
        }
    }
    let late = |path: String, named: &str, shape: Shape, message: String| -> anyhow::Error {
        refused(
            PageContentError {
                path: format!("{path}.visible_when.field"),
                kind: Some("question"),
                message: format!("`{named}` {message}"),
            },
            shape,
        )
    };
    for (at, question) in questions.iter().enumerate() {
        let path = format!("questions[{at}]");
        let shape = if is_general(question) {
            Shape::General
        } else {
            Shape::Short
        };
        if let Some(named) = question["visible_when"]["field"].as_str() {
            if owners.get(named).is_some_and(|owner| *owner >= at) {
                return Err(late(
                    path,
                    named,
                    shape,
                    "is not a field of an earlier question: a question's condition reads an answer given before it".into(),
                ));
            }
        }
        if !is_general(question) {
            continue;
        }
        for (index, field) in question["fields"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
        {
            let Some(named) = field["visible_when"]["field"].as_str() else {
                continue;
            };
            if owners.get(named).is_some_and(|owner| *owner > at) {
                let kind = kind_name(field["type"].as_str().unwrap_or_default());
                return Err(late(
                    format!("{path}.fields[{index}]"),
                    named,
                    Shape::Field(kind),
                    "is a field of a later question: a field's condition reads an earlier question or its own".into(),
                ));
            }
        }
    }
    Ok(())
}

/// A question in its short form: its choice at the top of the page. Answers the choice's name and
/// the images the question asks for.
fn short_question(
    question: &Value,
    path: &str,
    body: &mut Vec<Value>,
    origins: &mut Vec<Origin>,
) -> Result<(String, Option<Value>)> {
    check_page_node(question, &question_schema(), path, Some("question"))
        .map_err(|error| refused(error, Shape::Short))?;
    let mut item = question.clone();
    let requested = item
        .as_object_mut()
        .expect("validated question")
        .remove("images");
    let name = item["name"].as_str().expect("validated name").to_owned();
    push_choice(item, path, "body", Shape::Short, body, origins)?;
    Ok((name, requested))
}

/// A question in its general form: a section of its own. Answers its first field's name and the
/// images the question asks for.
fn general_question(
    question: &Value,
    path: &str,
    body: &mut Vec<Value>,
    origins: &mut Vec<Origin>,
) -> Result<(String, Option<Value>)> {
    check_page_node(question, &general_question_schema(), path, Some("question"))
        .map_err(|error| refused(error, Shape::General))?;
    let here = format!("body[{}]", body.len());
    let children_path = format!("{here}.children");
    origins.push(Origin {
        page: here,
        asked: path.to_owned(),
        role: Role::Section,
        shape: Shape::General,
    });
    let mut children = Vec::new();
    if let Some(description) = question.get("description") {
        origins.push(Origin {
            page: format!("{children_path}[0]"),
            asked: format!("{path}.description"),
            role: Role::Description,
            shape: Shape::General,
        });
        children.push(json!({ "type": "markdown", "text": description }));
    }
    let given = question["fields"].as_array().expect("validated fields");
    for (at, field) in given.iter().enumerate() {
        let asked = format!("{path}.fields[{at}]");
        let kind = field["type"].as_str().unwrap_or_default();
        let Some(schema) = field_schema(kind) else {
            return Err(refused(
                PageContentError {
                    path: format!("{asked}.type"),
                    kind: Some("question"),
                    message: format!("`{kind}` is not a field type of a question"),
                },
                Shape::General,
            ));
        };
        let kind = kind_name(kind);
        check_page_node(field, &schema, &asked, Some(kind))
            .map_err(|error| refused(error, Shape::Field(kind)))?;
        if kind == CHOICE_FIELD {
            let mut item = field.clone();
            item.as_object_mut()
                .expect("validated field")
                .remove("type");
            push_choice(
                item,
                &asked,
                &children_path,
                Shape::Field(kind),
                &mut children,
                origins,
            )?;
        } else {
            origins.push(Origin {
                page: format!("{children_path}[{}]", children.len()),
                asked,
                role: Role::Field,
                shape: Shape::Field(kind),
            });
            children.push(field.clone());
        }
    }
    let mut section =
        json!({ "type": "section", "heading": question["title"], "children": children });
    if let Some(condition) = question.get("visible_when") {
        section["visible_when"] = condition.clone();
    }
    body.push(section);
    let first = given[0]["name"].as_str().unwrap_or_default().to_owned();
    Ok((first, question.get("images").cloned()))
}

/// The static name of a field type a question takes.
fn kind_name(kind: &str) -> &'static str {
    FIELD_TYPES
        .into_iter()
        .chain([CHOICE_FIELD])
        .find(|known| *known == kind)
        .expect("a known field type")
}

/// Expands a validated choice, without its `type` and `images`, into its three fields at the end
/// of `list`, which sits at `list_path` of the page: the choice, a `radio` or a `checkboxes` whose
/// last option is the generated Other; the optional note shown while a preset is chosen; and the
/// written answer required while Other is.
fn push_choice(
    mut item: Value,
    path: &str,
    list_path: &str,
    shape: Shape,
    list: &mut Vec<Value>,
    origins: &mut Vec<Origin>,
) -> Result<()> {
    let fields = item.as_object_mut().expect("validated choice");
    let multiple = fields.remove("multiple") == Some(Value::Bool(true));
    let note_label = fields.remove("note_label");
    let options = fields
        .get_mut("options")
        .and_then(Value::as_array_mut)
        .expect("validated options");
    if let Some(at) = options.iter().position(|o| o["value"] == QUESTION_OTHER) {
        return Err(refused(
            PageContentError {
                path: format!("{path}.options[{at}].value"),
                kind: Some("question"),
                message: format!("`{QUESTION_OTHER}` is reserved for the generated Other option"),
            },
            shape,
        ));
    }
    if options.iter().filter(|o| o["recommended"] == true).count() != 1 {
        return Err(refused(
            PageContentError {
                path: format!("{path}.options"),
                kind: Some("question"),
                message: "mark exactly one option with `recommended: true`".into(),
            },
            shape,
        ));
    }
    options.push(json!({ "value": QUESTION_OTHER, "other": true }));
    let name = fields["name"].as_str().expect("validated name").to_owned();
    let answer = json!({
        "type": "textarea",
        "name": format!("{name}_answer"),
        "label": fields["label"],
        "required": true,
        "visible_when": { "field": name, "equals": QUESTION_OTHER },
        "rows": 2,
    });
    let mut note = json!({
        "type": "textarea",
        "name": format!("{name}_note"),
        "label": note_label,
        "rows": 2,
    });
    // The note goes with the choice, whose condition it shares.
    if let Some(condition) = fields.get("visible_when") {
        note["visible_when"] = condition.clone();
    }
    item["type"] = Value::from(if multiple { "checkboxes" } else { "radio" });
    item["required"] = Value::Bool(true);
    for (role, component) in [
        (Role::Field, item),
        (Role::Note, note),
        (Role::Field, answer),
    ] {
        origins.push(Origin {
            page: format!("{list_path}[{}]", list.len()),
            asked: path.to_owned(),
            role,
            shape,
        });
        list.push(component);
    }
    Ok(())
}

/// The image requests of a validated `images`.
fn image_requests(requested: &Value) -> Vec<ImageRequest> {
    requested
        .as_array()
        .expect("validated images")
        .iter()
        .map(|image| ImageRequest {
            file: image["file"].as_str().expect("validated file").to_owned(),
            description: image["description"]
                .as_str()
                .expect("validated description")
                .to_owned(),
        })
        .collect()
}

/// Reads the expanded set as a page, naming a failure by the part of the arguments it comes from.
fn parse(page: &Value, origins: &[Origin]) -> Result<PageContent> {
    PageContent::parse(page).map_err(|mut error| {
        let mut shape = Shape::General;
        if let Some((path, origin)) = asked_path(&error.path, origins) {
            error.path = path;
            shape = origin.shape;
        }
        // Duplicate-name errors also cite the first field, which may itself be a note.
        if let Some((message, first)) = error.message.rsplit_once(" at `") {
            if let Some((path, _)) = first
                .strip_suffix('`')
                .and_then(|path| asked_path(path, origins))
            {
                error.message = format!("{message} at `{path}`");
            }
        }
        refused(error, shape)
    })
}

/// Where in the arguments a failure at `path` of the expanded page is: the part whose component
/// holds that path, the longest that does. `None` for a path that is not of a part of a question
/// (the page itself, the closing `submit`).
fn asked_path<'a>(path: &str, origins: &'a [Origin]) -> Option<(String, &'a Origin)> {
    let origin = origins
        .iter()
        .filter(|origin| {
            path.strip_prefix(origin.page.as_str())
                .is_some_and(|rest| rest.is_empty() || rest.starts_with(['.', '[']))
        })
        .max_by_key(|origin| origin.page.len())?;
    let suffix = &path[origin.page.len()..];
    let suffix = match (origin.role, suffix) {
        (Role::Note, ".label") => ".note_label",
        (Role::Section, ".heading") => ".title",
        (Role::Description, ".text") => "",
        _ => suffix,
    };
    Some((format!("{}{suffix}", origin.asked), origin))
}

/// The refusal of a set: where it is wrong, and the schema of the part it is wrong in, so that the
/// agent can correct the call without another.
fn refused(error: PageContentError, shape: Shape) -> anyhow::Error {
    let (what, schema) = shape.schema();
    let schema = serde_json::to_string_pretty(&schema).unwrap_or_default();
    anyhow!("the questions were not asked: {error}\n\nThe schema of {what}:\n{schema}")
}

fn too_large() -> anyhow::Error {
    anyhow!("the questions exceed 2 MiB")
}

/// Reads each question's files, in order, into the images the set stores, within `remaining`
/// bytes of the stored set. Account for JSON escaping so that the set stays within the size of an
/// ordinary request.
fn embed(
    requests: Vec<(String, Vec<ImageRequest>)>,
    source: &ImageSource,
    mut remaining: usize,
) -> Result<BTreeMap<String, Vec<QuestionImage>>> {
    let mut embedded = BTreeMap::new();
    for (name, requests) in requests {
        let mut images = Vec::with_capacity(requests.len());
        for (at, request) in requests.into_iter().enumerate() {
            let url = source
                .read(&request.file, remaining / 4 * 3)
                .with_context(|| {
                    format!("question `{name}`, images[{at}].file (`{}`)", request.file)
                })?;
            let image = QuestionImage {
                url,
                description: request.description,
            };
            // The separator takes a byte in the JSON array.
            remaining = remaining
                .checked_sub(serde_json::to_string(&image)?.len() + 1)
                .ok_or_else(too_large)?;
            images.push(image);
        }
        embedded.insert(name, images);
    }
    Ok(embedded)
}

#[cfg(test)]
mod tests;
