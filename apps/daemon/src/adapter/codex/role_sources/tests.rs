use super::*;
use crate::adapter::codex::config::read_config;
use crate::adapter::files::canonical_project;
use crate::test_support::ScratchDir;

struct World {
    _root: ScratchDir,
    base: PathBuf,
    home: PathBuf,
    repo: PathBuf,
}

fn world(name: &str) -> World {
    let root = ScratchDir::new(name);
    let base = canonical_project(&root);
    let (home, repo) = (base.join("home"), base.join("repo"));
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(repo.join(".git")).unwrap();
    World {
        _root: root,
        base,
        home,
        repo,
    }
}

impl World {
    fn write(&self, path: &str, text: &str) {
        let path = self.base.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    /// The names its layers may take, the project's `trusted` or not.
    fn names(&self, trusted: bool) -> Vec<String> {
        let trusted: Vec<PathBuf> = trusted.then(|| self.repo.clone()).into_iter().collect();
        let config = read_config(&self.home);
        let layers = layers(&self.home, &config, &self.repo, &trusted, Reading::Names);
        let mut budget = walk_budget();
        let mut names: Vec<String> = layers
            .iter()
            .flat_map(|layer| layer.names(&self.base, &mut budget))
            .collect();
        names.sort();
        names.dedup();
        names
    }
}

/// Nothing a project states is followed out of it until Codex trusts it: a table then takes the name
/// of its key, a link that of its file, and what lies outside stays unread.
#[cfg(unix)]
#[test]
fn an_untrusted_projects_paths_and_links_are_not_followed_out_of_it() {
    use std::os::unix::fs::symlink;
    let world = world("codex-untrusted-names");
    world.write("out/a.toml", "name = \"absolute\"");
    world.write("out/r.toml", "name = \"climbing\"");
    world.write("out/l.toml", "name = \"linked\"");
    world.write("out/dir/d.toml", "name = \"below\"");
    world.write("repo/own.toml", "name = \"inside\"");
    let absolute = world.base.join("out/a.toml");
    world.write(
        "repo/.codex/config.toml",
        &format!(
            "[agents.one]\nconfig_file = {:?}\n[agents.two]\nconfig_file = \"../../out/r.toml\"\n\
             [agents.three]\nconfig_file = \"../own.toml\"\n",
            absolute.to_string_lossy()
        ),
    );
    let agents = world.repo.join(".codex/agents");
    std::fs::create_dir_all(&agents).unwrap();
    symlink(world.base.join("out/l.toml"), agents.join("file.toml")).unwrap();
    symlink(world.base.join("out/dir"), agents.join("dir")).unwrap();
    assert_eq!(
        world.names(false),
        ["file", "inside", "one", "three", "two"]
    );
    assert_eq!(
        world.names(true),
        ["absolute", "below", "climbing", "inside", "linked", "one", "three", "two"]
    );
}

/// A `config.toml` that a link leads out of the repository is followed once Codex trusts the directory.
#[cfg(unix)]
#[test]
fn a_linked_configuration_is_followed_only_where_codex_trusts_it() {
    let world = world("codex-linked-config");
    world.write("out/config.toml", "[agents.linked]\ndescription = \"D\"\n");
    std::fs::create_dir_all(world.repo.join(".codex")).unwrap();
    std::os::unix::fs::symlink(
        world.base.join("out/config.toml"),
        world.repo.join(".codex/config.toml"),
    )
    .unwrap();
    assert!(world.names(false).is_empty());
    assert_eq!(world.names(true), ["linked"]);
}

/// The settings among the tables, those this build does not know too, are no roles and hide none.
#[test]
fn the_settings_beside_the_roles_are_passed_over() {
    let world = world("codex-role-settings");
    world.write(
        "home/config.toml",
        "[agents]\nmax_depth = 2\nof_a_later_release = \"x\"\n[agents.\" spaced \"]\ndescription = \"D\"\n",
    );
    assert_eq!(world.names(false), ["spaced"]);
}
