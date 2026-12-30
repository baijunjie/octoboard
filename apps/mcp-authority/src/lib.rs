//! Private device registry. Management and request verification have
//! separate handles. Never give the relay registry storage or an operator
//! interface. Public routes alone confer no authority.

pub mod bridge;
mod management;
mod store;
pub mod tls;

use std::{
    path::Path,
    sync::Arc,
    time::{Duration, Instant, SystemTime},
};

use octoboard_mcp_device::{Binding, Nonce, Proof, Purpose};
use ring::rand::{SecureRandom, SystemRandom};
use rusqlite::TransactionBehavior;

pub use management::{Approval, Operator};
use store::Store;

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("device authorization refused")]
    Refused,
    #[error("registry or domain mismatch")]
    Configuration,
    #[error("MCP certificate chain has expired")]
    Expired,
    #[error("registry entropy unavailable")]
    Entropy,
    #[error("registry storage failed")]
    Storage(#[from] rusqlite::Error),
    #[error("registry file unavailable")]
    File(#[from] std::io::Error),
}

fn fresh<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| Error::Entropy)?;
    Ok(bytes)
}

const VALID_FOR: Duration = Duration::from_secs(30);

// Keep this on the server task for one exchange. Only the nonce crosses the
// wire. Consuming the task's challenge also consumes failed attempts, with
// no replay table, disk write or cleanup alarm per handshake.
struct Challenge {
    issuer: Arc<()>,
    nonce: Nonce,
    created: Instant,
    wall: SystemTime,
}

impl Challenge {
    fn new(issuer: &Arc<()>) -> Result<Self> {
        Ok(Self {
            issuer: Arc::clone(issuer),
            nonce: fresh()?,
            created: Instant::now(),
            wall: SystemTime::now(),
        })
    }

    fn check(&self, issuer: &Arc<()>) -> Result<()> {
        if Arc::ptr_eq(&self.issuer, issuer)
            && self.created.elapsed() < VALID_FOR
            && self.wall.elapsed().is_ok_and(|age| age < VALID_FOR)
        {
            return Ok(());
        }
        Err(Error::Refused)
    }
}

#[derive(Copy, Clone, PartialEq, Eq)]
pub enum Request {
    Tunnel { connection: Nonce },
    Tls { transcript_sha256: [u8; 32] },
}

/// A pending request is local to one server exchange. Its route and
/// operation cannot be filled in from the peer's reply.
pub struct Pending {
    challenge: Challenge,
    route: Binding,
    request: Request,
}

impl Pending {
    pub fn nonce(&self) -> Nonce {
        self.challenge.nonce
    }
}

pub struct Verifier(Store);

impl Verifier {
    pub fn open(path: &Path, zone: &str) -> Result<Self> {
        Ok(Self(Store::open(path, zone)?))
    }

    pub fn begin(&self, route: &Binding, request: Request) -> Result<Pending> {
        store::require_active(&self.0.db, route)?;
        Ok(Pending {
            challenge: Challenge::new(&self.0.issuer)?,
            route: route.clone(),
            request,
        })
    }

    /// Supply the connection nonce of this specific tunnel registration.
    pub fn register_tunnel(
        &mut self,
        pending: Pending,
        connection: Nonce,
        proof: &Proof,
    ) -> Result<Binding> {
        self.authorize(
            pending,
            Request::Tunnel { connection },
            proof,
            Binding::clone,
        )
    }

    /// The signer computes this digest from the transcript it validated.
    /// Perform only the bounded, synchronous signing step in the callback.
    /// No I/O, and release the result only after this method succeeds.
    pub fn authorize_tls<T>(
        &mut self,
        pending: Pending,
        transcript_sha256: [u8; 32],
        proof: &Proof,
        sign: impl FnOnce(&Binding) -> T,
    ) -> Result<T> {
        self.authorize(pending, Request::Tls { transcript_sha256 }, proof, sign)
    }

    fn authorize<T>(
        &mut self,
        pending: Pending,
        expected: Request,
        proof: &Proof,
        act: impl FnOnce(&Binding) -> T,
    ) -> Result<T> {
        let Pending {
            challenge,
            route,
            request,
        } = pending;
        if request != expected {
            return Err(Error::Refused);
        }
        let purpose = match request {
            Request::Tunnel { connection } => Purpose::Tunnel {
                route: &route,
                connection,
            },
            Request::Tls { transcript_sha256 } => Purpose::Tls {
                route: &route,
                transcript_sha256,
            },
        };
        if !purpose.verifies(route.public_key, challenge.nonce, proof) {
            return Err(Error::Refused);
        }

        // Linearize this decision with replacement and revocation, after
        // proof verification and any wait for a competing writer.
        let tx = self
            .0
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        store::require_active(&tx, &route)?;
        challenge.check(&self.0.issuer)?;
        let result = act(&route);
        tx.commit()?;
        Ok(result)
    }
}

#[cfg(test)]
mod tests;
