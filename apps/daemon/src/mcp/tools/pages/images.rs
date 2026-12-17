//! Local files explicitly attached to Markdown when a report is pushed. Each reference
//! definition becomes part of the block's Markdown before storage, so paging back needs only
//! the stored bytes and the ordinary untrusted Markdown renderer.

use std::sync::Arc;

use anyhow::{anyhow, bail, ensure, Context, Result};
use serde_json::{Map, Value};

use crate::mcp::tools::local_images::{envelope_bytes, ImageSource, MAX_FILES};
use crate::protocol::{PageContent, PageContentError, Session};
use crate::request_body::REQUEST_BODY_LIMIT;
use crate::session_tools::catalogue::qualified_tool_name;
use crate::session_tools::page_guide::questions_moved;
use crate::state::AppState;

use super::refused_page;

struct ImageBlock {
    text_pointer: String,
    source_path: String,
    files: Vec<(String, String)>,
}

fn bindings(files: Value, at: &str, kind: &'static str) -> Result<Vec<(String, String)>> {
    let invalid = |message: String| {
        refused_page(PageContentError {
            path: format!("{at}/image_files"),
            kind: Some(kind),
            message,
        })
    };
    let Value::Object(files) = files else {
        return Err(invalid("must map reference labels to file paths".into()));
    };
    if files.is_empty() || files.len() > MAX_FILES {
        return Err(invalid(format!("must hold 1–{MAX_FILES} bindings")));
    }
    let mut bindings = Vec::with_capacity(files.len());
    for (label, path) in files {
        let allowed = |byte: u8| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'-' | b'_')
        };
        if !(1..=64).contains(&label.len()) || !label.bytes().all(allowed) {
            return Err(invalid(
                "use 1–64 lowercase ASCII letters, digits, hyphens or underscores for each label"
                    .into(),
            ));
        }
        match path {
            Value::String(path) if !path.trim().is_empty() => bindings.push((label, path)),
            _ => return Err(invalid(format!("`{label}` must name a file"))),
        }
    }
    Ok(bindings)
}

/// Removes only the upload-time bindings; a field that does not belong to the kind stays for
/// the page validator to refuse. JSON pointers contain only known property names and indices.
fn take_blocks(list: &mut Value, pointer: &str, blocks: &mut Vec<ImageBlock>) -> Result<()> {
    let Some(items) = list.as_array_mut() else {
        return Ok(());
    };
    for (i, item) in items.iter_mut().enumerate() {
        let at = format!("{pointer}/{i}");
        match item.get("type").and_then(Value::as_str) {
            Some("markdown" | "callout") => {
                let kind = if item["type"] == "markdown" {
                    "markdown"
                } else {
                    "callout"
                };
                if let Some(files) = item
                    .as_object_mut()
                    .and_then(|obj| obj.remove("image_files"))
                {
                    blocks.push(ImageBlock {
                        text_pointer: format!("{at}/text"),
                        files: bindings(files, &at, kind)?,
                        source_path: at,
                    });
                }
            }
            Some("section" | "columns") => {
                if let Some(children) = item.get_mut("children") {
                    take_blocks(children, &format!("{at}/children"), blocks)?;
                }
            }
            Some("tabs") => {
                if let Some(tabs) = item.get_mut("tabs").and_then(Value::as_array_mut) {
                    for (j, tab) in tabs.iter_mut().enumerate() {
                        if let Some(children) = tab.get_mut("children") {
                            take_blocks(children, &format!("{at}/tabs/{j}/children"), blocks)?;
                        }
                    }
                }
            }
            _ => {}
        }
    }
    Ok(())
}

pub(super) async fn content(
    state: &Arc<AppState>,
    session: &Session,
    arguments: Map<String, Value>,
) -> Result<PageContent> {
    let mut page = Value::Object(arguments);
    let mut blocks = Vec::new();
    if let Some(body) = page.get_mut("body") {
        if holds_question_item(body) {
            return Err(refused_questions(session));
        }
        take_blocks(body, "/body", &mut blocks)?;
    }
    // The page as given may already fill the request, leaving no room to embed a file.
    let remaining = (REQUEST_BODY_LIMIT - envelope_bytes("show_page"))
        .checked_sub(serde_json::to_vec(&page)?.len())
        .ok_or_else(too_large)?;
    // Validate the page, including the text at each pointer, before issuing file reads.
    let content = PageContent::parse(&page).map_err(refused_page)?;
    // A stored page read back and pushed again carries the questions it was asked with.
    if content.holds_question() {
        return Err(refused_questions(session));
    }
    if blocks.is_empty() {
        return Ok(content);
    }
    ensure!(
        blocks.iter().map(|block| block.files.len()).sum::<usize>() <= MAX_FILES,
        "a report page can attach at most {MAX_FILES} local images"
    );
    ImageSource::of(state, session)?
        .run(move |images| {
            embed_files(&mut page, blocks, images, remaining)?;
            PageContent::parse(&page).map_err(refused_page)
        })
        .await
}

/// Whether a list of components holds an item typed `question`, at any depth: decision questions
/// were once a component of a page, which an agent may still write by habit.
fn holds_question_item(list: &Value) -> bool {
    let Some(items) = list.as_array() else {
        return false;
    };
    items.iter().any(|item| {
        item.get("type").and_then(Value::as_str) == Some("question")
            || item.get("children").is_some_and(holds_question_item)
            || item
                .get("tabs")
                .and_then(Value::as_array)
                .is_some_and(|tabs| {
                    tabs.iter()
                        .any(|tab| tab.get("children").is_some_and(holds_question_item))
                })
    })
}

/// A page is no longer given decision questions: they are asked with `ask_questions`.
fn refused_questions(session: &Session) -> anyhow::Error {
    anyhow!(
        "the page was not pushed: {}",
        questions_moved(&qualified_tool_name(session.agent, "ask_questions"))
    )
}

fn too_large() -> anyhow::Error {
    anyhow!("the report exceeds 2 MiB")
}

/// Insert CommonMark reference definitions ahead of each block, leaving its source intact.
/// Account for JSON escaping so the snapshot stays within the size of an ordinary page request.
fn embed_files(
    page: &mut Value,
    blocks: Vec<ImageBlock>,
    images: &ImageSource,
    mut remaining: usize,
) -> Result<()> {
    for block in blocks {
        let Some(Value::String(source)) = page.pointer_mut(&block.text_pointer) else {
            bail!("missing Markdown text at {}/text", block.source_path);
        };
        let mut definitions = String::new();
        // A blank line separates the definitions from the original source.
        remaining = remaining.checked_sub(2).ok_or_else(too_large)?;
        for (label, path) in block.files {
            let url = images
                .read(&path, remaining / 4 * 3)
                .with_context(|| format!("{}/image_files/{label} (`{path}`)", block.source_path))?;
            let definition = format!("[{label}]: {url}\n");
            // The trailing newline takes two bytes in JSON.
            remaining = remaining
                .checked_sub(definition.len() + 1)
                .ok_or_else(too_large)?;
            definitions.push_str(&definition);
        }
        definitions.push('\n');
        definitions.push_str(source);
        *source = definitions;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
