//! Machine-local public grant records. Cancellation fences paired commit hooks
//! immediately, even while durable removal waits for the connection lock.
use super::{Result, Store};
use octoboard_direct::{computer::Registration, Grant, Profile};
use rusqlite::params;

#[derive(Clone, Default)]
pub(crate) struct Host {
    pub enabled: bool,
    pub origin: Option<String>,
    pub identity: Option<([u8; 32], String)>,
    pub devices: Vec<Device>,
}

#[derive(Clone)]
pub(crate) struct Device {
    pub grant: Grant,
    pub client: [u8; 32],
    pub admission: [u8; 32],
    pub reference: String,
    pub profile: Profile,
    pub paired_at: i64,
    pub last_used_at: Option<i64>,
    pub shared_owner: bool,
}

fn valid(condition: bool) -> Result<()> {
    if !condition {
        return Err(anyhow::anyhow!("inconsistent Direct store").into());
    }
    Ok(())
}

impl Store {
    pub(crate) fn direct_host(&self) -> Result<Host> {
        let conn = self.lock();
        let mut host = conn.query_row(
            "SELECT enabled, origin, computer, identity_ref FROM direct_host WHERE id=1",
            [],
            |r| {
                Ok(Host {
                    enabled: r.get(0)?,
                    origin: r.get(1)?,
                    identity: r.get::<_, Option<[u8; 32]>>(2)?.zip(r.get(3)?),
                    devices: Vec::new(),
                })
            },
        )?;
        valid(!host.enabled || host.identity.is_some() && host.origin.is_some())?;
        if let Some(origin) = &host.origin {
            valid(Registration::validate_service(origin).is_ok())?;
        }
        let mut query = conn.prepare(
            "SELECT device, client, admission, room, room_ref, origin, client_max, computer_max,
                    version, profile, paired_at, last_used_at, shared_owner
             FROM direct_devices ORDER BY paired_at, device LIMIT 33",
        )?;
        let mut rows = query.query([])?;
        while let Some(r) = rows.next()? {
            let grant = Grant {
                device: r.get(0)?,
                room: r.get(3)?,
                origin: r.get(5)?,
                computer: host
                    .identity
                    .as_ref()
                    .ok_or_else(|| anyhow::anyhow!("missing Direct identity"))?
                    .0,
                client_max: r.get(6)?,
                computer_max: r.get(7)?,
                version: r.get(8)?,
            };
            let profile: Profile = serde_json::from_str(&r.get::<_, String>(9)?)?;
            valid(
                host.devices.len() < 32
                    && host.origin.as_ref() == Some(&grant.origin)
                    && grant.validate().is_ok()
                    && Registration::validate_display(&profile.name).is_ok(),
            )?;
            host.devices.push(Device {
                grant,
                client: r.get(1)?,
                admission: r.get(2)?,
                reference: r.get(4)?,
                profile,
                paired_at: r.get(10)?,
                last_used_at: r.get(11)?,
                shared_owner: r.get(12)?,
            });
        }
        Ok(host)
    }

    /// Reserve the writer before the caller takes its roster lock. A busy
    /// connection or database leaves the operation untouched for another try.
    pub(crate) fn try_direct_write<T>(
        &self,
        apply: impl FnOnce(DirectWrite<'_>) -> T,
    ) -> Result<Option<T>> {
        use rusqlite::{ErrorCode, TransactionBehavior};
        let Ok(mut conn) = self.conn.try_lock() else {
            return Ok(None);
        };
        valid(self.grant.is_none())?;
        conn.commit_hook(None::<fn() -> bool>);
        let previous: u64 = conn.pragma_query_value(None, "busy_timeout", |row| row.get(0))?;
        conn.busy_timeout(std::time::Duration::ZERO)?;
        let result = match conn.transaction_with_behavior(TransactionBehavior::Exclusive) {
            Ok(tx) => Ok(Some(apply(DirectWrite(tx)))),
            Err(err)
                if matches!(
                    err.sqlite_error_code(),
                    Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)
                ) =>
            {
                Ok(None)
            }
            Err(err) => Err(err.into()),
        };
        // A successful application already published its durable result.
        if let Err(error) = conn.busy_timeout(std::time::Duration::from_millis(previous)) {
            tracing::warn!(%error, "could not restore the SQLite busy timeout");
        }
        result
    }

    /// A single non-waiting checkout after the caller has fenced the room.
    /// The service retries outside both the roster lock and the runtime.
    pub(crate) fn disconnect_direct(&self, device: Option<&Device>) -> Result<()> {
        use std::time::Duration;

        let Ok(conn) = self.conn.try_lock() else {
            return Err(anyhow::anyhow!("Direct store busy").into());
        };
        conn.commit_hook(None::<fn() -> bool>);
        let previous: u64 = conn.pragma_query_value(None, "busy_timeout", |row| row.get(0))?;
        conn.busy_timeout(Duration::ZERO)?;
        let changed = match device {
            None => conn.execute("UPDATE direct_host SET enabled=0 WHERE id=1", []),
            Some(device) => conn.execute(
                "DELETE FROM direct_devices WHERE device=?1 AND room=?2 AND room_ref=?3",
                params![device.grant.device, device.grant.room, device.reference],
            ),
        };
        conn.busy_timeout(Duration::from_millis(previous))?;
        if changed? == 0 {
            // A previous commit may have succeeded without its reply.
            let Some(row) = device else {
                return valid(false);
            };
            valid(!conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM direct_devices WHERE room=?1)",
                [row.grant.room],
                |row| row.get::<_, bool>(0),
            )?)?;
        }
        Ok(())
    }
}

/// Each operation consumes its reservation. A rejected claim rolls back on drop.
pub(crate) struct DirectWrite<'a>(pub(super) rusqlite::Transaction<'a>);

impl DirectWrite<'_> {
    pub(crate) fn enable_direct(
        self,
        origin: &str,
        computer: &[u8; 32],
        reference: &str,
    ) -> Result<()> {
        valid(Registration::validate_service(origin).is_ok())?;
        valid(
            self.0.execute(
                "UPDATE direct_host SET origin=?1, computer=?2, identity_ref=?3, enabled=1
             WHERE id=1 AND (computer IS NULL OR (computer=?2 AND identity_ref=?3))
             AND (origin=?1 OR (enabled=0 AND NOT EXISTS(SELECT 1 FROM direct_devices)))",
                params![origin, computer, reference],
            )? == 1,
        )?;
        Ok(self.0.commit()?)
    }

    pub(crate) fn pair_direct(self, device: &Device) -> Result<()> {
        let g = &device.grant;
        valid(
            self.0.execute(
                "INSERT INTO direct_devices
             (device, client, admission, room, room_ref, origin, client_max, computer_max,
              version, profile, paired_at, shared_owner)
             SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12
             FROM direct_host WHERE id=1 AND enabled=1 AND origin=?6 AND computer=?13",
                params![
                    g.device,
                    device.client,
                    device.admission,
                    g.room,
                    device.reference,
                    g.origin,
                    g.client_max,
                    g.computer_max,
                    g.version,
                    serde_json::to_string(&device.profile)?,
                    device.paired_at,
                    device.shared_owner,
                    g.computer
                ],
            )? == 1,
        )?;
        Ok(self.0.commit()?)
    }

    /// Display metadata can change without exchanging the grant or touching its use history.
    pub(crate) fn rename_direct(self, device: &Device, profile: &Profile) -> Result<()> {
        valid(Registration::validate_display(&profile.name).is_ok())?;
        valid(
            self.0.execute(
                "UPDATE direct_devices SET profile=?1 WHERE device=?2 AND client=?3 AND room=?4",
                params![
                    serde_json::to_string(profile)?,
                    device.grant.device,
                    device.client,
                    device.grant.room
                ],
            )? == 1,
        )?;
        Ok(self.0.commit()?)
    }

    pub(crate) fn reconnect_direct(
        self,
        previous: &Grant,
        next: &Grant,
        reference: &str,
        next_reference: &str,
        now: i64,
    ) -> Result<()> {
        valid(
            previous.computer == next.computer
                && previous.room == next.room
                && previous.device == next.device
                && previous.origin == next.origin
                && previous.version <= next.version
                && previous.client_max <= next.client_max
                && previous.computer_max <= next.computer_max
                && next.validate().is_ok(),
        )?;
        valid(self.0.execute(
            "UPDATE direct_devices SET client_max=?1, computer_max=?2, version=?3, last_used_at=?4, room_ref=?13
             WHERE device=?5 AND room=?6 AND origin=?7 AND room_ref=?8
             AND client_max=?9 AND computer_max=?10 AND version=?11
             AND EXISTS(SELECT 1 FROM direct_host WHERE enabled=1 AND origin=?7 AND computer=?12)",
            params![next.client_max, next.computer_max, next.version, now, next.device, next.room,
                next.origin, reference, previous.client_max, previous.computer_max, previous.version,
                next.computer, next_reference])? == 1)?;
        Ok(self.0.commit()?)
    }
}
