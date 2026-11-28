//! The program a package install of Claude Code ships, for a host whose launcher for it is a shim.
//!
//! The package `@anthropic-ai/claude-code` names a program of its own as its `claude` command
//! (`bin/claude.exe`, where its install step puts the native program for the machine), and the
//! shims package managers write for it start that program with the shim's arguments. Started in
//! the shim's place it runs the same, and takes what a batch shim's `cmd` cannot carry: the line
//! breaks of the role description Octoboard passes. Which package managers' shims are recognised,
//! and where each installs the package, is the platform's (`platform::shell::shim_package`).

use std::io::Read;
use std::path::{Component, Path, PathBuf};

use crate::adapter::files::{read_regular_text, SMALL_FILE_LIMIT};
use crate::platform::shell::{self, ResolvedBinary, Shim};

const NPM_PACKAGE: &str = "@anthropic-ai/claude-code";

/// The program the shim `binary` starts, `None` for a binary that is no shim of the package, a
/// shim whose package is in no layout known, and a package whose `claude` command is no program
/// of its own (a release whose command was a Node script): the shim itself is started then, as a
/// plain terminal would.
pub(super) fn of(binary: &ResolvedBinary) -> Option<ResolvedBinary> {
    match shell::shim_package(binary, NPM_PACKAGE) {
        Shim::Package(package) => command_program(&package).map(ResolvedBinary::new),
        Shim::None | Shim::Unresolved => None,
    }
}

/// The file the package installed at `package` names as its `claude` command in its
/// `package.json`, where that is a program: an `.exe` within the package, as package managers
/// confine a command to it, that holds a program's header. Where the install step that puts the
/// native program there did not run, the package's placeholder script is in its place, which no
/// host starts: the shim itself is started then, as a plain terminal would, and the terminal shows
/// Windows' refusal of it.
fn command_program(package: &Path) -> Option<PathBuf> {
    let manifest = read_regular_text(&package.join("package.json"), SMALL_FILE_LIMIT).ok()?;
    let manifest: serde_json::Value = serde_json::from_str(&manifest).ok()?;
    let command = match manifest.get("bin")? {
        serde_json::Value::String(path) => path.as_str(),
        bin => bin.get("claude")?.as_str()?,
    };
    let within = Path::new(command)
        .components()
        .all(|component| matches!(component, Component::Normal(_) | Component::CurDir));
    let program = package.join(command);
    let is_exe = program
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"));
    (within && is_exe && holds_a_program(&program)).then_some(program)
}

/// Whether `path` is a regular file that opens with the `MZ` of a Windows program's header.
fn holds_a_program(path: &Path) -> bool {
    let mut header = [0u8; 2];
    crate::hostfs::open_regular(path)
        .and_then(|mut file| file.read_exact(&mut header))
        .is_ok_and(|()| header == *b"MZ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::ScratchDir;

    /// What starts a Windows program: the `MZ` of its header, and some body.
    const PROGRAM: &[u8] = b"MZ\x90\x00\x03\x00\x00\x00";

    /// A stand-in for the script an install whose step that puts the native program there did not
    /// run leaves in its place: the message lines of the one `--ignore-scripts` leaves (2.1.332).
    const PLACEHOLDER: &str = concat!(
        "echo \"Error: claude native binary not installed.\" >&2\n",
        "echo \"\" >&2\n",
        "echo \"Either postinstall did not run (--ignore-scripts, some pnpm configs)\" >&2\n",
        "echo \"or the platform-native optional dependency was not downloaded\" >&2\n",
        "echo \"(--omit=optional).\" >&2\n",
    );

    /// A package directory under `dir` holding `manifest` as its `package.json` and a program at
    /// each of `files` (relative to the package).
    fn package_with(dir: &Path, manifest: &str, files: &[&str]) -> PathBuf {
        let package = dir.join("node_modules/@anthropic-ai/claude-code");
        std::fs::create_dir_all(&package).unwrap();
        std::fs::write(package.join("package.json"), manifest).unwrap();
        for file in files {
            write_program(&package.join(file));
        }
        package
    }

    fn write_program(path: &Path) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, PROGRAM).unwrap();
    }

    /// The `package.json` of a release (2.1.x) whose `claude` command is the native program.
    const NATIVE_MANIFEST: &str = r#"{"name": "@anthropic-ai/claude-code", "version": "2.1.332",
        "bin": {"claude": "bin/claude.exe"}}"#;

    #[test]
    fn the_command_the_manifest_names_is_the_program_where_it_is_an_exe_that_exists() {
        let cases = [
            (NATIVE_MANIFEST, "bin/claude.exe"),
            (r#"{"bin": "bin/claude.exe"}"#, "bin/claude.exe"),
            // A path that starts at the package's own directory.
            (
                r#"{"bin": {"claude": "./bin/claude.exe"}}"#,
                "bin/claude.exe",
            ),
            // The extension is read in any case, whatever the file system.
            (r#"{"bin": {"claude": "bin/CLAUDE.EXE"}}"#, "bin/CLAUDE.EXE"),
        ];
        for (index, (manifest, command)) in cases.into_iter().enumerate() {
            let dir = ScratchDir::new(&format!("claude-command-program-{index}"));
            let package = package_with(&dir, manifest, &[command]);
            assert_eq!(
                command_program(&package),
                Some(package.join(command)),
                "{manifest}"
            );
        }
    }

    #[test]
    fn a_package_whose_claude_command_is_no_exe_that_exists_has_no_program() {
        let cases = [
            // An earlier release, whose command was a Node script.
            (r#"{"bin": {"claude": "cli.js"}}"#, "cli.js"),
            (r#"{"bin": "cli.js"}"#, "cli.js"),
            // An exe the manifest names that is not there.
            (NATIVE_MANIFEST, "bin/other.exe"),
            // No `claude` command among the commands, or none at all.
            (r#"{"bin": {"other": "bin/other.exe"}}"#, "bin/other.exe"),
            (r#"{"bin": {"claude": 7}}"#, "bin/claude.exe"),
            (r#"{"name": "@anthropic-ai/claude-code"}"#, "bin/claude.exe"),
            // A manifest that is no JSON object.
            ("{ not json", "bin/claude.exe"),
            (r#""bin/claude.exe""#, "bin/claude.exe"),
        ];
        for (index, (manifest, present)) in cases.into_iter().enumerate() {
            let dir = ScratchDir::new(&format!("claude-command-none-{index}"));
            let package = package_with(&dir, manifest, &[present]);
            assert_eq!(command_program(&package), None, "{manifest}");
        }
    }

    #[test]
    fn a_package_without_a_readable_manifest_or_whose_exe_is_a_directory_has_no_program() {
        let dir = ScratchDir::new("claude-command-unreadable");
        let package = dir.join("node_modules/@anthropic-ai/claude-code");
        std::fs::create_dir_all(package.join("bin")).unwrap();
        assert_eq!(command_program(&package), None, "no package.json");

        std::fs::create_dir_all(package.join("package.json")).unwrap();
        assert_eq!(
            command_program(&package),
            None,
            "package.json is a directory"
        );
        std::fs::remove_dir(package.join("package.json")).unwrap();

        std::fs::write(package.join("package.json"), NATIVE_MANIFEST).unwrap();
        std::fs::create_dir_all(package.join("bin/claude.exe")).unwrap();
        assert_eq!(command_program(&package), None, "claude.exe is a directory");
    }

    /// `npm install --ignore-scripts` leaves a script where the program goes, which no host
    /// starts as one.
    #[test]
    fn an_exe_that_is_no_program_is_not_started() {
        let dir = ScratchDir::new("claude-command-placeholder");
        let package = package_with(&dir, NATIVE_MANIFEST, &["bin/claude.exe"]);
        let exe = package.join("bin/claude.exe");
        assert_eq!(command_program(&package), Some(exe.clone()));

        for content in [PLACEHOLDER.as_bytes(), b"M", b""] {
            std::fs::write(&exe, content).unwrap();
            assert_eq!(command_program(&package), None, "{content:?}");
        }
    }

    /// A manifest's command is the package's own: a path out of it is not taken, though a
    /// program is there.
    #[test]
    fn a_command_outside_the_package_is_not_started() {
        let dir = ScratchDir::new("claude-command-outside");
        let elsewhere = dir.join("elsewhere/claude.exe");
        write_program(&elsewhere);
        // Beside the package, in its scope's directory, which `..` from the package reaches.
        write_program(&dir.join("node_modules/@anthropic-ai/outside/claude.exe"));
        let commands = [
            elsewhere.to_string_lossy().into_owned(),
            "../outside/claude.exe".to_string(),
        ];
        for command in commands {
            let manifest = serde_json::json!({"bin": {"claude": command}}).to_string();
            let package = package_with(&dir, &manifest, &["claude.exe"]);
            assert_eq!(command_program(&package), None, "{command}");
            // The package's own program is taken, so the refusal above is of the path.
            let inside = serde_json::json!({"bin": {"claude": "claude.exe"}}).to_string();
            std::fs::write(package.join("package.json"), inside).unwrap();
            assert_eq!(command_program(&package), Some(package.join("claude.exe")));
        }
    }

    #[test]
    fn a_binary_that_is_no_shim_has_no_program_to_start_in_its_place() {
        let dir = ScratchDir::new("claude-native-no-shim");
        // Beside a package that would be taken for the shim's, were it one.
        package_with(&dir, NATIVE_MANIFEST, &["bin/claude.exe"]);
        for name in ["claude.exe", "claude"] {
            let program = dir.join(name);
            write_program(&program);
            assert_eq!(of(&ResolvedBinary::new(program)), None, "{name}");
        }
    }

    /// The layout `npm install --global --prefix <prefix> @anthropic-ai/claude-code` leaves.
    #[cfg(windows)]
    fn npm_global_prefix(dir: &Path, manifest: &str, files: &[&str]) -> (PathBuf, PathBuf) {
        let prefix = dir.join("prefix");
        let package = package_with(&prefix, manifest, files);
        std::fs::write(
            prefix.join("claude.cmd"),
            "@\"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe\" %*\r\n",
        )
        .unwrap();
        std::fs::write(prefix.join("claude.ps1"), "").unwrap();
        std::fs::write(prefix.join("claude"), "").unwrap();
        (prefix, package)
    }

    #[cfg(windows)]
    #[test]
    fn npms_shim_is_replaced_by_the_program_its_package_ships() {
        let dir = ScratchDir::new("claude-native-npm");
        let (prefix, package) = npm_global_prefix(&dir, NATIVE_MANIFEST, &["bin/claude.exe"]);
        // What the package's postinstall also leaves, that is no `claude` command.
        write_program(
            &package.join("node_modules/@anthropic-ai/claude-code-win32-arm64/claude.exe"),
        );
        for shim in ["claude.cmd", "claude.ps1"] {
            let started = of(&ResolvedBinary::new(prefix.join(shim)))
                .unwrap_or_else(|| panic!("{shim} is replaced"));
            assert_eq!(
                started.program,
                package.join("bin").join("claude.exe"),
                "{shim}"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_shim_of_a_package_with_no_native_program_is_started_itself() {
        let dir = ScratchDir::new("claude-native-npm-script");
        // A release whose command was a Node script.
        let (prefix, _) = npm_global_prefix(
            &dir,
            r#"{"bin": {"claude": "cli.js"}}"#,
            &["cli.js", "bin/claude.exe"],
        );
        assert_eq!(of(&ResolvedBinary::new(prefix.join("claude.cmd"))), None);

        // A package whose program was never put there by its install step.
        let other = ScratchDir::new("claude-native-npm-no-program");
        let (prefix, _) = npm_global_prefix(&other, NATIVE_MANIFEST, &[]);
        assert_eq!(of(&ResolvedBinary::new(prefix.join("claude.cmd"))), None);

        // A package whose install step did not run, with its placeholder script in the program's
        // place.
        let ignored = ScratchDir::new("claude-native-npm-ignore-scripts");
        let (prefix, package) = npm_global_prefix(&ignored, NATIVE_MANIFEST, &[]);
        std::fs::create_dir_all(package.join("bin")).unwrap();
        std::fs::write(package.join("bin/claude.exe"), PLACEHOLDER).unwrap();
        assert_eq!(of(&ResolvedBinary::new(prefix.join("claude.cmd"))), None);
    }

    #[cfg(windows)]
    #[test]
    fn a_script_shim_whose_package_is_found_nowhere_is_started_itself() {
        let dir = ScratchDir::new("claude-native-unresolved");
        std::fs::write(dir.join("claude.cmd"), "@echo off\r\n").unwrap();
        assert_eq!(of(&ResolvedBinary::new(dir.join("claude.cmd"))), None);
    }
}
