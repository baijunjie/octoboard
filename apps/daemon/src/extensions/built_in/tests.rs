//! The orchestration plugin as written out: a plugin the library stages, at the version given,
//! with its skill.

use crate::protocol::ExtensionKind;
use crate::test_support::ScratchDir;

#[test]
fn the_orchestration_plugin_is_written_as_a_plugin_of_the_version_given() {
    let dir = ScratchDir::new("extensions-built-in-write");
    let package = dir.join("package");
    super::write_orchestration(&package, "3.2.1-beta.4").unwrap();
    let library = crate::extensions::Library::new(dir.join("library"));
    let staged = library.stage(&package).unwrap();
    let manifest = staged.manifest();
    assert_eq!(manifest.kind, ExtensionKind::Plugin);
    assert_eq!(manifest.name, super::ORCHESTRATION);
    assert_eq!(manifest.version.as_deref(), Some("3.2.1-beta.4"));
    assert!(manifest.description.is_some());
    // Where every plugin format a provider declares keeps its manifest.
    let manifests = crate::providers::plugin_manifests();
    for path in [".claude-plugin/plugin.json", ".codex-plugin/plugin.json"] {
        assert!(manifests.contains(&path), "{path}");
    }
    for path in manifests {
        assert!(package.join(path).is_file(), "{path}");
    }
    let skill = std::fs::read_to_string(package.join("skills/orchestrate-child-sessions/SKILL.md"))
        .unwrap();
    assert!(skill.starts_with("---\nname: orchestrate-child-sessions\n"));
}
