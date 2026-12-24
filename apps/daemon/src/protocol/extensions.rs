//! The extension library: the skill and plugin packages Octoboard keeps under
//! `~/.octoboard/extensions/`, and the connectors (standalone MCP servers) defined in Octoboard,
//! that it hands to the sessions it launches. A skill or plugin package is recorded once, with one
//! or more stored versions side by side, each a directory of its own that is never edited; a
//! connector is a record alone, its server's definition, with no files and no versions. Clients
//! import a package from a folder or a zip archive, create and edit a connector, list the library,
//! read a package's files and delete a package as a whole, with the requests of those names; every
//! client hears of a change to the library from an `extension_list` broadcast. The library itself
//! is `crate::extensions`; its records are the store's `extension_packages` and
//! `extension_versions`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::{AgentId, FileContent};

/// The most bytes a package holds, all its files together, unpacked.
pub const EXTENSION_MAX_BYTES: u64 = 64 * 1024 * 1024;
/// The most files and directories a package holds.
pub const EXTENSION_MAX_ENTRIES: usize = 10_000;
/// The most bytes of a file `read_extension_file` returns; a longer file is cut there.
pub const EXTENSION_MAX_READ_BYTES: usize = 512 * 1024;
/// The most characters of a package's name.
pub const EXTENSION_MAX_NAME_CHARS: usize = 64;
/// The most arguments, environment variables or request headers a connector's server has, each.
pub const CONNECTOR_MAX_ENTRIES: usize = 100;
/// The most characters of one text of a connector's server: its command, an argument, its working
/// directory, its URL, a variable's or header's name or value.
pub const CONNECTOR_MAX_TEXT_CHARS: usize = 8 * 1024;

/// What a package is: a skill (a directory with a `SKILL.md`), a plugin (a directory with a
/// `plugin.json` manifest, which may hold skills, MCP servers, hooks, agents and commands), or a
/// connector (one standalone MCP server defined in Octoboard, with no files).
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExtensionKind {
    Skill,
    Plugin,
    Connector,
}

/// Where a package came from: installed from a marketplace, imported by the user from a folder
/// or an archive, shipped with Octoboard, or, for a connector, created in Octoboard (by hand, from
/// an MCP JSON, or as a copy of an account's own server: each stores the same record). A package's
/// name is unique within its origin, so a connector's is unique among connectors.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExtensionOrigin {
    Marketplace,
    Import,
    BuiltIn,
    Created,
}

/// The value of one environment variable or request header of a connector's server, as the daemon
/// reports it. A later kind may be added; a client reads an unknown `kind` as a value it cannot
/// show.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ConnectorValue {
    /// `text` as it is written: a `${…}` in it is kept as it stands.
    Plain { text: String },
    /// `text` with each `${NAME}` and `${NAME:-default}` in it replaced from the environment of
    /// the launch the connector is given to, as a plugin's MCP server's references are
    /// (`Bearer ${API_TOKEN}`, say).
    Env { text: String },
    /// A secret kept in the system's credential store or the secrets file, never in the database
    /// and never on the wire: only whether one is `set`. One that is not set is a slot the user is
    /// still to fill.
    Secret { set: bool },
}

/// The value of one environment variable or request header of a connector's server, as a client
/// sends it in `create_connector` and `update_connector`. A [`ConnectorValue`] read from the daemon
/// reads as one, keeping what it says.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ConnectorValueInput {
    /// As [`ConnectorValue::Plain`].
    Plain { text: String },
    /// As [`ConnectorValue::Env`].
    Env { text: String },
    /// A secret: with `value`, that value (not blank) is kept in the system's credential store or
    /// the secrets file, in place of a secret this entry had; without one, `set: true` keeps the
    /// secret this entry has (refused where it has none that is set), and `set: false`, or `set`
    /// left out, leaves the entry a secret that is not set, removing one it had.
    Secret {
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        value: Option<String>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        set: bool,
    },
}

/// How a connector's remote server is reached.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectorTransport {
    /// MCP's streamable HTTP transport.
    StreamableHttp,
    /// The older HTTP with server-sent events transport.
    Sse,
}

/// A connector's MCP server: a local command the agent starts, or a remote server it reaches.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ConnectorServer {
    /// A command the agent starts and speaks to over its standard input and output.
    Local {
        /// The program to run: a name looked up on the `PATH`, or a path.
        command: String,
        /// Its arguments, in order.
        #[serde(default)]
        args: Vec<String>,
        /// The environment variables it is started with besides the session's own, by name.
        #[serde(default)]
        env: BTreeMap<String, ConnectorValue>,
        /// The absolute directory it is started in, on the daemon's host; absent for the
        /// session's own.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        cwd: Option<String>,
    },
    /// A server reached over HTTP.
    Remote {
        /// Its `http` or `https` URL.
        url: String,
        transport: ConnectorTransport,
        /// The request headers sent with every request, by name.
        #[serde(default)]
        headers: BTreeMap<String, ConnectorValue>,
        /// Present where the server signs in with OAuth: Octoboard signs in to it once for the
        /// whole application (`sign_in_connector`) and forwards every session's requests to it with
        /// the token, the session being given a server of Octoboard's own in its place. Only a
        /// server over streamable HTTP signs in with OAuth.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        oauth: Option<ConnectorOAuth>,
    },
}

/// How Octoboard signs in to a connector's remote server with OAuth. Without a client id, the
/// sign-in registers a client with the server's dynamic client registration, which a server that
/// offers none refuses.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConnectorOAuth {
    /// The client id the server's operator issued, for a server that offers no dynamic client
    /// registration; absent to register one at each sign-in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub client_id: Option<String>,
    /// The secret of that client, always a secret kept in the system's credential store or the
    /// secrets file; absent for a client with none (a public client).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub client_secret: Option<ConnectorValue>,
}

/// [`ConnectorOAuth`] as a client sends it in `create_connector` and `update_connector`.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
pub struct ConnectorOAuthInput {
    /// As [`ConnectorOAuth::client_id`]; absent or blank for none.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub client_id: Option<String>,
    /// As [`ConnectorOAuth::client_secret`]: only a value of the `secret` kind, which keeps, sets
    /// or clears it as for a header; absent for none, removing one it had.
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub client_secret: Option<ConnectorValueInput>,
}

/// Whether Octoboard is signed in to a connector's server that signs in with OAuth. A later state
/// may be added; a client reads an unknown one as `signed_out`.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectorSignInState {
    /// Never signed in, or signed out: the sessions' requests to it fail, saying to sign in.
    SignedOut,
    /// Signed in: the sessions' requests are forwarded with the token, refreshed as it runs out.
    SignedIn,
    /// Was signed in, but the token could not be refreshed or the server refused it: the
    /// sessions' requests fail, saying to sign in again.
    Expired,
}

/// How a connector's browser sign-in ended. A later outcome may be added; a client reads an unknown
/// one as `failed`.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectorSignInOutcome {
    Succeeded,
    Failed,
    Cancelled,
    TimedOut,
}

/// Why the daemon expired a sign-in by itself.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SignInExpiry {
    /// The address the server's URL now settles to is not the one the sign-in was made for
    /// (`ConnectorSignIn::address_changed_through` says what moved it).
    AddressChanged,
}

/// What moved the address a plugin server's sign-in was made for.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AddressChangedThrough {
    /// A value given to a variable the URL names (`update_plugin_server`).
    Variable,
    /// The plugin's update: another version became current.
    Update,
    /// The login shell's environment, as a capture or a launch had it.
    Environment,
}

/// The sign-in of a connector whose server signs in with OAuth.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConnectorSignIn {
    pub state: ConnectorSignInState,
    /// When the last sign-in finished, in milliseconds since the epoch; absent while signed out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub signed_in_at: Option<i64>,
    /// Why the sign-in is `expired`, in the words of the server or the daemon; absent otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub error: Option<String>,
    /// Why the sign-in is `expired` where the daemon expired it for a reason it can say in a code
    /// (`error` is then absent); absent otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub expiry: Option<SignInExpiry>,
    /// With `expiry` `address_changed`, what moved the address of a plugin's server that the
    /// sign-in was for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub address_changed_through: Option<AddressChangedThrough>,
    /// The run (as `connector_sign_in_started` gives it) of the browser sign-in that waits for its
    /// answer now, whatever the state: a client that reads the library afresh knows to go on
    /// waiting for that run. Absent when none waits.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub waiting_run: Option<u64>,
}

/// A connector's MCP server as a client sends it in `create_connector` and `update_connector`: a
/// [`ConnectorServer`] whose values are [`ConnectorValueInput`]s.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ConnectorServerInput {
    /// As [`ConnectorServer::Local`].
    Local {
        command: String,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        args: Vec<String>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        env: BTreeMap<String, ConnectorValueInput>,
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        cwd: Option<String>,
    },
    /// As [`ConnectorServer::Remote`].
    Remote {
        url: String,
        transport: ConnectorTransport,
        #[serde(default)]
        #[cfg_attr(test, ts(optional = nullable))]
        headers: BTreeMap<String, ConnectorValueInput>,
        /// As [`ConnectorServer::Remote`]'s `oauth`; absent for a server that does not sign in
        /// with OAuth.
        #[serde(default)]
        #[cfg_attr(test, ts(optional))]
        oauth: Option<ConnectorOAuthInput>,
    },
}

/// Which of a connector's maps an entry with a secret value is in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum ConnectorSecretField {
    /// An environment variable of a local server.
    Env,
    /// A request header of a remote server.
    Headers,
    /// The value given to a variable a plugin's MCP server's definition names (`variables` of
    /// `update_plugin_server`); only a plugin's server has any.
    Variables,
    /// The OAuth client secret of a remote server that signs in with OAuth, under the name
    /// [`OAUTH_CLIENT_SECRET`].
    OAuth,
}

/// The name a remote server's OAuth client secret is kept under, in the field
/// [`ConnectorSecretField::OAuth`].
pub const OAUTH_CLIENT_SECRET: &str = "client_secret";

impl ConnectorSecretField {
    /// The name the field has on the wire and in the database.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Env => "env",
            Self::Headers => "headers",
            Self::Variables => "variables",
            Self::OAuth => "oauth",
        }
    }

    pub fn of(name: &str) -> Option<Self> {
        match name {
            "env" => Some(Self::Env),
            "headers" => Some(Self::Headers),
            "variables" => Some(Self::Variables),
            "oauth" => Some(Self::OAuth),
            _ => None,
        }
    }
}

impl ExtensionKind {
    /// The name the kind has on the wire.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Skill => "skill",
            Self::Plugin => "plugin",
            Self::Connector => "connector",
        }
    }
}

impl ConnectorServer {
    /// The server with each of its values (an environment variable's, a header's, and an OAuth
    /// client secret) replaced by what `map` makes of it, given the field the value is in, the
    /// name of its entry (`OAUTH_CLIENT_SECRET` for the OAuth client secret) and the value.
    pub fn map_values(
        self,
        map: impl Fn(ConnectorSecretField, &str, ConnectorValue) -> ConnectorValue,
    ) -> Self {
        let values = |field: ConnectorSecretField, entries: BTreeMap<String, ConnectorValue>| {
            entries
                .into_iter()
                .map(|(name, value)| {
                    let mapped = map(field, &name, value);
                    (name, mapped)
                })
                .collect()
        };
        match self {
            Self::Local {
                command,
                args,
                env,
                cwd,
            } => Self::Local {
                command,
                args,
                env: values(ConnectorSecretField::Env, env),
                cwd,
            },
            Self::Remote {
                url,
                transport,
                headers,
                oauth,
            } => Self::Remote {
                url,
                transport,
                headers: values(ConnectorSecretField::Headers, headers),
                oauth: oauth.map(|oauth| ConnectorOAuth {
                    client_id: oauth.client_id,
                    client_secret: oauth.client_secret.map(|secret| {
                        map(ConnectorSecretField::OAuth, OAUTH_CLIENT_SECRET, secret)
                    }),
                }),
            },
        }
    }

    /// The server as `create_connector` takes it, a secret it holds kept as it is (`set`, no value).
    pub fn into_input(self) -> ConnectorServerInput {
        let input = |value: ConnectorValue| match value {
            ConnectorValue::Plain { text } => ConnectorValueInput::Plain { text },
            ConnectorValue::Env { text } => ConnectorValueInput::Env { text },
            ConnectorValue::Secret { set } => ConnectorValueInput::Secret { value: None, set },
        };
        let values = |entries: BTreeMap<String, ConnectorValue>| {
            entries
                .into_iter()
                .map(|(name, value)| (name, input(value)))
                .collect()
        };
        match self {
            Self::Local {
                command,
                args,
                env,
                cwd,
            } => ConnectorServerInput::Local {
                command,
                args,
                env: values(env),
                cwd,
            },
            Self::Remote {
                url,
                transport,
                headers,
                oauth,
            } => ConnectorServerInput::Remote {
                url,
                transport,
                headers: values(headers),
                oauth: oauth.map(|oauth| ConnectorOAuthInput {
                    client_id: oauth.client_id,
                    client_secret: oauth.client_secret.map(input),
                }),
            },
        }
    }
}

impl ConnectorServerInput {
    /// The server as a client is shown it: a secret only as set or not set, whatever value it
    /// carries.
    pub fn shown(&self) -> ConnectorServer {
        let value = |value: &ConnectorValueInput| match value {
            ConnectorValueInput::Plain { text } => ConnectorValue::Plain { text: text.clone() },
            ConnectorValueInput::Env { text } => ConnectorValue::Env { text: text.clone() },
            ConnectorValueInput::Secret { value, set } => ConnectorValue::Secret {
                set: value.is_some() || *set,
            },
        };
        let values = |entries: &BTreeMap<String, ConnectorValueInput>| {
            entries
                .iter()
                .map(|(name, entry)| (name.clone(), value(entry)))
                .collect()
        };
        match self {
            Self::Local {
                command,
                args,
                env,
                cwd,
            } => ConnectorServer::Local {
                command: command.clone(),
                args: args.clone(),
                env: values(env),
                cwd: cwd.clone(),
            },
            Self::Remote {
                url,
                transport,
                headers,
                oauth,
            } => ConnectorServer::Remote {
                url: url.clone(),
                transport: *transport,
                headers: values(headers),
                oauth: oauth.as_ref().map(|oauth| ConnectorOAuth {
                    client_id: oauth.client_id.clone(),
                    client_secret: oauth.client_secret.as_ref().map(value),
                }),
            },
        }
    }
}

/// The most bytes of an MCP JSON `parse_mcp_json` reads, pasted or from a file.
pub const MCP_JSON_MAX_BYTES: usize = 1024 * 1024;

/// One server of an MCP JSON as `parse_mcp_json` read it: the connector it would be created as, or
/// why it would be skipped. Nothing is stored.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ParsedMcpServer {
    /// The server's name as the JSON writes it.
    pub name: String,
    /// The definition `create_connector` would be given, its values plain or `${VAR}` as the JSON
    /// writes them; absent where the entry gives none (`skip` says why).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub server: Option<ConnectorServer>,
    /// Why the server would not be created; absent for one that would.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub skip: Option<McpJsonSkip>,
}

/// Why a server of an MCP JSON would not be created.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct McpJsonSkip {
    pub reason: McpJsonSkipReason,
    /// The entry's field at fault, for `invalid_field`: `type`, `command`, `args`, `env`, `cwd`,
    /// `url` or `headers`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub field: Option<String>,
}

/// Why a server of an MCP JSON would not be created. A later reason may be added; a client reads
/// an unknown one as a server that would not be created.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum McpJsonSkipReason {
    /// A connector of the same name, compared without regard to case, is in the library, or an
    /// earlier server of the JSON has it.
    NameTaken,
    /// The name is not 1 to 64 letters, digits, `-` and `_`, or is `octoboard`.
    NameInvalid,
    /// The entry has neither a command nor a URL.
    NoCommandOrUrl,
    /// The entry names a transport no connector has (a WebSocket, say).
    UnsupportedTransport,
    /// A field breaks the connector rules `create_connector` checks, or is not of the type the
    /// form gives it; `field` names it.
    InvalidField,
}

/// One stored version of a package: a directory of the library, never edited.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionVersion {
    /// The id the daemon gave this stored version.
    pub id: String,
    /// The version its manifest states; absent where it states none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub version: Option<String>,
    /// The absolute path of the version's directory on the daemon's host.
    pub path: String,
    /// Milliseconds since the epoch.
    pub installed_at: i64,
}

/// One skill a package holds: the skill of a skill package, or one of the skills a plugin keeps in
/// its `skills/` directory or in a directory its manifest's `skills` names.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionSkill {
    /// The name its `SKILL.md` states, else its directory's name for a plugin's skill and the
    /// package's for a skill package's.
    pub name: String,
    /// The skill's directory, which holds its `SKILL.md` and the files it keeps beside it: its path
    /// below the package's directory, `/`-separated in the wire form of paths
    /// (`list_extension_files` lists them under it); empty for a skill package's skill, whose
    /// directory is the package's.
    #[serde(default)]
    pub dir: String,
    /// The description its `SKILL.md` states; absent where it states none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
}

/// Where a plugin's MCP server's definition names a variable. A later place may be added; a client
/// passes over one it does not know.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PluginServerPlace {
    /// The command of a local server.
    Command,
    /// An argument of a local server.
    Args,
    /// The URL of a remote server.
    Url,
    /// The value of an environment variable of a local server.
    Env,
    /// The value of a request header of a remote server.
    Headers,
}

/// A variable (`${NAME}` or `${NAME:-default}`) a plugin's MCP server's definition names, which
/// can be given a value.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PluginServerVariable {
    pub name: String,
    /// The places the definition names it in, in the order of [`PluginServerPlace`].
    pub places: Vec<PluginServerPlace>,
}

/// One MCP server of a plugin as the library lists it: its definition, which is the plugin's, and
/// what the user gave it.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PluginServer {
    pub name: String,
    /// The server as the current version's files declare it: no `cwd` and no `oauth`, the plugin's
    /// root put in for a `${..._PLUGIN_ROOT}` reference, and each value of `env` or `headers` an
    /// `env` value, since a launch expands its references. Absent where it could not be read.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub definition: Option<ConnectorServer>,
    /// The variables the definition names whose name an environment variable can have, sorted by
    /// name: the only ones that can be given a value. Absent where it names none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub named_variables: Vec<PluginServerVariable>,
    /// The values given to variables, `plain` or `secret`; absent for none.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub variables: BTreeMap<String, ConnectorValue>,
    /// The values given to a local server's environment variables; absent for none.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub env: BTreeMap<String, ConnectorValue>,
    /// The values given to a remote server's request headers; absent for none.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub headers: BTreeMap<String, ConnectorValue>,
    /// Present where Octoboard signs in to the server.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub oauth: Option<ConnectorOAuth>,
    /// The sign-in, present with `oauth`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub sign_in: Option<ConnectorSignIn>,
    /// How many times `update_plugin_server` changed it, from 0; a client names the one it read as
    /// the `base_revision` of its next `update_plugin_server`.
    pub revision: i64,
    /// The variables a launch would find missing, which leaves the server out: the names no value
    /// given, the login shell's environment as last captured, nor a default fills, sorted. Absent
    /// where there are none, and while nothing was captured yet.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub missing_variables: Vec<String>,
    /// The agents whose own configuration currently takes precedence for this server name:
    /// see [`ServerOverriddenBy`]. Absent where no conflict was confirmed.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub overridden_by: Vec<ServerOverriddenBy>,
    /// The latest connection test of the server (`test_connector`), kept in the daemon's memory
    /// only; absent until one ran since the daemon started.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub connection: Option<ConnectionCheck>,
}

/// How a connection test of an MCP server ended.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionResult {
    /// The server answered `initialize` and `tools/list`.
    Connected,
    /// The server refused for want of a sign-in or a credential it takes (`401`, `403` or an MCP
    /// authorisation error).
    AuthRequired,
    /// The server could not be reached: the name did not resolve, the connection was refused or
    /// timed out.
    Unreachable,
    /// The server was reached or started but did not complete the handshake (`message` says why).
    Failed,
    /// Not tried: a variable nothing fills, or a secret that is not set or cannot be read, which
    /// leaves the server out of a launch too.
    LeftOut,
}

/// Why a connection test did not try a server: what a launch would leave it out for too.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionLeftOut {
    /// The connector has no server to test.
    NoServer,
    /// A variable or an `env` reference of the server has no value and no default.
    VariableNotSet,
    /// A secret the server takes is not set or cannot be read.
    SecretNotSet,
    /// The plugin's definition of the server could not be read.
    DefinitionUnreadable,
    /// What was given to the plugin server could not be read.
    GivenUnreadable,
}

/// What a connection test that did not connect found, beside its `result`.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionFailure {
    /// The server answered an HTTP status of 400 or more (`status`).
    HttpStatus,
    /// Octoboard is not signed in to the server, or the sign-in expired, could not be refreshed or
    /// is no longer taken.
    SignInNeeded,
    /// The test ran out of its time.
    TimedOut,
    /// The server could not be reached or the connection broke (`message`: the transport's text).
    ConnectFailed,
    /// The server was reached but the exchange failed in another way, such as an answer that broke
    /// off (`message`: the transport's text).
    TransportFailed,
    /// The request could not be sent: the address is not one a sign-in may go to, or the proxy
    /// the environment names cannot be used.
    RequestRefused,
    /// The server ended the session it had given.
    SessionEnded,
    /// The server answered no result to a request, or none at all.
    NoAnswer,
    /// The server's answer is not JSON.
    AnswerNotJson,
    /// The server's tool list is not a list of tools.
    ToolsNotAList,
    /// A local server wrote more than the test reads before it answered.
    OutputTooLarge,
    /// A server over SSE opened its stream and named no endpoint.
    NoSseEndpoint,
    /// A local server's command is not on the `PATH`.
    CommandNotFound,
    /// A local server's process could not be started (`message`: the system's text).
    StartFailed,
    /// A local server's process ended without answering (`exit_code`, where it ended with one).
    ProcessExited,
    /// The server answered a JSON-RPC error (`message`: its words).
    ServerError,
    /// The daemon could not carry the test out; its log says why.
    InternalError,
}

/// The outcome of the latest connection test of a connector's or a plugin's MCP server: the
/// server settled as a launch would give it, connected to as an agent would, then let go.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConnectionCheck {
    pub result: ConnectionResult,
    /// How many tools the server listed, with `connected`; absent where the transport lists none
    /// (a server over `sse` is only checked to open its stream).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub tools: Option<u32>,
    /// Why the server was not tried, with `left_out`; absent with any other result.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub reason: Option<ConnectionLeftOut>,
    /// What a test that did not connect found, with any result but `connected` and `left_out`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub failure: Option<ConnectionFailure>,
    /// The HTTP status the server answered, with `failure` `http_status`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub status: Option<u16>,
    /// The code a local server's process ended with, with `failure` `process_exited`, where it
    /// ended with one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub exit_code: Option<i32>,
    /// The server's own words or the system's text about why, where the failure carries them,
    /// never holding a secret's value; absent otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub message: Option<String>,
    /// When the test ended, in milliseconds since the epoch.
    pub at: i64,
}

/// Where an agent's own definition of an MCP server comes from, which the agent keeps in place of
/// a library server of the same name.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ServerOverrideSource {
    /// The account's own configuration file.
    AccountConfig,
    /// The project's own configuration file.
    ProjectConfig,
}

/// An agent whose current MCP configuration would take precedence over an offered library server
/// of the same name. The listing rechecks the configuration used for the last launch of each
/// agent, account and project.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServerOverriddenBy {
    pub agent: AgentId,
    /// The id of the account the launch ran under; absent for the agent's default account.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub account: Option<String>,
    pub source: ServerOverrideSource,
    /// The id of the project the launch was for, where the source is the project's own
    /// configuration; absent otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub project: Option<String>,
}

/// A package of the library, with every version it has stored; a connector has none.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionPackage {
    /// The id the daemon gave the package.
    pub id: String,
    pub kind: ExtensionKind,
    pub origin: ExtensionOrigin,
    /// The name its manifest states, else the name of the folder or archive it came from; for a
    /// connector, the name its MCP server is given (letters, digits, `-` and `_`, never
    /// `octoboard`). Unique within its origin, compared without regard to case.
    pub name: String,
    /// The description its manifest states; absent where it states none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
    /// The skills the current version holds, recorded when it was stored: a skill package's one
    /// skill, or those of a plugin's `skills/` directory and the directories its manifest's `skills`
    /// names; empty for a plugin with none.
    #[serde(default)]
    pub skills: Vec<ExtensionSkill>,
    /// The names of the MCP servers a plugin's current version declares, recorded when it was
    /// stored, sorted; absent for a plugin that declares none, and always for a skill package or
    /// a connector.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub servers: Vec<String>,
    /// The version of the current stored version, as in [`ExtensionVersion::version`]; absent
    /// where it states none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub version: Option<String>,
    /// Whether the package is brought up to date by itself. Only a marketplace's package is ever
    /// updated; an imported one keeps the version it was imported with, and a connector has none.
    pub auto_update: bool,
    /// Whether the package is turned on. A package that is turned off reaches no session, whatever
    /// its rules say, and keeps its rules for when it is turned on again; a change reaches new and
    /// restarted sessions only. Every package, a built-in one included, can be turned off.
    pub enabled: bool,
    /// The names of a plugin's skills turned off on their own, sorted. A skill listed here reaches
    /// no session while the plugin is on; a name no skill of the current version bears is kept
    /// (it applies again to a later version that has one) and does nothing. A plugin's update
    /// keeps the list. Absent where none is off, always for a skill package, which is turned off as
    /// a whole.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub disabled_skills: Vec<String>,
    /// The names of a plugin's MCP servers turned off on their own, sorted, kept as
    /// `disabled_skills` is: a server listed here is given to no session while the plugin is on,
    /// and the rest of the plugin still is. Absent where none is off.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub disabled_servers: Vec<String>,
    /// Milliseconds since the epoch.
    pub created_at: i64,
    /// The id of the version new sessions are given, one of `versions`; empty for a connector,
    /// which has no stored versions.
    pub current_version: String,
    /// Every stored version, the oldest first; empty for a connector. A version older than the
    /// current one is kept only while a session its launch was given to is not archived.
    pub versions: Vec<ExtensionVersion>,
    /// A connector's MCP server; absent for a skill or a plugin.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub connector: Option<ConnectorServer>,
    /// How many times a connector has been changed (`update_connector`), from 0; absent for any
    /// other package. A client editing a connector names the one it read as the `base_revision`
    /// of its `update_connector`, which refuses to overwrite a later change. A daemon that
    /// predates it never sends it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub connector_revision: Option<i64>,
    /// The sign-in of a connector whose server signs in with OAuth; absent for any other package.
    /// A daemon that predates it never sends it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub connector_sign_in: Option<ConnectorSignIn>,
    /// The variables a connector's `env` values name that a launch would find missing, which
    /// leaves it out: the names with no default that the login shell's environment, as last
    /// captured, does not hold, sorted. Absent where there are none, while nothing was captured
    /// yet, for any other package and from a daemon that predates it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub connector_missing_variables: Vec<String>,
    /// For a connector: the agents whose own configuration currently takes precedence for this
    /// server name (see [`ServerOverriddenBy`]); absent where no conflict was confirmed, for any
    /// other package and from a daemon that predates it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub overridden_by: Vec<ServerOverriddenBy>,
    /// For a connector: the latest connection test (see [`PluginServer::connection`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub connection: Option<ConnectionCheck>,
    /// For a plugin whose current version declares MCP servers, one entry for each name of
    /// `servers`, in that order; absent for any other package and from a daemon that predates it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub plugin_servers: Vec<PluginServer>,
    /// The id of the marketplace a marketplace's package was installed from, while that
    /// marketplace is recorded; absent for any other package, and once the marketplace is
    /// removed, which leaves the package in place but no longer updatable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub marketplace: Option<String>,
    /// The name of the marketplace a marketplace's package was installed from, kept after the
    /// marketplace is removed; absent for any other package. A marketplace's package is named
    /// uniquely within its marketplace, so two marketplaces may each hold a package of one name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub marketplace_name: Option<String>,
}

/// A plugin marketplace Octoboard installs packages from: a catalogue of plugins in a local
/// folder or a git repository, read in the format an agent defines.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionMarketplace {
    /// The id the daemon gave the marketplace.
    pub id: String,
    /// The name its catalogue states; unique among the marketplaces, compared without regard to
    /// case.
    pub name: String,
    /// The id of the provider whose agent defines the format its catalogue is read in, one whose
    /// `ProviderInfo::marketplace_format` is set.
    pub format: AgentId,
    /// Where it is read from, as it was added: an absolute folder on the daemon's host, or a git
    /// repository's URL (a GitHub `owner/repo` written out as its `https://github.com/` URL).
    pub source: String,
    /// The git commit of the catalogue as last read; absent for a folder that is no git
    /// repository.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub revision: Option<String>,
    /// When the catalogue was last read, in milliseconds since the epoch.
    pub refreshed_at: i64,
    /// Milliseconds since the epoch.
    pub created_at: i64,
}

/// One plugin a marketplace's catalogue offers.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MarketplacePlugin {
    /// The name the catalogue gives it, which the installed package takes.
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
    /// The version the plugin's own manifest states where the plugin lies in the marketplace's
    /// folder, else the one the catalogue states; for an entry that is the plugin's manifest
    /// (`"strict": false`) only the catalogue's. Absent where neither is known without fetching it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub version: Option<String>,
    /// Whether Octoboard can install it: its source is a path inside the marketplace, a GitHub
    /// repository or a git URL (an npm package, say, is not).
    pub installable: bool,
    /// The id of the library's package installed from this entry, if there is one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub extension: Option<String>,
}

/// What a source holds that is a package of its own (`inspect_extension_source`): the package
/// `import_extension` would import from it.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct InspectedPackage {
    pub kind: ExtensionKind,
    /// The name the package would be imported under.
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
}

/// A skill a source holds below its top (`inspect_extension_source`).
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct InspectedSkill {
    /// The skill's folder below the source's top, in the wire form of paths; what
    /// `import_extension_skills` takes.
    pub path: String,
    /// The name the skill would be imported under: its `SKILL.md`'s, else its folder's name.
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
}

/// A marketplace's package whose marketplace offers a version other than the one installed.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionUpdate {
    /// The package's id.
    pub extension: String,
    /// The version installed now; absent where it states none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub version: Option<String>,
    /// The version the marketplace offers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub latest_version: Option<String>,
}

/// What an entry of a package's file tree is.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExtensionFileKind {
    File,
    Directory,
}

/// One entry of a package's file tree.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtensionFile {
    /// The entry's path below the package's directory, `/`-separated, in the wire form of paths.
    pub path: String,
    pub kind: ExtensionFileKind,
    /// The file's size in bytes; absent for a directory.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub size: Option<u64>,
}

/// The content of one file of a package, as `read_extension_file` answers it: the file's body as a
/// project file's is read (`FileContent`: its `kind`, `size`, an image's `media_type`, and its `text`
/// or base64 `data`) with the file's `path`. A file over [`EXTENSION_MAX_READ_BYTES`] is read in part:
/// its start as `text` where that is text (`truncated` is set, and `size` is still the file's), and
/// without `data` where it is not.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Clone, Debug, Serialize)]
pub struct ExtensionFileContent {
    /// The file's path below the package's directory, as the request named it.
    pub path: String,
    /// Whether `text` stops short of the file's end, at [`EXTENSION_MAX_READ_BYTES`].
    pub truncated: bool,
    #[serde(flatten)]
    #[cfg_attr(test, ts(flatten))]
    pub body: FileContent,
}

/// What a `session_request` for a change to the extension library asks for, in the event's
/// `extension` field. Every field is left out where the request does not carry it, so a client
/// reads only what is there.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct ExtensionAsked {
    /// The package an approval updates, turns automatic updates or the package itself on or off,
    /// deletes or gives new rules; left out for a marketplace change, an install and an import.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub extension: Option<String>,
    /// The name of the package `extension`, or of the plugin `install_marketplace_plugin`
    /// installs, as the library or the catalogue gives it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub name: Option<String>,
    /// The kind of the package `extension`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub kind: Option<ExtensionKind>,
    /// The marketplace a plugin is installed from, or that is removed; for a package `extension`
    /// installed from a marketplace, that marketplace while it is recorded.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub marketplace: Option<String>,
    /// The name of the marketplace `marketplace`, or of the one the package `extension` came from.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub marketplace_name: Option<String>,
    /// The plugin to install, by its name in the marketplace's catalogue.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub plugin: Option<String>,
    /// For a marketplace to add, its source as the call gave it; for an import, the folder or zip
    /// archive to import, as the call gave it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub source: Option<String>,
    /// For a marketplace to add, the format the call asked its catalogue to be read in, named by
    /// the provider whose agent defines it; left out where it asked for none.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub format: Option<AgentId>,
    /// For `set_extension_auto_update`, whether automatic updates are turned on.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub auto_update: Option<bool>,
    /// For `set_extension_enabled`, the name of the one skill of the plugin it turns on or off;
    /// absent for the package as a whole.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub skill: Option<String>,
    /// For `set_extension_enabled`, the name of the one MCP server of the plugin it turns on or
    /// off; absent for the package as a whole and for a skill. For `update_plugin_server`, the
    /// server it configures.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub server: Option<String>,
    /// For `set_extension_enabled`, whether the package, or its skill `skill` or server `server`,
    /// is turned on.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub enabled: Option<bool>,
    /// For `set_extension_rules`, the rules that would replace the package's, in order; empty
    /// leaves the package reaching no session. For an install or an import, the rules the new
    /// package will be given: those the call named, else the default ones (every console's
    /// console and project sessions, of every agent).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub rules: Option<Vec<super::ExtensionRule>>,
    /// For `update_connector`, the name the connector `extension` is given, where the call
    /// renames it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub new_name: Option<String>,
    /// For `create_connector`, the new connector's description; for `update_connector`, the
    /// description it is given. Left out where the call gives none (for an update, where it
    /// leaves the description as it is or clears it: `description_cleared` says which).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub description: Option<String>,
    /// For `update_connector`, `true` where the call clears the connector's description.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub description_cleared: bool,
    /// For `create_connector`, the new connector's server; for `update_connector`, the server
    /// that would replace the connector's, left out where the call leaves it as it is. A secret
    /// is only ever shown as set or not set: a tool cannot give one a value.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub connector: Option<ConnectorServer>,
    /// For `update_plugin_server`, what the call gives the MCP server `server` of the plugin
    /// `extension`. A secret is only ever shown as set or not set.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub plugin_server: Option<PluginServerAsked>,
}

/// What `update_plugin_server` would give a plugin's MCP server, each part left out where the call
/// does not change it.
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct PluginServerAsked {
    /// The values that would replace those given to variables; empty where every one is taken
    /// back.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub variables: Option<BTreeMap<String, ConnectorValue>>,
    /// As `variables`, for environment variables.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub env: Option<BTreeMap<String, ConnectorValue>>,
    /// As `variables`, for request headers.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub headers: Option<BTreeMap<String, ConnectorValue>>,
    /// The sign-in Octoboard would be given.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub oauth: Option<ConnectorOAuth>,
    /// `true` where the call leaves signing in to the agent.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub oauth_off: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{Event, RequestBody};

    fn body(json: &str) -> RequestBody {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn the_requests_read_as_the_protocol_names_them() {
        match body(r#"{"type":"import_extension","path":"/tmp/pkg.zip"}"#) {
            RequestBody::ImportExtension { path } => assert_eq!(path, "/tmp/pkg.zip"),
            other => panic!("{other:?}"),
        }
        assert!(matches!(
            body(r#"{"type":"list_extensions"}"#),
            RequestBody::ListExtensions
        ));
        assert!(matches!(
            body(r#"{"type":"list_extension_files","extension":"e"}"#),
            RequestBody::ListExtensionFiles { .. }
        ));
        match body(r#"{"type":"read_extension_file","extension":"e","path":"SKILL.md"}"#) {
            RequestBody::ReadExtensionFile { extension, path } => {
                assert_eq!((extension.as_str(), path.as_str()), ("e", "SKILL.md"))
            }
            other => panic!("{other:?}"),
        }
        assert!(matches!(
            body(r#"{"type":"delete_extension","extension":"e"}"#),
            RequestBody::DeleteExtension { .. }
        ));
        match body(
            r#"{"type":"remove_extension_marketplace_with_plugins","marketplace":"m",
                "extensions":["a","b"]}"#,
        ) {
            RequestBody::RemoveExtensionMarketplaceWithPlugins {
                marketplace,
                extensions,
            } => assert_eq!((marketplace.as_str(), extensions.len()), ("m", 2)),
            other => panic!("{other:?}"),
        }
        // Without the packages the user confirmed it is no request the daemon can read.
        assert!(serde_json::from_str::<RequestBody>(
            r#"{"type":"remove_extension_marketplace_with_plugins","marketplace":"m"}"#
        )
        .is_err());
    }

    #[test]
    fn a_connector_request_reads_and_its_server_is_written_as_the_protocol_names_it() {
        let RequestBody::CreateConnector { name, server, .. } = body(
            r#"{"type":"create_connector","name":"acme","server":{"type":"local","command":"npx",
                "env":{"TOKEN":{"kind":"env","text":"${ACME_TOKEN}"}}}}"#,
        ) else {
            panic!("create_connector reads as itself");
        };
        assert_eq!(name, "acme");
        assert_eq!(
            server,
            ConnectorServerInput::Local {
                command: "npx".to_string(),
                args: Vec::new(),
                env: BTreeMap::from([(
                    "TOKEN".to_string(),
                    ConnectorValueInput::Env {
                        text: "${ACME_TOKEN}".to_string()
                    }
                )]),
                cwd: None,
            }
        );
        match body(r#"{"type":"update_connector","extension":"c","description":null}"#) {
            RequestBody::UpdateConnector {
                extension,
                name,
                description,
                server,
                base_revision,
            } => {
                assert_eq!(extension, "c");
                assert_eq!((name, description, server), (None, Some(None), None));
                assert_eq!(base_revision, None);
            }
            other => panic!("{other:?}"),
        }
        let remote = ConnectorServer::Remote {
            url: "https://x.test".to_string(),
            transport: ConnectorTransport::StreamableHttp,
            headers: BTreeMap::from([(
                "K".to_string(),
                ConnectorValue::Plain {
                    text: "v".to_string(),
                },
            )]),
            oauth: None,
        };
        assert_eq!(
            serde_json::to_value(&remote).unwrap(),
            serde_json::json!({"type": "remote", "url": "https://x.test",
                "transport": "streamable_http", "headers": {"K": {"kind": "plain", "text": "v"}}})
        );
    }

    /// A secret is written with whether it is set and nothing else, and a client sends it with a
    /// value to keep, as read back to keep the one it has, or not set.
    #[test]
    fn a_secret_is_written_as_set_or_not_and_read_with_or_without_a_value() {
        assert_eq!(
            serde_json::to_value(ConnectorValue::Secret { set: true }).unwrap(),
            serde_json::json!({"kind": "secret", "set": true})
        );
        let read = |json: &str| serde_json::from_str::<ConnectorValueInput>(json).unwrap();
        assert_eq!(
            read(r#"{"kind":"secret","value":"tok"}"#),
            ConnectorValueInput::Secret {
                value: Some("tok".to_string()),
                set: false
            }
        );
        let echoed = serde_json::to_string(&ConnectorValue::Secret { set: true }).unwrap();
        assert_eq!(
            read(&echoed),
            ConnectorValueInput::Secret {
                value: None,
                set: true
            }
        );
        assert_eq!(
            read(r#"{"kind":"secret"}"#),
            ConnectorValueInput::Secret {
                value: None,
                set: false
            }
        );
    }

    #[test]
    fn a_package_is_written_with_snake_case_values_and_no_absent_fields() {
        let package = ExtensionPackage {
            id: "e1".to_string(),
            kind: ExtensionKind::Plugin,
            origin: ExtensionOrigin::BuiltIn,
            name: "tools".to_string(),
            description: None,
            skills: Vec::new(),
            version: None,
            auto_update: false,
            enabled: true,
            servers: Vec::new(),
            disabled_skills: Vec::new(),
            disabled_servers: Vec::new(),
            created_at: 5,
            current_version: "v1".to_string(),
            connector: None,
            versions: vec![ExtensionVersion {
                id: "v1".to_string(),
                version: None,
                path: "/x".to_string(),
                installed_at: 5,
            }],
            marketplace: None,
            marketplace_name: None,
            connector_revision: None,
            connector_sign_in: None,
            connector_missing_variables: Vec::new(),
            overridden_by: Vec::new(),
            connection: None,
            plugin_servers: Vec::new(),
        };
        let json = serde_json::to_value(Event::ExtensionList {
            id: None,
            extensions: vec![package],
        })
        .unwrap();
        assert_eq!(json["type"], "extension_list");
        let written = &json["extensions"][0];
        assert_eq!(written["kind"], "plugin");
        assert_eq!(written["origin"], "built_in");
        assert_eq!(written["enabled"], true);
        assert!(written.get("version").is_none());
        assert!(written["versions"][0].get("version").is_none());
        assert!(written.get("connector").is_none());
    }
}
