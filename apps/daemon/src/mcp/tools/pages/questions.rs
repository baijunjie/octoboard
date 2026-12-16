//! A question expands into a choice, an optional note for its presets and a required answer
//! for Other. Storing all three keeps their draft lifetime and submission order together.

use anyhow::Result;
use serde_json::{json, Value};

use super::refused_page;
use crate::protocol::{check_page_node, PageContent, PageContentError, QUESTION_OTHER};
use crate::session_tools::page_guide::question_schema;

/// The indices of the generated notes and answers. Only top-level questions expand,
/// so every path below a body item keeps its original suffix.
#[derive(Default)]
pub(super) struct Expansion {
    inserted: Vec<usize>,
}

impl Expansion {
    fn original_index(&self, index: usize) -> usize {
        index - self.inserted.partition_point(|&at| at <= index)
    }

    /// An attachment is addressed by a JSON pointer in the expanded tree, but failures must
    /// name the binding as the caller supplied it.
    pub(super) fn attachment_path(&self, pointer: &str) -> String {
        let mut parts = pointer.splitn(4, '/');
        let index = parts
            .nth(2)
            .expect("body pointer")
            .parse()
            .expect("body index");
        let mut path = format!("/body/{}", self.original_index(index));
        if let Some(rest) = parts.next() {
            path.push('/');
            path.push_str(rest);
        }
        path
    }

    fn original_path(&self, path: &str) -> Option<(String, bool)> {
        let (index, suffix) = path.strip_prefix("body[")?.split_once(']')?;
        let index = index.parse::<usize>().ok()?;
        let (question, note) = match self.inserted.binary_search(&index) {
            Ok(position) => (true, position % 2 == 0),
            Err(next) => (
                self.inserted.get(next) == Some(&index.checked_add(1)?),
                false,
            ),
        };
        let suffix = match (note, suffix) {
            (true, ".label") => ".note_label",
            _ => suffix,
        };
        Some((
            format!("body[{}]{suffix}", self.original_index(index)),
            question,
        ))
    }

    pub(super) fn parse(&self, page: &Value) -> Result<PageContent> {
        PageContent::parse(page).map_err(|mut error| {
            if let Some((path, question)) = self.original_path(&error.path) {
                error.path = path;
                if question {
                    error.kind = Some("question");
                }
            }
            // Duplicate-name errors also cite the first field, which may itself be a note.
            if let Some((message, first)) = error.message.rsplit_once(" at `") {
                if let Some((path, _)) = first.strip_suffix('`').and_then(|p| self.original_path(p))
                {
                    error.message = format!("{message} at `{path}`");
                }
            }
            refused_page(error)
        })
    }
}

pub(super) fn expand(body: &mut Value) -> Result<Expansion> {
    let mut expansion = Expansion::default();
    let Some(items) = body.as_array_mut() else {
        return Ok(expansion);
    };
    if !items.iter().any(|item| item["type"] == "question") {
        return Ok(expansion);
    }
    let schema = question_schema();
    let mut expanded = Vec::with_capacity(items.len());
    for (i, mut item) in items.drain(..).enumerate() {
        if item["type"] != "question" {
            expanded.push(item);
            continue;
        }
        let path = format!("body[{i}]");
        check_page_node(&item, &schema, &path, Some("question")).map_err(refused_page)?;
        let options = item["options"].as_array_mut().expect("validated options");
        if let Some(at) = options.iter().position(|o| o["value"] == QUESTION_OTHER) {
            return Err(refused_page(PageContentError {
                path: format!("{path}.options[{at}].value"),
                kind: Some("question"),
                message: format!("`{QUESTION_OTHER}` is reserved for the generated Other option"),
            }));
        }
        if options.iter().filter(|o| o["recommended"] == true).count() != 1 {
            return Err(refused_page(PageContentError {
                path: format!("{path}.options"),
                kind: Some("question"),
                message: "mark exactly one option with `recommended: true`".into(),
            }));
        }
        options.push(json!({ "value": QUESTION_OTHER, "other": true }));
        let fields = item.as_object_mut().expect("validated question");
        let multiple = fields.remove("multiple") == Some(Value::Bool(true));
        let name = fields["name"].as_str().expect("validated name");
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
            "label": fields.remove("note_label"),
            "rows": 2,
        });
        if let Some(condition) = fields.get("visible_when") {
            note["visible_when"] = condition.clone();
        }
        item["type"] = Value::from(if multiple { "checkboxes" } else { "radio" });
        item["required"] = Value::Bool(true);
        expansion
            .inserted
            .extend([expanded.len() + 1, expanded.len() + 2]);
        expanded.extend([item, note, answer]);
    }
    *items = expanded;
    Ok(expansion)
}
