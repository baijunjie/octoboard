//! Snapshots of local image files explicitly attached to a report, restricted to the caller's working directory.

use std::path::{Path, PathBuf};

use anyhow::{anyhow, bail, Result};
use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use quick_xml::events::Event;
use quick_xml::name::{Namespace, ResolveResult};
use quick_xml::reader::NsReader;

use super::{budget, content::sniff_image, live};
use crate::platform::{fs::local_image_root, names};
use crate::wire_path::RelPath;

/// The session's recorded working directory, in its stored spelling and the spelling used for link-free opens.
pub(crate) struct ImageSource {
    root: PathBuf,
    spelling: PathBuf,
}

impl ImageSource {
    pub(crate) fn resolve(stored: &Path) -> Result<Self> {
        let root = local_image_root(stored)?;
        Ok(Self {
            root,
            spelling: stored.to_owned(),
        })
    }

    /// Reads one regular file through a link-free path. An absolute name must already start at
    /// the working directory. Relative names are plain host paths, including spaces and literal percent signs.
    pub(crate) fn read(&self, path: &str, max_bytes: usize) -> Result<String> {
        let named = Path::new(path);
        if path.starts_with("//")
            || names::is_foreign_absolute(path)
            || names::reaches_network_or_device(named)
        {
            bail!("a report image must be a local file inside the session working directory");
        }
        let joined = self.root.join(named);
        let relative = RelPath::below(&self.root, &joined)
            .or_else(|| RelPath::below(&self.spelling, named))
            .filter(|path| !path.is_root())
            .ok_or_else(|| {
                anyhow!("a report image must name a file inside the session working directory")
            })?;
        let bytes =
            live::read_local_file(&self.root, &relative, max_bytes.min(budget::MAX_FILE_BYTES))?
                .bytes;
        let media = sniff_image(&bytes)
            .filter(|media| *media != "image/bmp" || bmp_header(&bytes))
            .or_else(|| svg_root(&bytes).then_some("image/svg+xml"))
            .ok_or_else(|| anyhow!("unrecognized image content (expected PNG, JPEG, GIF, WebP, BMP, ICO, AVIF or SVG)"))?;
        let mut url = format!("data:{media};base64,");
        STANDARD.encode_string(&bytes, &mut url);
        Ok(url)
    }
}

/// The BMP signature is two printable letters. Check that its bitmap header fits before the
/// pixel data so an ordinary text file starting with "BM" cannot be attached as an image.
fn bmp_header(bytes: &[u8]) -> bool {
    let Some(header) = bytes.get(10..18) else {
        return false;
    };
    let pixels = u32::from_le_bytes(header[..4].try_into().expect("four bytes")) as usize;
    let dib = u32::from_le_bytes(header[4..].try_into().expect("four bytes")) as usize;
    matches!(dib, 12 | 16 | 40 | 52 | 56 | 64 | 108 | 124)
        && pixels >= 14 + dib
        && pixels < bytes.len()
}

/// Identifies an SVG XML root by its namespace, including a document using a namespace prefix.
/// Only inspect the prolog and root. No document type or external entity is needed to identify an SVG.
fn svg_root(bytes: &[u8]) -> bool {
    let mut reader = NsReader::from_reader(bytes);
    loop {
        match reader.read_resolved_event() {
            Ok((
                ResolveResult::Bound(Namespace("http://www.w3.org/2000/svg")),
                Event::Start(root) | Event::Empty(root),
            )) => {
                return root.local_name().as_ref() == "svg";
            }
            Ok((_, Event::Text(whitespace)))
                if whitespace.bytes().all(|byte| byte.is_ascii_whitespace()) => {}
            Ok((_, Event::Decl(_) | Event::Comment(_) | Event::PI(_))) => {}
            _ => return false,
        }
    }
}

#[cfg(test)]
mod tests;
