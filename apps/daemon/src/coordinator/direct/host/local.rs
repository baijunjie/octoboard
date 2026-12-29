//! One DNS-SD service for the computer, independent of cloud registration.
use super::*;
use octoboard_direct::{offline::Listener, Mailbox};
use tokio::sync::mpsc;

pub(super) type Sender = mpsc::Sender<Box<dyn Mailbox>>;

impl Service {
    pub(super) fn discover(self: &Arc<Self>, enabled: CancellationToken) {
        if !self.network.local_discovery() {
            return;
        }
        let service = self.clone();
        self.tasks.spawn(async move {
            tokio::select! {
                _ = enabled.cancelled() => {}
                _ = service.listen_local() => {}
            }
        });
    }

    async fn listen_local(&self) {
        let mut changes = self.changed.subscribe();
        loop {
            let active = {
                let claim = self.live.lock().unwrap();
                claim
                    .host
                    .identity
                    .clone()
                    .zip(claim.rooms.values().next().map(|room| room.live.clone()))
            };
            let Some((identity, live)) = active else {
                self.room_added.notified().await;
                continue;
            };
            let keys = self.keys.clone();
            let accept = async {
                let Ok(Ok(private)) =
                    tokio::task::spawn_blocking(move || keys.identity(&identity)).await
                else {
                    return;
                };
                let Ok(mut listener) = Listener::bind(private).await else {
                    return;
                };
                while let Ok((room, mail)) = listener.accept().await {
                    let claim = self.live.lock().unwrap();
                    if let Some(sender) = claim
                        .host
                        .devices
                        .iter()
                        .find(|d| d.grant.room == room)
                        .and_then(|d| claim.rooms.get(&d.grant.device))
                        .and_then(|room| room.local.as_ref())
                    {
                        let _ = sender.try_send(mail);
                    }
                }
            };
            tokio::select! {
                _ = live.cancelled() => {},
                _ = changes.changed() => {},
                _ = accept => tokio::time::sleep(Duration::from_secs(5)).await,
            }
        }
    }
}
