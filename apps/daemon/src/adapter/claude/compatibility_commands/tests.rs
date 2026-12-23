use std::collections::HashMap;
use std::path::PathBuf;

use super::*;
use crate::test_support::ScratchDir;

struct World {
    scratch: ScratchDir,
    env: HashMap<String, String>,
    project: PathBuf,
}

fn world(name: &str) -> World {
    let scratch = ScratchDir::new(name);
    let project = scratch.join("home/project");
    std::fs::create_dir_all(project.join(".git")).unwrap();
    let home = scratch.join("home").to_string_lossy().into_owned();
    World {
        env: HashMap::from([("HOME".to_string(), home)]),
        scratch,
        project,
    }
}

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

impl World {
    fn user(&self, path: &str) -> PathBuf {
        self.scratch.join("home/.claude").join(path)
    }

    fn own(&self, path: &str) -> PathBuf {
        self.project.join(".claude").join(path)
    }

    fn found(&self) -> Vec<FoundCommand> {
        let places = Places::of_default_account(&self.env, &self.project);
        found(&places, &mut walk_budget(), &self.project)
    }

    /// The commands of the library's plugin `kit`, made of `files`.
    fn kit(&self, files: &[(&str, &str)]) -> Vec<FoundCommand> {
        let dir = self.scratch.join("library/kit");
        for (path, text) in files {
            write(&dir.join(path), text);
        }
        let (name, package) = ("kit".to_string(), "kit-package".to_string());
        of_plugin(&PluginDir { name, package, dir }, &self.project)
    }
}

fn names(found: &[FoundCommand]) -> Vec<&str> {
    found.iter().map(|command| command.name.as_str()).collect()
}

/// The user's come before the project's, one of a taken name is described too, and each goes by its
/// path below `commands`, whatever name its front matter states.
#[test]
fn commands_are_named_by_their_path_and_come_in_the_order_that_decides() {
    let w = world("claude-commands-order");
    write(&w.user("commands/ship.md"), "---\nname: other\n---\nUser.");
    write(&w.own("commands/ship.md"), "Project.");
    write(&w.own("commands/web/ui/check.md"), "# Check it\n\nNow.");
    write(&w.own("commands/notes.txt"), "no command");
    let found = w.found();
    assert_eq!(names(&found), ["ship", "ship", "web:ui:check"]);
    assert_eq!(found[0].text, "User.");
    assert_eq!(found[0].level, ConfigLevel::User);
    assert_eq!(found[1].level, ConfigLevel::Project);
    // Without a description, the first line that says something.
    assert_eq!(found[2].description.as_deref(), Some("Check it"));
}

/// A directory with a `SKILL.md` below `commands` is one command, of the directory's name.
#[test]
fn a_directory_with_a_skill_file_is_one_command() {
    let w = world("claude-commands-skill-file");
    write(&w.own("commands/tools/kit/SKILL.md"), "Do it.");
    write(&w.own("commands/tools/kit/more.md"), "part of it");
    write(&w.own("commands/tools/other.md"), "Other.");
    let found = w.found();
    assert_eq!(names(&found), ["tools:other", "tools:kit"]);
    let (base, body) = found[1].text.split_once("\n\n").unwrap();
    let dir = base.strip_prefix("Base directory for this skill: ");
    assert!(Path::new(dir.unwrap()).ends_with("commands/tools/kit"));
    assert_eq!(body, "Do it.");
    // What it says itself, not where it lies.
    assert_eq!(found[1].description.as_deref(), Some("Do it."));
}

/// One that is turned off, or that is not the user's to run, is not offered.
#[test]
fn a_command_turned_off_or_not_for_the_user_is_not_offered() {
    let w = world("claude-commands-off");
    write(&w.own("commands/off.md"), "Off.");
    write(
        &w.own("commands/hidden.md"),
        "---\nuser-invocable: false\n---\nHidden.",
    );
    write(&w.own("commands/on.md"), "On.");
    write(
        &w.user("settings.json"),
        r#"{"skillOverrides": {"off": "off"}}"#,
    );
    assert_eq!(names(&w.found()), ["on"]);
}

/// What relies on Claude Code itself is told; fields that only grant or prefer, and references to
/// files, are no reason.
#[test]
fn what_a_command_relies_on_is_told() {
    let w = world("claude-commands-hindrance");
    write(&w.own("commands/a.md"), "Now: !`date`");
    write(
        &w.own("commands/b.md"),
        "---\nhooks:\n  Stop:\n    - x\n---\nB.",
    );
    write(
        &w.own("commands/c.md"),
        "---\nallowed-tools: Bash(git:*)\nmodel: opus\n---\nSee @a.md",
    );
    let told: Vec<_> = w.found().iter().map(|it| it.hindrance).collect();
    assert_eq!(
        told,
        [
            Some(Hindrance::RunsCommands),
            Some(Hindrance::OwnHooks),
            None
        ]
    );
}

#[cfg(unix)]
#[test]
fn a_projects_command_that_leads_out_of_it_is_told_of() {
    let w = world("claude-commands-outside");
    write(&w.scratch.join("elsewhere/x.md"), "X.");
    std::fs::create_dir_all(w.own("commands")).unwrap();
    std::os::unix::fs::symlink(w.scratch.join("elsewhere/x.md"), w.own("commands/x.md")).unwrap();
    let found = w.found();
    assert_eq!(names(&found), ["x"]);
    assert_eq!(found[0].hindrance, Some(Hindrance::OutsideProject));
}

/// A directory below a project's `commands` that leads out of the project is not entered and told of
/// once, after the commands there are; one that cannot be taken as text is told of in its place.
#[cfg(unix)]
#[test]
fn a_directory_leading_out_is_told_of_once_and_an_unreadable_command_too() {
    let w = world("claude-commands-outside-dir");
    write(&w.scratch.join("elsewhere/x.md"), "X.");
    write(&w.scratch.join("elsewhere/y.md"), "Y.");
    write(&w.own("commands/web/ok.md"), "Ok.");
    let link = w.own("commands/web/far");
    std::os::unix::fs::symlink(w.scratch.join("elsewhere"), link).unwrap();
    std::fs::write(w.own("commands/bytes.md"), [0xff, 0xfe]).unwrap();
    let found = w.found();
    let seen: Vec<_> = found
        .iter()
        .map(|it| (it.name.as_str(), it.hindrance))
        .collect();
    assert_eq!(
        seen,
        [
            ("bytes", Some(Hindrance::Unreadable)),
            ("web:ok", None),
            ("web:far", Some(Hindrance::OutsideProject)),
        ]
    );
}

/// A plugin's go by the plugin's name and hold the plugin's directory where they name it.
#[test]
fn a_plugins_commands_bear_its_name_and_know_its_directory() {
    let w = world("claude-commands-plugin");
    let found = w.kit(&[
        ("commands/go.md", "Run ${CLAUDE_PLUGIN_ROOT}/go.sh"),
        ("commands/a/b.md", "B in ${CLAUDE_PROJECT_DIR}."),
    ]);
    assert_eq!(names(&found), ["kit:go", "kit:a:b"]);
    let root = w.scratch.join("library/kit");
    assert_eq!(found[0].text, format!("Run {}/go.sh", root.display()));
    assert_eq!(found[1].text, format!("B in {}.", w.project.display()));
}

/// The paths a manifest names take the place of `commands/`, a directory's files named from it.
#[test]
fn a_manifest_may_name_other_places() {
    let w = world("claude-commands-manifest-paths");
    let manifest = r#"{"name": "kit", "commands": ["./extra/", "./one.md", "../out.md"]}"#;
    write(&w.scratch.join("library/out.md"), "Out.");
    let found = w.kit(&[
        (".claude-plugin/plugin.json", manifest),
        ("commands/ignored.md", "I."),
        ("extra/e.md", "E."),
        ("extra/s/f.md", "F."),
        ("one.md", "O."),
    ]);
    assert_eq!(names(&found), ["kit:e", "kit:s:f", "kit:one"]);
}

/// A manifest may describe commands one by one, by a file or by their text.
#[test]
fn a_manifest_may_describe_commands_one_by_one() {
    let w = world("claude-commands-manifest-entries");
    let manifest = r#"{"name": "kit", "commands": {
        "about": {"source": "./README.md", "description": "About it"},
        "say": {"content": "Say $0", "description": "Says"},
        "gone": {"source": "./gone.md"}
    }}"#;
    let found = w.kit(&[
        (".claude-plugin/plugin.json", manifest),
        ("README.md", "R."),
    ]);
    let mut seen: Vec<_> = found
        .iter()
        .map(|it| {
            (
                it.name.as_str(),
                it.text.as_str(),
                it.description.as_deref(),
            )
        })
        .collect();
    seen.sort();
    assert_eq!(
        seen,
        [
            ("kit:about", "R.", Some("About it")),
            ("kit:say", "Say $0", Some("Says"))
        ]
    );
    // The library's plugin's, not one of Claude Code's own, whether written in place or in a file.
    let library = ConfigLevel::LibraryPlugin {
        name: "kit".to_string(),
        package: "kit-package".to_string(),
    };
    assert!(found.iter().all(|it| it.level == library), "{found:?}");
}

fn written(text: &str, names: &[&str]) -> Vec<String> {
    let names: Vec<String> = names.iter().map(|name| name.to_string()).collect();
    placeholders(text, &names)
        .0
        .into_iter()
        .map(|found| match found {
            Placeholder::All => "all".to_string(),
            Placeholder::Indexed(written, at) | Placeholder::Named(written, at) => {
                format!("{written}={at}")
            }
        })
        .collect()
}

/// What Claude Code 2.1.354 fills in, and what it leaves as it is.
#[test]
fn placeholders_are_told_from_other_dollar_signs() {
    assert_eq!(
        written("$1 $0 $ARGUMENTS[12] $ARGUMENTS a$1.", &[]),
        ["$1=1", "$0=0", "$ARGUMENTS[12]=12", "all"]
    );
    assert!(written("$10 $5.00 $1abc $1_x ${0} $NAME $", &[]).is_empty());
    assert_eq!(written("$1-x $1. $$1", &[]), ["$1=1"]);
    assert_eq!(
        written("$what $who.x $whom", &["who", "what"]),
        ["$what=1", "$who=0"]
    );
    let (found, escaped) = placeholders(r"\$0 and \\$1", &[]);
    assert_eq!(found, [Placeholder::Indexed("$1".to_string(), 1)]);
    assert!(escaped);
}

/// Arguments are named by a list or by words, a number counting for no name.
#[test]
fn arguments_may_have_names() {
    let w = world("claude-commands-names");
    write(
        &w.own("commands/a.md"),
        "---\narguments: [who, \"0\", what]\n---\n$who $what",
    );
    write(
        &w.own("commands/b.md"),
        "---\narguments: who what\n---\n$what",
    );
    let found = w.found();
    assert!(found[0].reading.contains("`$who`: the first argument"));
    assert!(found[0].reading.contains("`$what`: the second argument"));
    assert!(found[1].reading.contains("`$what`: the second argument"));
}

fn told(text: &str) -> String {
    reading(text, &[], Path::new("/work/here"))
}

/// The steps speak of what the text holds and of nothing else.
#[test]
fn the_reading_tells_what_this_text_needs() {
    let plain = told("Just do it.");
    assert!(plain.contains("no placeholder") && plain.contains("`ARGUMENTS: `"));
    assert!(!plain.contains("Fill the text in once") && !plain.contains("/work/here"));

    let all = told("Do $ARGUMENTS");
    assert!(all.contains("`$ARGUMENTS`: all the arguments"));
    assert!(all.contains("Fill the text in once"));
    assert!(!all.contains("ARGUMENTS: ") && !all.contains("white space"));

    let indexed = told(r"Do $0 with $7, not \$1");
    assert!(indexed.contains("`$0`: the first argument"));
    assert!(indexed.contains("`$7`: argument number 8, counting from 1"));
    assert!(indexed.contains("no placeholder took one"));
    assert!(indexed.contains("keeps it from being filled in"));

    assert!(told("See @notes.md").contains("relative to `/work/here`"));
    assert!(!told("Mail me@example.com").contains("/work/here"));
}

/// Those of a plugin enabled in Claude Code come after the user's and the project's, named after it,
/// and `skillOverrides` does not reach them.
#[test]
fn an_enabled_plugins_commands_come_last_and_are_not_turned_off() {
    let w = world("claude-commands-enabled-plugin");
    let dir = w.user("cache/kit");
    write(&dir.join("commands/go.md"), "Go.");
    let installed = serde_json::json!({"version": 2, "plugins": {
        "kit@m": [{"scope": "user", "installPath": &dir}]
    }});
    write(
        &w.user("plugins/installed_plugins.json"),
        &installed.to_string(),
    );
    write(
        &w.user("settings.json"),
        r#"{"enabledPlugins": {"kit@m": true}, "skillOverrides": {"go": "off", "kit:go": "off"}}"#,
    );
    write(&w.own("commands/ship.md"), "Ship.");
    let found = w.found();
    assert_eq!(names(&found), ["ship", "kit:go"]);
    assert_eq!(found[1].level, ConfigLevel::Plugin("kit".to_string()));
}

/// A command of a library plugin that a link leads out of the plugin to is not read.
#[cfg(unix)]
#[test]
fn a_library_plugins_command_leading_out_of_it_is_not_read() {
    let w = world("claude-commands-plugin-link");
    write(&w.scratch.join("elsewhere.md"), "Elsewhere.");
    let commands = w.scratch.join("library/kit/commands");
    std::fs::create_dir_all(&commands).unwrap();
    std::os::unix::fs::symlink(w.scratch.join("elsewhere.md"), commands.join("out.md")).unwrap();
    let found = w.kit(&[("commands/in.md", "In.")]);
    assert_eq!(names(&found), ["kit:in"]);
}
