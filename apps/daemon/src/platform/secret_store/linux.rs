//! Secret Service (`org.freedesktop.secrets`, which GNOME Keyring and KWallet provide) over the
//! session bus: an item of the default collection with the attributes `service` and `username`.
//!
//! The secret travels in a `plain` session: the session bus is the user's own, and the store holds
//! the secret encrypted at rest whichever session carried it. A locked collection or item is
//! unlocked through the store's own prompt, which the user answers; a call waits at most
//! [`DEADLINE`] in all, prompt included.

use std::collections::HashMap;
use std::time::Duration;

use futures_util::StreamExt;
use zbus::zvariant::{ObjectPath, OwnedObjectPath, OwnedValue, Value};
use zbus::{Connection, Proxy};

use super::SecretStoreError;

const DESTINATION: &str = "org.freedesktop.secrets";
const SERVICE_PATH: &str = "/org/freedesktop/secrets";
const SERVICE: &str = "org.freedesktop.Secret.Service";
const COLLECTION: &str = "org.freedesktop.Secret.Collection";
const ITEM: &str = "org.freedesktop.Secret.Item";
const PROMPT: &str = "org.freedesktop.Secret.Prompt";

/// How long one call may take, an unlock prompt the user answers included.
const DEADLINE: Duration = Duration::from_secs(120);

/// How long asking whether there is a store at all may take: no prompt is shown, and a bus that
/// has not answered by then is taken to have no store. That only has the secrets kept in the
/// secrets file, where they would go too were a call to the store to fail.
const PROBE_DEADLINE: Duration = Duration::from_secs(10);

/// The bus's errors for a name nothing owns and nothing can be started for.
const NO_SERVICE: [&str; 2] = [
    "org.freedesktop.DBus.Error.ServiceUnknown",
    "org.freedesktop.DBus.Error.NameHasNoOwner",
];

/// A secret as the protocol carries it: the session, its parameters (none for `plain`), the value
/// and its content type.
type Secret = (OwnedObjectPath, Vec<u8>, Vec<u8>, String);

fn failed(error: impl std::fmt::Display) -> SecretStoreError {
    SecretStoreError(format!("Secret Service did not answer as asked: {error}"))
}

/// Runs `call` on a runtime of its own within [`DEADLINE`]; callers are off the daemon's runtime.
fn run<T>(
    call: impl std::future::Future<Output = Result<T, SecretStoreError>>,
) -> Result<T, SecretStoreError> {
    run_within(DEADLINE, call)
}

fn run_within<T>(
    deadline: Duration,
    call: impl std::future::Future<Output = Result<T, SecretStoreError>>,
) -> Result<T, SecretStoreError> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(failed)?;
    runtime.block_on(async {
        tokio::time::timeout(deadline, call)
            .await
            .unwrap_or_else(|_| {
                Err(SecretStoreError(
                    "Secret Service did not answer in time".into(),
                ))
            })
    })
}

/// No session bus, no Secret Service on it (none running and none the bus can start), or one with
/// no default collection, as a service started without a desktop session's login keyring has:
/// nothing there to keep an item in; or a bus that does not answer within [`PROBE_DEADLINE`], or
/// whose service proxy cannot be built (the probe's error is `unwrap_or(false)`). Any other answer
/// to the `ReadAlias` call, an error included, is a store that is there.
// TODO(a run on a headless Linux host, with and without gnome-keyring): unconfirmed on a real
// host are that the bus answers ServiceUnknown or NameHasNoOwner for the Secret Service where no
// keyring is installed, that a gnome-keyring started without a desktop session answers
// ReadAlias("default") with `/` (no default collection), and what KWallet's Secret Service
// answers.
pub(super) fn available() -> bool {
    let probe = run_within(PROBE_DEADLINE, async {
        let Ok(connection) = Connection::session().await else {
            return Ok(false);
        };
        let bus = Bus { connection };
        let service = bus.service().await?;
        let reply: zbus::Result<OwnedObjectPath> = service.call("ReadAlias", &("default",)).await;
        Ok(match reply {
            Ok(collection) => !is_none(&collection),
            Err(error) => !names_no_service(&error),
        })
    });
    probe.unwrap_or(false)
}

/// Whether `error` is the bus saying the Secret Service's name has no owner it could start.
fn names_no_service(error: &zbus::Error) -> bool {
    match error {
        zbus::Error::MethodError(name, _, _) => NO_SERVICE.contains(&name.as_str()),
        _ => false,
    }
}

pub(super) fn store(
    service: &str,
    account: &str,
    label: &str,
    secret: &str,
) -> Result<(), SecretStoreError> {
    run(async {
        let bus = Bus::connect().await?;
        let collection = bus.default_collection().await?;
        bus.unlock(std::slice::from_ref(&collection)).await?;
        let session = bus.open_session().await?;
        let attributes = attributes(service, account);
        let properties: HashMap<&str, Value> = HashMap::from([
            ("org.freedesktop.Secret.Item.Label", Value::from(label)),
            (
                "org.freedesktop.Secret.Item.Attributes",
                Value::from(attributes),
            ),
        ]);
        let value: Secret = (
            session.clone(),
            Vec::new(),
            secret.as_bytes().to_vec(),
            "text/plain".to_string(),
        );
        let proxy = bus.proxy(collection.as_ref(), COLLECTION).await?;
        let reply: Result<(OwnedObjectPath, OwnedObjectPath), _> =
            proxy.call("CreateItem", &(properties, value, true)).await;
        let result = match reply {
            Ok((_item, prompt)) => bus.prompt(&prompt).await,
            Err(error) => Err(failed(error)),
        };
        bus.close_session(&session).await;
        result
    })
}

pub(super) fn read(service: &str, account: &str) -> Result<Option<String>, SecretStoreError> {
    run(async {
        let bus = Bus::connect().await?;
        let Some(item) = bus.find(service, account).await? else {
            return Ok(None);
        };
        let session = bus.open_session().await?;
        let proxy = bus.proxy(item.as_ref(), ITEM).await?;
        let reply: Result<Secret, _> = proxy.call("GetSecret", &(session.clone(),)).await;
        bus.close_session(&session).await;
        let (_, _, bytes, _) = reply.map_err(failed)?;
        super::text_of(bytes).map(Some)
    })
}

pub(super) fn remove(service: &str, account: &str) -> Result<(), SecretStoreError> {
    run(async {
        let bus = Bus::connect().await?;
        // Every match, in case an earlier write left more than one.
        for item in bus.search(service, account).await? {
            let proxy = bus.proxy(item.as_ref(), ITEM).await?;
            let prompt: OwnedObjectPath = proxy.call("Delete", &()).await.map_err(failed)?;
            bus.prompt(&prompt).await?;
        }
        Ok(())
    })
}

fn attributes<'a>(service: &'a str, account: &'a str) -> HashMap<&'a str, &'a str> {
    HashMap::from([("service", service), ("username", account)])
}

struct Bus {
    connection: Connection,
}

impl Bus {
    async fn connect() -> Result<Self, SecretStoreError> {
        Ok(Self {
            connection: Connection::session().await.map_err(failed)?,
        })
    }

    async fn proxy<'p>(
        &self,
        path: ObjectPath<'p>,
        interface: &'static str,
    ) -> Result<Proxy<'p>, SecretStoreError> {
        Proxy::new(&self.connection, DESTINATION, path, interface)
            .await
            .map_err(failed)
    }

    async fn service(&self) -> Result<Proxy<'static>, SecretStoreError> {
        self.proxy(ObjectPath::from_static_str_unchecked(SERVICE_PATH), SERVICE)
            .await
    }

    /// The collection the `default` alias names; a store with none keeps nothing.
    async fn default_collection(&self) -> Result<OwnedObjectPath, SecretStoreError> {
        let collection: OwnedObjectPath = self
            .service()
            .await?
            .call("ReadAlias", &("default",))
            .await
            .map_err(failed)?;
        if is_none(&collection) {
            return Err(SecretStoreError(
                "Secret Service has no default collection to keep the secret in".into(),
            ));
        }
        Ok(collection)
    }

    async fn search(
        &self,
        service: &str,
        account: &str,
    ) -> Result<Vec<OwnedObjectPath>, SecretStoreError> {
        let (mut unlocked, locked): (Vec<OwnedObjectPath>, Vec<OwnedObjectPath>) = self
            .service()
            .await?
            .call("SearchItems", &(attributes(service, account),))
            .await
            .map_err(failed)?;
        unlocked.extend(locked);
        Ok(unlocked)
    }

    /// The item of `service` and `account`, unlocked; `None` where there is none.
    async fn find(
        &self,
        service: &str,
        account: &str,
    ) -> Result<Option<OwnedObjectPath>, SecretStoreError> {
        let Some(item) = self.search(service, account).await?.into_iter().next() else {
            return Ok(None);
        };
        self.unlock(std::slice::from_ref(&item)).await?;
        Ok(Some(item))
    }

    /// Unlocks `objects`, asking the user where the store prompts.
    async fn unlock(&self, objects: &[OwnedObjectPath]) -> Result<(), SecretStoreError> {
        let (_unlocked, prompt): (Vec<OwnedObjectPath>, OwnedObjectPath) = self
            .service()
            .await?
            .call("Unlock", &(objects,))
            .await
            .map_err(failed)?;
        self.prompt(&prompt).await
    }

    async fn open_session(&self) -> Result<OwnedObjectPath, SecretStoreError> {
        let (_output, session): (OwnedValue, OwnedObjectPath) = self
            .service()
            .await?
            .call("OpenSession", &("plain", Value::from("")))
            .await
            .map_err(failed)?;
        Ok(session)
    }

    async fn close_session(&self, session: &OwnedObjectPath) {
        if let Ok(proxy) = self
            .proxy(session.as_ref(), "org.freedesktop.Secret.Session")
            .await
        {
            let _: Result<(), _> = proxy.call("Close", &()).await;
        }
    }

    /// Shows the prompt at `prompt`, where there is one (`/` is none), and waits for the user's
    /// answer; a dismissed prompt is an error.
    async fn prompt(&self, prompt: &OwnedObjectPath) -> Result<(), SecretStoreError> {
        if is_none(prompt) {
            return Ok(());
        }
        let proxy = self.proxy(prompt.as_ref(), PROMPT).await?;
        let mut completed = proxy.receive_signal("Completed").await.map_err(failed)?;
        let _: () = proxy.call("Prompt", &("",)).await.map_err(failed)?;
        let Some(message) = completed.next().await else {
            return Err(SecretStoreError("Secret Service's prompt went away".into()));
        };
        let (dismissed, _result): (bool, OwnedValue) =
            message.body().deserialize().map_err(failed)?;
        if dismissed {
            return Err(SecretStoreError(
                "the Secret Service prompt was dismissed".into(),
            ));
        }
        Ok(())
    }
}

/// Whether `path` is `/`, the protocol's "no object".
fn is_none(path: &OwnedObjectPath) -> bool {
    path.as_str() == "/"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_item_is_named_by_its_service_and_username() {
        assert_eq!(
            attributes("dev.octoboard.connector-secret", "abc"),
            HashMap::from([
                ("service", "dev.octoboard.connector-secret"),
                ("username", "abc")
            ])
        );
        assert!(is_none(&OwnedObjectPath::try_from("/").unwrap()));
        assert!(!is_none(
            &OwnedObjectPath::try_from("/org/freedesktop/secrets/prompt/p1").unwrap()
        ));
    }

    fn method_error(name: &str) -> zbus::Error {
        let message = zbus::message::Message::method_call("/", "Ping")
            .unwrap()
            .build(&())
            .unwrap();
        zbus::Error::MethodError(
            zbus::names::OwnedErrorName::try_from(name).unwrap(),
            None,
            message,
        )
    }

    #[test]
    fn the_buses_errors_for_a_name_nothing_owns_say_there_is_no_service() {
        for name in [
            "org.freedesktop.DBus.Error.ServiceUnknown",
            "org.freedesktop.DBus.Error.NameHasNoOwner",
        ] {
            assert!(names_no_service(&method_error(name)), "{name}");
        }
    }

    #[test]
    fn any_other_error_leaves_the_service_there() {
        assert!(!names_no_service(&method_error(
            "org.freedesktop.Secret.Error.IsLocked"
        )));
        assert!(!names_no_service(&method_error(
            "org.freedesktop.DBus.Error.NoReply"
        )));
        assert!(!names_no_service(&zbus::Error::Unsupported));
    }
}
