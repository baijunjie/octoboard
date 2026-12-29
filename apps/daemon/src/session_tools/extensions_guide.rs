//! The guide a session reads before it looks at or changes Octoboard's extension library
//! (`extensions_guide`). The role descriptions name only this tool for the library, which keeps
//! the hub session's instruction file within its size budget; the guide names every other
//! extension tool, with when to use it, and is held to the catalogue by the tests below.

use serde_json::{json, Value};

use crate::protocol::SessionKind;

use super::catalogue::tool_by_name;

/// One extension tool, as the guide presents it.
pub(crate) struct GuidedTool {
    pub name: &'static str,
    pub when: &'static str,
}

/// The extension tools the guide names in the role descriptions' place, in the order it lists
/// them: the reads first, then the hub session's own tools, then its writes.
pub(crate) const GUIDED_TOOLS: &[GuidedTool] = &[
    GuidedTool {
        name: "list_extensions",
        when: "start here: the packages, each with the rules that say which sessions it reaches",
    },
    GuidedTool {
        name: "list_extension_files",
        when: "the files of a package, as the version new sessions are given holds them",
    },
    GuidedTool {
        name: "read_extension_file",
        when: "one file of a package, to see what a skill or plugin does",
    },
    GuidedTool {
        name: "list_extension_marketplaces",
        when: "the plugin marketplaces the library installs packages from",
    },
    GuidedTool {
        name: "list_marketplace_plugins",
        when: "what a marketplace offers, and which of its plugins are installed",
    },
    GuidedTool {
        name: "refresh_extension_marketplace",
        when: "read a marketplace's catalogue again before listing what it offers now; changes \
               no package and asks nothing",
    },
    GuidedTool {
        name: "check_extension_updates",
        when: "find which marketplace packages have another version offered; installs nothing \
               and asks nothing",
    },
    GuidedTool {
        name: "test_connector",
        when: "check that a connector's or a plugin's MCP server connects and lists its tools, as \
               a launch would give it; changes nothing and asks nothing",
    },
    GuidedTool {
        name: "sign_in_connector",
        when: "ask the user to sign in to an OAuth connector or plugin server on their device; always asks, then sends the outcome by message",
    },
    GuidedTool {
        name: "add_extension_marketplace",
        when: "add a marketplace (a folder, a git URL or `owner/repo`) to install plugins from",
    },
    GuidedTool {
        name: "remove_extension_marketplace",
        when: "remove a marketplace; its packages stay, but can no longer be updated",
    },
    GuidedTool {
        name: "install_marketplace_plugin",
        when: "install a plugin a marketplace offers (given the rule for every session unless you \
               pass others in the same approval)",
    },
    GuidedTool {
        name: "import_extension",
        when: "import a skill or plugin from a folder, zip archive or git repository (given the \
               rule for every session unless you pass others in the same approval)",
    },
    GuidedTool {
        name: "install_extension_update",
        when: "bring a marketplace's package up to the version offered now",
    },
    GuidedTool {
        name: "set_extension_auto_update",
        when: "turn a marketplace package's automatic updates on or off",
    },
    GuidedTool {
        name: "set_extension_enabled",
        when: "turn a package (a skill, or a whole plugin) off so it reaches no session, or on \
               again, or one skill of a plugin on its own; it keeps its rules, and a built-in \
               one can be turned off too",
    },
    GuidedTool {
        name: "delete_extension",
        when: "delete a package with its stored versions; a built-in one cannot be deleted, \
               turn it off instead",
    },
    GuidedTool {
        name: "set_extension_rules",
        when: "set which sessions a package reaches (hub or project sessions, of some workspaces, \
               of an agent); no rule reaches none",
    },
    GuidedTool {
        name: "create_connector",
        when: "add an MCP server for sessions, from its definition or an MCP JSON (given the rule \
               for every session unless you pass others in the same approval); a token only as \
               `${VAR}` or a secret the user fills in",
    },
    GuidedTool {
        name: "update_connector",
        when: "change a connector's name, description or server; on, off, rules and deletion are \
               the package tools above",
    },
    GuidedTool {
        name: "update_plugin_server",
        when: "configure an MCP server a plugin declares: values for the variables it names, its \
               environment variables or headers, or have Octoboard sign in to it; a token only as \
               `${VAR}` or a secret the user fills in",
    },
];

/// What the guide says of the library to every session.
const ABOUT: &str =
    "Octoboard's extension library holds the skill, plugin and connector packages Octoboard \
    hands to the sessions it launches, whatever their agent or account, without writing anything \
    into a project or an agent's own configuration. A package reaches the sessions its assignment \
    rules match, and none while it has no rule or is turned off; a package that is imported, \
    installed or created starts with one rule matching every session. The library is the user's.";

/// What the guide says of connectors, to every session.
const CONNECTORS: &str = "A connector is a package holding one standalone MCP server, a local \
    command or a remote URL, defined in Octoboard: the sessions its rules match get it beside \
    their agent's own servers, and it wins over a plugin's or the account's own server of the \
    same name. Its secrets are kept in the system's credential store, or in a private file of \
    Octoboard's where the system has none or refuses, and never shown: the library tells only \
    whether each is set.";

/// What the guide says of connector secrets to a session that can change the library.
const CONNECTOR_SECRETS: &str = "Never pass a token's value through a tool: give it as an \
    environment reference (`${VAR}`), or create the entry as a secret that is not set and ask the \
    user to fill it in Settings.";

/// What the guide says of when a change applies, to every session.
const WHEN_IT_APPLIES: &str = "A change to the library reaches only sessions started or \
    restarted from then on: a running session, this one included, keeps the packages and \
    versions it was launched with.";

/// What the guide says to a session that can change the library.
const CHANGING: &str = "Change the library only when the user asked you to. Each change is put \
    to the user first, and the call waits for their answer, for several minutes at most, unless \
    the user has chosen to have extension changes approved automatically, in which case it runs \
    at once. A refusal, or no answer in time, comes back as an error and changes nothing; what \
    could never be carried out (an unknown package, a built-in one's deletion) is refused before \
    the user is asked. Cancelling the call withdraws the request. OAuth sign-in always needs an explicit answer on the device that will open the browser.";

/// What the guide says to a session that only reads the library.
const READING_ONLY: &str = "You read the library only: a hub session changes it, with the \
    user's approval.";

/// What `extensions_guide` answers a session of `kind`: the library, when a change applies, and
/// the extension tools that session is offered, each with when to use it.
pub(crate) fn read(kind: SessionKind, worker: bool) -> Value {
    let offered: Vec<&GuidedTool> = GUIDED_TOOLS
        .iter()
        .filter(|tool| tool_by_name(kind, worker, tool.name).is_some())
        .collect();
    let changes = offered
        .iter()
        .any(|tool| tool.name == "set_extension_rules");
    let mut guide = vec![ABOUT, CONNECTORS, WHEN_IT_APPLIES];
    if changes {
        guide.extend([CHANGING, CONNECTOR_SECRETS]);
    } else {
        guide.push(READING_ONLY);
    }
    let tools: Vec<Value> = offered
        .iter()
        .map(|tool| json!({ "tool": tool.name, "when": tool.when }))
        .collect();
    json!({ "guide": guide.join("\n\n"), "tools": tools })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session_tools::catalogue::tools_for;

    /// The guide names, for each kind of session, exactly the extension tools it is offered other
    /// than itself: a tool added to the library's family and left out of the guide fails here.
    #[test]
    fn the_guide_names_every_extension_tool_the_session_is_offered() {
        for (kind, worker) in [
            (SessionKind::Hub, false),
            (SessionKind::Project, false),
            (SessionKind::Project, true),
        ] {
            let answer = read(kind, worker);
            let named: Vec<&str> = answer["tools"]
                .as_array()
                .unwrap()
                .iter()
                .map(|tool| tool["tool"].as_str().unwrap())
                .collect();
            let offered: Vec<&str> = tools_for(kind, worker)
                .iter()
                .map(|tool| tool.name)
                .filter(|name| GUIDED_TOOLS.iter().any(|tool| tool.name == *name))
                .collect();
            assert_eq!(named, offered, "{kind:?} worker {worker}");
            let guide = answer["guide"].as_str().unwrap();
            assert!(guide.contains("started or restarted"), "{guide}");
        }
        assert_eq!(
            read(SessionKind::Hub, false)["tools"]
                .as_array()
                .unwrap()
                .len(),
            21
        );
        assert_eq!(
            read(SessionKind::Project, true)["tools"]
                .as_array()
                .unwrap()
                .len(),
            5
        );
    }

    /// A hub session is told its changes wait for the user's approval; a project session that
    /// it only reads.
    #[test]
    fn the_guide_says_who_changes_the_library_and_how() {
        let workspace = read(SessionKind::Hub, false);
        let workspace = workspace["guide"].as_str().unwrap();
        assert!(workspace.contains("approved automatically"), "{workspace}");
        assert!(workspace.contains("`${VAR}`"), "{workspace}");
        assert!(!workspace.contains("You read the library only"));
        let project = read(SessionKind::Project, false);
        let project = project["guide"].as_str().unwrap();
        assert!(project.contains("You read the library only"), "{project}");
        assert!(!project.contains("approved automatically"));
        assert!(project.contains("connector"), "{project}");
        assert!(!project.contains("`${VAR}`"));
    }

    /// Every tool the guide names is in the catalogue under that name.
    #[test]
    fn every_guided_tool_is_in_the_catalogue() {
        for tool in GUIDED_TOOLS {
            assert!(
                tool_by_name(SessionKind::Hub, false, tool.name).is_some(),
                "{}",
                tool.name
            );
        }
    }
}
