//! What names an extension library change among the requester's pending ones, which a repeated
//! call of the same tool on the same package, skill or marketplace replaces.

use super::*;
use serde_json::json;

fn change(action: SessionRequestAction, asked: ExtensionAsked) -> ExtensionChange {
    ExtensionChange {
        tool: "the_tool",
        action,
        asked,
        perform: ExtensionPerform::new(|()| async { Ok((json!(null), None)) }),
    }
}

fn on_package(id: &str) -> ExtensionAsked {
    ExtensionAsked {
        extension: Some(id.to_string()),
        ..Default::default()
    }
}

/// A change acting on a package is named by it, so that a second request on the same package
/// replaces the first and one on another does not; turning one skill of a plugin on or off names the
/// skill too, so that it replaces only a change of that skill.
#[test]
fn a_change_is_named_by_its_tool_and_the_package_it_acts_on() {
    for action in [
        SessionRequestAction::InstallExtensionUpdate,
        SessionRequestAction::SetExtensionAutoUpdate,
        SessionRequestAction::SetExtensionEnabled,
        SessionRequestAction::DeleteExtension,
        SessionRequestAction::SetExtensionRules,
    ] {
        let one = change(action, on_package("ext-1")).slot();
        assert!(one.is_some(), "{action:?}");
        assert_eq!(
            one,
            change(action, on_package("ext-1")).slot(),
            "{action:?}"
        );
        assert_ne!(
            one,
            change(action, on_package("ext-2")).slot(),
            "{action:?}"
        );
    }
    let mut other_tool = change(SessionRequestAction::DeleteExtension, on_package("ext-1"));
    other_tool.tool = "another_tool";
    assert_ne!(
        other_tool.slot(),
        change(SessionRequestAction::DeleteExtension, on_package("ext-1")).slot()
    );
}

#[test]
fn a_skills_change_replaces_only_a_change_of_that_skill() {
    let skill = |name: &str| ExtensionAsked {
        skill: Some(name.to_string()),
        ..on_package("ext-1")
    };
    let action = SessionRequestAction::SetExtensionEnabled;
    let lint = change(action, skill("lint")).slot();
    assert!(lint.is_some());
    assert_eq!(lint, change(action, skill("lint")).slot());
    assert_ne!(lint, change(action, skill("format")).slot());
    assert_ne!(lint, change(action, on_package("ext-1")).slot());
}

#[test]
fn removing_a_marketplace_is_named_by_the_marketplace() {
    let of = |id: &str| {
        change(
            SessionRequestAction::RemoveExtensionMarketplace,
            ExtensionAsked {
                marketplace: Some(id.to_string()),
                ..Default::default()
            },
        )
        .slot()
    };
    assert!(of("mkt-1").is_some());
    assert_eq!(of("mkt-1"), of("mkt-1"));
    assert_ne!(of("mkt-1"), of("mkt-2"));
}

/// A change that adds something (a marketplace, an install, an import) names nothing and so
/// replaces nothing: two of them are two changes.
#[test]
fn a_change_that_adds_something_replaces_nothing() {
    for action in [
        SessionRequestAction::AddExtensionMarketplace,
        SessionRequestAction::InstallMarketplacePlugin,
        SessionRequestAction::ImportExtension,
    ] {
        let asked = ExtensionAsked {
            source: Some("/downloads/a.zip".to_string()),
            plugin: Some("lint".to_string()),
            marketplace: Some("mkt-1".to_string()),
            ..Default::default()
        };
        assert_eq!(change(action, asked).slot(), None, "{action:?}");
    }
}

/// A call that carries no package to act on names nothing.
#[test]
fn a_change_of_a_package_without_its_id_names_nothing() {
    for action in [
        SessionRequestAction::SetExtensionEnabled,
        SessionRequestAction::DeleteExtension,
        SessionRequestAction::RemoveExtensionMarketplace,
    ] {
        assert_eq!(
            change(action, ExtensionAsked::default()).slot(),
            None,
            "{action:?}"
        );
    }
}

/// A configuration of a plugin's MCP server is named by the plugin and the server, so that a second
/// request on the same server replaces the first and one on its other server does not; it is called
/// a request to configure a plugin's MCP server in what the call is told, and one that names no
/// server names nothing.
#[test]
fn a_plugin_servers_change_is_named_by_the_plugin_and_the_server() {
    let on_server = |package: &str, server: &str| ExtensionAsked {
        server: Some(server.to_string()),
        ..on_package(package)
    };
    let action = SessionRequestAction::UpdatePluginServer;
    let api = change(action, on_server("ext-1", "api")).slot();
    assert!(api.is_some());
    assert_eq!(api, change(action, on_server("ext-1", "api")).slot());
    assert_ne!(api, change(action, on_server("ext-1", "docs")).slot());
    assert_ne!(api, change(action, on_server("ext-2", "api")).slot());
    assert_eq!(change(action, on_package("ext-1")).slot(), None);
    assert_eq!(
        change(action, on_server("ext-1", "api")).what(),
        "request to configure a plugin's MCP server"
    );
}
