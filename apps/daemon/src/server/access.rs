//! Who may talk to the daemon: a middleware that turns away requests a browser page on another
//! site could make. The `Origin` and `Host` rules and the key compare are
//! [`crate::request_guard`]'s, which the holders' listeners use too; what is the daemon's own is
//! the key.
//!
//! A request needs both: the key is a secret that every request carries as its `key` query
//! parameter, except a read of a file of the embedded browser UI, which holds nothing secret
//! and is fetched by a page's own asset requests (see [`crate::server::ui`]). It is the launch key,
//! generated for each daemon launch ([`generate_key`](crate::request_guard::generate_key)), which
//! the daemon hands only to what it starts or to the application that started it (see
//! `apps/daemon/PROTOCOL.md`, "Who may connect"), or, on the browser's way in alone
//! ([`crate::browser`]), the owner key ([`crate::owner_key`]) that a daemon serving the
//! browser keeps for the owner's browser across launches; a page that merely knows the port cannot
//! supply either. The TCP port never takes the owner key: another user of the host can bind that
//! port while the daemon has let it go, and a key the browser sends there would be theirs. The
//! owner key is in no argument, environment or file the launch key is in. No process Octoboard
//! starts holds the launch key in its arguments or environment, which every user of the machine can
//! list or an agent writes into files of its own. A session's helpers read it from the owner-only key file in the session's scratch
//! directory (`--key-file`, or `OCTOBOARD_DAEMON_CREDENTIAL_PATH` for the git hook helpers of a
//! project session, which fall back on `daemon.key` once that file is gone); other owner-only
//! files, such as `claude-settings.json`, `holders/*.json` and `daemon.key`, hold keys too. It
//! targets web pages, not local processes: any process of the same user can read the launch key,
//! and could drive the daemon directly anyway.

use std::sync::Arc;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use crate::authority::Principal;
use crate::browser::WayClosed;
use crate::owner_key::{OwnerKey, Revocation};
use crate::request_guard::{headers_allowed, key_matches};
use crate::server::ui::{self, Files};

/// What the guard of one listener checks a request against: the daemon's launch key, the owner key
/// where that listener takes it (the browser's way in), and the embedded UI files it serves, which
/// need no key (see [`crate::server::ui`]).
#[derive(Clone)]
pub struct Access {
    pub key: Arc<str>,
    pub owner_key: Option<Arc<OwnerKey>>,
    pub ui: Files,
    /// On the TCP port, the daemon's owner key, which the port never accepts: while it is held,
    /// the body of a `401` says where a browser goes instead (the way in that takes it), since a
    /// page opened through a forward to the port is refused there. Read on every refusal, as remote
    /// access can be turned on and off while the daemon runs.
    pub owner_key_elsewhere: Option<Arc<OwnerKey>>,
}

impl Access {
    /// The body of a `401` on this listener.
    fn refusal(&self) -> &'static str {
        match &self.owner_key_elsewhere {
            Some(owner_key) if owner_key.is_held() => REFUSED_AT_PORT,
            _ => REFUSED,
        }
    }
}

/// The body of a `401`.
pub const REFUSED: &str = "missing or wrong key";

/// The body of a `401` on the TCP port of a daemon that serves the browser on its socket instead,
/// or at a loopback port of its own ([`crate::browser::port`]) in place of or beside the socket.
pub const REFUSED_AT_PORT: &str = if crate::browser::port::USED {
    "missing or wrong key. A browser reaches this daemon at its own \
     browser port, not this one: run `octoboardd address` on that computer for the address and the \
     SSH forward to use."
} else {
    "missing or wrong key. A browser reaches this daemon through its \
     own socket, or its browser port where `octoboardd browser on` opened one, not this port: run \
     `octoboardd address` on the server for the SSH forward to use."
};

/// What a handler that keeps a connection open watches to know when to close it: one the owner
/// key admitted closes once that key is rotated away or let go ([`Admission::revoked`]), the
/// launch key lasts as long as the daemon, and one made through a way in for the browser closes
/// with that way in. Every request past the guard carries one, as a request extension.
#[derive(Clone)]
pub struct Admission {
    pub principal: Principal,
    key: Option<Revocation>,
    port: Option<WayClosed>,
    pub(super) grant: Option<octoboard_direct::CancellationToken>,
    pub(super) connection: Option<octoboard_direct::CancellationToken>,
}

impl Admission {
    pub(super) fn paired(grant: octoboard_direct::CancellationToken, device: [u8; 32]) -> Self {
        Self {
            principal: Principal::Paired(device),
            key: None,
            port: None,
            grant: Some(grant),
            connection: None,
        }
    }

    pub(super) fn application(&self) -> bool {
        self.connection.as_ref().is_none_or(|c| !c.is_cancelled())
            && self
                .principal
                .allows(crate::authority::Authority::Application)
            && match self.principal {
                Principal::Paired(_) => self
                    .grant
                    .as_ref()
                    .is_some_and(|grant| !grant.is_cancelled()),
                _ => true,
            }
    }

    #[cfg(test)]
    pub(crate) fn owner(key: Revocation) -> Self {
        Self {
            principal: Principal::Owner,
            key: Some(key),
            port: None,
            grant: None,
            connection: None,
        }
    }

    #[cfg(test)]
    pub fn local() -> Self {
        Self {
            principal: Principal::LocalLaunch,
            key: None,
            grant: None,
            connection: None,
            port: None,
        }
    }

    /// Resolves when the owner key that admitted the request has been rotated since, or the way in
    /// it came through has been closed, and never for a request the launch key admitted that came
    /// by neither.
    pub async fn revoked(&mut self) {
        if let Some(grant) = &self.grant {
            if let Some(connection) = &self.connection {
                return tokio::select! {
                    _ = grant.cancelled() => (),
                    _ = connection.cancelled() => (),
                };
            }
            return grant.cancelled().await;
        }
        let Self { key, port, .. } = self;
        let key = async {
            match key {
                Some(revocation) => revocation.revoked().await,
                None => std::future::pending().await,
            }
        };
        let port = async {
            match port {
                Some(closed) => closed.closed().await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            () = key => {}
            () = port => {}
        }
    }
}

/// Answers 403 — before any handler or WebSocket upgrade runs — to a request whose `Origin` or
/// `Host` [`headers_allowed`] turns away, and 401 to one that carries neither the launch key nor,
/// where this listener takes it, the owner key, unless it asks for an embedded UI file this
/// listener serves. The owner key is read on every request, so a rotation takes effect on the next
/// one, and a connection it admitted is told of the rotation through its [`Admission`]. It runs
/// inside [`drain_unread`](crate::request_body::drain_unread), so a refusal is answered only once
/// the request's body has been read and thrown away, and outside
/// [`buffer`](crate::request_body::buffer), which holds the body of a request a key admitted; a
/// request for an embedded UI file, which no key vouches for, is passed on with an empty body.
pub async fn guard(State(access): State<Access>, mut request: Request, next: Next) -> Response {
    if !headers_allowed(request.headers()) {
        return (StatusCode::FORBIDDEN, "forbidden origin or host").into_response();
    }
    if ui::file(access.ui, request.method(), request.uri().path()).is_some() {
        // No key vouched for this request, so its body is not held: the route gets none, and
        // `drain_unread` outside reads and throws away what the caller sends.
        let (parts, _unread) = request.into_parts();
        return next.run(Request::from_parts(parts, Body::empty())).await;
    }
    let query = request.uri().query();
    let port = request.extensions().get::<WayClosed>().cloned();
    // The owner credential works on both listeners. Only the accepting listener identifies
    // which switch would close this connection, including when a browser uses an SSH forward.
    let browser_port = port.as_ref().is_some_and(|way| way.browser_port);
    let admission = if key_matches(query, &access.key) {
        Admission {
            principal: if browser_port {
                Principal::Browser
            } else if access.owner_key.is_some() {
                Principal::Launch
            } else {
                Principal::LocalLaunch
            },
            key: None,
            grant: None,
            connection: None,
            port,
        }
    } else {
        match access
            .owner_key
            .as_ref()
            .and_then(|owner| owner.admit(query))
        {
            Some(revocation) => Admission {
                principal: if browser_port {
                    Principal::Browser
                } else {
                    Principal::Owner
                },
                key: Some(revocation),
                grant: None,
                connection: None,
                port,
            },
            None => return (StatusCode::UNAUTHORIZED, access.refusal()).into_response(),
        }
    };
    request.extensions_mut().insert(admission);
    next.run(request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{ScratchDir, PATIENCE};

    const PAGE: Files = Files::plain(&[("index.html", b"<html>")]);

    fn held_key(label: &str) -> (OwnerKey, String, ScratchDir) {
        let dir = ScratchDir::new(label);
        let held = OwnerKey::default();
        held.enable(&crate::owner_key::path_in(&dir)).unwrap();
        let key = crate::owner_key::read_in(&dir).expect("the owner key");
        (held, key, dir)
    }

    /// What the owner key admitted is told of its rotation; what the launch key admitted never is.
    /// The clock is paused, so the wait that never ends runs out at once.
    #[tokio::test(start_paused = true)]
    async fn only_what_the_owner_key_admitted_is_revoked_by_a_rotation() {
        let (held, key, _dir) = held_key("access-admission");
        let query = format!("key={key}");
        let mut owners = Admission {
            principal: Principal::Owner,
            key: held.admit(Some(&query)),
            grant: None,
            connection: None,
            port: None,
        };
        let mut launch = Admission::local();

        held.rotate().unwrap();
        tokio::time::timeout(PATIENCE, owners.revoked())
            .await
            .expect("the owner key's admission is revoked");
        assert!(
            tokio::time::timeout(PATIENCE, launch.revoked())
                .await
                .is_err(),
            "the launch key's admission was revoked"
        );
    }

    /// A request for a UI file, which needs no key, is let through without its body being held:
    /// the route sees an empty one (and so may run at once), and the answer still waits for the body to be
    /// read.
    #[tokio::test]
    async fn an_unkeyed_ui_request_has_its_body_drained_not_held() {
        use crate::test_support::body_first::status_once_the_body_is_in;

        let access = Access {
            key: "key".into(),
            owner_key: None,
            ui: PAGE,
            owner_key_elsewhere: None,
        };
        let seen = Arc::new(std::sync::Mutex::new(None));
        let app = {
            let seen = seen.clone();
            axum::Router::new()
                .fallback(move |body: axum::body::Bytes| async move {
                    *seen.lock().unwrap() = Some(body.len());
                    StatusCode::OK
                })
                .layer(axum::middleware::from_fn(crate::request_body::buffer))
                .layer(axum::middleware::from_fn_with_state(access, guard))
                .layer(axum::middleware::from_fn(crate::request_body::drain_unread))
        };
        let status =
            status_once_the_body_is_in(app, "GET /index.html", &["Host: 127.0.0.1:4000"], || {})
                .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(*seen.lock().unwrap(), Some(0), "the body was held");
    }
}
