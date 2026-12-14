//! The release manifest the update check reads, and the release it names for this machine.
//!
//! The manifest is `{repositoryUrl}/releases/download/updater/{stable|beta}-linux.json`, written by
//! `apps/desktop/scripts/release-manifest.mjs`: the version, its notes and date, the holder floor
//! and, per platform key (`linux-x86_64`, `linux-aarch64`), the archive's address, its SHA-256 and
//! the signature of its `.sig` file. Nothing in it is trusted beyond what the archive's own checks
//! confirm (`verify`): it is plain HTTPS, so the version and floor it says are only shown to the
//! user, and the archive it points at has to carry a signature of the release key.

use serde::Deserialize;

use crate::holder::compat::Version;
use crate::protocol::DaemonUpdateChannel;

/// The repository releases are published in, from `config/app.json` (see `build.rs`).
const REPOSITORY_URL: &str = env!("OCTOBOARD_REPOSITORY_URL");

/// The download of the install script (served by the website of `config/app.json`, see
/// `build.rs`) that every install command pipes into `sh`: HTTPS only, TLS 1.2 or later, the same
/// as the install instructions give it.
const INSTALL_PIPE: &str = concat!(
    "curl --proto '=https' --tlsv1.2 -fsSL ",
    env!("OCTOBOARD_WEBSITE_URL"),
    "/install.sh"
);

/// The command that installs the latest stable release into the install script's default
/// directory (`~/.local/bin`), for a build that does not update itself at all.
pub fn install_command() -> String {
    format!("{INSTALL_PIPE} | sh")
}

/// The command that installs the latest release of `channel` over the executable `exe` by hand,
/// which the user is told where the daemon cannot replace it: the install script, told the
/// executable's directory (`--bin-dir`, which it would otherwise not install into) and, for the
/// beta channel, `--beta`. The directory is quoted for a POSIX shell.
pub fn install_command_for(exe: &std::path::Path, channel: DaemonUpdateChannel) -> String {
    let mut command = format!("{INSTALL_PIPE} | sh -s --{}", bin_dir_option(exe));
    if channel == DaemonUpdateChannel::Beta {
        command.push_str(" --beta");
    }
    command
}

/// The install script's ` --bin-dir <dir>` for the directory of `exe`, quoted for a POSIX shell;
/// nothing for a path without a directory.
fn bin_dir_option(exe: &std::path::Path) -> String {
    match exe.parent().filter(|dir| !dir.as_os_str().is_empty()) {
        Some(dir) => format!(" --bin-dir {}", shell_quote(&dir.to_string_lossy())),
        None => String::new(),
    }
}

/// `text` as one word of a POSIX shell: as it is when it holds nothing the shell treats
/// specially, else in single quotes, each single quote in it written as `'\''`.
fn shell_quote(text: &str) -> String {
    let plain = !text.is_empty()
        && text
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"/._-+:@%,=".contains(&byte));
    if plain {
        text.to_owned()
    } else {
        format!("'{}'", text.replace('\'', "'\\''"))
    }
}

/// The address of the manifest of `channel`.
pub fn manifest_url(channel: DaemonUpdateChannel) -> String {
    format!(
        "{REPOSITORY_URL}/releases/download/updater/{}-linux.json",
        channel.wire_name()
    )
}

/// The address of the file `name` of the versioned release of `version`, `desktop-v<version>`.
pub fn release_asset_url(version: &str, name: &str) -> String {
    format!("{REPOSITORY_URL}/releases/download/desktop-v{version}/{name}")
}

/// The manifest's key for this machine's release: `linux-` and the architecture the daemon was
/// built for.
pub fn platform_key() -> String {
    platform_key_for(std::env::consts::ARCH)
}

/// The manifest's key for the release of the architecture `arch`.
pub fn platform_key_for(arch: &str) -> String {
    format!("linux-{arch}")
}

/// The name of the release archive of `version` for `arch`, which the signature names too.
pub fn archive_name(version: &str, arch: &str) -> String {
    format!("octoboardd_{version}_linux_{arch}.tar.gz")
}

/// A release the manifest offers for this machine.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Release {
    pub version: String,
    pub holder_floor: Option<String>,
    /// Where the archive is, an `https` address.
    pub url: String,
    /// The content of the archive's `.sig` file, as the manifest carries it.
    pub signature: String,
    /// The archive's SHA-256, lowercase hex.
    pub sha256: String,
    /// The channel whose manifest named it.
    pub channel: DaemonUpdateChannel,
}

/// Whether the version `candidate` is strictly newer than `running`, by semantic-version
/// precedence. A version that does not read as one is never newer.
pub fn is_newer(candidate: &str, running: &str) -> bool {
    matches!(
        (Version::parse(candidate), Version::parse(running)),
        (Some(candidate), Some(running)) if candidate > running
    )
}

/// Whether `version` is made of characters a version has and a file name can carry: it is put into
/// the name of the archive and the path inside it, so nothing else (`/`, `..` and the like) may
/// come from a manifest.
fn is_plain(version: &str) -> bool {
    !version.is_empty()
        && version
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'+' | b'-'))
}

/// Whether `text` is a version a release can have: a semantic version, made only of what a file
/// name may carry ([`is_plain`]).
pub fn is_version(text: &str) -> bool {
    is_plain(text) && Version::parse(text).is_some()
}

/// `text` as an archive's SHA-256, lowercase hex, or `None` where it is not one. `text` is the
/// manifest's field, or a `.sha256` file's content, whose first word is the hash.
pub fn checked_sha256(text: &str) -> Option<String> {
    let sha256 = text.split_whitespace().next()?.to_ascii_lowercase();
    (sha256.len() == 64 && sha256.bytes().all(|byte| byte.is_ascii_hexdigit())).then_some(sha256)
}

/// A signature as a manifest or a `.sig` file carries it, trimmed, or `None` where it is empty.
pub fn checked_signature(text: &str) -> Option<String> {
    let signature = text.trim();
    (!signature.is_empty()).then(|| signature.to_owned())
}

impl Release {
    /// Whether this release is strictly newer than the build `running`.
    pub fn is_newer_than(&self, running: &str) -> bool {
        is_newer(&self.version, running)
    }
}

#[derive(Deserialize)]
struct Manifest {
    version: String,
    #[serde(default)]
    holder_floor: Option<String>,
    platforms: std::collections::HashMap<String, Entry>,
}

#[derive(Deserialize)]
struct Entry {
    url: String,
    signature: String,
    sha256: String,
}

/// The release `body` (the manifest of `channel`) offers for the platform `key`. The error says what is wrong
/// with it, in English, for the check's detail.
pub fn parse(body: &str, key: &str, channel: DaemonUpdateChannel) -> Result<Release, String> {
    let manifest: Manifest =
        serde_json::from_str(body).map_err(|err| format!("the manifest is not readable: {err}"))?;
    if !is_version(&manifest.version) {
        return Err(format!(
            "the manifest's version `{}` is not a version",
            manifest.version
        ));
    }
    let entry = manifest
        .platforms
        .get(key)
        .ok_or_else(|| format!("the manifest has no release for {key}"))?;
    if !entry.url.starts_with("https://") {
        return Err(format!(
            "the archive's address `{}` is not https",
            entry.url
        ));
    }
    // The field is the hash alone: a second word would be no SHA-256.
    let sha256 = (entry.sha256.split_whitespace().count() == 1)
        .then(|| checked_sha256(&entry.sha256))
        .flatten()
        .ok_or_else(|| "the archive's SHA-256 in the manifest is not a SHA-256".to_owned())?;
    let signature = checked_signature(&entry.signature)
        .ok_or_else(|| "the manifest carries no signature for the archive".to_owned())?;
    // The floor only informs the restart's confirmation; a value that is no version is left out
    // rather than failing the whole manifest.
    let holder_floor = manifest
        .holder_floor
        .filter(|floor| Version::parse(floor).is_some());
    Ok(Release {
        version: manifest.version,
        holder_floor,
        url: entry.url.clone(),
        signature,
        sha256,
        channel,
    })
}
