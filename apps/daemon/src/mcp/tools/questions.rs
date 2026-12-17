//! `ask_questions`: the tool with which any session asks the user a set of decision questions,
//! which the daemon stores as the session's unanswered set (`crate::coordinator::questions`) and
//! the Questions panel shows. A question expands into a choice, an optional note for its presets
//! and a required answer for Other, stored as the fields of a page, so that the set is checked and
//! answered by the page rules; storing all three keeps their draft lifetime and submission order
//! together.

use std::collections::BTreeMap;
use std::sync::Arc;

use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Map, Value};

use super::local_images::{envelope_bytes, ImageSource};
use crate::coordinator::questions::ask;
use crate::protocol::{
    check_page_node, PageContent, PageContentError, QuestionImage, Session, QUESTION_OTHER,
};
use crate::request_body::REQUEST_BODY_LIMIT;
use crate::session_tools::catalogue::{question_schema, MAX_IMAGES, MAX_QUESTIONS};
use crate::state::AppState;

/// An image a question asks for, before its file is read.
struct ImageRequest {
    file: String,
    description: String,
}

/// What the arguments come to before any file is read: the set's content, as the fields of a page,
/// and the images each question asks for, by its name.
struct Expanded {
    page: Value,
    images: Vec<(String, Vec<ImageRequest>)>,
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
    let Expanded { page, images } = expand(questions)?;
    // The set as given may already fill the request, leaving no room to embed a file.
    let remaining = (REQUEST_BODY_LIMIT - envelope_bytes("ask_questions"))
        .checked_sub(serde_json::to_vec(&page)?.len())
        .ok_or_else(too_large)?;
    let content = parse(&page, questions.len())?;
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

/// Checks the questions against their schema and the rules it cannot state, and expands each into
/// the three fields of a page, followed by one `submit`.
fn expand(questions: &[Value]) -> Result<Expanded> {
    if questions.is_empty() || questions.len() > MAX_QUESTIONS {
        bail!(
            "`questions` must hold 1–{MAX_QUESTIONS} questions, not {}",
            questions.len()
        );
    }
    let schema = question_schema();
    let mut body = Vec::with_capacity(questions.len() * 3 + 1);
    let mut images = Vec::new();
    for (i, question) in questions.iter().enumerate() {
        let path = format!("questions[{i}]");
        check_page_node(question, &schema, &path, Some("question")).map_err(refused)?;
        let mut item = question.clone();
        let fields = item.as_object_mut().expect("validated question");
        let multiple = fields.remove("multiple") == Some(Value::Bool(true));
        let note_label = fields.remove("note_label");
        let requested = fields.remove("images");
        let options = fields
            .get_mut("options")
            .and_then(Value::as_array_mut)
            .expect("validated options");
        if let Some(at) = options.iter().position(|o| o["value"] == QUESTION_OTHER) {
            return Err(refused(PageContentError {
                path: format!("{path}.options[{at}].value"),
                kind: Some("question"),
                message: format!("`{QUESTION_OTHER}` is reserved for the generated Other option"),
            }));
        }
        if options.iter().filter(|o| o["recommended"] == true).count() != 1 {
            return Err(refused(PageContentError {
                path: format!("{path}.options"),
                kind: Some("question"),
                message: "mark exactly one option with `recommended: true`".into(),
            }));
        }
        options.push(json!({ "value": QUESTION_OTHER, "other": true }));
        let name = fields["name"].as_str().expect("validated name").to_owned();
        if let Some(requested) = requested {
            let requests: Vec<ImageRequest> = requested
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
                .collect();
            images.push((name.clone(), requests));
        }
        let answer = json!({
            "type": "textarea",
            "name": format!("{name}_answer"),
            "label": fields["label"],
            "required": true,
            "visible_when": { "field": name, "equals": QUESTION_OTHER },
            "rows": 2,
        });
        let note = json!({
            "type": "textarea",
            "name": format!("{name}_note"),
            "label": note_label,
            "rows": 2,
        });
        item["type"] = Value::from(if multiple { "checkboxes" } else { "radio" });
        item["required"] = Value::Bool(true);
        body.extend([item, note, answer]);
    }
    if images
        .iter()
        .map(|(_, requests)| requests.len())
        .sum::<usize>()
        > MAX_IMAGES
    {
        bail!("a set of questions can attach at most {MAX_IMAGES} local images");
    }
    body.push(json!({ "type": "submit" }));
    Ok(Expanded {
        page: json!({ "body": body }),
        images,
    })
}

/// Reads the expanded set as a page, naming a failure by the question it comes from.
fn parse(page: &Value, asked: usize) -> Result<PageContent> {
    PageContent::parse(page).map_err(|mut error| {
        if let Some(path) = asked_path(&error.path, asked) {
            error.path = path;
        }
        // Duplicate-name errors also cite the first field, which may itself be a note.
        if let Some((message, first)) = error.message.rsplit_once(" at `") {
            if let Some(path) = first
                .strip_suffix('`')
                .and_then(|path| asked_path(path, asked))
            {
                error.message = format!("{message} at `{path}`");
            }
        }
        refused(error)
    })
}

/// Where in the arguments a failure at `path` of the expanded page is: the question whose fields
/// sit there, and for the note's label its `note_label`. `None` for a path that is not of a field
/// of a question (the page itself, the closing `submit`).
fn asked_path(path: &str, asked: usize) -> Option<String> {
    let (index, suffix) = path.strip_prefix("body[")?.split_once(']')?;
    let index = index.parse::<usize>().ok()?;
    let question = index / 3;
    if question >= asked {
        return None;
    }
    let suffix = match (index % 3, suffix) {
        (1, ".label") => ".note_label",
        _ => suffix,
    };
    Some(format!("questions[{question}]{suffix}"))
}

/// The refusal of a set: where it is wrong, and the schema of a question, so that the agent can
/// correct the call without another.
fn refused(error: PageContentError) -> anyhow::Error {
    let schema = serde_json::to_string_pretty(&question_schema()).unwrap_or_default();
    anyhow!("the questions were not asked: {error}\n\nThe schema of a question:\n{schema}")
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
