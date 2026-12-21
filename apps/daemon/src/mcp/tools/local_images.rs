//! Reading the local image files a tool call attaches (an image of a report page's Markdown, of a
//! question): where they are read from, the limits on how many and how large, and the read itself,
//! which runs on the blocking pool behind the browse gate. The tool that attaches them decides what
//! the bytes become.

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use anyhow::Result;

use crate::browse::budget::{self, READ_RESERVATION};
use crate::browse::{live, report_images};
use crate::protocol::{ImageOrigin, Session};
use crate::state::AppState;

/// The most files one call attaches, over all it holds, including what a form hides.
pub(in crate::mcp) const MAX_FILES: usize = crate::session_tools::catalogue::MAX_IMAGES;

/// Bytes around the arguments in the MCP forwarder's compact JSON request of `tool`. Reserved, so
/// that even the largest snapshot of what the call stored can be passed back to it through its
/// ordinary transport.
pub(in crate::mcp) fn envelope_bytes(tool: &str) -> usize {
    format!(r#"{{"tool":"{tool}","arguments":}}"#).len()
}

/// Where a session's attached images are read from: any local file, found by the same rules as a
/// path link in the session's terminal (see `docs/product/terminal-links.md`, "File paths"), so a
/// network or device path is refused before it is touched and every look has a deadline. A
/// relative path starts at the session's working directory rather than being looked for in each
/// worktree.
pub(in crate::mcp) struct ImageSource {
    state: Arc<AppState>,
    project: Option<String>,
    working_directory: PathBuf,
}

impl ImageSource {
    pub(in crate::mcp) fn of(state: &Arc<AppState>, session: &Session) -> Result<Self> {
        Ok(Self {
            state: Arc::clone(state),
            project: session.project_id.clone(),
            working_directory: state.store.session_working_directory(session)?,
        })
    }

    /// The file at `path` as a `data:` address, at most `max_bytes` long as bytes of the file.
    pub(in crate::mcp) fn read(
        &self,
        path: &str,
        max_bytes: usize,
    ) -> Result<(String, Option<ImageOrigin>)> {
        let spelled = crate::path_links::joined_to(&self.working_directory, path);
        let resolved = crate::path_links::locate(&self.state, self.project.as_deref(), &spelled)?;
        let limit = max_bytes.min(budget::MAX_FILE_BYTES);
        let file = live::read_resolved(&resolved.path, path, limit, &AtomicBool::new(false))?;
        let url = report_images::data_url(&file.bytes)?;
        // A symlink can resolve to a name the wire cannot represent. A lossy spelling
        // could open a different file, so keep just the snapshot in that case.
        let origin = resolved
            .path
            .into_os_string()
            .into_string()
            .ok()
            .map(|path| ImageOrigin {
                path,
                project: self.project.clone(),
                launchable: resolved.launchable,
            });
        Ok((url, origin))
    }

    /// Runs `work`, which reads files, on the blocking pool once the browse gate admits it.
    pub(in crate::mcp) async fn run<T: Send + 'static>(
        self,
        work: impl FnOnce(&Self) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let admission = self.state.browse_gate.admit(READ_RESERVATION).await;
        tokio::task::spawn_blocking(move || {
            let _admission = admission;
            work(&self)
        })
        .await?
    }
}
