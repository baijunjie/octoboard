//! Swift owns durable storage. Keep one protected input and at most one
//! replacement until the terminal callback returns. Never cache a live grant.
use crate::{
    client::{Keys, Scans},
    wire::json,
    ClientStore, DirectClient, Error, Grant, Network, Rendezvous, Result, Target,
};
use futures_util::future::BoxFuture;
use serde::Serialize;
use std::sync::{Arc, Mutex, OnceLock};
use zeroize::Zeroizing;

#[derive(Default)]
pub(super) struct Transfer {
    #[cfg(test)]
    network: Option<Arc<dyn Network>>,
    input: Mutex<Option<Zeroizing<Vec<u8>>>>,
    output: Mutex<Option<Zeroizing<Vec<u8>>>>,
}

impl Transfer {
    pub fn new(input: Option<Zeroizing<Vec<u8>>>) -> Arc<Self> {
        Arc::new(Self {
            #[cfg(test)]
            network: FIXTURE.try_with(Arc::clone).ok(),
            input: Mutex::new(input),
            ..Self::default()
        })
    }
    pub fn client(self: &Arc<Self>) -> DirectClient {
        static SCANS: OnceLock<Arc<Scans>> = OnceLock::new();
        static NETWORK: OnceLock<Arc<Rendezvous>> = OnceLock::new();
        let network: Arc<dyn Network> = NETWORK.get_or_init(Arc::default).clone();
        #[cfg(test)]
        let network = self.network.clone().unwrap_or(network);
        DirectClient {
            store: self.clone(),
            network,
            scans: SCANS.get_or_init(Arc::default).clone(),
        }
    }
    pub fn take(&self) -> Result<Zeroizing<Vec<u8>>> {
        self.output
            .lock()
            .map_err(|_| Error::Internal)?
            .take()
            .ok_or(Error::Identity)
    }
}

#[cfg(test)]
tokio::task_local! {pub(crate) static FIXTURE: Arc<dyn Network>;}

impl ClientStore for Transfer {
    fn spend<'a>(&'a self, _: &'a Target, _: [u8; 32], _: i64) -> BoxFuture<'a, Result<()>> {
        // The wrapper spends before od_v1_pair, the process guard in
        // DirectClient rejects a second submission of the same inspection.
        Box::pin(async { Ok(()) })
    }
    fn load<'a>(&'a self, _: &'a Grant) -> BoxFuture<'a, Result<Zeroizing<Vec<u8>>>> {
        Box::pin(async {
            self.input
                .lock()
                .map_err(|_| Error::Internal)?
                .take()
                .ok_or(Error::Identity)
        })
    }
    fn commit<'a>(
        &'a self,
        previous: Option<&'a Grant>,
        grant: &'a Grant,
        keys: &'a [u8],
    ) -> BoxFuture<'a, Result<()>> {
        #[derive(Serialize)]
        struct Replacement<'a> {
            grant: &'a Grant,
            keys: Keys,
        }
        Box::pin(async move {
            let bytes = if previous == Some(grant) {
                Zeroizing::new(Vec::new())
            } else {
                json(&Replacement {
                    grant,
                    keys: Keys::parse(keys, grant)?,
                })?
            };
            if bytes.len() > 3072 {
                return Err(Error::Internal);
            }
            *self.output.lock().map_err(|_| Error::Internal)? = Some(bytes);
            Ok(())
        })
    }
}
