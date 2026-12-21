//! Local files explicitly attached to Markdown when a report is pushed. Each reference
//! definition becomes part of the block's Markdown before storage, so paging back needs only
//! the stored bytes and the ordinary untrusted Markdown renderer.

use std::collections::BTreeMap;
use std::sync::Arc;

use anyhow::{anyhow, ensure, Context, Result};
use serde_json::{Map, Value};

use crate::mcp::tools::local_images::{envelope_bytes, ImageSource, MAX_FILES};
use crate::protocol::{
    first_item_of_kind, Component, ImageOrigin, PageContent, PageContentError, Session, FORM_KINDS,
};
use crate::request_body::REQUEST_BODY_LIMIT;
use crate::session_tools::catalogue::qualified_tool_name;
use crate::session_tools::page_guide::{forms_moved, questions_moved};
use crate::state::AppState;

use super::refused_page;

struct ImageBlock {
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
    if first_item_of_kind(&page, &["question"]).is_some() {
        return Err(refused_questions(session));
    }
    // A page is a report: what the user is asked goes through a question set. Refused before the
    // page is checked, so that a form is not first corrected only to be refused. A stored page
    // read back and pushed again carries the questions it was asked with, and is told so.
    if let Some(at) = first_item_of_kind(&page, &FORM_KINDS) {
        if PageContent::parse(&page).is_ok_and(|content| content.holds_question()) {
            return Err(refused_questions(session));
        }
        return Err(anyhow!(
            "the page was not pushed: `{at}` is an input field or a submitter; {}",
            forms_moved(&qualified_tool_name(session.agent, "ask_questions"))
        ));
    }
    if let Some(body) = page.get_mut("body") {
        take_blocks(body, "/body", &mut blocks)?;
    }
    // The page as given may already fill the request, leaving no room to embed a file.
    let remaining = (REQUEST_BODY_LIMIT - envelope_bytes("show_page"))
        .checked_sub(serde_json::to_vec(&page)?.len())
        .ok_or_else(too_large)?;
    // Validate the page, including the text at each pointer, before issuing file reads.
    let content = PageContent::parse(&page).map_err(refused_page)?;
    if blocks.is_empty() {
        return Ok(content);
    }
    ensure!(
        blocks.iter().map(|block| block.files.len()).sum::<usize>() <= MAX_FILES,
        "a report page can attach at most {MAX_FILES} local images"
    );
    ImageSource::of(state, session)?
        .run(move |images| embed_files(content, blocks, images, remaining))
        .await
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

type Sources = BTreeMap<String, ImageOrigin>;

/// Only daemon-resolved attachments carry host actions. The agent-facing page schema has
/// no source fields, including when a stored snapshot is listed and then republished.
fn visit_blocks(
    items: &mut [Component],
    pointer: &str,
    visit: &mut impl FnMut(&str, &mut String, &mut Option<Sources>) -> Result<()>,
) -> Result<()> {
    for (i, item) in items.iter_mut().enumerate() {
        let at = format!("{pointer}/{i}");
        match item {
            Component::Markdown { component } => {
                visit(&at, &mut component.text, &mut component.image_sources)?
            }
            Component::Callout { component } => {
                visit(&at, &mut component.text, &mut component.image_sources)?
            }
            Component::Section { component } => {
                visit_blocks(&mut component.children, &format!("{at}/children"), visit)?
            }
            Component::Columns { component } => {
                visit_blocks(&mut component.children, &format!("{at}/children"), visit)?
            }
            Component::Tabs { component } => {
                for (j, tab) in component.tabs.iter_mut().enumerate() {
                    visit_blocks(&mut tab.children, &format!("{at}/tabs/{j}/children"), visit)?;
                }
            }
            _ => {}
        }
    }
    Ok(())
}

pub(super) fn for_agent(page: &mut PageContent) -> Result<()> {
    visit_blocks(&mut page.body, "/body", &mut |_, _, sources| {
        *sources = None;
        Ok(())
    })
}

/// Insert CommonMark definitions ahead of the original text. Only the Markdown, not the
/// daemon's private source index, travels back in the agent's 2 MiB request.
fn embed_files(
    mut page: PageContent,
    blocks: Vec<ImageBlock>,
    images: &ImageSource,
    mut remaining: usize,
) -> Result<PageContent> {
    let mut bindings: BTreeMap<_, _> = blocks
        .into_iter()
        .map(|block| (block.source_path, block.files))
        .collect();
    visit_blocks(&mut page.body, "/body", &mut |at, source, sources| {
        let Some(files) = bindings.remove(at) else {
            return Ok(());
        };
        let mut definitions = String::new();
        let mut origins = Sources::new();
        remaining = remaining.checked_sub(2).ok_or_else(too_large)?;
        for (label, path) in files {
            let (url, origin) = images
                .read(&path, remaining / 4 * 3)
                .with_context(|| format!("{at}/image_files/{label} (`{path}`)"))?;
            let definition = format!("[{label}]: {url}\n");
            remaining = remaining
                .checked_sub(definition.len() + 1)
                .ok_or_else(too_large)?;
            definitions.push_str(&definition);
            if let Some(origin) = origin {
                origins.insert(label, origin);
            }
        }
        definitions.push('\n');
        source.insert_str(0, &definitions);
        *sources = (!origins.is_empty()).then_some(origins);
        Ok(())
    })?;
    ensure!(bindings.is_empty(), "missing Markdown image block");
    Ok(page)
}

#[cfg(test)]
mod tests;
