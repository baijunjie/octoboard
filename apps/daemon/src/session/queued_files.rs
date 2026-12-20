//! The files of a message put on a session's composer queue: the images and attached files saved
//! for the session (`save_pasted_image`, `save_attachment`) are moved out of its scratch
//! directory, which goes with its process, into its composer directory
//! (`AppState::composer_dir`), which lasts as long as the session's record, so a queued message
//! still finds them after the session's interruption or a daemon restart. See "The composer
//! queue" in `apps/daemon/PROTOCOL.md`.

use std::fs::{File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};

use anyhow::{bail, Context, Result};

use super::attachment::name::numbered;
use super::{attachment, pasted_image};
use crate::platform::fs::{create_private, identity, stat_of, Links};
use crate::protocol::{error_code, CodedError};
use crate::state::composer::in_composer_dir;
use crate::state::AppState;

/// The most names tried for a moved file whose name the composer directory holds already.
const MAX_NAME_TRIES: u32 = 1000;

/// The images and files of a queued message as it will carry them, and the moves that make them
/// so: checked and their names in the composer directory claimed, nothing moved yet. The caller
/// [`Self::commit`]s the moves before it changes the queue, so the message never names a file not
/// there yet, then finishes them ([`Moved::finish`]) on success or undoes them ([`Moved::undo`])
/// on refusal. A plan no longer needed is abandoned ([`Self::abandon`]).
#[must_use]
pub(crate) struct Planned {
    pub images: Vec<String>,
    pub files: Vec<String>,
    kept: Vec<(PathBuf, File)>,
    moves: Vec<Move>,
}

/// Keep both files open so a plan cannot take a later upload that reused the name.
struct Move {
    from: PathBuf,
    source: File,
    state: MoveState,
    to: PathBuf,
    target: File,
}

enum MoveState {
    Claimed,
    Locked,
    Staged,
}

impl Move {
    fn claim(from: &Path, source: File, directory: &Path) -> Result<Self> {
        let (to, target) = claim(from, directory)?;
        Ok(Self {
            from: from.to_owned(),
            source,
            state: MoveState::Claimed,
            to,
            target,
        })
    }

    fn stage(&mut self) -> Result<()> {
        // Two plans may name the same upload. Only one can stage it, and a plan taking
        // the lock after the winner released it must still find its own file at that name.
        match self.source.try_lock() {
            Ok(()) => self.state = MoveState::Locked,
            Err(std::fs::TryLockError::WouldBlock) => return Err(unavailable(&self.from)),
            Err(std::fs::TryLockError::Error(err)) => return Err(err.into()),
        }
        require_named(&self.source, &self.from)?;
        let copied = io::copy(&mut self.source, &mut self.target)
            .with_context(|| format!("writing {}", self.to.display()))?;
        if copied == 0 {
            return Err(unavailable(&self.from));
        }
        self.state = MoveState::Staged;
        Ok(())
    }

    fn undo(&self) {
        // A complete copy may be the last one if the session ended during a later
        // copy. An empty claim or a partial write is never a usable replacement.
        if !matches!(self.state, MoveState::Staged) || still_named(&self.source, &self.from) {
            remove_owned(&self.target, &self.to);
        }
    }
}

impl Drop for Move {
    fn drop(&mut self) {
        // Closing our handle alone can leave the lock with a child between fork and
        // exec, refusing a retry even after the caller has been told to try again.
        if matches!(self.state, MoveState::Claimed) {
            return;
        }
        if let Err(err) = self.source.unlock() {
            tracing::warn!(%err, "unlocking a queued message's file failed");
        }
    }
}

fn still_named(file: &File, path: &Path) -> bool {
    stat_of(file).is_ok_and(|stat| {
        stat.identity.is_known() && identity(path, Links::Keep).is_ok_and(|id| id == stat.identity)
    })
}

fn require_named(file: &File, path: &Path) -> Result<()> {
    if !still_named(file, path) {
        return Err(unavailable(path));
    }
    Ok(())
}

fn remove_owned(file: &File, path: &Path) {
    if !still_named(file, path) {
        return;
    }
    if let Err(err) = std::fs::remove_file(path) {
        tracing::warn!(%err, "removing a queued message's file failed");
    }
}

/// The original occupies its name until success, so another upload is numbered.
/// A cancelled caller may have lost the outcome of delivery. Dropping this guard
/// alone keeps both the draft's original and the copy the agent may have received.
#[must_use]
pub(crate) struct Moved {
    moves: Vec<Move>,
}

impl Moved {
    /// The paths in the composer directory the files were moved to.
    pub fn paths(&self) -> Vec<String> {
        self.moves
            .iter()
            .map(|item| item.to.to_string_lossy().into_owned())
            .collect()
    }

    /// Discards only the staged copies, leaving the originals for a retry. **Blocks.**
    pub fn undo(self) {
        for item in &self.moves {
            item.undo();
        }
    }

    /// Removes the originals once the queue or delivery has accepted the files. **Blocks.**
    pub fn finish(self) {
        for item in &self.moves {
            // A withdrawal can remove the copy before cleanup runs. Leave the
            // original for scratch cleanup if the staged file is no longer there.
            if still_named(&item.target, &item.to) {
                remove_owned(&item.source, &item.from);
            }
        }
    }

    /// Cleanup cannot change the outcome of a message already accepted.
    pub async fn finish_off_runtime(self) {
        if self.moves.is_empty() {
            return;
        }
        if let Err(err) = tokio::task::spawn_blocking(move || self.finish()).await {
            tracing::warn!(%err, "finishing a queued message's file moves failed");
        }
    }
}

impl Planned {
    /// Copies onto the claimed names, including across file systems, then checks every
    /// managed path the message will use after the last potentially long copy. **Blocks.**
    pub fn commit(mut self) -> Result<Moved> {
        for item in &mut self.moves {
            item.stage()?;
        }
        for (path, file) in &self.kept {
            require_named(file, path)?;
        }
        for item in &self.moves {
            require_named(&item.target, &item.to)?;
        }
        Ok(Moved {
            moves: std::mem::take(&mut self.moves),
        })
    }

    /// Gives the claimed names back, moving nothing. **Blocks.**
    pub fn abandon(self) {
        drop(self);
    }
}

impl Drop for Planned {
    fn drop(&mut self) {
        for item in &self.moves {
            item.undo();
        }
    }
}

/// Plans the images and files of a queued message of the session `session_id`
/// ([`Planned`]). Each image is one saved for the session, in its scratch directory's or its
/// composer directory's `pasted` directory: one in the scratch directory is to be moved into the
/// composer directory, one there already keeps its path. A file that is an attachment saved in
/// the session's scratch directory is to be moved likewise; any other path is kept as given.
/// Refused with `unreadable_request` (`field: segments`) for an image that is none of the
/// session's, a missing saved attachment, or a path named more than once, with nothing claimed. **Blocks.**
pub(crate) fn plan(
    state: &AppState,
    session_id: &str,
    images: &[String],
    files: &[String],
) -> Result<Planned> {
    let queued_images = state.composer_dir(session_id).join(pasted_image::DIRECTORY);
    let queued_files = state.composer_dir(session_id).join(attachment::DIRECTORY);
    let scratch = state
        .live_session(session_id)
        .and_then(|live| live.scratch_dir());
    let scratch_images = scratch
        .as_ref()
        .map(|dir| dir.join(pasted_image::DIRECTORY));
    // A path handed out while the session ran stays a managed path after its process ends.
    let running = scratch.is_some();
    let scratch_files = scratch
        .unwrap_or_else(|| crate::paths::session_scratch(session_id))
        .join(attachment::DIRECTORY);
    // Refuse duplicates before claiming a second name for the same upload.
    let mut named = std::collections::HashSet::new();
    for path in images.iter().chain(files) {
        if !named.insert(path) {
            return Err(CodedError::raised(
                error_code::UNREADABLE_REQUEST,
                format!("`{path}` is named more than once"),
                &[("field", "segments")],
            ));
        }
    }
    // Every image checked before any name is claimed.
    let mut sources = Vec::new();
    for image in images {
        let path = Path::new(image);
        let named = path.file_name().is_some_and(|name| {
            name.to_string_lossy()
                .starts_with(pasted_image::NAME_PREFIX)
        });
        let in_queued = path.parent() == Some(queued_images.as_path());
        let in_scratch = scratch_images
            .as_deref()
            .is_some_and(|scratch| path.parent() == Some(scratch));
        if !(named && (in_queued || in_scratch)) {
            return Err(CodedError::raised(
                error_code::UNREADABLE_REQUEST,
                format!("`{image}` is not an image saved for this session"),
                &[("field", "segments")],
            ));
        }
        sources.push((in_scratch, open_saved(path)?));
    }
    let mut planned = Planned {
        images: Vec::new(),
        files: Vec::new(),
        kept: Vec::new(),
        moves: Vec::new(),
    };
    for (image, (moving, source)) in images.iter().zip(sources) {
        if moving {
            let item = Move::claim(Path::new(image), source, &queued_images)?;
            planned.images.push(item.to.to_string_lossy().into_owned());
            planned.moves.push(item);
        } else {
            planned.kept.push((PathBuf::from(image), source));
            planned.images.push(image.clone());
        }
    }
    for file in files {
        let path = Path::new(file);
        let named = path
            .file_name()
            .is_some_and(|name| !name.to_string_lossy().starts_with('.'));
        let in_scratch = named && path.parent() == Some(scratch_files.as_path());
        let in_queued = named && path.parent() == Some(queued_files.as_path());
        if in_scratch && !running {
            return Err(unavailable(path));
        }
        if in_scratch {
            let item = Move::claim(path, open_saved(path)?, &queued_files)?;
            planned.files.push(item.to.to_string_lossy().into_owned());
            planned.moves.push(item);
        } else {
            if in_queued {
                planned.kept.push((path.to_owned(), open_saved(path)?));
            }
            planned.files.push(file.clone());
        }
    }
    Ok(planned)
}

/// The images and files of a queued message copied into another session's composer directory:
/// their paths in the message that is made, and the copies, which [`Self::discard`] removes where
/// the queue refuses the message.
#[must_use]
pub(crate) struct Copied {
    pub images: Vec<String>,
    pub files: Vec<String>,
    made: Vec<PathBuf>,
}

impl Copied {
    /// The paths of the copies, which the message made from them owns.
    pub fn paths(&self) -> Vec<String> {
        self.made
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect()
    }

    /// Removes the copies, for a queue change that was refused. **Blocks.**
    pub fn discard(self) {
        for path in &self.made {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Copies the images and files of a queued message of the session `from` that are in its
/// composer directory into the session `to`'s, each into the subdirectory of its kind (images in
/// `pasted`, files in `attachments`, whatever subdirectory it was in) under a name claimed there
/// as [`plan`] claims one; any other path is kept as given. Refused with `unreadable_request`
/// (`field: segments`) for a file gone meanwhile, with nothing left copied. **Blocks.**
pub(crate) fn copy_between(
    state: &AppState,
    from: &str,
    to: &str,
    images: &[String],
    files: &[String],
) -> Result<Copied> {
    let (source, target) = (state.composer_dir(from), state.composer_dir(to));
    let mut made = Vec::new();
    let copied = copy_kind(
        &source,
        &target.join(pasted_image::DIRECTORY),
        images,
        &mut made,
    )
    .and_then(|images| {
        copy_kind(
            &source,
            &target.join(attachment::DIRECTORY),
            files,
            &mut made,
        )
        .map(|files| (images, files))
    });
    match copied {
        Ok((images, files)) => Ok(Copied {
            images,
            files,
            made,
        }),
        Err(err) => {
            Copied {
                images: Vec::new(),
                files: Vec::new(),
                made,
            }
            .discard();
            Err(err)
        }
    }
}

/// The paths `paths` become in a copy: each one in the `source` composer
/// directory copied into `directory`, its copy noted in `made`, any other kept as given.
fn copy_kind(
    source: &Path,
    directory: &Path,
    paths: &[String],
    made: &mut Vec<PathBuf>,
) -> Result<Vec<String>> {
    let mut kept = Vec::new();
    for path in paths {
        let named = Path::new(path);
        if !in_composer_dir(source, named) {
            kept.push(path.clone());
            continue;
        }
        let to = copy_file(named, directory).map_err(|err| gone_or(err, named))?;
        kept.push(to.to_string_lossy().into_owned());
        made.push(to);
    }
    Ok(kept)
}

/// The refusal of a file gone before it was moved or copied, `unreadable_request`
/// (`field: segments`), where `err` says so; any other failure as it is.
fn gone_or(err: anyhow::Error, path: &Path) -> anyhow::Error {
    let gone = err
        .downcast_ref::<io::Error>()
        .is_some_and(|err| err.kind() == io::ErrorKind::NotFound);
    if gone {
        unavailable(path)
    } else {
        err
    }
}

fn unavailable(path: &Path) -> anyhow::Error {
    CodedError::raised(
        error_code::UNREADABLE_REQUEST,
        format!("`{}` is no longer available", path.display()),
        &[("field", "segments")],
    )
}

/// Copies `from` onto a name claimed for it in `directory`; the claim is removed again where the
/// copy fails. A missing `from` is the `io::Error` itself.
fn copy_file(from: &Path, directory: &Path) -> Result<PathBuf> {
    let (to, _) = claim(from, directory)?;
    if let Err(err) = std::fs::copy(from, &to) {
        let _ = std::fs::remove_file(&to);
        if err.kind() == io::ErrorKind::NotFound {
            return Err(err.into());
        }
        return Err(err).with_context(|| format!("copying {} to {}", from.display(), to.display()));
    }
    Ok(to)
}

/// [`plan`] for images alone, committed at once.
#[cfg(test)]
pub(crate) fn take_images(
    state: &AppState,
    session_id: &str,
    images: &[String],
) -> Result<Vec<String>> {
    let planned = plan(state, session_id, images, &[])?;
    let images = planned.images.clone();
    planned.commit()?.finish();
    Ok(images)
}

/// [`plan`] for files alone, committed at once.
#[cfg(test)]
pub(crate) fn take_files(
    state: &AppState,
    session_id: &str,
    files: &[String],
) -> Result<Vec<String>> {
    let planned = plan(state, session_id, &[], files)?;
    let files = planned.files.clone();
    planned.commit()?.finish();
    Ok(files)
}

/// Saved uploads are nonempty. A newly claimed name can still be an empty placeholder.
fn open_saved(path: &Path) -> Result<File> {
    let file = crate::hostfs::open_regular(path).map_err(|err| match err.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::InvalidInput | io::ErrorKind::IsADirectory => {
            unavailable(path)
        }
        _ => anyhow::Error::new(err).context(format!("reading {}", path.display())),
    })?;
    if file.metadata()?.len() == 0 {
        return Err(unavailable(path));
    }
    Ok(file)
}

/// Claims a name for the file `from` in `directory`, created the owner's alone if missing: its
/// own name, numbered where that is taken, claimed by creating it, so two claims never take one
/// name (as `attachment::save` claims a saved file's).
fn claim(from: &Path, directory: &Path) -> Result<(PathBuf, File)> {
    crate::platform::fs::create_private_dir(directory)
        .with_context(|| format!("creating {}", directory.display()))?;
    let Some(name) = from
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
    else {
        bail!("{} has no name", from.display());
    };
    for n in 1..=MAX_NAME_TRIES {
        let target = directory.join(numbered(&name, n));
        match create_private(&target, OpenOptions::new().write(true).create_new(true)) {
            Ok(claim) => return Ok((target, claim)),
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err).with_context(|| format!("creating {}", target.display())),
        }
    }
    bail!("{MAX_NAME_TRIES} files named like {name} are there already")
}

#[cfg(test)]
mod tests;
