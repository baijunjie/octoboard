//! Publish the active count only while this grant still owns its room.
use super::*;
use octoboard_direct::computer::{CloseReason, ComputerSession};

impl Service {
    pub(super) fn serve(
        self: &Arc<Self>,
        state: &Arc<AppState>,
        row: &Device,
        live: CancellationToken,
        session: ComputerSession,
    ) {
        let id = row.grant.device;
        let room = row.grant.room;
        let host = {
            let mut claim = self.live.lock().unwrap();
            if !claim.host.devices.iter().any(|d| d.grant.room == room) {
                session.revoked();
                return;
            }
            let Some(entry) = claim.rooms.get_mut(&id) else {
                return;
            };
            if live.is_cancelled() || entry.live.is_cancelled() {
                return;
            }
            entry.connected += 1;
            claim.notify(state);
            claim.enabled.clone()
        };
        let state = state.clone();
        let service = self.clone();
        self.tasks.spawn(async move {
            let dispatch = (service.dispatch)(
                state.clone(),
                id,
                live.clone(),
                session.connection.clone(),
                service.tasks.clone(),
            );
            tokio::select! {
                biased;
                () = live.cancelled() => {
                    if host.is_cancelled() {
                        session.close(CloseReason::Disabled);
                    } else {
                        session.revoked();
                    }
                }
                () = dispatch => {}
            }
            let mut claim = service.live.lock().unwrap();
            if claim.host.devices.iter().any(|d| d.grant.room == room) && !host.is_cancelled() {
                if let Some(r) = claim.rooms.get_mut(&id) {
                    r.connected -= 1;
                    claim.notify(&state);
                }
            }
        });
    }
}
