//! Local files explicitly attached to Markdown when a report is pushed. Each reference
//! definition becomes part of the block's Markdown before storage, so paging back needs only
//! the stored bytes and the ordinary untrusted Markdown renderer.

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use anyhow::{anyhow, bail, ensure, Context, Result};
use serde_json::{Map, Value};

use crate::browse::budget::{self, READ_RESERVATION};
use crate::browse::{live, report_images};
use crate::protocol::{PageContent, PageContentError, Session};
use crate::request_body::REQUEST_BODY_LIMIT;
use crate::state::AppState;

use super::questions::{self, Expansion};
use super::refused_page;

/// Shared across the blocks of a page, including blocks hidden by a form.
const MAX_FILES: usize = 30;
/// Bytes around the arguments in the MCP forwarder's compact JSON request. Reserve them so even
/// the largest snapshot can be passed back to `show_page` through its ordinary transport.
const PUSH_ENVELOPE_BYTES: usize = r#"{"tool":"show_page","arguments":}"#.len();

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
fn take_blocks(
    list: &mut Value,
    pointer: &str,
    blocks: &mut Vec<ImageBlock>,
    expansion: &Expansion,
) -> Result<()> {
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
                    let source_path = expansion.attachment_path(&at);
                    blocks.push(ImageBlock {
                        text_pointer: format!("{at}/text"),
                        files: bindings(files, &source_path, kind)?,
                        source_path,
                    });
                }
            }
            Some("section" | "columns") => {
                if let Some(children) = item.get_mut("children") {
                    take_blocks(children, &format!("{at}/children"), blocks, expansion)?;
                }
            }
            Some("tabs") => {
                if let Some(tabs) = item.get_mut("tabs").and_then(Value::as_array_mut) {
                    for (j, tab) in tabs.iter_mut().enumerate() {
                        if let Some(children) = tab.get_mut("children") {
                            take_blocks(
                                children,
                                &format!("{at}/tabs/{j}/children"),
                                blocks,
                                expansion,
                            )?;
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
    let expansion = if let Some(body) = page.get_mut("body") {
        let expansion = questions::expand(body)?;
        take_blocks(body, "/body", &mut blocks, &expansion)?;
        expansion
    } else {
        Expansion::default()
    };
    // A question can expand beyond the request limit even without any image bindings.
    let remaining = (REQUEST_BODY_LIMIT - PUSH_ENVELOPE_BYTES)
        .checked_sub(serde_json::to_vec(&page)?.len())
        .ok_or_else(too_large)?;
    if blocks.is_empty() {
        return expansion.parse(&page);
    }
    // Validate the page, including the text at each pointer, before issuing file reads.
    expansion.parse(&page)?;
    ensure!(
        blocks.iter().map(|block| block.files.len()).sum::<usize>() <= MAX_FILES,
        "a report page can attach at most {MAX_FILES} local images"
    );
    let images = ImageSource {
        state: Arc::clone(state),
        project: session.project_id.clone(),
        working_directory: state.store.session_working_directory(session)?,
    };
    let admission = state.browse_gate.admit(READ_RESERVATION).await;
    tokio::task::spawn_blocking(move || {
        let _admission = admission;
        embed_files(&mut page, blocks, &images, remaining)?;
        expansion.parse(&page)
    })
    .await?
}

/// Where a session's attached images are read from: any local file, found by the same rules as a
/// path link in the session's terminal (see `docs/product/terminal-links.md`, "File paths"), so a
/// network or device path is refused before it is touched and every look has a deadline. A
/// relative path starts at the session's working directory rather than being looked for in each
/// worktree.
struct ImageSource {
    state: Arc<AppState>,
    project: Option<String>,
    working_directory: PathBuf,
}

impl ImageSource {
    fn read(&self, path: &str, max_bytes: usize) -> Result<String> {
        let spelled = crate::path_links::joined_to(&self.working_directory, path);
        let resolved = crate::path_links::locate(&self.state, self.project.as_deref(), &spelled)?;
        let limit = max_bytes.min(budget::MAX_FILE_BYTES);
        let file = live::read_resolved(&resolved.path, path, limit, &AtomicBool::new(false))?;
        report_images::data_url(&file.bytes)
    }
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
