//! The commands the host runs: those the app sends a POSIX machine (`RemoteCommands.swift` and
//! `AuthorizedKeys.swift` in `OctoboardTransport/`), matched whole. Anything else is refused.

use std::path::Path;

/// The shell probe.
const PROBE: &str = "echo %OS% $env:OS";

/// The app's script that adds a line to the authorized keys, `{body}` and `{line}` standing for its values.
const ADD: &str = include_str!("add-key.sh");
/// The app's script that takes a key's line out.
const REMOVE: &str = include_str!("remove-key.sh");

#[derive(Debug, PartialEq)]
pub enum Run {
    /// The host's `octoboardd` with these arguments.
    Octoboardd(&'static [&'static str]),
    /// A script for `sh -c`.
    Shell(String),
    /// A place `octoboardd` is looked for and is not.
    Missing,
    Refused,
}

impl Run {
    /// What the log says of it: no key and no script.
    pub fn label(&self) -> String {
        match self {
            Self::Octoboardd(arguments) => format!("octoboardd {}", arguments.join(" ")),
            Self::Shell(script) if script == PROBE => "shell probe".to_owned(),
            Self::Shell(_) => "authorized keys change".to_owned(),
            Self::Missing => "octoboardd looked for elsewhere".to_owned(),
            Self::Refused => "refused".to_owned(),
        }
    }
}

/// What `command` runs on the host whose user's home is `home` and whose daemon is `octoboardd`.
pub fn allowed(command: &str, home: &Path, octoboardd: &Path) -> Run {
    if command == PROBE {
        return Run::Shell(PROBE.to_owned());
    }
    if let Some(script) = command.strip_prefix("sh -c ").and_then(unquoted) {
        return if is_key_change(&script) {
            Run::Shell(script)
        } else {
            Run::Refused
        };
    }
    let known: [(&str, &'static [&'static str]); 3] = [
        (" address --json", &["address", "--json"]),
        (" proxy", &["proxy"]),
        (" start", &["start"]),
    ];
    for (suffix, arguments) in known {
        let Some(word) = command.strip_suffix(suffix) else {
            continue;
        };
        let path = match word.strip_prefix("\"$HOME\"/") {
            Some(rest) => unquoted(rest).map(|rest| home.join(rest)),
            None => unquoted(word).map(Into::into),
        };
        return match path {
            None => Run::Refused,
            Some(path) if path == octoboardd => Run::Octoboardd(arguments),
            Some(path) if path.ends_with("octoboardd") => Run::Missing,
            Some(_) => Run::Refused,
        };
    }
    Run::Refused
}

/// The text of `word`, one single-quoted POSIX word (a quote in it written `'\''`).
fn unquoted(word: &str) -> Option<String> {
    let inner = word.strip_prefix('\'')?.strip_suffix('\'')?;
    let parts: Vec<&str> = inner.split(r"'\''").collect();
    (!parts.iter().any(|part| part.contains('\''))).then(|| parts.join("'"))
}

/// Whether `script` is one of the app's two changes to the authorized keys, for an Ed25519 key.
fn is_key_change(script: &str) -> bool {
    let between = |from: &str, to: &str| {
        let rest = &script[script.find(from)? + from.len()..];
        Some(&rest[..rest.find(to)?])
    };
    let Some(body) = between("grep -a -qF -- '", "'") else {
        return false;
    };
    let is_body = !body.is_empty()
        && body
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "+/=".contains(c));
    if !is_body {
        return false;
    }
    if script == REMOVE.replace("{body}", body) {
        return true;
    }
    let Some(line) = between("printf '%s\\n' '", "' >>") else {
        return false;
    };
    line.starts_with(&format!("ssh-ed25519 {body} "))
        && !line.contains(['\'', '\n'])
        && script == ADD.replace("{body}", body).replace("{line}", line)
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: &str = "/scratch/home";

    fn run(command: &str) -> Run {
        allowed(
            command,
            Path::new(HOME),
            &Path::new(HOME).join(".local/bin/octoboardd"),
        )
    }

    fn quoted(script: &str) -> String {
        format!("sh -c '{}'", script.replace('\'', r"'\''"))
    }

    #[test]
    fn the_home_s_octoboardd_runs_only_as_the_app_runs_it() {
        for word in [
            "\"$HOME\"/'.local/bin/octoboardd'",
            "'/scratch/home/.local/bin/octoboardd'",
        ] {
            assert_eq!(run(&format!("{word} proxy")), Run::Octoboardd(&["proxy"]));
            assert_eq!(run(&format!("{word} start")), Run::Octoboardd(&["start"]));
            assert_eq!(
                run(&format!("{word} address --json")),
                Run::Octoboardd(&["address", "--json"])
            );
            assert_eq!(run(&format!("{word} stop --force")), Run::Refused);
        }
    }

    #[test]
    fn the_other_places_hold_no_octoboardd() {
        assert_eq!(run("'octoboardd' address --json"), Run::Missing);
        assert_eq!(run("'/usr/local/bin/octoboardd' proxy"), Run::Missing);
    }

    #[test]
    fn anything_else_is_refused() {
        for command in [
            "",
            "ls",
            "sh -c 'ls'",
            "'/bin/sh' proxy",
            "'octoboardd'; ls; 'octoboardd' proxy",
            "'/scratch/home/.local/bin/octoboardd' address --json; ls",
        ] {
            assert_eq!(run(command), Run::Refused, "{command}");
        }
    }

    #[test]
    fn only_the_app_s_own_key_scripts_run() {
        let add = ADD
            .replace("{body}", "AAAA+/b=")
            .replace("{line}", "ssh-ed25519 AAAA+/b= Octoboard on a phone");
        let remove = REMOVE.replace("{body}", "AAAA+/b=");
        assert_eq!(run(&quoted(&add)), Run::Shell(add.clone()));
        assert_eq!(run(&quoted(&remove)), Run::Shell(remove.clone()));
        assert_eq!(run(&quoted(&format!("{add}ls\n"))), Run::Refused);
        assert_eq!(
            run(&quoted(&remove.replace("AAAA+/b=", "$(ls)"))),
            Run::Refused
        );
    }
}
