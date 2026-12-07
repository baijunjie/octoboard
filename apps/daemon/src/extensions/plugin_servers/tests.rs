use super::*;

fn env(pairs: &[(&str, &str)]) -> HashMap<String, String> {
    pairs
        .iter()
        .map(|(key, value)| (key.to_string(), value.to_string()))
        .collect()
}

fn env_value(text: &str) -> ConnectorValue {
    ConnectorValue::Env {
        text: text.to_string(),
    }
}

fn plain(text: &str) -> ConnectorValue {
    ConnectorValue::Plain {
        text: text.to_string(),
    }
}

fn local() -> ConnectorServer {
    ConnectorServer::Local {
        command: "${BIN:-npx}".to_string(),
        args: vec!["--region".to_string(), "${REGION}".to_string()],
        env: BTreeMap::from([("API_KEY".to_string(), env_value("${MY_KEY}"))]),
        cwd: None,
    }
}

fn remote() -> ConnectorServer {
    ConnectorServer::Remote {
        url: "https://${HOST}/mcp".to_string(),
        transport: ConnectorTransport::StreamableHttp,
        headers: BTreeMap::from([("Authorization".to_string(), env_value("Bearer ${TOKEN}"))]),
        oauth: None,
    }
}

/// A definition lists the variables it names with where, whatever a default says, and passes over
/// a name no environment variable can have.
#[test]
fn a_definition_lists_the_variables_it_names_and_where() {
    let named = named_variables(&local());
    let names: Vec<_> = named
        .iter()
        .map(|variable| variable.name.as_str())
        .collect();
    assert_eq!(names, ["BIN", "MY_KEY", "REGION"]);
    assert_eq!(named[0].places, [PluginServerPlace::Command]);
    assert_eq!(named[1].places, [PluginServerPlace::Env]);
    assert_eq!(named[2].places, [PluginServerPlace::Args]);
    assert!(named_variables(&ConnectorServer::Remote {
        url: "https://x.test/${a-b}".to_string(),
        transport: ConnectorTransport::Sse,
        headers: BTreeMap::new(),
        oauth: None,
    })
    .is_empty());
}

/// A value given to a variable, the launch's environment or a default each fill a reference, in
/// that order; one nothing fills makes the server missing it.
#[test]
fn a_reference_is_filled_from_the_value_then_the_environment_then_the_default() {
    let values = Values {
        variables: BTreeMap::from([("REGION".to_string(), plain("eu-${x}"))]),
        ..Values::default()
    };
    let secrets = Secrets::default();
    let settled = settle(
        &local(),
        &values,
        &secrets,
        &env(&[("MY_KEY", "k"), ("REGION", "us")]),
    );
    assert_eq!(
        settled,
        Some(Settled::Local {
            command: "npx".to_string(),
            args: vec!["--region".to_string(), "eu-${x}".to_string()],
            env: BTreeMap::from([("API_KEY".to_string(), "k".to_string())]),
        })
    );
    assert_eq!(missing_variables(&local(), &values, &env(&[])), ["MY_KEY"]);
    assert_eq!(
        missing_variables(&local(), &values, &env(&[("MY_KEY", "")])),
        Vec::<String>::new()
    );
    assert_eq!(settle(&local(), &values, &secrets, &env(&[])), None);
}

/// A value given to an entry replaces the plugin's own, whole, so what the plugin's value named is
/// no longer missing; a header matches without regard to case; an entry may be added.
#[test]
fn a_given_entry_replaces_the_plugins_own_and_may_be_added() {
    let values = Values {
        variables: BTreeMap::from([("HOST".to_string(), plain("h.test"))]),
        headers: BTreeMap::from([
            ("authorization".to_string(), plain("Basic x")),
            ("X-Extra".to_string(), env_value("${EXTRA}")),
        ]),
        ..Values::default()
    };
    assert_eq!(
        missing_variables(&remote(), &values, &env(&[])),
        ["EXTRA"],
        "TOKEN's header is replaced; the added one names EXTRA"
    );
    let settled = settle(
        &remote(),
        &values,
        &Secrets::default(),
        &env(&[("EXTRA", "e")]),
    );
    assert_eq!(
        settled,
        Some(Settled::Remote {
            url: "https://h.test/mcp".to_string(),
            headers: BTreeMap::from([
                ("X-Extra".to_string(), "e".to_string()),
                ("authorization".to_string(), "Basic x".to_string()),
            ]),
            sse: false,
        })
    );
}

/// A secret is read from the credential store's values; one that is not there, or not set, leaves
/// the server unsettled.
#[test]
fn a_secret_fills_its_variable_and_one_not_set_fills_nothing() {
    let values = Values {
        variables: BTreeMap::from([
            ("REGION".to_string(), ConnectorValue::Secret { set: true }),
            ("MY_KEY".to_string(), ConnectorValue::Secret { set: false }),
        ]),
        ..Values::default()
    };
    assert_eq!(missing_variables(&local(), &values, &env(&[])), ["MY_KEY"]);
    let secrets = Secrets {
        variables: BTreeMap::from([("REGION".to_string(), "sec".to_string())]),
        ..Secrets::default()
    };
    // A secret that is set but not in `secrets` (and so one not set) leaves the server unsettled.
    assert_eq!(
        settle(&local(), &values, &secrets, &env(&[("MY_KEY", "k")])),
        None
    );
    let mut all_set = values.clone();
    all_set.variables.remove("MY_KEY");
    assert!(settle(&local(), &all_set, &secrets, &env(&[("MY_KEY", "k")])).is_some());
    assert_eq!(
        settle(
            &local(),
            &values,
            &Secrets::default(),
            &env(&[("MY_KEY", "k")])
        ),
        None
    );
}

/// The common format a launch reads becomes a definition with `env` values, and none for a form
/// no definition has.
#[test]
fn the_common_format_becomes_a_definition() {
    let server =
        serde_json::json!({"type": "http", "url": "https://x.test", "headers": {"A": "${B}"}});
    assert_eq!(
        definition_of(&server),
        Some(ConnectorServer::Remote {
            url: "https://x.test".to_string(),
            transport: ConnectorTransport::StreamableHttp,
            headers: BTreeMap::from([("A".to_string(), env_value("${B}"))]),
            oauth: None,
        })
    );
    assert_eq!(definition_of(&serde_json::json!({"type": "http"})), None);
}
