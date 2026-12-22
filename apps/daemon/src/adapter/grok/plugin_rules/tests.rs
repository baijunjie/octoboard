//! Each rule was measured with plugins whose agents then started or not (`docs/agent-cli-reference.md`,
//! "Agents").

use std::path::PathBuf;

use super::*;
use crate::adapter::tests::{spec_fixture, SpecFixture};

struct World {
    fixture: SpecFixture,
    root: PathBuf,
}

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// A session in the subdirectory `sub` of a repository.
fn world() -> World {
    let mut fixture = spec_fixture();
    let root = fixture.scratch.join("repo");
    std::fs::create_dir_all(root.join(".git")).unwrap();
    std::fs::create_dir_all(root.join("sub")).unwrap();
    let home = fixture.scratch.join("user").to_string_lossy().into_owned();
    fixture.shell_env.insert("HOME".to_string(), home);
    fixture.cwd = root.join("sub");
    World { fixture, root }
}

impl World {
    fn rules(&self, config: &str) -> PluginRules {
        PluginRules::of(&self.fixture.spec(), &config.parse().unwrap())
    }
}

#[test]
fn every_configurations_list_of_plugins_turned_off_counts() {
    let world = world();
    let off = |name: &str| format!("[plugins]\ndisabled = [\"{name}\"]\n");
    write(&world.root.join(".grok/config.toml"), &off("roots"));
    write(&world.root.join("sub/.grok/config.toml"), &off("nearest"));
    let rules = world.rules(&off("users"));
    for name in ["users", "roots", "nearest"] {
        assert!(rules.turn_off(name, Path::new("/x")), "{name}");
    }
    assert!(!rules.turn_off("other", Path::new("/x")));
}

/// The id names the plugin's own directory once links are followed, not one it lies in by another name.
#[test]
fn an_id_turns_off_the_plugin_of_its_directory() {
    let world = world();
    let (dir, link) = (world.root.join("kit"), world.root.join("link"));
    std::fs::create_dir_all(dir.join("agents")).unwrap();
    crate::hostfs::alias(&dir, &link, true).unwrap();
    let real = crate::hostfs::canonical(&dir).unwrap();
    let hash = format!("{:x}", Sha256::digest(real.as_os_str().as_encoded_bytes()));
    let rules = |id: &str| world.rules(&format!("[plugins]\ndisabled = [\"{id}\"]\n"));
    let id = format!("user/{}/kit", &hash[..8]);
    assert!(rules(&id).turn_off("kit", &link.join("agents/a.md")));
    assert!(!rules(&id).turn_off("other", &dir));
    assert!(!rules("user/ffffffff/kit").turn_off("kit", &dir));
    assert!(!rules(&id.replace("user", "config")).turn_off("kit", &dir));
}

/// Nothing outside the project is opened to see what plugins it has.
#[test]
fn a_projects_plugin_that_leads_out_may_be_any() {
    let world = world();
    let plugins = world.root.join(".claude/plugins");
    write(&plugins.join("own/plugin.json"), r#"{"name": "called"}"#);
    let rules = world.rules("");
    assert!(rules.may_decide());
    assert!(rules.may_replace("own") && rules.may_replace("called"));
    assert!(!rules.may_replace("kit"));
    let outside = world.fixture.scratch.join("out");
    std::fs::create_dir_all(&outside).unwrap();
    crate::hostfs::alias(&outside, &plugins.join("theirs"), true).unwrap();
    assert!(world.rules("").may_replace("kit"));
}
