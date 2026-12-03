//! Bounded reads of the files an adapter reads: configuration in the project's tree, through
//! `browse::live`, and the agent's own configuration, caches and manifests
//! (`crate::hostfs::read_regular_text`, re-exported here); and whether a file a package names as its
//! program holds one (`holds_a_program`).

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use crate::browse::live;
pub(super) use crate::hostfs::read_regular_text;
use crate::wire_path::RelPath;

/// The most bytes read from a small configuration file (a JSON settings file, a TOML config).
pub(crate) const SMALL_FILE_LIMIT: usize = 1024 * 1024;

/// The most bytes read from a configuration file that grows with use, such as Claude Code's global
/// config, which holds an entry for every project.
pub(crate) const LARGE_FILE_LIMIT: usize = 64 * 1024 * 1024;

/// Whether `path` is a regular file that opens with the `MZ` of a Windows program's header: what a
/// package names as its program is taken to start only then, since a package whose install step
/// did not run leaves a placeholder script under the program's name, which no host starts.
pub(super) fn holds_a_program(path: &Path) -> bool {
    let mut header = [0u8; 2];
    crate::hostfs::open_regular(path)
        .and_then(|mut file| file.read_exact(&mut header))
        .is_ok_and(|()| header == *b"MZ")
}

/// What starts a Windows program, as far as `holds_a_program` looks: the `MZ` of its header, and
/// some body. For the tests of every provider that takes a program from a package.
#[cfg(test)]
pub(super) const PROGRAM_BYTES: &[u8] = b"MZ\x90\x00\x03\x00\x00\x00";

/// `cwd` canonical, else as given: the `project` that `read_bounded_text` takes, so that a file
/// inside it is recognised as such.
pub(super) fn canonical_project(cwd: &Path) -> PathBuf {
    crate::hostfs::canonical(cwd).unwrap_or_else(|_| cwd.to_path_buf())
}

/// The directories whose project configuration an agent layers for a session in `project`
/// (canonical): the working directory and each directory above it up to the repository root (the
/// nearest one holding `.git`; the working directory alone outside a repository), nearest first.
pub(super) fn project_dirs(project: &Path) -> Vec<&Path> {
    let mut dirs = Vec::new();
    let mut found = false;
    for dir in project.ancestors() {
        dirs.push(dir);
        if dir.join(".git").exists() {
            found = true;
            break;
        }
    }
    if !found {
        dirs.truncate(1);
    }
    dirs
}

/// Whether `dir`, a directory in the project's tree, is the agent configuration directory
/// `config_dir` in effect: a home directory opened as the project holds the agent's own, whose
/// files are the agent's and read with `read_regular_text`, not as the project's. Compared as
/// account directories are, with `config_dir`'s parent resolved, as `dir` lies under the canonical
/// project; `config_dir` itself is left unresolved, since a dotfiles manager often links it. A
/// `config_dir` spelt as the link's target, while the project's directory is the link, is not
/// matched, so its files are read as the project's: refused, the safe side for each reader.
pub(super) fn is_agent_config_dir(dir: &Path, config_dir: &Path) -> bool {
    let config_dir = crate::hostfs::lexically_normalise(config_dir);
    let resolved = match (config_dir.parent(), config_dir.file_name()) {
        (Some(parent), Some(name)) => crate::hostfs::canonical(parent)
            .unwrap_or_else(|_| parent.to_path_buf())
            .join(name),
        _ => config_dir,
    };
    let key = |dir: &Path| crate::hostfs::dir_key(&dir.to_string_lossy());
    key(&crate::hostfs::lexically_normalise(dir)) == key(&resolved)
}

/// The text of a configuration file in the project's tree, read within `limit` bytes. Inside
/// `project` (canonical) it goes through `browse::live`, which refuses a link out of the project, a
/// FIFO and the like; anywhere else (a directory above the project) as `read_regular_text` does.
pub(super) fn read_bounded_text(
    path: &Path,
    project: &Path,
    limit: usize,
) -> std::io::Result<String> {
    use std::io::Error;

    let Some(rel) = RelPath::below(project, path) else {
        return read_regular_text(path, limit);
    };
    // Absent is told from the metadata, since `live` reports it only as a failure.
    std::fs::symlink_metadata(path)?;
    let bytes = live::read_file(project, &rel, limit, &AtomicBool::new(false))
        .map_err(|err| Error::other(err.to_string()))?
        .bytes;
    crate::hostfs::utf8_text(bytes)
}

/// The text of a file read within `limit` bytes by whoever owns it: with `project` (canonical),
/// a file the project keeps, through [`read_bounded_text`]; with none, a file of the agent's own
/// (its configuration directory, a plugin, the home), through `read_regular_text`.
pub(super) fn read_text_of_owner(
    path: &Path,
    project: Option<&Path>,
    limit: usize,
) -> std::io::Result<String> {
    match project {
        Some(project) => read_bounded_text(path, project, limit),
        None => read_regular_text(path, limit),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A file the project keeps is read inside the project, which refuses a link out of it, and the
    /// agent's own file as the agent reads it, following links; one over the limit is refused by
    /// both.
    #[cfg(unix)]
    #[test]
    fn a_file_is_read_by_its_owner_and_one_over_the_limit_by_neither() {
        let scratch = crate::test_support::ScratchDir::new("read-by-owner");
        let project = canonical_project(&scratch).join("project");
        std::fs::create_dir_all(&project).unwrap();
        let outside = canonical_project(&scratch).join("outside.txt");
        std::fs::write(&outside, "outside").unwrap();
        let link = project.join("link.txt");
        std::os::unix::fs::symlink(&outside, &link).unwrap();
        let plain = project.join("plain.txt");
        std::fs::write(&plain, "plain").unwrap();

        assert_eq!(
            read_text_of_owner(&plain, Some(&project), 100).unwrap(),
            "plain"
        );
        assert_eq!(read_text_of_owner(&plain, None, 100).unwrap(), "plain");
        assert!(read_text_of_owner(&link, Some(&project), 100).is_err());
        assert_eq!(read_text_of_owner(&link, None, 100).unwrap(), "outside");
        assert!(read_text_of_owner(&plain, Some(&project), 2).is_err());
        assert!(read_text_of_owner(&plain, None, 2).is_err());
    }

    /// The configuration directory is often spelt through a link above it (a temporary directory
    /// under `/var` on macOS, a home reached through a mount link), while the project is canonical.
    #[test]
    fn an_agent_config_dir_is_recognised_under_any_spelling_of_its_parent() {
        let scratch = crate::test_support::ScratchDir::new("agent-config-dir");
        let home = canonical_project(&scratch);
        assert!(is_agent_config_dir(
            &home.join(".claude"),
            &scratch.join(".claude")
        ));
        assert!(is_agent_config_dir(
            &home.join(".claude"),
            &home.join("x/../.claude")
        ));
        assert!(!is_agent_config_dir(
            &home.join(".claude"),
            &scratch.join(".codex")
        ));
    }

    /// What a package names as its program is a program only where it opens with the `MZ` of a
    /// Windows executable's header: the placeholder script a skipped install step leaves is none,
    /// and neither is anything that is not a file, or too short to hold a header.
    #[test]
    fn only_a_regular_file_that_opens_with_a_program_header_holds_a_program() {
        let scratch = crate::test_support::ScratchDir::new("holds-a-program");
        let file = |name: &str, content: &[u8]| {
            let path = scratch.join(name);
            std::fs::write(&path, content).unwrap();
            path
        };
        assert!(holds_a_program(&file("program.exe", PROGRAM_BYTES)));
        // The header alone is enough, whatever the extension.
        assert!(holds_a_program(&file("bare", b"MZ")));

        let others: [(&str, &[u8]); 4] = [
            ("script.exe", b"echo not a program >&2\n"),
            ("lower.exe", b"mz\x90\x00"),
            ("one-byte.exe", b"M"),
            ("empty.exe", b""),
        ];
        for (name, content) in others {
            assert!(!holds_a_program(&file(name, content)), "{name}");
        }

        std::fs::create_dir(scratch.join("directory.exe")).unwrap();
        assert!(
            !holds_a_program(&scratch.join("directory.exe")),
            "directory"
        );
        assert!(!holds_a_program(&scratch.join("missing.exe")), "missing");
    }
}
