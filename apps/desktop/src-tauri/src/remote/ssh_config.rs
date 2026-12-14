//! What the user's OpenSSH client configuration (`~/.ssh/config`) says about a host, for the SSH
//! connection of a saved remote daemon: the `Host` blocks whose patterns match the name the entry
//! gives (wildcards, negation, `Include`d files; `Match` blocks are ignored), where the first value
//! of a keyword wins, as in `ssh`. Only what the connection uses is read: `HostName`, `User`,
//! `Port`, `IdentityFile`, `IdentityAgent` and `IdentitiesOnly`; `ProxyJump` and `ProxyCommand`
//! are noticed (the first of either wins, `none` included) so that a host reached through one is
//! refused rather than connected to directly.

use std::path::{Path, PathBuf};

use super::entries::Entry;

/// How deep `Include` may nest before a file is left unread, as a loop of includes ends.
const INCLUDE_DEPTH: usize = 16;

/// The port `ssh` uses where nothing names one. The Remote devices form's placeholder for a blank
/// port is this too (`DEFAULT_SSH_PORT`, which a test of the UI reads from here).
pub const DEFAULT_PORT: u16 = 22;

/// What the entry's SSH destination comes to once the configuration has been applied.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resolved {
    /// The name or address connected to: the entry's host, or its `HostName`.
    pub hostname: String,
    pub port: u16,
    pub user: String,
    /// The `IdentityFile` values, in order, with their `%` tokens expanded and `~` left in place.
    pub identity_files: Vec<String>,
    /// The `IdentityAgent` value as written, `None` where the host sets none.
    pub identity_agent: Option<String>,
    pub identities_only: bool,
}

/// Why a destination could not be worked out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Unresolved {
    /// The host is reached through `keyword` (`ProxyJump` or `ProxyCommand`), which is not
    /// supported: it is not connected to directly, which would reach another machine.
    Unsupported { host: String, keyword: &'static str },
    /// No user is given anywhere, and the local user name, which `ssh` then uses, is not known.
    UserUnknown,
}

impl std::fmt::Display for Unresolved {
    /// The English text, for a log or a detail line.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unsupported { host, keyword } => write!(
                f,
                "{host} is set up with {keyword} in ~/.ssh/config, which is not supported"
            ),
            Self::UserUnknown => {
                write!(f, "no user is given and the local user name is not known")
            }
        }
    }
}

/// The keywords' first values, as read from the blocks that apply.
#[derive(Default)]
struct Found {
    hostname: Option<String>,
    user: Option<String>,
    port: Option<u16>,
    identity_files: Vec<String>,
    identity_agent: Option<String>,
    identities_only: Option<bool>,
    /// What the first `ProxyJump` or `ProxyCommand` of either keyword says: the keyword that sets
    /// a proxy, or `None` inside for `none`, which means a direct connection.
    proxy: Option<Option<&'static str>>,
}

/// The name the local user signs in as, which `ssh` uses where nothing names another.
pub fn local_user() -> Option<String> {
    ["USER", "USERNAME", "LOGNAME"]
        .iter()
        .find_map(|name| std::env::var(name).ok().filter(|value| !value.is_empty()))
}

/// The destination of `entry` as its host's blocks in `~/.ssh/config` say (`home` is the home
/// directory whose `.ssh/config` is read, none for no configuration), `entry`'s own user and port
/// winning over them.
pub fn resolve_entry(home: Option<&Path>, entry: &Entry) -> Result<Resolved, Unresolved> {
    resolve(home, &entry.host, &entry.user, entry.port)
}

/// The user `entry` signs in as, for the owner to read: its own, or where it leaves the user to the
/// configuration, the one that resolves to (the entry's own blank where nothing does).
pub fn user_of(home: Option<&Path>, entry: &Entry) -> String {
    if !entry.user.is_empty() {
        return entry.user.clone();
    }
    resolve_entry(home, entry)
        .map(|resolved| resolved.user)
        .unwrap_or_default()
}

/// [`resolve_entry`] with the home directory, whose `.ssh/config` is read, given: `user` is blank
/// and `port` is `None` where the entry leaves them to the configuration, then to the local login
/// name and 22.
pub fn resolve(
    home: Option<&Path>,
    host: &str,
    user: &str,
    port: Option<u16>,
) -> Result<Resolved, Unresolved> {
    let mut found = Found::default();
    if let Some(home) = home {
        let ssh_dir = home.join(".ssh");
        let mut reading = Reading {
            host,
            home,
            ssh_dir: &ssh_dir,
            found: &mut found,
        };
        reading.file(&ssh_dir.join("config"), true, 0);
    }
    if let Some(Some(keyword)) = found.proxy {
        return Err(Unresolved::Unsupported {
            host: host.to_owned(),
            keyword,
        });
    }
    let hostname = match &found.hostname {
        Some(name) => expand_tokens(name, &[('h', host)]),
        None => host.to_owned(),
    };
    let user = if !user.is_empty() {
        user.to_owned()
    } else {
        found
            .user
            .clone()
            .or_else(local_user)
            .ok_or(Unresolved::UserUnknown)?
    };
    let port = port.or(found.port).unwrap_or(DEFAULT_PORT);
    let local = local_user().unwrap_or_default();
    let home_text = home
        .map(|home| home.display().to_string())
        .unwrap_or_default();
    let port_text = port.to_string();
    let tokens = [
        ('h', hostname.as_str()),
        ('r', user.as_str()),
        ('u', local.as_str()),
        ('d', home_text.as_str()),
        ('p', port_text.as_str()),
    ];
    Ok(Resolved {
        identity_files: found
            .identity_files
            .iter()
            .map(|file| expand_tokens(file, &tokens))
            .collect(),
        identity_agent: found
            .identity_agent
            .as_deref()
            .map(|agent| expand_tokens(agent, &tokens)),
        identities_only: found.identities_only.unwrap_or(false),
        hostname,
        port,
        user,
    })
}

/// A configuration being read for `host`, into `found`.
struct Reading<'a> {
    host: &'a str,
    home: &'a Path,
    /// Where an `Include` with a relative path looks.
    ssh_dir: &'a Path,
    found: &'a mut Found,
}

impl Reading<'_> {
    /// Reads the file at `path`, whose lines apply while `active`; a file that cannot be read is
    /// left out, as `ssh` does with an include it cannot open.
    fn file(&mut self, path: &Path, mut active: bool, depth: usize) {
        if depth > INCLUDE_DEPTH {
            return;
        }
        let Ok(text) = std::fs::read_to_string(path) else {
            return;
        };
        for line in text.lines() {
            let Some((keyword, values)) = split_line(line) else {
                continue;
            };
            match keyword.as_str() {
                "host" => active = host_matches(&values, self.host),
                "match" => active = false,
                _ if !active => {}
                "include" => {
                    for pattern in &values {
                        for included in self.included(pattern) {
                            self.file(&included, true, depth + 1);
                        }
                    }
                }
                _ => self.keyword(&keyword, &values),
            }
        }
    }

    /// Takes one keyword of an applying block: the first value of one wins, but for the identity
    /// files, which all count.
    fn keyword(&mut self, keyword: &str, values: &[String]) {
        let Some(value) = values.first() else {
            return;
        };
        let found = &mut *self.found;
        match keyword {
            "hostname" => {
                found.hostname.get_or_insert_with(|| value.clone());
            }
            "user" => {
                found.user.get_or_insert_with(|| value.clone());
            }
            "port" => {
                if found.port.is_none() {
                    found.port = value.parse().ok().filter(|port| *port != 0);
                }
            }
            "identityfile" => {
                if !value.eq_ignore_ascii_case("none") {
                    found.identity_files.push(value.clone());
                }
            }
            "identityagent" => {
                found.identity_agent.get_or_insert_with(|| value.clone());
            }
            "identitiesonly" => {
                found.identities_only.get_or_insert_with(|| is_yes(value));
            }
            // The first of either keyword wins, `none` among them.
            "proxyjump" | "proxycommand" if found.proxy.is_none() => {
                found.proxy = Some(if value.eq_ignore_ascii_case("none") {
                    None
                } else if keyword == "proxyjump" {
                    Some("ProxyJump")
                } else {
                    Some("ProxyCommand")
                });
            }
            _ => {}
        }
    }

    /// The files an `Include` of `pattern` names, in name order; the last part of the path may hold
    /// wildcards.
    fn included(&self, pattern: &str) -> Vec<PathBuf> {
        let path = match pattern.strip_prefix("~/") {
            Some(rest) => self.home.join(rest),
            None if Path::new(pattern).is_absolute() => PathBuf::from(pattern),
            None => self.ssh_dir.join(pattern),
        };
        let (Some(dir), Some(name)) = (path.parent(), path.file_name().and_then(|n| n.to_str()))
        else {
            return Vec::new();
        };
        if !name.contains(['*', '?']) {
            return vec![path];
        }
        let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|entry| {
                entry
                    .file_name()
                    .to_str()
                    .is_some_and(|file| wildcard_matches(name, file))
            })
            .map(|entry| entry.path())
            .filter(|path| path.is_file())
            .collect();
        files.sort();
        files
    }
}

/// A line's keyword, lower-cased, and its values, or `None` for a blank or comment line. A keyword
/// and its values are separated by blanks or by `=`, and a value may be double-quoted.
fn split_line(line: &str) -> Option<(String, Vec<String>)> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') {
        return None;
    }
    let end = line
        .find(|c: char| c.is_whitespace() || c == '=')
        .unwrap_or(line.len());
    let (keyword, rest) = line.split_at(end);
    let rest = rest
        .trim_start()
        .strip_prefix('=')
        .unwrap_or(rest)
        .trim_start();
    Some((keyword.to_ascii_lowercase(), values_of(rest)))
}

/// The blank-separated values of `text`, a double-quoted one kept whole; a `#` that starts a value
/// begins a comment.
fn values_of(text: &str) -> Vec<String> {
    let mut values = Vec::new();
    let mut chars = text.chars().peekable();
    while let Some(&c) = chars.peek() {
        if c.is_whitespace() {
            chars.next();
            continue;
        }
        if c == '#' {
            break;
        }
        let mut value = String::new();
        let mut quoted = false;
        while let Some(&c) = chars.peek() {
            if c == '"' {
                quoted = !quoted;
            } else if c.is_whitespace() && !quoted {
                break;
            } else {
                value.push(c);
            }
            chars.next();
        }
        values.push(value);
    }
    values
}

/// Whether the patterns of a `Host` line take `host`: one of them matches it and none of the
/// negated (`!`) ones does.
fn host_matches(patterns: &[String], host: &str) -> bool {
    let mut matched = false;
    for pattern in patterns {
        match pattern.strip_prefix('!') {
            Some(negated) if wildcard_matches(negated, host) => return false,
            Some(_) => {}
            None => matched |= wildcard_matches(pattern, host),
        }
    }
    matched
}

/// Whether `text` fits `pattern`, whose `*` stands for any run of characters and `?` for one,
/// ignoring case as host names are.
fn wildcard_matches(pattern: &str, text: &str) -> bool {
    let pattern: Vec<char> = pattern.to_lowercase().chars().collect();
    let text: Vec<char> = text.to_lowercase().chars().collect();
    let (mut p, mut t) = (0, 0);
    let mut star: Option<(usize, usize)> = None;
    while t < text.len() {
        if p < pattern.len() && (pattern[p] == '?' || pattern[p] == text[t]) {
            p += 1;
            t += 1;
        } else if p < pattern.len() && pattern[p] == '*' {
            star = Some((p, t));
            p += 1;
        } else if let Some((star_p, star_t)) = star {
            p = star_p + 1;
            t = star_t + 1;
            star = Some((star_p, star_t + 1));
        } else {
            return false;
        }
    }
    pattern[p..].iter().all(|c| *c == '*')
}

fn is_yes(value: &str) -> bool {
    value.eq_ignore_ascii_case("yes") || value.eq_ignore_ascii_case("true")
}

/// `text` with each `%` and a letter of `tokens` replaced by that token's value, and `%%` by `%`; any
/// other `%` is left as it is.
fn expand_tokens(text: &str, tokens: &[(char, &str)]) -> String {
    let mut out = String::new();
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c != '%' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('%') => out.push('%'),
            Some(letter) => match tokens.iter().find(|(token, _)| *token == letter) {
                Some((_, value)) => out.push_str(value),
                None => {
                    out.push('%');
                    out.push(letter);
                }
            },
            None => out.push('%'),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config_dir::test_support::Scratch;

    /// A home directory whose `.ssh/config` holds `config`, with `extra` files beside it.
    fn home_with(name: &str, config: &str, extra: &[(&str, &str)]) -> Scratch {
        let home = Scratch::new("remote-ssh-config", name);
        let ssh = home.0.join(".ssh");
        std::fs::create_dir_all(&ssh).unwrap();
        std::fs::write(ssh.join("config"), config).unwrap();
        for (file, body) in extra {
            std::fs::write(ssh.join(file), body).unwrap();
        }
        home
    }

    fn resolved(home: &Scratch, host: &str, user: &str, port: Option<u16>) -> Resolved {
        resolve(Some(&home.0), host, user, port).unwrap()
    }

    #[test]
    fn wildcards_match_whole_names_in_any_case() {
        assert!(wildcard_matches("*", "anything"));
        assert!(wildcard_matches("web-?.example.com", "WEB-1.example.com"));
        assert!(wildcard_matches("*.example.com", "a.b.example.com"));
        assert!(!wildcard_matches("*.example.com", "example.org"));
        assert!(!wildcard_matches("web-?", "web-12"));
        assert!(wildcard_matches("a*b*c", "aXXbYYc"));
        assert!(!wildcard_matches("a*b*c", "aXXbYY"));
    }

    #[test]
    fn a_negated_pattern_takes_its_hosts_out_of_the_block() {
        let patterns = |text: &str| values_of(text);
        assert!(host_matches(
            &patterns("*.example.com !db.example.com"),
            "web.example.com"
        ));
        assert!(!host_matches(
            &patterns("*.example.com !db.example.com"),
            "db.example.com"
        ));
        assert!(!host_matches(&patterns("!db"), "web"));
    }

    #[test]
    fn an_alias_gives_its_host_name_user_and_port_where_the_entry_leaves_them_blank() {
        let home = home_with(
            "alias",
            "Host myserver\n  HostName 10.1.2.3\n  User deploy\n  Port 2200\n",
            &[],
        );
        let found = resolved(&home, "myserver", "", None);
        assert_eq!(
            (found.hostname.as_str(), found.user.as_str(), found.port),
            ("10.1.2.3", "deploy", 2200)
        );
        let own = resolved(&home, "myserver", "me", Some(22));
        assert_eq!((own.user.as_str(), own.port), ("me", 22));
        assert_eq!(own.hostname, "10.1.2.3");
    }

    #[test]
    fn the_first_value_of_a_keyword_wins_and_every_identity_file_counts() {
        let home = home_with(
            "first",
            "Host box\n  User one\n  IdentityFile ~/.ssh/a\nHost *\n  User two\n  Port 2222\n  IdentityFile ~/.ssh/b\n  IdentitiesOnly yes\n",
            &[],
        );
        let found = resolved(&home, "box", "", None);
        assert_eq!((found.user.as_str(), found.port), ("one", 2222));
        assert_eq!(found.identity_files, ["~/.ssh/a", "~/.ssh/b"]);
        assert!(found.identities_only);
    }

    #[test]
    fn a_host_no_block_names_is_connected_to_as_the_entry_says() {
        let home = home_with("plain", "Host other\n  HostName elsewhere\n", &[]);
        let found = resolved(&home, "example.com", "me", None);
        assert_eq!(
            (found.hostname.as_str(), found.user.as_str(), found.port),
            ("example.com", "me", 22)
        );
        let none = resolve(None, "example.com", "me", None).unwrap();
        assert_eq!(none.hostname, "example.com");
    }

    #[test]
    fn match_blocks_are_ignored_and_a_host_line_ends_one() {
        let home = home_with(
            "match",
            "Match host box\n  User wrong\nHost box\n  User right\n",
            &[],
        );
        assert_eq!(resolved(&home, "box", "", None).user, "right");
    }

    #[test]
    fn included_files_apply_where_the_include_stands() {
        let home = home_with(
            "include",
            "Include conf.d-*\nHost box\n  User main\n",
            &[
                (
                    "conf.d-a",
                    "Host box\n  HostName from-include\n  User included\n",
                ),
                ("conf.d-b", "Host elsewhere\n  HostName no\n"),
            ],
        );
        let found = resolved(&home, "box", "", None);
        assert_eq!(
            (found.hostname.as_str(), found.user.as_str()),
            ("from-include", "included")
        );
    }

    #[test]
    fn keywords_may_be_cased_any_way_joined_by_an_equals_sign_and_quoted() {
        let home = home_with(
            "syntax",
            "# a comment\nhost  box\n  hostname=\"my host\"\n  USER = me # trailing\n\tIdentityAgent \"~/agent sock\"\n",
            &[],
        );
        let found = resolved(&home, "box", "", None);
        assert_eq!(found.hostname, "my host");
        assert_eq!(found.user, "me");
        assert_eq!(found.identity_agent.as_deref(), Some("~/agent sock"));
    }

    #[test]
    fn tokens_in_a_host_name_and_an_identity_file_are_expanded() {
        let home = home_with(
            "tokens",
            "Host box\n  HostName %h.internal\n  User me\n  IdentityFile ~/.ssh/%r-%h\n",
            &[],
        );
        let found = resolved(&home, "box", "", None);
        assert_eq!(found.hostname, "box.internal");
        assert_eq!(found.identity_files, ["~/.ssh/me-box.internal"]);
    }

    #[test]
    fn a_host_reached_through_a_proxy_is_refused() {
        let jump = home_with("jump", "Host box\n  ProxyJump bastion\n", &[]);
        let refused = resolve(Some(&jump.0), "box", "me", None).unwrap_err();
        assert_eq!(
            refused,
            Unresolved::Unsupported {
                host: "box".into(),
                keyword: "ProxyJump"
            }
        );
        let command = home_with("command", "Host *\n  ProxyCommand nc %h %p\n", &[]);
        assert!(matches!(
            resolve(Some(&command.0), "box", "me", None),
            Err(Unresolved::Unsupported {
                keyword: "ProxyCommand",
                ..
            })
        ));
        let none = home_with("none", "Host box\n  ProxyJump none\n", &[]);
        assert!(resolve(Some(&none.0), "box", "me", None).is_ok());
    }

    #[test]
    fn the_first_proxy_setting_of_either_keyword_wins_none_included() {
        // A `none` that comes first means a direct connection, whatever a later block sets.
        let direct = home_with(
            "proxy-none-first",
            "Host x\n  ProxyCommand none\nHost *\n  ProxyCommand nc %h %p\n  ProxyJump bastion\n",
            &[],
        );
        assert!(resolve(Some(&direct.0), "x", "me", None).is_ok());
        // The first setting wins across the two keywords: a later `ProxyCommand none` does not
        // undo an earlier `ProxyJump`.
        let proxied = home_with(
            "proxy-jump-first",
            "Host x\n  ProxyJump bastion\n  ProxyCommand none\n",
            &[],
        );
        assert!(matches!(
            resolve(Some(&proxied.0), "x", "me", None),
            Err(Unresolved::Unsupported {
                keyword: "ProxyJump",
                ..
            })
        ));
    }

    #[test]
    fn an_include_loop_ends() {
        let home = home_with("loop", "Include config\nHost box\n  User me\n", &[]);
        assert_eq!(resolved(&home, "box", "", None).user, "me");
    }

    #[test]
    fn a_block_that_does_not_name_the_host_leaves_its_proxy_and_agent_out() {
        let home = home_with(
            "other-block",
            "Host other\n  ProxyJump bastion\n  IdentityAgent none\n  Port 99\nHost box\n  HostName real\n",
            &[],
        );
        let found = resolved(&home, "box", "me", None);
        assert_eq!((found.hostname.as_str(), found.port), ("real", 22));
        assert_eq!(found.identity_agent, None);
    }

    #[test]
    fn a_host_line_with_several_patterns_names_each_of_them_in_any_case() {
        let home = home_with("several", "Host ALPHA beta\n  Port 2201\n", &[]);
        assert_eq!(resolved(&home, "alpha", "me", None).port, 2201);
        assert_eq!(resolved(&home, "BETA", "me", None).port, 2201);
        assert_eq!(resolved(&home, "gamma", "me", None).port, 22);
    }

    #[test]
    fn a_user_left_blank_is_the_local_login_name_where_the_configuration_names_none() {
        let home = home_with("local-user", "Host other\n  User someone\n", &[]);
        match local_user() {
            Some(name) => assert_eq!(resolved(&home, "box", "", None).user, name),
            None => assert!(resolve(Some(&home.0), "box", "", None).is_err()),
        }
    }

    #[test]
    fn an_include_may_name_a_path_under_home_or_an_absolute_one_and_a_missing_file_is_passed_over()
    {
        let home = home_with(
            "include-paths",
            "Include missing-file\nInclude ~/shared-config\nHost box\n  User main\n",
            &[],
        );
        let absolute = home.0.join("absolute-config");
        std::fs::write(&absolute, "Host box\n  Port 2300\n").unwrap();
        std::fs::write(
            home.0.join("shared-config"),
            "Host box\n  HostName shared\n",
        )
        .unwrap();
        let config = home.0.join(".ssh").join("config");
        let text = std::fs::read_to_string(&config).unwrap();
        std::fs::write(&config, format!("Include {}\n{text}", absolute.display())).unwrap();
        let found = resolved(&home, "box", "", None);
        assert_eq!(
            (found.hostname.as_str(), found.user.as_str(), found.port),
            ("shared", "main", 2300)
        );
    }

    #[test]
    fn an_include_inside_a_block_that_does_not_name_the_host_is_not_read() {
        let home = home_with(
            "include-inactive",
            "Host other\n  Include extra\nHost box\n  User main\n",
            &[("extra", "Port 2400\nUser extra\n")],
        );
        let found = resolved(&home, "box", "", None);
        assert_eq!((found.user.as_str(), found.port), ("main", 22));
    }

    #[test]
    fn a_home_with_no_configuration_file_leaves_the_entry_as_it_is() {
        let home = Scratch::new("remote-ssh-config", "no-file");
        std::fs::create_dir_all(&home.0).unwrap();
        let found = resolved(&home, "box", "me", Some(2022));
        assert_eq!(
            (found.hostname.as_str(), found.user.as_str(), found.port),
            ("box", "me", 2022)
        );
        assert!(found.identity_files.is_empty());
        assert_eq!(found.identity_agent, None);
        assert!(!found.identities_only);
    }

    #[test]
    fn the_home_token_and_a_doubled_percent_are_expanded_in_the_agent_and_the_identity_files() {
        let home = home_with(
            "home-token",
            "Host box\n  IdentityAgent %d/agent.sock\n  IdentityFile %d/.ssh/100%%\n",
            &[],
        );
        let found = resolved(&home, "box", "me", None);
        let base = home.0.display().to_string();
        assert_eq!(
            found.identity_agent.as_deref(),
            Some(format!("{base}/agent.sock").as_str())
        );
        assert_eq!(found.identity_files, [format!("{base}/.ssh/100%")]);
    }

    #[test]
    fn the_first_agent_wins_and_none_is_handed_on_as_written() {
        let home = home_with(
            "agent",
            "Host box\n  IdentityAgent none\nHost *\n  IdentityAgent ~/other.sock\n",
            &[],
        );
        assert_eq!(
            resolved(&home, "box", "me", None).identity_agent.as_deref(),
            Some("none")
        );
    }
}
