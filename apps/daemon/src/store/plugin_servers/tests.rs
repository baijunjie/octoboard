use std::collections::BTreeMap;

use super::*;
use crate::protocol::{ExtensionKind, ExtensionOrigin, ExtensionPackage, ExtensionVersion};
use crate::store::test_support::temp_db;

fn plain(text: &str) -> ConnectorValue {
    ConnectorValue::Plain {
        text: text.to_string(),
    }
}

fn local() -> ConnectorServer {
    ConnectorServer::Local {
        command: "npx".to_string(),
        args: Vec::new(),
        env: BTreeMap::new(),
        cwd: None,
    }
}

fn remote(transport: ConnectorTransport) -> ConnectorServer {
    ConnectorServer::Remote {
        url: "https://x.test/mcp".to_string(),
        transport,
        headers: BTreeMap::new(),
        oauth: None,
    }
}

fn plugin(id: &str, servers: &[&str]) -> ExtensionPackage {
    ExtensionPackage {
        id: id.to_string(),
        kind: ExtensionKind::Plugin,
        origin: ExtensionOrigin::Import,
        name: id.to_string(),
        description: None,
        skills: Vec::new(),
        version: None,
        auto_update: false,
        enabled: true,
        servers: servers.iter().map(|name| name.to_string()).collect(),
        disabled_skills: Vec::new(),
        disabled_servers: Vec::new(),
        created_at: 1,
        current_version: format!("{id}-v1"),
        connector: None,
        versions: vec![ExtensionVersion {
            id: format!("{id}-v1"),
            version: None,
            path: format!("/library/{id}"),
            installed_at: 1,
        }],
        marketplace: None,
        marketplace_name: None,
        connector_revision: None,
        connector_sign_in: None,
        connector_missing_variables: Vec::new(),
        overridden_by: Vec::new(),
        connection: None,
        plugin_servers: Vec::new(),
    }
}

fn secret_reference(
    field: ConnectorSecretField,
    name: &str,
    reference: &str,
) -> ConnectorSecretReference {
    ConnectorSecretReference {
        field,
        name: name.to_string(),
        reference: reference.to_string(),
    }
}

fn given_everything() -> PluginServerGiven {
    PluginServerGiven {
        variables: BTreeMap::from([
            ("KEY".to_string(), ConnectorValue::Secret { set: true }),
            ("REGION".to_string(), plain("eu")),
        ]),
        env: BTreeMap::from([("TOKEN".to_string(), ConnectorValue::Secret { set: true })]),
        headers: BTreeMap::from([("X-Team".to_string(), plain("a"))]),
        oauth: Some(ConnectorOAuth::default()),
        revision: 0,
    }
}

fn references() -> Vec<ConnectorSecretReference> {
    vec![
        secret_reference(ConnectorSecretField::Variables, "KEY", "r-key"),
        secret_reference(ConnectorSecretField::Env, "TOKEN", "r-token"),
    ]
}

/// What a server was given is listed with it, moves its revision on at each change, and is
/// refused when the change names a revision the server has left.
#[test]
fn a_servers_values_are_listed_with_it_and_guarded_by_revision() {
    let path = temp_db("plugin-server-given");
    let store = Store::open(&path).unwrap();
    let definitions = BTreeMap::from([("alpha".to_string(), local())]);
    store
        .insert_extension_with_servers(&plugin("p1", &["alpha"]), &definitions)
        .unwrap();
    let listed = store.require_extension("p1").unwrap();
    assert_eq!(listed.plugin_servers.len(), 1);
    assert_eq!(listed.plugin_servers[0].definition, Some(local()));
    assert_eq!(listed.plugin_servers[0].revision, 0);

    let given = given_everything();
    let dropped = store
        .update_plugin_server(
            "p1",
            "alpha",
            PluginServerChange {
                given: &given,
                references: &references(),
                base_revision: Some(0),
                sign_out: false,
            },
        )
        .unwrap();
    assert_eq!(dropped, Some(Vec::new()));
    let server = store
        .require_extension("p1")
        .unwrap()
        .plugin_servers
        .remove(0);
    assert_eq!(server.revision, 1);
    assert_eq!(server.variables["REGION"], plain("eu"));
    assert!(server.oauth.is_some());
    assert_eq!(
        server.sign_in.map(|sign_in| sign_in.state),
        Some(ConnectorSignInState::SignedOut)
    );

    let refused = store
        .update_plugin_server(
            "p1",
            "alpha",
            PluginServerChange {
                given: &given,
                references: &[],
                base_revision: Some(0),
                sign_out: false,
            },
        )
        .unwrap_err();
    assert_eq!(
        crate::protocol::CodedError::of(&anyhow::Error::from(refused)).code,
        error_code::PLUGIN_SERVER_CHANGED
    );

    let dropped = store
        .update_plugin_server(
            "p1",
            "alpha",
            PluginServerChange {
                given: &PluginServerGiven::default(),
                references: &[],
                base_revision: Some(1),
                sign_out: false,
            },
        )
        .unwrap()
        .unwrap();
    assert_eq!(dropped.len(), 2, "both secrets' items are to be removed");
    assert_eq!(
        store
            .update_plugin_server(
                "nope",
                "alpha",
                PluginServerChange {
                    given: &given,
                    references: &[],
                    base_revision: None,
                    sign_out: false,
                }
            )
            .unwrap(),
        None
    );
}

/// A new version keeps what the user gave by server and entry name, and removes what it leaves no
/// place for, with the references of the secrets and tokens that goes.
#[test]
fn a_new_version_removes_only_what_it_leaves_no_place_for() {
    let path = temp_db("plugin-server-prune");
    let store = Store::open(&path).unwrap();
    let definitions = BTreeMap::from([
        ("alpha".to_string(), local()),
        (
            "beta".to_string(),
            remote(ConnectorTransport::StreamableHttp),
        ),
    ]);
    store
        .insert_extension_with_servers(&plugin("p1", &["alpha", "beta"]), &definitions)
        .unwrap();
    for server in ["alpha", "beta"] {
        let refs: Vec<_> = references()
            .into_iter()
            .map(|entry| ConnectorSecretReference {
                reference: format!("{server}-{}", entry.reference),
                ..entry
            })
            .collect();
        store
            .update_plugin_server(
                "p1",
                server,
                PluginServerChange {
                    given: &given_everything(),
                    references: &refs,
                    base_revision: None,
                    sign_out: false,
                },
            )
            .unwrap();
    }
    store
        .set_plugin_server_sign_in("p1", "alpha", "tok-alpha", 5, "digest")
        .unwrap();

    // alpha is now remote over SSE and beta is gone.
    let next = ExtensionVersion {
        id: "p1-v2".to_string(),
        version: None,
        path: "/library/p1-2".to_string(),
        installed_at: 2,
    };
    let newer = BTreeMap::from([("alpha".to_string(), remote(ConnectorTransport::Sse))]);
    let mut removed = store
        .add_extension_version("p1", &next, &[], &["alpha".to_string()], &newer)
        .unwrap()
        .unwrap();
    removed.sort();
    assert_eq!(
        removed,
        ["alpha-r-token", "beta-r-key", "beta-r-token", "tok-alpha"],
        "the env secret, the sign-in and everything of the gone server"
    );
    let servers = store.require_extension("p1").unwrap().plugin_servers;
    assert_eq!(servers.len(), 1);
    assert!(servers[0].env.is_empty());
    assert!(servers[0].oauth.is_none() && servers[0].sign_in.is_none());
    assert_eq!(servers[0].variables.len(), 2, "variables are kept by name");
    assert_eq!(servers[0].headers.len(), 1);
    assert!(store.plugin_server_given("p1", "beta").unwrap().is_none());
}

/// A sign-in is recorded once the server is given OAuth, replaced by a new one, expires when its
/// address changes (its tokens' reference going), and is read back as the listing shows it.
#[test]
fn a_servers_sign_in_is_recorded_replaced_and_expired() {
    let path = temp_db("plugin-server-sign-in");
    let store = Store::open(&path).unwrap();
    let definitions = BTreeMap::from([(
        "beta".to_string(),
        remote(ConnectorTransport::StreamableHttp),
    )]);
    store
        .insert_extension_with_servers(&plugin("p1", &["beta"]), &definitions)
        .unwrap();
    assert_eq!(
        store
            .set_plugin_server_sign_in("p1", "beta", "t1", 1, "d")
            .unwrap(),
        None,
        "no sign-in without OAuth"
    );
    store
        .update_plugin_server(
            "p1",
            "beta",
            PluginServerChange {
                given: &given_everything(),
                references: &[],
                base_revision: None,
                sign_out: false,
            },
        )
        .unwrap();
    assert_eq!(
        store
            .set_plugin_server_sign_in("p1", "beta", "t1", 1, "d1")
            .unwrap(),
        Some(None)
    );
    assert_eq!(
        store
            .set_plugin_server_sign_in("p1", "beta", "t2", 2, "d2")
            .unwrap(),
        Some(Some("t1".to_string()))
    );
    assert_eq!(store.plugin_credential_references("p1").unwrap(), ["t2"]);
    assert_eq!(
        store
            .expire_plugin_server_address("p1", "beta", AddressChangedThrough::Update)
            .unwrap(),
        Some("t2".to_string())
    );
    let listed = store
        .require_extension("p1")
        .unwrap()
        .plugin_servers
        .remove(0);
    let sign_in = listed.sign_in.unwrap();
    assert_eq!(sign_in.state, ConnectorSignInState::Expired);
    assert_eq!(sign_in.expiry, Some(SignInExpiry::AddressChanged));
    assert_eq!(
        sign_in.address_changed_through,
        Some(AddressChangedThrough::Update)
    );
    assert_eq!(sign_in.error, None);
    assert!(store.plugin_credential_references("p1").unwrap().is_empty());
    assert_eq!(
        store.delete_plugin_server_sign_in("p1", "beta").unwrap(),
        None
    );
}

/// Deleting the package takes its servers' records, and a vanished item reads as not set.
#[test]
fn a_vanished_item_reads_as_not_set_and_the_package_takes_its_records() {
    let path = temp_db("plugin-server-forget");
    let store = Store::open(&path).unwrap();
    let definitions = BTreeMap::from([("alpha".to_string(), local())]);
    store
        .insert_extension_with_servers(&plugin("p1", &["alpha"]), &definitions)
        .unwrap();
    store
        .update_plugin_server(
            "p1",
            "alpha",
            PluginServerChange {
                given: &given_everything(),
                references: &references(),
                base_revision: None,
                sign_out: false,
            },
        )
        .unwrap();
    assert_eq!(store.plugins_with_stored_secrets().unwrap().len(), 1);
    store
        .forget_plugin_secrets("p1", &["r-token".to_string()])
        .unwrap();
    let server = store
        .require_extension("p1")
        .unwrap()
        .plugin_servers
        .remove(0);
    assert_eq!(server.env["TOKEN"], ConnectorValue::Secret { set: false });
    assert_eq!(
        server.variables["KEY"],
        ConnectorValue::Secret { set: true }
    );
    store.delete_extension("p1").unwrap();
    assert!(store.plugin_server_given("p1", "alpha").unwrap().is_none());
    assert!(store.plugins_with_stored_secrets().unwrap().is_empty());
}
