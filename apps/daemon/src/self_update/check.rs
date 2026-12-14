//! Asking the release manifest whether a newer daemon is published. Shared by the daemon's check
//! and `octoboardd update --check`; and finding the release of a given version
//! (`octoboardd update --to`).

use std::time::Duration;

use super::fetch::{get_text, FetchError, Fetcher};
use super::manifest::{
    archive_name, checked_sha256, checked_signature, manifest_url, parse, platform_key,
    platform_key_for, release_asset_url, Release,
};
use crate::holder::compat::Version;
use crate::protocol::DaemonUpdateChannel;

/// The most of a manifest that is read; a real one is a few hundred bytes plus the notes.
const MANIFEST_LIMIT: u64 = 1024 * 1024;

/// How long reading the manifest may take.
const MANIFEST_TIMEOUT: Duration = Duration::from_secs(30);

/// What a check found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Checked {
    /// The channel has nothing newer than the running build: no manifest (the host answers "not
    /// found" before a channel's first release), or one that names the build's own version or an
    /// older one.
    UpToDate,
    /// A strictly newer release for this machine.
    Available(Release),
}

/// Reads the manifest of `channel` through `fetcher` and says whether it offers a release newer
/// than `running`. Only "not found" means there is nothing: any other status, a network failure
/// or a manifest that cannot be read is an error, in English, for the check's detail. Blocking.
pub fn check(
    fetcher: &dyn Fetcher,
    channel: DaemonUpdateChannel,
    running: &str,
) -> Result<Checked, String> {
    let url = manifest_url(channel);
    let body = match get_text(fetcher, &url, MANIFEST_LIMIT, MANIFEST_TIMEOUT) {
        Ok(body) => body,
        Err(FetchError::Status(404)) => return Ok(Checked::UpToDate),
        Err(err) => return Err(err.to_string()),
    };
    let release = parse(&body, &platform_key(), channel)?;
    Ok(if release.is_newer_than(running) {
        Checked::Available(release)
    } else {
        Checked::UpToDate
    })
}

/// What [`find_version`] found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Found {
    /// The release of that version for this machine.
    Release(Release),
    /// That version has no archive for this machine: the release does not exist, or leaves the
    /// Linux platform out.
    NotPublished,
}

/// The release of exactly `version` for this machine (`octoboardd update --to`), without any
/// channel's newest standing in for it. A channel manifest that names that version gives it,
/// holder floor included; otherwise the versioned release's own files do, the archive's `.sha256`
/// and `.sig` beside it, and nothing tells its holder floor. Only "not found" for either file means
/// the version has no archive for this machine; any other failure is an error, in English. The
/// archive is checked as any update's is (`verify`), its signature naming this version's archive,
/// so nothing read here is trusted beyond that. Blocking.
pub fn find_version(fetcher: &dyn Fetcher, version: &str, arch: &str) -> Result<Found, String> {
    let key = platform_key_for(arch);
    for channel in [DaemonUpdateChannel::Stable, DaemonUpdateChannel::Beta] {
        // Best effort: a manifest that cannot be read only loses the holder floor it would give.
        let Ok(body) = get_text(
            fetcher,
            &manifest_url(channel),
            MANIFEST_LIMIT,
            MANIFEST_TIMEOUT,
        ) else {
            continue;
        };
        if let Ok(release) = parse(&body, &key, channel) {
            if release.version == version {
                return Ok(Found::Release(release));
            }
        }
    }
    let url = release_asset_url(version, &archive_name(version, arch));
    let read = |suffix: &str| -> Result<Option<String>, String> {
        let asset = format!("{url}{suffix}");
        match get_text(fetcher, &asset, MANIFEST_LIMIT, MANIFEST_TIMEOUT) {
            Ok(body) => Ok(Some(body)),
            Err(FetchError::Status(404)) => Ok(None),
            Err(err) => Err(format!("could not read {asset}: {err}")),
        }
    };
    let Some(checksum) = read(".sha256")? else {
        return Ok(Found::NotPublished);
    };
    let Some(signature) = read(".sig")? else {
        return Ok(Found::NotPublished);
    };
    // `sha256sum` format: the hash, two spaces and the archive's name.
    let sha256 =
        checked_sha256(&checksum).ok_or_else(|| format!("{url}.sha256 holds no SHA-256"))?;
    let signature = checked_signature(&signature).ok_or_else(|| format!("{url}.sig is empty"))?;
    // A prerelease is a Beta release; a hyphen in build metadata makes none.
    let prerelease = Version::parse(version).is_some_and(|version| version.is_prerelease());
    let channel = if prerelease {
        DaemonUpdateChannel::Beta
    } else {
        DaemonUpdateChannel::Stable
    };
    Ok(Found::Release(Release {
        version: version.to_owned(),
        holder_floor: None,
        url,
        signature,
        sha256,
        channel,
    }))
}
