//! Bounded reads of the files an adapter reads: configuration in the project's tree, through
//! `browse::live`, and the agent's own configuration, caches and manifests
//! (`crate::hostfs::read_regular_text`, re-exported here); and whether a file a package names as its
//! program holds one (`holds_a_program`).

use std::ffi::OsString;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::AtomicBool;

use crate::browse::live;
pub(super) use crate::hostfs::read_regular_text;
use crate::platform::names::{names_local_volume, reaches_network_or_device};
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

/// The directory a session's project keeps its files in, which no link of theirs is followed out of:
/// the last of [`project_dirs`], the repository root, or `project` (canonical) itself outside a
/// repository.
pub(super) fn project_root(project: &Path) -> &Path {
    project_dirs(project).last().copied().unwrap_or(project)
}

/// How many links lead to one path at most, as the host counts them.
const LINK_LIMIT: usize = 40;

/// Whether `path` lies in the directory `root` (canonical) once every link on the way is followed.
/// Told from what the links say, one at a time, so that nothing outside is opened to find out and no
/// other machine is asked, which a link or a path to a network share would do. Refused though they end
/// inside: a relative link that leaves the root and comes back, and a link through another spelling of
/// a root that lies in an automounted tree.
pub(super) fn stays_inside(path: &Path, root: &Path) -> bool {
    let parts = |path: &Path| -> Vec<OsString> {
        let parts = path.components().rev();
        parts.map(|part| part.as_os_str().to_owned()).collect()
    };
    let Ok(below) = path.strip_prefix(root) else {
        return false;
    };
    let mut left = parts(below);
    let mut at = root.to_path_buf();
    let mut links = 0;
    while let Some(part) = left.pop() {
        if part == "." {
            continue;
        }
        if part == ".." {
            if at == root || !at.pop() {
                return false;
            }
            continue;
        }
        let next = at.join(&part);
        if !std::fs::symlink_metadata(&next).is_ok_and(|meta| meta.is_symlink()) {
            at = next;
            continue;
        }
        links += 1;
        let Ok(target) = std::fs::read_link(&next) else {
            return false;
        };
        if links > LINK_LIMIT {
            return false;
        }
        if !target.has_root() && !matches!(target.components().next(), Some(Component::Prefix(_))) {
            left.extend(parts(&target));
            continue;
        }
        // A `..` in it is left to the walk, as it may follow a link.
        let below = match target.strip_prefix(root) {
            Ok(below) => below.to_path_buf(),
            // Another spelling of the root, on this machine.
            Err(_) if !reaches_out(&target) => {
                let real = crate::hostfs::canonical(&target).unwrap_or(target);
                match real.strip_prefix(root) {
                    Ok(below) => below.to_path_buf(),
                    Err(_) => return false,
                }
            }
            Err(_) => return false,
        };
        at = root.to_path_buf();
        left.extend(parts(&below));
    }
    true
}

/// Whether resolving `path` would ask another machine or a device, itself or through a link on the way.
fn reaches_out(path: &Path) -> bool {
    crate::hostfs::links::leads_into(
        path,
        &|prefix, _| reaches_network_or_device(prefix),
        &names_local_volume,
    )
}

/// The text of a configuration file in the project's tree, read within `limit` bytes. Inside
/// `project` (canonical) a link out of the project is refused before anything it leads to is looked at
/// ([`stays_inside`]), and `browse::live` refuses a FIFO and the like; anywhere else (a directory above
/// the project) as `read_regular_text` does. A file that is not there is `NotFound`, whether its own
/// name is missing or what it links to is.
pub(super) fn read_bounded_text(
    path: &Path,
    project: &Path,
    limit: usize,
) -> std::io::Result<String> {
    use std::io::Error;

    let Some(rel) = RelPath::below(project, path) else {
        return read_regular_text(path, limit);
    };
    if !stays_inside(path, project) {
        return Err(Error::other("a link leads out of the project"));
    }
    // Absent is told from the metadata, since `live` reports it only as a failure.
    std::fs::metadata(path)?;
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
        let broken = project.join("broken.txt");
        std::os::unix::fs::symlink("gone.txt", &broken).unwrap();
        for owner in [Some(project.as_path()), None] {
            let err = read_text_of_owner(&broken, owner, 100).unwrap_err();
            assert_eq!(err.kind(), std::io::ErrorKind::NotFound);
        }
        assert_eq!(read_text_of_owner(&link, None, 100).unwrap(), "outside");
        assert!(read_text_of_owner(&plain, Some(&project), 2).is_err());
        assert!(read_text_of_owner(&plain, None, 2).is_err());
    }

    /// A path stays inside a directory where every link on the way to it does, whatever the links are
    /// written as; one that climbs out, leads out or goes round in a circle does not.
    #[cfg(unix)]
    #[test]
    fn a_path_stays_inside_only_where_its_links_do() {
        use std::os::unix::fs::symlink;
        let scratch = crate::test_support::ScratchDir::new("stays-inside");
        let base = canonical_project(&scratch);
        let root = base.join("root");
        std::fs::create_dir_all(root.join("a/b")).unwrap();
        std::fs::create_dir_all(base.join("out/deep")).unwrap();
        std::fs::write(base.join("out/deep/f"), "x").unwrap();
        symlink("../a/b", root.join("a/rel")).unwrap();
        symlink(root.join("a"), root.join("abs")).unwrap();
        symlink(scratch.join("root/a"), root.join("spelt")).unwrap();
        symlink("../out", root.join("up")).unwrap();
        symlink("up/deep", root.join("through")).unwrap();
        symlink(base.join("out"), root.join("away")).unwrap();
        symlink("round", root.join("round")).unwrap();
        // By the letter `lnk/../sec` is `sec`, but the `..` starts from where `lnk` leads.
        symlink("../out/deep", root.join("lnk")).unwrap();
        std::fs::write(root.join("sec"), "x").unwrap();
        std::fs::write(base.join("out/sec"), "x").unwrap();
        symlink(root.join("lnk/../sec"), root.join("dotted")).unwrap();
        symlink(root.join("a/b/../new"), root.join("dots")).unwrap();
        for inside in [
            "a/b",
            "a/rel/new",
            "abs/b",
            "spelt/b",
            "missing",
            "a/../a",
            "dots",
        ] {
            assert!(stays_inside(&root.join(inside), &root), "{inside}");
        }
        for outside in [
            "up",
            "up/f",
            "through",
            "away/deep/f",
            "round",
            "dotted",
            "../out",
            "a/../../root",
        ] {
            assert!(!stays_inside(&root.join(outside), &root), "{outside}");
        }
        assert!(!stays_inside(&base.join("out"), &root));

        // Told before the host is asked to resolve them, which would mount what they name.
        symlink("/net/host/share", base.join("remote")).unwrap();
        symlink(base.join("remote/deep"), base.join("chain")).unwrap();
        assert!(reaches_out(Path::new("/net/host/share")));
        assert!(reaches_out(&base.join("chain")));
        assert!(!reaches_out(&root.join("abs/b")));
        symlink(base.join("chain"), root.join("mounted")).unwrap();
        assert!(!stays_inside(&root.join("mounted"), &root));
    }

    /// A drive's path is this machine's however it is written; a share's is another's.
    #[cfg(windows)]
    #[test]
    fn a_verbatim_drive_path_reaches_no_other_machine() {
        for local in [r"C:\a\b", r"\\?\C:\a\b"] {
            assert!(!reaches_out(Path::new(local)), "{local}");
        }
        for remote in [
            r"\\server\share\a",
            r"\\?\UNC\server\share\a",
            r"\\.\pipe\x",
        ] {
            assert!(reaches_out(Path::new(remote)), "{remote}");
        }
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
