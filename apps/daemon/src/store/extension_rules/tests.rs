use super::super::test_support::{console, temp_db};
use super::*;
use crate::protocol::{Console, ExtensionOrigin, ExtensionPackage, ExtensionVersion};
use crate::test_support::{code_of, ScratchFile};

/// A store at a scratch path holding the consoles `c1` and `c2`, and the file that keeps it alive.
fn store_with_consoles(name: &str) -> (Store, ScratchFile) {
    let path = temp_db(name);
    let store = Store::open(&path).expect("store");
    for id in ["c1", "c2"] {
        store
            .insert_console(&Console {
                id: id.to_string(),
                ..console(None, None, None)
            })
            .unwrap();
    }
    (store, path)
}

/// Records a skill package `name` with id `name`, its current version at `/library/<name>`.
fn add_package(store: &Store, name: &str) {
    store
        .insert_extension(&ExtensionPackage {
            id: name.to_string(),
            kind: ExtensionKind::Skill,
            origin: ExtensionOrigin::Import,
            name: name.to_string(),
            description: Some(format!("{name} does things")),
            skills: Vec::new(),
            version: None,
            auto_update: false,
            enabled: true,
            servers: Vec::new(),
            disabled_skills: Vec::new(),
            disabled_servers: Vec::new(),
            created_at: 1,
            current_version: format!("{name}-v"),
            connector: None,
            versions: vec![ExtensionVersion {
                id: format!("{name}-v"),
                version: None,
                path: format!("/library/{name}"),
                installed_at: 1,
            }],
            marketplace: None,
            marketplace_name: None,
            connector_revision: None,
            connector_sign_in: None,
        })
        .unwrap();
}

fn rule(
    console_id: Option<&str>,
    session_kinds: ExtensionSessionKinds,
    agents: Option<Vec<AgentId>>,
) -> ExtensionRule {
    ExtensionRule {
        console_id: console_id.map(str::to_string),
        session_kinds,
        agents,
    }
}

/// An agent beside the test-only one, for rules that name agents.
fn other_agent() -> AgentId {
    AgentId::ALL
        .into_iter()
        .find(|agent| *agent != AgentId::TEST)
        .expect("a registered provider beside the test one")
}

/// The names of the packages a session is given.
fn resolved(store: &Store, console: &str, kind: SessionKind, agent: AgentId) -> Vec<String> {
    store
        .resolve_extensions(console, kind, agent)
        .unwrap()
        .into_iter()
        .map(|package| package.name)
        .collect()
}

#[test]
fn rules_read_back_in_order_and_are_replaced_whole() {
    let (store, _file) = store_with_consoles("extension-rules-roundtrip");
    add_package(&store, "lint");
    assert!(store.extension_rules("lint").unwrap().is_empty());
    let rules = vec![
        rule(Some("c1"), ExtensionSessionKinds::Project, None),
        rule(None, ExtensionSessionKinds::Both, Some(vec![other_agent()])),
    ];
    store.set_extension_rules("lint", &rules).unwrap();
    assert_eq!(store.extension_rules("lint").unwrap(), rules);
    store.set_extension_rules("lint", &rules[1..]).unwrap();
    assert_eq!(store.extension_rules("lint").unwrap(), rules[1..]);
}

#[test]
fn rules_are_refused_for_an_unknown_package_or_console_or_past_the_limit() {
    let (store, _file) = store_with_consoles("extension-rules-refused");
    add_package(&store, "lint");
    let every = rule(None, ExtensionSessionKinds::Both, None);
    let error = store
        .set_extension_rules("nothing", std::slice::from_ref(&every))
        .unwrap_err();
    assert_eq!(code_of(&error.into()), error_code::UNKNOWN_EXTENSION);
    let error = store.extension_rules("nothing").unwrap_err();
    assert_eq!(code_of(&error.into()), error_code::UNKNOWN_EXTENSION);

    let error = store
        .set_extension_rules(
            "lint",
            &[
                every.clone(),
                rule(Some("gone"), ExtensionSessionKinds::Both, None),
            ],
        )
        .unwrap_err();
    assert_eq!(code_of(&error.into()), error_code::UNKNOWN_CONSOLE);
    assert!(
        store.extension_rules("lint").unwrap().is_empty(),
        "a refused replacement changes nothing"
    );

    let error = store
        .set_extension_rules("lint", &vec![every; EXTENSION_MAX_RULES + 1])
        .unwrap_err();
    let error: anyhow::Error = error.into();
    assert_eq!(code_of(&error), error_code::LIMIT_EXCEEDED);
    assert!(error.to_string().contains("at most"), "{error}");
}

/// A launch's packages follow the rules: the console (every console, or one), the session kind and
/// the agents, several rules of a package combining as a union, and a package with no rule reaching
/// nothing.
#[test]
fn a_launch_resolves_the_packages_whose_rules_match_it() {
    let (store, _file) = store_with_consoles("extension-rules-resolve");
    let other = other_agent();
    for name in [
        "everywhere",
        "c1-only",
        "consoles",
        "other-agent",
        "union",
        "unruled",
    ] {
        add_package(&store, name);
    }
    let set =
        |name: &str, rules: Vec<ExtensionRule>| store.set_extension_rules(name, &rules).unwrap();
    set(
        "everywhere",
        vec![rule(None, ExtensionSessionKinds::Both, None)],
    );
    set(
        "c1-only",
        vec![rule(Some("c1"), ExtensionSessionKinds::Both, None)],
    );
    set(
        "consoles",
        vec![rule(None, ExtensionSessionKinds::Console, None)],
    );
    set(
        "other-agent",
        vec![rule(None, ExtensionSessionKinds::Both, Some(vec![other]))],
    );
    // Project sessions of c2, and console sessions of every console.
    set(
        "union",
        vec![
            rule(Some("c2"), ExtensionSessionKinds::Project, None),
            rule(
                None,
                ExtensionSessionKinds::Console,
                Some(vec![AgentId::TEST]),
            ),
        ],
    );

    assert_eq!(
        resolved(&store, "c1", SessionKind::Project, AgentId::TEST),
        ["c1-only", "everywhere"]
    );
    assert_eq!(
        resolved(&store, "c1", SessionKind::Console, AgentId::TEST),
        ["c1-only", "consoles", "everywhere", "union"]
    );
    assert_eq!(
        resolved(&store, "c2", SessionKind::Project, AgentId::TEST),
        ["everywhere", "union"],
        "a single console's package is invisible to another console"
    );
    assert_eq!(
        resolved(&store, "c2", SessionKind::Console, other),
        ["consoles", "everywhere", "other-agent"]
    );

    let package = store
        .resolve_extensions("c1", SessionKind::Project, AgentId::TEST)
        .unwrap()
        .remove(0);
    assert_eq!(
        package,
        ResolvedExtension {
            id: "c1-only".to_string(),
            kind: ExtensionKind::Skill,
            name: "c1-only".to_string(),
            description: Some("c1-only does things".to_string()),
            version_id: "c1-only-v".to_string(),
            dir: PathBuf::from("/library/c1-only"),
            disabled_skills: Vec::new(),
            disabled_servers: Vec::new(),
            connector: None,
        }
    );
}

/// A deleted package's rules go with it, and a deleted console's single-console rules with it,
/// while its every-console rules stay.
#[test]
fn rules_go_with_their_package_and_their_console() {
    let (store, _file) = store_with_consoles("extension-rules-cascade");
    add_package(&store, "lint");
    add_package(&store, "fmt");
    store
        .set_extension_rules(
            "lint",
            &[
                rule(Some("c1"), ExtensionSessionKinds::Both, None),
                rule(None, ExtensionSessionKinds::Project, None),
            ],
        )
        .unwrap();
    store
        .set_extension_rules("fmt", &[rule(None, ExtensionSessionKinds::Both, None)])
        .unwrap();

    let lint_at = store.extension_rules_at_revision("lint").unwrap().revision;
    let fmt_at = store.extension_rules_at_revision("fmt").unwrap().revision;
    // Only the package that lost a rule is named, and its revision moves on.
    assert_eq!(store.delete_console("c1").unwrap(), ["lint"]);
    assert_eq!(
        store.extension_rules("lint").unwrap(),
        [rule(None, ExtensionSessionKinds::Project, None)]
    );
    assert_eq!(
        store.extension_rules_at_revision("lint").unwrap().revision,
        lint_at + 1
    );
    assert_eq!(
        store.extension_rules_at_revision("fmt").unwrap().revision,
        fmt_at
    );

    assert!(store.delete_extension("fmt").unwrap());
    let left: i64 = store
        .lock()
        .query_row(
            "SELECT COUNT(*) FROM extension_rules WHERE package_id = 'fmt'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(left, 0);
    assert_eq!(
        resolved(&store, "c2", SessionKind::Project, AgentId::TEST),
        ["lint"]
    );
}

#[test]
fn a_package_turned_off_reaches_no_session_and_keeps_its_rules() {
    let (store, _file) = store_with_consoles("extension-rules-disabled");
    add_package(&store, "lint");
    add_package(&store, "docs");
    let all = [rule(None, ExtensionSessionKinds::Both, None)];
    store.set_extension_rules("lint", &all).unwrap();
    store.set_extension_rules("docs", &all).unwrap();
    store.set_extension_enabled("lint", false).unwrap();
    assert_eq!(
        resolved(&store, "c1", SessionKind::Console, AgentId::TEST),
        vec!["docs"]
    );
    assert_eq!(store.extension_rules("lint").unwrap(), all);
    store.set_extension_enabled("lint", true).unwrap();
    assert_eq!(
        resolved(&store, "c1", SessionKind::Console, AgentId::TEST),
        vec!["docs", "lint"]
    );
}

/// A connector whose rules match a launch is resolved with its server and no version, and a launch
/// given it records no version of it.
#[test]
fn a_launch_resolves_a_connector_with_its_server() {
    use crate::protocol::{ConnectorServer, ConnectorValue};
    let (store, _file) = store_with_consoles("extension-rules-connector");
    add_package(&store, "skill");
    let server = ConnectorServer::Local {
        command: "acme-mcp".to_string(),
        args: vec!["--stdio".to_string()],
        env: std::collections::BTreeMap::from([(
            "TOKEN".to_string(),
            ConnectorValue::Env {
                text: "${ACME_TOKEN}".to_string(),
            },
        )]),
        cwd: None,
    };
    store
        .insert_extension(&ExtensionPackage {
            id: "acme".to_string(),
            kind: ExtensionKind::Connector,
            origin: ExtensionOrigin::Created,
            name: "acme".to_string(),
            description: None,
            skills: Vec::new(),
            version: None,
            auto_update: false,
            enabled: true,
            servers: Vec::new(),
            disabled_skills: Vec::new(),
            disabled_servers: Vec::new(),
            created_at: 1,
            current_version: String::new(),
            connector: Some(server.clone()),
            versions: Vec::new(),
            marketplace: None,
            marketplace_name: None,
            connector_revision: None,
            connector_sign_in: None,
        })
        .unwrap();
    for id in ["acme", "skill"] {
        store
            .set_extension_rules(id, &[rule(None, ExtensionSessionKinds::Both, None)])
            .unwrap();
    }
    store.insert_console(&console(None, None, None)).unwrap();
    store
        .insert_session(&super::super::test_support::console_session("s1"))
        .unwrap();
    let given = store
        .resolve_and_record_extensions("s1", "c1", SessionKind::Project, AgentId::TEST)
        .unwrap();
    assert_eq!(store.extension_version_users("skill-v").unwrap(), ["s1"]);
    assert!(store.extension_version_users("").unwrap().is_empty());
    assert_eq!(
        given[0],
        ResolvedExtension {
            id: "acme".to_string(),
            kind: ExtensionKind::Connector,
            name: "acme".to_string(),
            description: None,
            version_id: String::new(),
            dir: PathBuf::new(),
            disabled_skills: Vec::new(),
            disabled_servers: Vec::new(),
            connector: Some(server),
        }
    );
    assert_eq!(given[1].name, "skill");
}
