use super::*;
use crate::adapter::tests::{spec_fixture, SpecFixture};

struct World {
    fixture: SpecFixture,
    project: PathBuf,
    home: PathBuf,
    grok: PathBuf,
    outside: PathBuf,
}

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// A session in a subdirectory of a repository.
fn world() -> World {
    let mut fixture = spec_fixture();
    let dir = |name: &str| {
        let dir = fixture.scratch.join(name);
        std::fs::create_dir_all(&dir).unwrap();
        crate::hostfs::canonical(&dir).unwrap()
    };
    let (project, home, grok, outside) =
        (dir("repo/sub"), dir("user"), dir("grok-own"), dir("out"));
    std::fs::create_dir_all(project.join("../.git")).unwrap();
    fixture
        .shell_env
        .insert("HOME".to_string(), home.to_string_lossy().into_owned());
    fixture.cwd = project.clone();
    World {
        fixture,
        project,
        home,
        grok,
        outside,
    }
}

impl World {
    fn names(&self) -> Names {
        Places::of(
            &self.fixture.spec(),
            &self.grok,
            &self.home.join(claude_dir_name()),
        )
        .names()
    }

    fn roles(&self) -> Roles {
        Roles::of(&self.fixture.spec(), &self.grok)
    }
}

/// The order was measured with an agent of one name in two of the places at a time.
#[test]
fn the_nearest_directory_wins_and_in_it_groks_own() {
    let world = world();
    let root = world.project.parent().unwrap();
    let dirs = [
        world.project.join(".grok/agents"),
        world.project.join(".claude/agents"),
        root.join(".grok/agents"),
        root.join(".claude/agents"),
        world.grok.join("agents"),
        world.home.join(".grok/agents"),
        world.home.join(".claude/agents"),
    ];
    for at in (0..dirs.len()).rev() {
        write(&dirs[at].join("a.md"), "");
        assert_eq!(world.names().first("a"), Some(at));
    }
    write(&dirs[2].join("not-one.txt"), "");
    write(&dirs[2].join("below/deep.md"), "");
    assert_eq!(world.names().first("not-one"), None);
    assert_eq!(world.names().first("deep"), None);
}

/// Neither directory of the project's is opened where a link leads it out of the project, which is seen
/// from the link alone; it then may hold any name.
#[test]
fn a_projects_directory_that_leads_out_is_not_looked_at() {
    for name in [".grok/agents", ".claude/agents"] {
        let world = world();
        write(&world.outside.join("theirs.md"), "");
        write(&world.home.join(".claude/agents/mine.md"), "");
        let at = world.project.join(name);
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        crate::hostfs::alias(&world.outside, &at, true).unwrap();
        let names = world.names();
        assert_eq!(names.0.iter().filter(|names| names.is_none()).count(), 1);
        assert_eq!(names.first("theirs"), None, "{name}");
        assert_eq!(names.first("mine"), None, "{name}");
    }
}

/// The user's own directory may be a link to anywhere, as a dotfiles manager makes it.
#[test]
fn the_users_own_directory_is_followed() {
    let world = world();
    write(&world.outside.join("mine.md"), "");
    std::fs::create_dir_all(world.home.join(".claude")).unwrap();
    crate::hostfs::alias(&world.outside, &world.home.join(".claude/agents"), true).unwrap();
    assert_eq!(world.names().first("mine"), Some(6));
}

/// Of the project's roles Grok reads those of the working directory alone.
#[test]
fn roles_are_the_users_and_the_working_directorys() {
    let world = world();
    let root = world.project.parent().unwrap();
    write(&world.grok.join("roles/users.toml"), "model = \"grok-4.5\"");
    write(
        &world.project.join(".grok/roles/here.toml"),
        "description = \"x\"",
    );
    write(&world.project.join(".grok/roles/broken.toml"), "= no");
    write(&root.join(".grok/roles/above.toml"), "model = \"grok-4.5\"");
    let roles = world.roles();
    assert_eq!(roles.get("users"), Some(Some("grok-4.5")));
    assert_eq!(roles.get("here"), Some(None));
    assert_eq!(roles.get("broken"), Some(None));
    assert_eq!(roles.get("above"), None);
    assert!(!roles.unknown);
}

#[test]
fn a_projects_roles_that_lead_out_are_not_looked_at() {
    let world = world();
    write(&world.outside.join("theirs.toml"), "model = \"grok-4.5\"");
    std::fs::create_dir_all(world.project.join(".grok")).unwrap();
    crate::hostfs::alias(&world.outside, &world.project.join(".grok/roles"), true).unwrap();
    let roles = world.roles();
    assert!(roles.unknown);
    assert_eq!(roles.get("theirs"), None);
}

/// One directory reached by two paths is one place, the first: the home opened as the project, and a
/// project whose two directories of agents are one.
#[test]
fn a_directory_reached_twice_counts_once() {
    let mut world = world();
    let agents = world.project.join(".claude/agents");
    write(&agents.join("a.md"), "");
    std::fs::create_dir_all(world.project.join(".grok")).unwrap();
    crate::hostfs::alias(&agents, &world.project.join(".grok/agents"), true).unwrap();
    assert!(world.names().has_no_other("a", 0, "a"));
    write(&world.home.join(".claude/agents/b.md"), "");
    world.fixture.cwd = world.home.clone();
    let names = world.names();
    assert_eq!(names.first("b"), Some(1));
    assert!(names.has_no_other("b", 1, "b"));
}
