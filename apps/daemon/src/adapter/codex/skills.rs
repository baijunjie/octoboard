//! The skills a Codex session offers, for the picker a client shows when the user types `$`
//! (`AgentProvider::skills`): the directories the compatibility source offers other agents,
//! found as Codex finds them for its own session (`compatibility::own_skill_dirs`), each named by
//! the `name` of its `SKILL.md` front matter, else by its directory, as Codex names a skill (measured
//! on 0.166), with the `description` of that file. Codex's custom prompts are not listed.
//!
//! Codex 0.166 differs in two ways that stay as they are: it finds a `SKILL.md` at any depth under a
//! root, where only a root's direct children count here; and it lists two skills of one name
//! both, where the first, the nearest, is listed once here, since a name picks one. The
//! `[[skills.config]]` entries of a project's own `config.toml` are not read either.

use super::compatibility::own_skill_dirs;
use crate::adapter::skills::{read_front_matter, Listing, SKILL_FILE};
use crate::adapter::SkillScope;
use crate::protocol::SessionSkill;

/// The skills of the session's launch, each name once at its nearest place, sorted.
pub(super) fn list(scope: &SkillScope<'_>) -> Vec<SessionSkill> {
    let mut listing = Listing::default();
    for skill in own_skill_dirs(scope.shell_env, scope.cwd) {
        let owner = skill.project_owned.then_some(scope.project.as_path());
        let front = read_front_matter(&skill.dir.join(SKILL_FILE), owner);
        let named = front.name.or_else(|| {
            skill
                .dir
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
        });
        if let Some(name) = named {
            listing.add(name, front.description);
        }
    }
    listing.finish()
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::path::Path;

    use super::*;
    use crate::adapter::files::canonical_project;
    use crate::test_support::ScratchDir;

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    /// An untrusted project's skills are listed too, as Codex loads them. A skill is named by its
    /// front matter `name`, else its directory, so two directories of one name with different front
    /// matter names are both listed, and a nearer skill hides a farther one of the same name.
    #[test]
    fn project_and_home_skills_are_listed_by_front_matter_name_else_directory_with_their_descriptions(
    ) {
        let root = ScratchDir::new("codex-skills");
        let base = canonical_project(&root);
        let home = base.join("codex-home");
        let user = base.join("user");
        let repo = base.join("repo");
        let cwd = repo.join("sub");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::create_dir_all(&cwd).unwrap();
        write(
            &cwd.join(".agents/skills/near/SKILL.md"),
            "---\nname: other\ndescription: Near one\n---\n",
        );
        write(
            &repo.join(".codex/skills/near/SKILL.md"),
            "---\ndescription: Hidden\n---\n",
        );
        write(
            &repo.join(".codex/skills/plain/SKILL.md"),
            "no front matter",
        );
        write(
            &home.join("skills/global/SKILL.md"),
            "---\ndescription: >-\n  From the home\n---\n",
        );
        write(&user.join(".agents/skills/mine/SKILL.md"), "---\n---\n");
        let env: HashMap<String, String> = [
            (
                "CODEX_HOME".to_string(),
                home.to_string_lossy().into_owned(),
            ),
            ("HOME".to_string(), user.to_string_lossy().into_owned()),
        ]
        .into();
        let skills = list(&SkillScope::new(&env, &cwd, &[]));
        let seen: Vec<_> = skills
            .iter()
            .map(|skill| (skill.name.as_str(), skill.description.as_deref()))
            .collect();
        assert_eq!(
            seen,
            [
                ("global", Some("From the home")),
                ("mine", None),
                ("near", Some("Hidden")),
                ("other", Some("Near one")),
                ("plain", None),
            ]
        );
    }

    /// A scratch Codex home with a repository (`repo/sub` the working directory) beside it.
    struct World {
        _root: ScratchDir,
        home: std::path::PathBuf,
        repo: std::path::PathBuf,
        cwd: std::path::PathBuf,
        env: HashMap<String, String>,
    }

    fn world() -> World {
        let root = ScratchDir::new("codex-skills-world");
        let base = canonical_project(&root);
        let home = base.join("codex-home");
        let repo = base.join("repo");
        let cwd = repo.join("sub");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::create_dir_all(&cwd).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        let env = HashMap::from([
            (
                "CODEX_HOME".to_string(),
                home.to_string_lossy().into_owned(),
            ),
            ("HOME".to_string(), base.to_string_lossy().into_owned()),
        ]);
        World {
            _root: root,
            home,
            repo,
            cwd,
            env,
        }
    }

    fn names(w: &World) -> Vec<String> {
        list(&SkillScope::new(&w.env, &w.cwd, &[]))
            .into_iter()
            .map(|skill| skill.name)
            .collect()
    }

    /// Codex's own picker lists a project's skills whether or not Codex trusts the project, while
    /// the offer of the same skills to another agent stays gated by trust.
    #[test]
    fn project_skills_are_listed_whatever_the_trust_while_the_compatibility_offer_stays_gated() {
        use crate::adapter::codex::compatibility::CodexCompatibility;
        use crate::adapter::CompatibilitySource;

        let w = world();
        write(&w.repo.join(".codex/skills/project/SKILL.md"), "x");
        write(&w.home.join("skills/global/SKILL.md"), "x");
        for (config, trusted) in [
            (None, false),
            (
                Some("[projects.\"/elsewhere\"]\ntrust_level = \"trusted\"\n".to_string()),
                false,
            ),
            (
                Some(format!(
                    "[projects.{}]\ntrust_level = \"trusted\"\n",
                    crate::adapter::codex::toml_string(&w.repo.to_string_lossy())
                )),
                true,
            ),
        ] {
            if let Some(text) = &config {
                write(&w.home.join("config.toml"), text);
            }
            assert_eq!(names(&w), ["global", "project"], "{config:?}");
            let offered: Vec<_> = CodexCompatibility
                .skill_dirs(&w.env, &w.cwd)
                .iter()
                .map(|skill| {
                    skill
                        .dir
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .into_owned()
                })
                .collect();
            let expected: &[&str] = if trusted {
                &["project", "global"]
            } else {
                &["global"]
            };
            assert_eq!(offered, expected, "{config:?}");
        }
    }

    /// A skill the home's `config.toml` turns off is left out, and does not hide a farther skill of
    /// its name.
    #[test]
    fn a_skill_the_configuration_disables_is_left_out() {
        let w = world();
        write(&w.home.join("skills/off/SKILL.md"), "x");
        write(&w.home.join("skills/on/SKILL.md"), "x");
        write(
            &w.repo.join(".codex/skills/both/SKILL.md"),
            "---\ndescription: near\n---\n",
        );
        write(
            &w.home.join("skills/both/SKILL.md"),
            "---\ndescription: far\n---\n",
        );
        let disabled = |path: &Path| {
            format!(
                "[[skills.config]]\npath = {}\nenabled = false\n",
                crate::adapter::codex::toml_string(&path.to_string_lossy())
            )
        };
        write(
            &w.home.join("config.toml"),
            &format!(
                "{}{}",
                disabled(&w.home.join("skills/off/SKILL.md")),
                disabled(&w.repo.join(".codex/skills/both/SKILL.md"))
            ),
        );
        let skills = list(&SkillScope::new(&w.env, &w.cwd, &[]));
        let seen: Vec<_> = skills
            .iter()
            .map(|skill| (skill.name.as_str(), skill.description.as_deref()))
            .collect();
        assert_eq!(seen, [("both", Some("far")), ("on", None)]);
    }

    /// Codex's custom prompts are not skills.
    #[test]
    fn custom_prompts_are_not_listed() {
        let w = world();
        write(&w.home.join("prompts/fix.md"), "body");
        write(&w.home.join("skills/real/SKILL.md"), "x");
        assert_eq!(names(&w), ["real"]);
    }

    /// A home opened as the project holds the user's own `~/.agents/skills`, which are the user's,
    /// not the project's: a skill file linked out of the home is still read.
    #[cfg(unix)]
    #[test]
    fn a_user_skill_linked_out_of_the_home_opened_as_the_project_keeps_its_description() {
        let w = world();
        let home = w.home.parent().unwrap().to_path_buf();
        let outside = ScratchDir::new("codex-skills-outside");
        write(&outside.join("SKILL.md"), "---\ndescription: linked\n---\n");
        std::fs::create_dir_all(home.join(".agents/skills/x")).unwrap();
        std::os::unix::fs::symlink(
            outside.join("SKILL.md"),
            home.join(".agents/skills/x/SKILL.md"),
        )
        .unwrap();
        let skills = list(&SkillScope::new(&w.env, &home, &[]));
        let seen: Vec<_> = skills
            .iter()
            .map(|skill| (skill.name.as_str(), skill.description.as_deref()))
            .collect();
        assert_eq!(seen, [("x", Some("linked"))]);
    }

    /// A file of the working directory's own `.agents/skills` linked out of the project is not read:
    /// the skill is listed, with no description.
    #[cfg(unix)]
    #[test]
    fn a_project_skill_linked_out_of_the_project_is_listed_without_its_description() {
        let w = world();
        let outside = ScratchDir::new("codex-skills-outside-project");
        write(&outside.join("SKILL.md"), "---\ndescription: linked\n---\n");
        std::fs::create_dir_all(w.cwd.join(".agents/skills/y")).unwrap();
        std::os::unix::fs::symlink(
            outside.join("SKILL.md"),
            w.cwd.join(".agents/skills/y/SKILL.md"),
        )
        .unwrap();
        let skills = list(&SkillScope::new(&w.env, &w.cwd, &[]));
        let seen: Vec<_> = skills
            .iter()
            .map(|skill| (skill.name.as_str(), skill.description.as_deref()))
            .collect();
        assert_eq!(seen, [("y", None)]);
    }
}
