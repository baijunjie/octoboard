//! The skills Claude Code would load for a session, described for an agent made compatible with it
//! (`FoundExtensions::skills`): where each is, and what of Claude Code's own it relies on.
//!
//! They are those of [`Places`], in its order. A user's or a project's skill hides a later one of the
//! same directory name, a skill reached twice through links counts once, and one that `skillOverrides`
//! in the settings turns `off` is not offered, all as in Claude Code. A plugin's skill, which Claude
//! Code names after its plugin, hides none here: two of a name are both offered.
//!
//! Claude Code runs `` !`command` `` and a ```` ```! ```` block in a skill's text as it loads the skill,
//! and gives the model their output in their place, wherever the `!` starts a line or follows white
//! space, inside a code block too; and it runs the `hooks` of a skill's front matter while the skill
//! is in use (its documentation, 2026-12). Another agent does neither.

use std::collections::HashSet;
use std::path::Path;

use super::places::{Place, Places, SKILLS};
use crate::adapter::files::read_text_of_owner;
use crate::adapter::skills::{parse_front_matter, Budget, FRONT_MATTER_LIMIT, SKILL_FILE};
use crate::adapter::{ConfigLevel, FoundSkill, Hindrance};
use crate::extensions::launch::LaunchSkill;

/// The skills Claude Code would have of `places`.
pub(super) fn found(places: &Places, budget: &mut Budget) -> Vec<FoundSkill> {
    let mut names = HashSet::new();
    let mut files = HashSet::new();
    let mut found = Vec::new();
    for place in &places.places {
        let of_plugin = matches!(place.level, ConfigLevel::Plugin(_));
        let all = place.root.join(SKILLS);
        if place.leads_out(&all) {
            found.push(hindered(&all, place, Hindrance::OutsideProject));
            continue;
        }
        for dir in place.skill_dirs() {
            if !budget.visit() {
                return found;
            }
            let file = dir.join(SKILL_FILE);
            let Some(named) = dir.file_name().map(|name| name.to_string_lossy()) else {
                continue;
            };
            let turned_off = |name: &str| !of_plugin && places.skill_override(name) == Some("off");
            // What lies outside is not looked at, not even for whether it is a skill.
            if place.leads_out(&file) {
                if names.insert(named.to_string()) && !turned_off(&named) {
                    found.push(hindered(&dir, place, Hindrance::OutsideProject));
                }
                continue;
            }
            if !file.is_file() {
                continue;
            }
            let real = crate::hostfs::canonical(&file).unwrap_or_else(|_| file.clone());
            if (!of_plugin && !names.insert(named.to_string())) || !files.insert(real) {
                continue;
            }
            let text = match read_text_of_owner(&file, place.owner.as_deref(), FRONT_MATTER_LIMIT) {
                Ok(text) => text,
                Err(err) => {
                    tracing::warn!(path = %file.display(), %err, "could not read a Claude Code skill");
                    if !turned_off(&named) {
                        found.push(hindered(&dir, place, Hindrance::Unreadable));
                    }
                    continue;
                }
            };
            let front = parse_front_matter(&text);
            let visibility = |name: &str| places.skill_override(name).filter(|_| !of_plugin);
            let set = visibility(&named).or_else(|| visibility(front.name.as_deref()?));
            if set == Some("off") {
                continue;
            }
            let hindrance = if front.hooks {
                Some(Hindrance::OwnHooks)
            } else {
                runs_commands(&text).then_some(Hindrance::RunsCommands)
            };
            let skill = FoundSkill {
                skill: LaunchSkill {
                    name: front.name.unwrap_or_else(|| named.into_owned()),
                    description: front.description,
                    dir: dir.clone(),
                    plugin: None,
                },
                level: place.level.clone(),
                hindrance,
                user_only: front.user_only || set == Some("user-invocable-only"),
            };
            tracing::debug!(name = %skill.skill.name, level = ?skill.level, dir = %dir.display(), hindrance = ?skill.hindrance, "a Claude Code skill to offer");
            found.push(skill);
        }
    }
    found
}

/// The skill of `place` at `dir`, or the directory of all its skills, that is not read for
/// `hindrance`, by its directory's name.
fn hindered(dir: &Path, place: &Place, hindrance: Hindrance) -> FoundSkill {
    let name = dir.file_name().unwrap_or(dir.as_os_str());
    FoundSkill {
        skill: LaunchSkill {
            name: name.to_string_lossy().into_owned(),
            description: None,
            dir: dir.to_path_buf(),
            plugin: None,
        },
        level: place.level.clone(),
        hindrance: Some(hindrance),
        user_only: false,
    }
}

/// Whether Claude Code would run a command as it loads the skill or the custom command `text`.
pub(super) fn runs_commands(text: &str) -> bool {
    text.lines().any(|line| {
        line.trim_start().starts_with("```!")
            || line.match_indices("!`").any(|(at, _)| {
                let starts = line[..at]
                    .chars()
                    .next_back()
                    .is_none_or(char::is_whitespace);
                let command = &line[at + 2..];
                starts && command.find('`').is_some_and(|end| end > 0)
            })
    })
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::path::PathBuf;

    use super::super::places::walk_budget;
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
        let env = HashMap::from([(
            "HOME".to_string(),
            scratch.join("home").to_string_lossy().into_owned(),
        )]);
        World {
            scratch,
            env,
            project,
        }
    }

    impl World {
        fn user(&self, path: &str) -> PathBuf {
            self.scratch.join("home/.claude").join(path)
        }

        fn own(&self, path: &str) -> PathBuf {
            self.project.join(".claude").join(path)
        }

        fn found(&self) -> Vec<FoundSkill> {
            let places = Places::of_default_account(&self.env, &self.project);
            found(&places, &mut walk_budget())
        }

        fn names(&self) -> Vec<String> {
            self.found().into_iter().map(|it| it.skill.name).collect()
        }

        /// Installs plugins, each holding the skill `shared` and one named after itself, in this
        /// order.
        fn install(&self, plugins: &[&str]) {
            let entries: serde_json::Map<_, _> = plugins
                .iter()
                .map(|plugin| {
                    let dir = self.user("cache").join(plugin);
                    for skill in ["shared", plugin] {
                        write(
                            &dir.join("skills").join(skill).join(SKILL_FILE),
                            "---\n---\n",
                        );
                    }
                    let entry = serde_json::json!([{"scope": "user", "installPath": dir}]);
                    (format!("{plugin}@m"), entry)
                })
                .collect();
            write(
                &self.user("plugins/installed_plugins.json"),
                &serde_json::json!({"version": 2, "plugins": entries}).to_string(),
            );
        }
    }

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    /// The user's skills come first and hide the project's of their directory names; each is named
    /// as its file states, else after its directory.
    #[test]
    fn the_users_skills_hide_the_projects_and_bear_their_stated_names() {
        let w = world("claude-found-levels");
        write(
            &w.user("skills/one/SKILL.md"),
            "---\nname: first\ndescription: One.\n---\n",
        );
        write(&w.own("skills/one/SKILL.md"), "---\nname: hidden\n---\n");
        write(&w.own("skills/two/SKILL.md"), "Two.");
        std::fs::create_dir_all(w.own("skills/no-file")).unwrap();
        let found = w.found();
        let seen: Vec<_> = found
            .iter()
            .map(|it| (it.skill.name.as_str(), &it.level))
            .collect();
        assert_eq!(
            seen,
            [
                ("first", &ConfigLevel::User),
                ("two", &ConfigLevel::Project)
            ]
        );
        assert_eq!(found[0].skill.description.as_deref(), Some("One."));
        assert_eq!(found[0].skill.dir, w.user("skills/one"));
        assert!(found
            .iter()
            .all(|it| it.hindrance.is_none() && !it.user_only));
    }

    /// Plugins come in the order the settings name them, the user's before what the project's add,
    /// and a name two of them offer is offered twice.
    #[test]
    fn plugins_come_in_the_order_of_the_settings_and_hide_nothing() {
        let w = world("claude-found-plugins");
        w.install(&["alpha", "beta", "off", "zeta"]);
        write(
            &w.user("settings.json"),
            r#"{"enabledPlugins": {"zeta@m": true, "off@m": true, "alpha@m": false}}"#,
        );
        write(
            &w.own("settings.json"),
            r#"{"enabledPlugins": {"beta@m": true, "off@m": false, "alpha@m": true}}"#,
        );
        let plugins: Vec<_> = w
            .found()
            .into_iter()
            .filter(|it| it.skill.name == "shared")
            .map(|it| it.level)
            .collect();
        let named = |name: &str| ConfigLevel::Plugin(name.to_string());
        assert_eq!(plugins, [named("zeta"), named("alpha"), named("beta")]);
    }

    /// A plugin's skills may lie where its manifest says.
    #[test]
    fn a_plugins_manifest_may_name_further_skills() {
        let w = world("claude-found-manifest");
        w.install(&["kit"]);
        let dir = w.user("cache/kit");
        write(
            &dir.join(".claude-plugin/plugin.json"),
            r#"{"name": "kit", "skills": ["./extra"]}"#,
        );
        write(&dir.join("extra/more/SKILL.md"), "---\nname: more\n---\n");
        write(
            &w.user("settings.json"),
            r#"{"enabledPlugins": {"kit@m": true}}"#,
        );
        assert_eq!(w.names(), ["kit", "shared", "more"]);
    }

    /// What Codex and its like cannot carry out is told by the front matter and the text; fields
    /// that only narrow or tune a skill hinder nothing.
    #[test]
    fn what_a_skill_relies_on_is_read_from_its_file() {
        let w = world("claude-found-hindrances");
        let text = |name: &str, text: &str| {
            write(&w.user("skills").join(name).join(SKILL_FILE), text);
        };
        text("a", "Status: !`git status`\n");
        text("b", "```!\ngit log\n```\n");
        text("c", "---\nhooks:\n  Stop: []\n---\n");
        text("d", "Not one: x!`y`, `!`, wow! `z`\n");
        text(
            "e",
            "---\nallowed-tools: Bash\nmodel: opus\ncontext: fork\nhooks: {}\n---\n$ARGUMENTS\n",
        );
        text("f", "---\ndisable-model-invocation: true\n---\n");
        text("g", "---\nuser-invocable: false\n---\n");
        let seen: Vec<_> = w
            .found()
            .into_iter()
            .map(|it| (it.skill.name, it.hindrance, it.user_only))
            .collect();
        let runs = Some(Hindrance::RunsCommands);
        assert_eq!(
            seen,
            [
                ("a".to_string(), runs, false),
                ("b".to_string(), runs, false),
                ("c".to_string(), Some(Hindrance::OwnHooks), false),
                ("d".to_string(), None, false),
                ("e".to_string(), None, false),
                ("f".to_string(), None, true),
                ("g".to_string(), None, false),
            ]
        );
    }

    /// `skillOverrides` turn a skill off or leave it to the user, the project's setting winning, and
    /// do not reach a plugin's skills.
    #[test]
    fn the_settings_turn_skills_off_but_not_a_plugins() {
        let w = world("claude-found-overrides");
        w.install(&["kit"]);
        for name in ["gone", "back", "mine"] {
            write(&w.user("skills").join(name).join(SKILL_FILE), "x");
        }
        write(
            &w.user("settings.json"),
            r#"{"enabledPlugins": {"kit@m": true}, "skillOverrides":
                {"gone": "off", "back": "off", "mine": "user-invocable-only", "shared": "off"}}"#,
        );
        write(
            &w.own("settings.local.json"),
            r#"{"skillOverrides": {"back": "on"}}"#,
        );
        assert_eq!(w.names(), ["back", "mine", "kit", "shared"]);
        let left: Vec<_> = w.found().into_iter().filter(|it| it.user_only).collect();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].skill.name, "mine");
    }

    /// A project's link out of the project is told of and not read; the user's own is followed, and
    /// a skill reached twice counts once.
    #[cfg(unix)]
    #[test]
    fn a_projects_link_out_of_it_is_told_of_and_not_read() {
        use std::os::unix::fs::symlink;
        let w = world("claude-found-links");
        let outside = w.scratch.join("outside");
        write(&outside.join(SKILL_FILE), "---\nname: stated\n---\n");
        std::fs::create_dir_all(w.own("skills")).unwrap();
        symlink(&outside, w.own("skills/out")).unwrap();
        write(&w.project.join("kept/SKILL.md"), "x");
        symlink(w.project.join("kept"), w.own("skills/in")).unwrap();
        let seen: Vec<_> = w
            .found()
            .into_iter()
            .map(|it| (it.skill.name, it.hindrance))
            .collect();
        assert_eq!(
            seen,
            [
                ("in".to_string(), None),
                ("out".to_string(), Some(Hindrance::OutsideProject))
            ]
        );

        std::fs::create_dir_all(w.user("skills")).unwrap();
        symlink(&outside, w.user("skills/theirs")).unwrap();
        assert_eq!(w.names(), ["stated", "in", "out"]);
    }

    /// The repository is what a project's links stay inside, for every `.claude` up to its root; a
    /// directory of skills that itself leads out is told of once.
    #[cfg(unix)]
    #[test]
    fn a_link_out_of_the_repository_counts_wherever_the_project_keeps_it() {
        use std::os::unix::fs::symlink;
        let mut w = world("claude-found-boundary");
        let root = w.project.clone();
        let outside = w.scratch.join("outside");
        write(&outside.join("a/SKILL.md"), "x");
        write(&root.join("shared/SKILL.md"), "x");
        std::fs::create_dir_all(root.join(".claude/skills")).unwrap();
        symlink(outside.join("a"), root.join(".claude/skills/out")).unwrap();
        w.project = root.join("sub");
        std::fs::create_dir_all(w.own("skills")).unwrap();
        symlink(root.join("shared"), w.own("skills/in")).unwrap();
        let seen = |w: &World| -> Vec<_> {
            w.found()
                .into_iter()
                .map(|it| (it.skill.name, it.hindrance))
                .collect()
        };
        let out = |name: &str| (name.to_string(), Some(Hindrance::OutsideProject));
        assert_eq!(seen(&w), [("in".to_string(), None), out("out")]);

        std::fs::remove_dir_all(w.own("skills")).unwrap();
        symlink(&outside, w.own("skills")).unwrap();
        assert_eq!(seen(&w), [out("skills"), out("out")]);
    }

    /// A skill whose file cannot be taken as text is told of.
    #[test]
    fn an_unreadable_skill_is_told_of() {
        let w = world("claude-found-unreadable");
        let file = w.own("skills/bytes/SKILL.md");
        write(&file, "");
        std::fs::write(&file, [0xff, 0xfe, 0x00]).unwrap();
        let found = w.found();
        assert_eq!(found[0].skill.name, "bytes");
        assert_eq!(found[0].hindrance, Some(Hindrance::Unreadable));
    }
}
