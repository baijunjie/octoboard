use super::*;

const BARE: &str = "policy:\n  allow_implicit_invocation: false\n";

/// What the skill's own file tells the user of the skill stays, wherever it stands in the file and
/// whatever policy the file states.
#[test]
fn the_policy_follows_the_interface_of_a_skills_own_file() {
    assert_eq!(user_only_policy(None), BARE);
    let interface = "interface:\n  display_name: \"A: \\\"b\\\"\"\n  short_description: Say it\n  icon_small: './a''b.svg'\n";
    let with_it = format!("{interface}{BARE}");
    for own in [
        interface.to_string(),
        format!("\u{feff}---\n# About\n{interface}policy: {{allow_implicit_invocation: true}}\n"),
        format!("policy:\n    # why\n    allow_implicit_invocation: true\n    products:\n      - codex\n{interface}"),
        format!("policy:\n# why\n  allow_implicit_invocation: true\n{interface}"),
        format!("{interface}policy: {{\n  allow_implicit_invocation: true\n}}\n"),
        interface.replace("  short", "# why\n      # deeper\n  short"),
        interface.replace('\n', "\r\n"),
    ] {
        assert_eq!(user_only_policy(Some(&own)), with_it, "{own}");
    }
}

/// Of a file whose lines may mean something else than they look like, or that Codex may not take,
/// nothing stays.
#[test]
fn a_file_that_is_not_plain_leaves_the_policy_alone() {
    for own in [
        "",
        "interface:\n",
        "policy:\n# why\n  allow_implicit_invocation: true\n",
        "policy: {\n  allow_implicit_invocation: true\n}\n",
        "policy:\n      # why\n  allow_implicit_invocation: true\n",
        "%YAML 1.2\n---\ninterface:\n  display_name: A\n",
        "{policy: {allow_implicit_invocation: true}}",
        "policy: {\ninterface:\n  display_name: A\n}\n",
        "a: \"b\ninterface:\n  display_name: A\n\"\n",
        "interface: {display_name: A}\n",
        "interface:\n  display_name: \"A\nb\"\n",
        "interface:\n  display_name: {\n}\n",
        "interface:\n  display_name: |\n    A\n",
        "interface:\n  display_name: A\n    and b\n",
        "interface:\n  display_name: A\n  display_name: B\n",
        "interface:\n  display_name: 1\n",
        "interface:\n  display_name: true\n",
        "interface:\n  display_name: \"\\q\"\n",
        "interface:\n\tdisplay_name: A\n",
        "interface:\n  display_name: *a\n",
    ] {
        assert_eq!(user_only_policy(Some(own)), BARE, "{own}");
    }
}
