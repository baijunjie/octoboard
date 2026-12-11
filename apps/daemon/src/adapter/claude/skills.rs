//! The skills and custom commands a Claude Code session offers, for the picker a client shows when
//! the user types `/` (`AgentProvider::skills`). Built-in commands are not listed. Found as the
//! launch finds them, in the order that decides a name clash (the first of a name wins), which is
//! the user level before the project level, as Claude Code decides it:
//!
//! - the user-level configuration directory's `skills/<name>/SKILL.md` and `commands/**/*.md`;
//! - the same under `.claude/` of the working directory and each directory above it up to the
//!   repository root, nearest first; outside a repository, each directory above it up to, but
//!   not including, the home directory;
//! - the enabled plugins' `skills` and `commands`, as `<plugin>:<name>`: a plugin is enabled by the
//!   first of the working directory's `settings.local.json`, the repository root's
//!   `settings.local.json`, the working directory's `settings.json` and the user's `settings.json`
//!   that names it, `true` enabling, and its directory is the `installPath` of its entry in
//!   `plugins/installed_plugins.json`;
//! - the extension library's skills, which the launch passes as the plugin `octoboard-skills`, and
//!   its plugins, under the name each plugin's manifest gives it, less their skills turned off
//!   (`SkillScope::extensions`, `crate::adapter::extension_dirs`);
//! - when the launch reads Codex as a compatibility source, the skills and prompts it passes as the
//!   plugin `codex-compat`.
//!
//! That the climb stops at a home directory spelt through a link, found by what the directory is
//! on disk, is Octoboard's reading of that rule, not measured.
//!
//! A skill is named by its directory (its front matter `name` does not change the name it is
//! invoked by), and one with `user-invocable: false` is left out. A command is named by its file's
//! path below `commands` without `.md`, each subdirectory joined with `:`; a plugin's command or
//! skill is named `<plugin>:<name>` the same way.
//!
//! Measured on Claude Code 2.1.335 with its init message's `slash_commands`, in isolated
//! configuration directories: a command in `commands/frontend/component.md` is `frontend:component`; a
//! plugin's `commands/dir/c.md` is `<plugin>:dir:c`; a user skill and a user command each beat a
//! project one of their name; project skills and commands are gathered from the working directory up
//! to the repository root and not above it, and outside a repository up to the home directory
//! (not including it); the project's `settings.json` is read in the working directory only (not
//! the repository root's), its `settings.local.json` in the working directory and at the
//! repository root; a project setting beats the user's either way round; a plugin of
//! `installed_plugins.json` is loaded from its `installPath` whatever the `projectPath` of its entry
//! says, so that field does not gate it here either (an entry for this project is taken before a
//! user-level one).
//!
//! A walk is bounded by a number of entries and a time ([`Budget`]); one that runs out answers
//! what it found. A directory that is a link is not walked into below `commands`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::Value;

use super::compatibility_consumer::PLUGIN_DIR;
use crate::adapter::extension_dirs::{name_with_manifest, SKILLS_PLUGIN_NAME};
use crate::adapter::files::{is_agent_config_dir, read_text_of_owner, SMALL_FILE_LIMIT};
use crate::adapter::skills::{children, read_front_matter, Budget, Listing, SKILL_FILE};
use crate::adapter::{snapshot_home, SkillScope};
use crate::hostfs::identity::{DirectoryIdentities, Resolved};
use crate::protocol::{AgentId, SessionSkill};
use crate::providers::claude::CLAUDE_SETTINGS_FILE;

/// How deep below `commands` a command may lie.
const COMMAND_DEPTH: usize = 8;

/// What bounds the walk of one listing.
const WALK_ENTRIES: usize = 20_000;
#[cfg_attr(test, allow(dead_code))]
const WALK_TIME: Duration = Duration::from_secs(3);

#[cfg(test)]
thread_local! {
    /// The entries a test lets one walk visit, in place of [`WALK_ENTRIES`].
    static WALK_ENTRIES_OVERRIDE: std::cell::Cell<Option<usize>> = const { std::cell::Cell::new(None) };
}

/// The budget of one listing's walk.
fn walk_budget() -> Budget {
    #[cfg(test)]
    {
        // A test's walk never runs out of time on a slow machine; it runs out of entries.
        let entries = WALK_ENTRIES_OVERRIDE
            .with(std::cell::Cell::get)
            .unwrap_or(WALK_ENTRIES);
        Budget::new(entries, crate::test_support::PATIENCE)
    }
    #[cfg(not(test))]
    Budget::new(WALK_ENTRIES, WALK_TIME)
}

/// The session's skills and commands, each name once, sorted.
pub(super) fn list(scope: &SkillScope<'_>) -> Vec<SessionSkill> {
    let config_dir = crate::adapter::account_dir(AgentId::CLAUDE, None, scope.shell_env);
    let project = scope.project.as_path();
    let (dirs, root) = project_dirs(project, &snapshot_home(scope.shell_env));
    let mut here = DirectoryIdentities::default();
    for dir in &dirs {
        here.insert(dir);
    }
    let mut walk = Walk {
        listing: Listing::default(),
        budget: walk_budget(),
    };

    walk.root(&config_dir, "", None);
    for dir in &dirs {
        // A home directory opened as the project holds Claude Code's own directory, the agent's.
        let claude = dir.join(".claude");
        let owner = (!is_agent_config_dir(&claude, &config_dir)).then_some(project);
        walk.root(&claude, "", owner);
    }
    for (plugin, root) in
        enabled_plugins(&config_dir, project, &dirs, root, &here, &mut walk.budget)
    {
        walk.root(&root, &format!("{plugin}:"), None);
    }
    library(&mut walk, scope);
    if let Some(source) = scope.compatibility_source(AgentId::CODEX) {
        let prefix = format!("{PLUGIN_DIR}:");
        // The source says which of its skills the project keeps (a trusted project directory's
        // `.codex/skills` or `.agents/skills`): those are read as the project's content, so a file
        // linking out of the project is refused, and one in a project directory outside the
        // canonical working directory (the repository root's, when working in a subdirectory) is
        // read the agent's way; the Codex home's and the user's own skills are the agent's.
        for skill in source.skill_dirs(scope.shell_env, scope.cwd) {
            if !walk.budget.visit() {
                break;
            }
            walk.skill(&skill.dir, &prefix, skill.project_owned.then_some(project));
        }
        for file in source.command_files(scope.shell_env) {
            if !walk.budget.visit() {
                break;
            }
            if let Some(stem) = file.file_stem() {
                walk.command(&file, &format!("{prefix}{}", stem.to_string_lossy()), None);
            }
        }
    }
    if walk.budget.spent() {
        tracing::warn!(cwd = %scope.cwd.display(), "listing Claude Code skills stopped at its limit");
    }
    walk.listing.finish()
}

/// The extension library's skills and plugins the launch gives (`SkillScope::extensions`), named as
/// Claude Code names them in the directories the launch builds for them: a skill after its name, the
/// link's, in the plugin [`SKILLS_PLUGIN_NAME`]; a plugin's skills and commands after the name its
/// manifest gives it where Claude Code reads one, its skills turned off left out.
fn library(walk: &mut Walk, scope: &SkillScope<'_>) {
    let skills_prefix = format!("{SKILLS_PLUGIN_NAME}:");
    for skill in &scope.extensions.skills {
        if !walk.budget.visit() {
            return;
        }
        walk.named_skill(&skill.dir, &skill.name, &skills_prefix, None);
    }
    let manifest = crate::providers::claude::PLUGIN_FORMAT.manifest;
    for plugin in &scope.extensions.plugins {
        let prefix = format!("{}:", name_with_manifest(plugin, manifest));
        for skill in crate::extensions::launch::plugin_skills(&plugin.dir) {
            if !walk.budget.visit() {
                return;
            }
            if !plugin.omitted_skills.contains(&skill.dir) {
                walk.skill(&skill.dir, &prefix, None);
            }
        }
        walk.commands(&plugin.dir.join("commands"), &prefix, "", 0, None);
    }
}

/// The directories whose `.claude` the session loads skills and commands from, nearest first, and
/// the repository root among them when there is one: the working directory up to the repository
/// root (the nearest directory holding `.git`), else up to, not including, `home`.
fn project_dirs<'a>(project: &'a Path, home: &Path) -> (Vec<&'a Path>, Option<&'a Path>) {
    let mut dirs = Vec::new();
    let homes = DirectoryIdentities::from_paths([&*home.to_string_lossy()]);
    for dir in project.ancestors() {
        if homes.contains_resolved(&Resolved::of(dir)) {
            break;
        }
        dirs.push(dir);
        if dir.join(".git").exists() {
            return (dirs, Some(dir));
        }
    }
    (dirs, None)
}

/// One walk's findings and what bounds it.
struct Walk {
    listing: Listing,
    budget: Budget,
}

impl Walk {
    /// The skills and commands under `root`, a user configuration directory, a project's `.claude`
    /// or a plugin's directory, named after `prefix`; `owner` is the canonical project for files
    /// the project keeps, `None` for the agent's own.
    fn root(&mut self, root: &Path, prefix: &str, owner: Option<&Path>) {
        for (_, dir) in children(&root.join("skills")) {
            if !self.budget.visit() {
                return;
            }
            self.skill(&dir, prefix, owner);
        }
        self.commands(&root.join("commands"), prefix, "", 0, owner);
    }

    /// The skill in `dir` if it holds a `SKILL.md` and is user-invocable, named after `dir`.
    fn skill(&mut self, dir: &Path, prefix: &str, owner: Option<&Path>) {
        if let Some(name) = dir.file_name().map(|name| name.to_string_lossy()) {
            self.named_skill(dir, &name, prefix, owner);
        }
    }

    /// The skill in `dir`, named `name`, if it holds a `SKILL.md` and is user-invocable.
    fn named_skill(&mut self, dir: &Path, name: &str, prefix: &str, owner: Option<&Path>) {
        let file = dir.join(SKILL_FILE);
        if !file.metadata().is_ok_and(|meta| meta.is_file()) {
            return;
        }
        let front = read_front_matter(&file, owner);
        if front.user_invocable {
            self.listing
                .add(format!("{prefix}{name}"), front.description);
        }
    }

    /// The commands in `dir`, a directory below `commands` reached through `nested` (the names of
    /// the directories between, each followed by `:`). A subdirectory that is a link is not
    /// entered.
    fn commands(
        &mut self,
        dir: &Path,
        prefix: &str,
        nested: &str,
        depth: usize,
        owner: Option<&Path>,
    ) {
        for (name, path) in children(dir) {
            if !self.budget.visit() {
                return;
            }
            let real_dir = std::fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_dir());
            if real_dir {
                if depth < COMMAND_DEPTH {
                    let nested = format!("{nested}{name}:");
                    self.commands(&path, prefix, &nested, depth + 1, owner);
                }
            } else if path.metadata().is_ok_and(|meta| meta.is_file()) {
                if let Some(stem) = name.strip_suffix(".md").filter(|stem| !stem.is_empty()) {
                    self.command(&path, &format!("{prefix}{nested}{stem}"), owner);
                }
            }
        }
    }

    fn command(&mut self, file: &Path, name: &str, owner: Option<&Path>) {
        self.listing
            .add(name.to_string(), read_front_matter(file, owner).description);
    }
}

/// A JSON file read as the adapter reads settings, by its owner; `None` while it is absent or
/// unreadable.
fn read_json(path: &Path, owner: Option<&Path>) -> Option<Value> {
    serde_json::from_str(&read_text_of_owner(path, owner, SMALL_FILE_LIMIT).ok()?).ok()
}

/// The enabled plugins as `(name, install directory)`, by key (see the module's text). The
/// project's settings files are the project's (`project` is the owner of a file read), the user's
/// are the agent's.
fn enabled_plugins(
    config_dir: &Path,
    project: &Path,
    dirs: &[&Path],
    root: Option<&Path>,
    here: &DirectoryIdentities,
    budget: &mut Budget,
) -> Vec<(String, PathBuf)> {
    let claude_of = |dir: &Path| dir.join(".claude");
    // Whose file it is: a project's, unless the directory is the agent's own configuration one.
    let owner_of = |claude: &Path| (!is_agent_config_dir(claude, config_dir)).then_some(project);
    let mut sources = Vec::new();
    if let Some(cwd) = dirs.first() {
        sources.push((claude_of(cwd).join("settings.local.json"), claude_of(cwd)));
    }
    if let Some(root) = root.filter(|root| dirs.first() != Some(root)) {
        sources.push((claude_of(root).join("settings.local.json"), claude_of(root)));
    }
    if let Some(cwd) = dirs.first() {
        sources.push((claude_of(cwd).join(CLAUDE_SETTINGS_FILE), claude_of(cwd)));
    }
    // The first file naming a plugin decides it.
    let mut decided: BTreeMap<String, bool> = BTreeMap::new();
    let user = (config_dir.join(CLAUDE_SETTINGS_FILE), None);
    let files = sources
        .into_iter()
        .map(|(file, claude)| (file, owner_of(&claude)))
        .chain([user]);
    for (file, owner) in files {
        if !budget.visit() {
            break;
        }
        let Some(Value::Object(plugins)) = read_json(&file, owner)
            .as_ref()
            .and_then(|settings| settings.get("enabledPlugins").cloned())
        else {
            continue;
        };
        for (key, value) in plugins {
            decided.entry(key).or_insert(value == Value::Bool(true));
        }
    }
    let Some(installed) = read_json(&config_dir.join("plugins/installed_plugins.json"), None)
    else {
        return Vec::new();
    };
    decided
        .into_iter()
        .filter(|(_, enabled)| *enabled)
        .filter_map(|(key, _)| {
            let entries = installed.get("plugins")?.get(&key)?;
            let path = install_path(entries, here)?;
            let name = key.split('@').next().filter(|name| !name.is_empty())?;
            Some((name.to_string(), path))
        })
        .collect()
}

/// The `installPath` of the entry of a plugin to load: one made for this project (its `projectPath`
/// is one of the directories in `here`, told apart by what they are on disk), else a user-level one, else the first. Claude Code gates none of them on the
/// entry's `projectPath` (see the module's text).
fn install_path(entries: &Value, here: &DirectoryIdentities) -> Option<PathBuf> {
    // A version 1 file holds the entry itself.
    let entries: Vec<&Value> = match entries {
        Value::Array(list) => list.iter().collect(),
        entry => vec![entry],
    };
    let for_here = |entry: &&Value| {
        entry
            .get("projectPath")
            .and_then(Value::as_str)
            .is_some_and(|path| here.contains_resolved(&Resolved::of(path)))
    };
    let at_user_level = |entry: &&Value| entry.get("projectPath").is_none();
    let path = |entry: &Value| entry.get("installPath")?.as_str().map(PathBuf::from);
    entries
        .iter()
        .copied()
        .find(for_here)
        .or_else(|| entries.iter().copied().find(at_user_level))
        .or_else(|| entries.first().copied())
        .and_then(path)
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use crate::adapter::files::canonical_project;
    use crate::adapter::{CompatibilitySource, SkillDir};
    use crate::test_support::ScratchDir;

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    /// A user directory, a repository and a working directory in it, and the environment naming
    /// the user directory.
    struct World {
        _root: ScratchDir,
        config: PathBuf,
        repo: PathBuf,
        cwd: PathBuf,
        env: HashMap<String, String>,
    }

    fn world() -> World {
        let root = ScratchDir::new("claude-skills");
        let base = canonical_project(&root);
        let config = base.join("claude-home");
        let repo = base.join("repo");
        let cwd = repo.join("sub");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::create_dir_all(&cwd).unwrap();
        std::fs::create_dir_all(&config).unwrap();
        let env = HashMap::from([
            (
                "CLAUDE_CONFIG_DIR".to_string(),
                config.to_string_lossy().into_owned(),
            ),
            ("HOME".to_string(), base.to_string_lossy().into_owned()),
        ]);
        World {
            _root: root,
            config,
            repo,
            cwd,
            env,
        }
    }

    fn listed(
        world: &World,
        sources: &[(AgentId, &'static dyn CompatibilitySource)],
    ) -> Vec<String> {
        list(&SkillScope::new(&world.env, &world.cwd, sources))
            .into_iter()
            .map(|skill| skill.name)
            .collect()
    }

    #[test]
    fn user_and_project_skills_and_commands_are_listed_with_descriptions() {
        let w = world();
        write(
            &w.config.join("skills/review/SKILL.md"),
            "---\nname: code-review\ndescription: Reviews\n---\n",
        );
        write(&w.config.join("skills/dirname/SKILL.md"), "no front matter");
        write(&w.config.join("skills/empty-dir/readme.md"), "not a skill");
        write(
            &w.repo.join(".claude/commands/frontend/component.md"),
            "---\ndescription: Makes one\n---\n",
        );
        write(&w.cwd.join(".claude/commands/top.md"), "body");
        write(&w.cwd.join(".claude/commands/notes.txt"), "not a command");
        let skills = list(&SkillScope::new(&w.env, &w.cwd, &[]));
        let seen: Vec<_> = skills
            .iter()
            .map(|skill| (skill.name.as_str(), skill.description.as_deref()))
            .collect();
        assert_eq!(
            seen,
            [
                ("dirname", None),
                ("frontend:component", Some("Makes one")),
                ("review", Some("Reviews")),
                ("top", None),
            ]
        );
    }

    /// The library's skills are listed in the plugin the launch passes them as, by their names, not
    /// their version directories'; a plugin's skills and commands under the name its manifest
    /// gives it, its skills turned off and those not user-invocable left out.
    #[test]
    fn the_libraries_skills_and_plugins_are_listed_as_the_launch_names_them() {
        use crate::extensions::launch::{LaunchExtensions, LaunchPlugin, LaunchSkill};
        let w = world();
        let library = w.config.join("library");
        let skill = library.join("lint/v-1.2");
        write(
            &skill.join("SKILL.md"),
            "---\nname: lint\ndescription: Lints\n---\n",
        );
        let plugin = library.join("tools/v-1");
        write(
            &plugin.join(".claude-plugin/plugin.json"),
            r#"{"name": "tool-kit"}"#,
        );
        write(&plugin.join("skills/review/SKILL.md"), "review");
        write(&plugin.join("skills/off/SKILL.md"), "off");
        write(
            &plugin.join("skills/hidden/SKILL.md"),
            "---\nuser-invocable: false\n---\n",
        );
        write(&plugin.join("commands/run.md"), "run");
        let extensions = LaunchExtensions {
            skills: vec![LaunchSkill {
                name: "lint".to_string(),
                description: Some("Lints".to_string()),
                dir: skill,
            }],
            plugins: vec![LaunchPlugin {
                name: "tools".to_string(),
                plugin_name: "tool-kit".to_string(),
                dir: plugin.clone(),
                omitted_skills: vec![plugin.join("skills/off")],
                omitted_servers: Vec::new(),
                configured: Default::default(),
                mcp_servers: Default::default(),
            }],
            ..Default::default()
        };
        let skills = list(&SkillScope::new(&w.env, &w.cwd, &[]).with_extensions(&extensions));
        let seen: Vec<_> = skills
            .iter()
            .map(|skill| (skill.name.as_str(), skill.description.as_deref()))
            .collect();
        assert_eq!(
            seen,
            [
                ("octoboard-skills:lint", Some("Lints")),
                ("tool-kit:review", None),
                ("tool-kit:run", None),
            ]
        );
    }

    #[test]
    fn a_user_skill_beats_a_project_one_and_a_nearer_project_one_beats_a_farther_one() {
        let w = world();
        write(
            &w.config.join("skills/both/SKILL.md"),
            "---\ndescription: user\n---\n",
        );
        write(
            &w.repo.join(".claude/skills/both/SKILL.md"),
            "---\ndescription: repo\n---\n",
        );
        write(
            &w.repo.join(".claude/skills/near/SKILL.md"),
            "---\ndescription: repo\n---\n",
        );
        write(
            &w.cwd.join(".claude/skills/near/SKILL.md"),
            "---\ndescription: sub\n---\n",
        );
        let skills = list(&SkillScope::new(&w.env, &w.cwd, &[]));
        let described: BTreeMap<_, _> = skills
            .iter()
            .map(|skill| (skill.name.as_str(), skill.description.as_deref()))
            .collect();
        assert_eq!(described["both"], Some("user"));
        assert_eq!(described["near"], Some("sub"));
    }

    #[test]
    fn a_skill_that_is_not_user_invocable_is_left_out() {
        let w = world();
        write(
            &w.config.join("skills/hidden/SKILL.md"),
            "---\nuser-invocable: false\n---\n",
        );
        write(
            &w.config.join("skills/shown/SKILL.md"),
            "---\nuser-invocable: true\n---\n",
        );
        assert_eq!(listed(&w, &[]), ["shown"]);
    }

    #[test]
    fn project_skills_stop_at_the_repository_root() {
        let w = world();
        write(
            &w.repo
                .parent()
                .unwrap()
                .join(".claude/skills/above/SKILL.md"),
            "x",
        );
        write(&w.repo.join(".claude/skills/inside/SKILL.md"), "x");
        assert_eq!(listed(&w, &[]), ["inside"]);
    }

    fn plugin(w: &World, name: &str, skill: &str, command: &str) -> PathBuf {
        let dir = w.config.join("plugins/cache").join(name);
        write(
            &dir.join("skills").join(skill).join("SKILL.md"),
            "---\ndescription: p\n---\n",
        );
        write(&dir.join("commands").join(format!("{command}.md")), "body");
        dir
    }

    #[test]
    fn enabled_plugins_offer_their_skills_and_commands_under_their_name() {
        let w = world();
        let on = plugin(&w, "on", "skill", "dir/cmd");
        let off = plugin(&w, "off", "skill", "cmd");
        let local = plugin(&w, "local", "skill", "cmd");
        let other = plugin(&w, "other", "skill", "cmd");
        let entry = |scope: &str, project: Option<&Path>, path: &Path| {
            let mut value = serde_json::json!({"scope": scope, "installPath": path});
            if let Some(project) = project {
                value["projectPath"] = serde_json::json!(project);
            }
            value
        };
        write(
            &w.config.join("plugins/installed_plugins.json"),
            &serde_json::json!({"version": 2, "plugins": {
                "on@market": [entry("user", None, &on)],
                "off@market": [entry("user", None, &off)],
                "local@market": [entry("project", Some(&w.repo), &local)],
                "other@market": [entry("project", Some(&w.config), &other)],
            }})
            .to_string(),
        );
        write(
            &w.config.join("settings.json"),
            r#"{"enabledPlugins": {"on@market": true, "off@market": false, "other@market": true, "local@market": false}}"#,
        );
        // The project's local file overrides the user's, which disabled this plugin.
        write(
            &w.repo.join(".claude/settings.local.json"),
            r#"{"enabledPlugins": {"local@market": true}}"#,
        );
        // `other` is installed for another project and enabled by the user: still loaded.
        assert_eq!(
            listed(&w, &[]),
            [
                "local:cmd",
                "local:skill",
                "on:dir:cmd",
                "on:skill",
                "other:cmd",
                "other:skill"
            ]
        );
    }

    struct FakeCodex(PathBuf, PathBuf, bool);

    impl CompatibilitySource for FakeCodex {
        fn mcp_servers(&self, _: &HashMap<String, String>, _: &Path) -> BTreeMap<String, Value> {
            BTreeMap::new()
        }
        fn instructions(&self, _: &str, _: &HashMap<String, String>) -> String {
            String::new()
        }
        fn skill_dirs(&self, _: &HashMap<String, String>, _: &Path) -> Vec<SkillDir> {
            vec![SkillDir {
                dir: self.0.clone(),
                project_owned: self.2,
            }]
        }
        fn command_files(&self, _: &HashMap<String, String>) -> Vec<PathBuf> {
            vec![self.1.clone()]
        }
    }

    #[test]
    fn a_codex_compatibility_launch_adds_its_skills_and_prompts_as_the_compat_plugin() {
        let w = world();
        let skill = w.config.join("codex/skills/deploy");
        write(&skill.join("SKILL.md"), "---\ndescription: d\n---\n");
        let prompt = w.config.join("codex/prompts/fix.md");
        write(&prompt, "body");
        let source: &'static FakeCodex = Box::leak(Box::new(FakeCodex(skill, prompt, true)));
        assert_eq!(
            listed(&w, &[(AgentId::CODEX, source)]),
            ["codex-compat:deploy", "codex-compat:fix"]
        );
        assert!(listed(&w, &[]).is_empty());
    }

    /// A compatibility skill's file linked out of the project is read where the source says the
    /// project keeps the directory (refused: the project's link may point anywhere) and where it
    /// does not (followed, as the agent's own files are).
    #[cfg(unix)]
    #[test]
    fn a_compat_skill_file_linked_out_is_read_by_who_owns_its_directory() {
        let w = world();
        let outside = w.config.parent().unwrap().join("outside-skill");
        write(&outside.join("SKILL.md"), "---\ndescription: out\n---\n");
        let skill = w.cwd.join(".codex/skills/x");
        std::fs::create_dir_all(&skill).unwrap();
        std::os::unix::fs::symlink(outside.join("SKILL.md"), skill.join("SKILL.md")).unwrap();
        let prompt = w.config.join("codex/prompts/none.md");
        let described_with = |project_owned: bool| {
            let source: &'static FakeCodex = Box::leak(Box::new(FakeCodex(
                skill.clone(),
                prompt.clone(),
                project_owned,
            )));
            described(&w, &[(AgentId::CODEX, source)])
                .remove("codex-compat:x")
                .expect("the skill is listed")
        };
        assert_eq!(described_with(true), None);
        assert_eq!(described_with(false), Some("out".to_owned()));
    }

    /// A walk whose budget is spent lists no compatibility skill.
    #[test]
    fn a_spent_budget_lists_no_compat_skill() {
        let w = world();
        let skill = w.config.join("codex/skills/deploy");
        write(&skill.join("SKILL.md"), "x");
        let prompt = w.config.join("codex/prompts/fix.md");
        write(&prompt, "body");
        let source: &'static FakeCodex = Box::leak(Box::new(FakeCodex(skill, prompt, true)));
        let sources = [(AgentId::CODEX, source as &'static dyn CompatibilitySource)];
        let scope = SkillScope::new(&w.env, &w.cwd, &sources);
        assert_eq!(list(&scope).len(), 2);
        assert!(with_entries(0, || list(&scope)).is_empty());
    }

    /// Installs the plugins `(key, directory)` for the user, as `installed_plugins.json` lists them.
    fn install(w: &World, plugins: &[(&str, &Path)]) {
        let entries: serde_json::Map<String, Value> = plugins
            .iter()
            .map(|(key, dir)| {
                (
                    key.to_string(),
                    serde_json::json!([{"scope": "user", "installPath": dir}]),
                )
            })
            .collect();
        write(
            &w.config.join("plugins/installed_plugins.json"),
            &serde_json::json!({"version": 2, "plugins": entries}).to_string(),
        );
    }

    /// Writes `plugins` as the `plugins` of `installed_plugins.json`.
    fn install_entries(w: &World, plugins: serde_json::Value) {
        write(
            &w.config.join("plugins/installed_plugins.json"),
            &serde_json::json!({"version": 2, "plugins": plugins}).to_string(),
        );
    }

    fn described(
        w: &World,
        sources: &[(AgentId, &'static dyn CompatibilitySource)],
    ) -> BTreeMap<String, Option<String>> {
        list(&SkillScope::new(&w.env, &w.cwd, sources))
            .into_iter()
            .map(|skill| (skill.name, skill.description))
            .collect()
    }

    #[test]
    fn a_command_in_a_subdirectory_is_named_by_its_path_joined_with_colons() {
        let w = world();
        write(
            &w.config.join("commands/a/b/c.md"),
            "---\ndescription: deep\n---\n",
        );
        write(&w.config.join("commands/a/top.md"), "body");
        assert_eq!(listed(&w, &[]), ["a:b:c", "a:top"]);
    }

    #[test]
    fn the_user_directory_is_the_default_one_under_home_when_no_account_directory_is_set() {
        let mut w = world();
        w.env.remove("CLAUDE_CONFIG_DIR");
        let home = PathBuf::from(&w.env["HOME"]);
        write(&home.join(".claude/skills/from-home/SKILL.md"), "x");
        assert_eq!(listed(&w, &[]), ["from-home"]);
    }

    #[test]
    fn a_user_command_beats_a_project_one_which_beats_a_plugin_one_which_beats_the_codex_compat_one(
    ) {
        let w = world();
        // Every level offers `p:one`; the plugin `p` offers `p:two` and `p:three`, a project and the
        // plugin `codex-compat` the same names again.
        write(
            &w.config.join("commands/p/one.md"),
            "---\ndescription: user\n---\n",
        );
        write(
            &w.repo.join(".claude/commands/p/one.md"),
            "---\ndescription: project\n---\n",
        );
        write(
            &w.repo.join(".claude/commands/p/two.md"),
            "---\ndescription: project\n---\n",
        );
        let plugin_p = w.config.join("plugins/cache/p");
        for name in ["one", "two", "three"] {
            write(
                &plugin_p.join("commands").join(format!("{name}.md")),
                "---\ndescription: plugin\n---\n",
            );
        }
        let plugin_compat = w.config.join("plugins/cache/codex-compat");
        write(
            &plugin_compat.join("skills/deploy/SKILL.md"),
            "---\ndescription: plugin\n---\n",
        );
        install(
            &w,
            &[
                ("p@m", plugin_p.as_path()),
                ("codex-compat@m", plugin_compat.as_path()),
            ],
        );
        write(
            &w.config.join("settings.json"),
            r#"{"enabledPlugins": {"p@m": true, "codex-compat@m": true}}"#,
        );
        let skill = w.config.join("codex/skills/deploy");
        write(&skill.join("SKILL.md"), "---\ndescription: compat\n---\n");
        let prompt = w.config.join("codex/prompts/fix.md");
        write(&prompt, "---\ndescription: compat\n---\n");
        let source: &'static FakeCodex = Box::leak(Box::new(FakeCodex(skill, prompt, true)));
        let found = described(&w, &[(AgentId::CODEX, source)]);
        let text = |name: &str| found[name].as_deref();
        assert_eq!(text("p:one"), Some("user"));
        assert_eq!(text("p:two"), Some("project"));
        assert_eq!(text("p:three"), Some("plugin"));
        assert_eq!(text("codex-compat:deploy"), Some("plugin"));
        assert_eq!(text("codex-compat:fix"), Some("compat"));
    }

    /// A skill is named by its directory, whatever its front matter `name` says (Claude Code
    /// 2.1.335), and is hidden when not user-invocable.
    #[test]
    fn a_plugin_skill_is_named_by_its_directory_and_hidden_when_not_invocable() {
        let w = world();
        let dir = w.config.join("plugins/cache/p");
        write(&dir.join("skills/a/SKILL.md"), "---\nname: renamed\n---\n");
        write(&dir.join("skills/b/SKILL.md"), "no front matter");
        write(
            &dir.join("skills/c/SKILL.md"),
            "---\nuser-invocable: false\n---\n",
        );
        install(&w, &[("p@m", dir.as_path())]);
        write(
            &w.config.join("settings.json"),
            r#"{"enabledPlugins": {"p@m": true}}"#,
        );
        assert_eq!(listed(&w, &[]), ["p:a", "p:b"]);
    }

    /// The first settings file that names a plugin decides it: the working directory's
    /// `settings.local.json`, the repository root's, the working directory's `settings.json`, the
    /// user's; only `true` enables. The repository root's `settings.json` is not read.
    #[test]
    fn the_first_settings_file_naming_a_plugin_decides_it() {
        let w = world();
        let names = [
            "user",
            "root",
            "root_local",
            "cwd",
            "cwd_local",
            "text",
            "object",
            "unnamed",
            "above",
        ];
        let dirs: Vec<PathBuf> = names
            .iter()
            .map(|name| {
                let dir = w.config.join("plugins/cache").join(name);
                write(&dir.join("skills/s/SKILL.md"), "x");
                dir
            })
            .collect();
        let plugins: Vec<(String, &Path)> = names
            .iter()
            .zip(&dirs)
            .map(|(name, dir)| (format!("{name}@m"), dir.as_path()))
            .collect();
        install(
            &w,
            &plugins
                .iter()
                .map(|(key, dir)| (key.as_str(), *dir))
                .collect::<Vec<_>>(),
        );
        write(
            &w.config.join("settings.json"),
            r#"{"enabledPlugins": {"user@m": true, "root@m": false, "root_local@m": true, "cwd@m": false, "cwd_local@m": true, "text@m": true, "object@m": true}}"#,
        );
        // Not read: the repository root's shared file.
        write(
            &w.repo.join(".claude/settings.json"),
            r#"{"enabledPlugins": {"root@m": true, "user@m": false}}"#,
        );
        write(
            &w.repo.join(".claude/settings.local.json"),
            r#"{"enabledPlugins": {"root_local@m": false, "cwd_local@m": false}}"#,
        );
        write(
            &w.cwd.join(".claude/settings.json"),
            r#"{"enabledPlugins": {"cwd@m": true, "cwd_local@m": false}}"#,
        );
        write(
            &w.cwd.join(".claude/settings.local.json"),
            r#"{"enabledPlugins": {"cwd_local@m": true, "text@m": "true", "object@m": {"enabled": true}}}"#,
        );
        // A file above the repository root is not one of the project's.
        write(
            &w.repo.parent().unwrap().join(".claude/settings.json"),
            r#"{"enabledPlugins": {"above@m": true}}"#,
        );
        // `user` on (the root's shared file is not read), `root` off (only the user's file names
        // it), `root_local` off (the root's local file beats the user's), `cwd` on, `cwd_local`
        // on (the working directory's local file beats everything), the rest never enabled by
        // a `true`.
        assert_eq!(listed(&w, &[]), ["cwd:s", "cwd_local:s", "user:s"]);
    }

    #[test]
    fn a_plugin_that_is_not_installed_and_unreadable_files_leave_the_rest_listed() {
        let w = world();
        write(&w.config.join("skills/mine/SKILL.md"), "x");
        write(
            &w.config.join("settings.json"),
            r#"{"enabledPlugins": {"ghost@m": true}}"#,
        );
        write(&w.cwd.join(".claude/settings.json"), "{ not json");
        assert_eq!(listed(&w, &[]), ["mine"]);
        install(&w, &[]);
        assert_eq!(listed(&w, &[]), ["mine"]);
    }

    /// An install entry is not gated on its `projectPath` (Claude Code 2.1.335): the plugin's
    /// directory is used whoever the entry was made for, one made for this project first, then a
    /// user-level one.
    #[test]
    fn an_install_entry_is_used_whatever_project_it_was_made_for_the_nearest_first() {
        let w = world();
        let dir = |name: &str| {
            let dir = w.config.join("plugins/cache").join(name);
            write(&dir.join("skills/s/SKILL.md"), "x");
            dir
        };
        let (here, user, there) = (dir("here"), dir("user"), dir("there"));
        write(
            &w.config.join("plugins/installed_plugins.json"),
            &serde_json::json!({"version": 2, "plugins": {
                "a@m": [
                    {"scope": "user", "installPath": user},
                    {"scope": "project", "projectPath": w.repo, "installPath": here},
                ],
                "b@m": [{"scope": "project", "projectPath": w.repo.join("elsewhere"), "installPath": there}],
                "c@m": [
                    {"scope": "project", "projectPath": w.repo.join("elsewhere"), "installPath": there},
                    {"scope": "user", "installPath": user},
                ],
            }})
            .to_string(),
        );
        write(
            &w.config.join("settings.json"),
            r#"{"enabledPlugins": {"a@m": true, "b@m": true, "c@m": true}}"#,
        );
        write(&here.join("commands/mark-here.md"), "x");
        write(&user.join("commands/mark-user.md"), "x");
        write(&there.join("commands/mark-there.md"), "x");
        assert_eq!(
            listed(&w, &[]),
            [
                "a:mark-here",
                "a:s",
                "b:mark-there",
                "b:s",
                "c:mark-user",
                "c:s"
            ]
        );
    }

    /// Outside a repository the directories above the working directory count up to, not
    /// including, the home directory (Claude Code 2.1.335).
    #[test]
    fn outside_a_repository_directories_count_up_to_the_home_directory() {
        let mut w = world();
        let outer = w.config.parent().unwrap().join("outer");
        let home = outer.join("home");
        let cwd = home.join("work/cwd");
        std::fs::create_dir_all(&cwd).unwrap();
        w.cwd = cwd;
        w.env
            .insert("HOME".into(), home.to_string_lossy().into_owned());
        write(&w.cwd.join(".claude/skills/here/SKILL.md"), "x");
        write(&home.join("work/.claude/skills/parent/SKILL.md"), "x");
        write(&home.join(".claude/skills/home/SKILL.md"), "x");
        write(&outer.join(".claude/skills/above/SKILL.md"), "x");
        assert_eq!(listed(&w, &[]), ["here", "parent"]);
    }

    /// The home directory is told by what it is on disk, so a home spelt through a link stops the
    /// climb, and an install entry's `projectPath` spelt through a link still names this project.
    #[cfg(unix)]
    #[test]
    fn directories_are_told_apart_by_identity_not_by_spelling() {
        let mut w = world();
        let outer = w.config.parent().unwrap().join("outer");
        let home = outer.join("home");
        let cwd = home.join("work");
        std::fs::create_dir_all(&cwd).unwrap();
        let home_link = outer.join("home-link");
        std::os::unix::fs::symlink(&home, &home_link).unwrap();
        w.cwd = cwd.clone();
        w.env
            .insert("HOME".into(), home_link.to_string_lossy().into_owned());
        write(&home.join(".claude/skills/home/SKILL.md"), "x");
        write(&cwd.join(".claude/skills/here/SKILL.md"), "x");
        assert_eq!(listed(&w, &[]), ["here"]);

        let plugin = w.config.join("plugins/cache/p");
        write(&plugin.join("skills/mine/SKILL.md"), "x");
        let other = w.config.join("plugins/cache/q");
        write(&other.join("skills/theirs/SKILL.md"), "x");
        let work_link = outer.join("work-link");
        std::os::unix::fs::symlink(&cwd, &work_link).unwrap();
        install_entries(
            &w,
            serde_json::json!({
                "p@m": [
                    {"scope": "user", "installPath": other},
                    {"scope": "project", "projectPath": work_link, "installPath": plugin},
                ],
            }),
        );
        write(
            &w.config.join("settings.json"),
            r#"{"enabledPlugins": {"p@m": true}}"#,
        );
        assert_eq!(listed(&w, &[]), ["here", "p:mine"]);
    }

    /// A linked directory below `commands` is not entered; a linked file is still read.
    #[cfg(unix)]
    #[test]
    fn a_linked_command_directory_is_not_walked_into() {
        let w = world();
        write(&w.config.join("commands/real/inside.md"), "x");
        let outside = w.config.parent().unwrap().join("outside");
        write(&outside.join("secret.md"), "x");
        std::os::unix::fs::symlink(&outside, w.config.join("commands/linked")).unwrap();
        std::os::unix::fs::symlink(outside.join("secret.md"), w.config.join("commands/file.md"))
            .unwrap();
        assert_eq!(listed(&w, &[]), ["file", "real:inside"]);
    }

    /// Runs `work` with one walk allowed `entries` visits.
    fn with_entries<T>(entries: usize, work: impl FnOnce() -> T) -> T {
        WALK_ENTRIES_OVERRIDE.with(|cell| cell.set(Some(entries)));
        let found = work();
        WALK_ENTRIES_OVERRIDE.with(|cell| cell.set(None));
        found
    }

    #[test]
    fn a_walk_that_runs_out_of_budget_keeps_what_it_found() {
        let w = world();
        for name in ["a", "b", "c", "d"] {
            write(&w.config.join("commands").join(format!("{name}.md")), "x");
        }
        let all = listed(&w, &[]);
        assert_eq!(all, ["a", "b", "c", "d"]);
        let some = with_entries(2, || listed(&w, &[]));
        assert!(!some.is_empty() && some.len() < all.len(), "{some:?}");
        assert!(some.iter().all(|name| all.contains(name)));
    }
}
