//! Only the local authority operator can approve a particular public key.
//! An approval is never reconstructed from a client or a relay message.

use std::path::Path;

use octoboard_mcp_device::{Binding, Nonce, Proof, PublicKey, Purpose};
use rusqlite::{params, TransactionBehavior};

use crate::{
    fresh,
    store::{require_active, Store},
    Challenge, Error, Result,
};

pub struct Operator(Store);

pub struct Approval {
    challenge: Challenge,
    key: PublicKey,
    replace: Option<Binding>,
}

impl Approval {
    pub fn nonce(&self) -> Nonce {
        self.challenge.nonce
    }
}

impl Operator {
    pub fn create(path: &Path, zone: &str) -> Result<Self> {
        Ok(Self(Store::create(path, zone)?))
    }

    pub fn open(path: &Path, zone: &str) -> Result<Self> {
        Ok(Self(Store::open(path, zone)?))
    }

    pub fn approve_enrollment(&self, key: PublicKey) -> Result<Approval> {
        Ok(Approval {
            challenge: Challenge::new(&self.0.issuer)?,
            key,
            replace: None,
        })
    }

    pub fn approve_replacement(&self, current: &Binding, key: PublicKey) -> Result<Approval> {
        require_active(&self.0.db, current)?;
        Ok(Approval {
            challenge: Challenge::new(&self.0.issuer)?,
            key,
            replace: Some(current.clone()),
        })
    }

    pub fn complete(&mut self, approval: Approval, proof: &Proof) -> Result<Binding> {
        let Approval {
            challenge,
            key,
            replace,
        } = approval;
        let purpose = match &replace {
            None => Purpose::Enroll { zone: &self.0.zone },
            Some(current) => Purpose::Replace { current },
        };
        if !purpose.verifies(key, challenge.nonce, proof) {
            return Err(Error::Refused);
        }

        let tx = self
            .0
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        challenge.check(&self.0.issuer)?;
        let route = if let Some(current) = replace {
            require_active(&tx, &current)?;
            let generation = current.generation.checked_add(1).ok_or(Error::Refused)?;
            tx.execute(
                "UPDATE routes SET generation=?1 WHERE id=?2",
                params![generation, current.device_id],
            )?;
            Binding {
                generation,
                public_key: key,
                ..current
            }
        } else {
            let route = Binding {
                device_id: fresh()?,
                hostname: format!("{:032x}.{}", u128::from_be_bytes(fresh()?), self.0.zone),
                public_key: key,
                generation: 1,
            };
            tx.execute(
                "INSERT INTO routes(id, hostname, generation) VALUES(?1, ?2, 1)",
                params![route.device_id, route.hostname],
            )?;
            route
        };
        // Retain every key, including retired ones. A collision rolls back
        // the new route or generation together with this insertion.
        if tx.execute(
            "INSERT INTO keys(public_key, device, generation) VALUES(?1, ?2, ?3)
             ON CONFLICT(public_key) DO NOTHING",
            params![key, route.device_id, route.generation],
        )? != 1
        {
            return Err(Error::Refused);
        }
        tx.commit()?;
        Ok(route)
    }

    pub fn revoke(&mut self, current: &Binding) -> Result<()> {
        let tx = self
            .0
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        require_active(&tx, current)?;
        tx.execute(
            "UPDATE routes SET revoked=1 WHERE id=?1",
            [current.device_id],
        )?;
        tx.commit()?;
        Ok(())
    }
}
