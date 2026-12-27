use super::*;
use sessions::ClientKeys;

#[derive(Default)]
struct Silent {
    timeouts: AtomicUsize,
    connects: AtomicUsize,
}

impl Network for Silent {
    fn connect<'a>(
        &'a self,
        _: &'a str,
        _: [u8; 32],
        _: String,
    ) -> BoxFuture<'a, Result<Box<dyn Mailbox>>> {
        self.connects.fetch_add(1, Ordering::SeqCst);
        Box::pin(std::future::pending())
    }
    fn servers(&self) -> BoxFuture<'_, Result<Servers>> {
        unreachable!()
    }
    fn registration_timeout(&self, _: &str, _: [u8; 32]) {
        self.timeouts.fetch_add(1, Ordering::SeqCst);
    }
    fn check_retry(&self, _: &str, _: [u8; 32]) -> Result<()> {
        match self.timeouts.load(Ordering::SeqCst) {
            0 => Ok(()),
            1 => Err(Error::Disabled),
            _ => Err(Error::Limit),
        }
    }
}

fn invite() -> (SecretLink, Registration) {
    Registration::invite(
        &Registration::generate_identity().unwrap(),
        "Studio".into(),
        "wss://direct.example.org".into(),
        None,
    )
    .unwrap()
}

#[tokio::test(start_paused = true)]
async fn registration_is_bounded_cancel_safe_and_never_outlives_the_invitation() {
    let network = Silent::default();
    let (_, mut registration) = invite();
    let cancel = CancellationToken::new();
    let start = Instant::now();
    let (result, ()) = tokio::join!(registration.register(&network, &cancel), async {
        cancel.cancel()
    });
    assert_eq!(result.err(), Some(Error::Cancelled));
    assert_eq!(network.timeouts.load(Ordering::SeqCst), 0);
    let token = CancellationToken::new();
    assert_eq!(
        registration.register(&network, &token).await.err(),
        Some(Error::TimedOut)
    );
    assert_eq!(network.timeouts.load(Ordering::SeqCst), 1);
    assert_eq!(start.elapsed(), CONNECT_LIMIT);
    let (tx, rx) = mpsc::channel(1);
    let mut mailbox = Boxed { tx, rx };
    let result = registration
        .accept(&mut mailbox, &network, &Store::default(), token)
        .await;
    assert_eq!(result.err(), Some(Error::Expired));
    assert!(start.elapsed() <= Duration::from_secs(121));
}

#[tokio::test]
async fn local_validation_and_retry_pauses_leave_the_inspected_link_unspent() {
    let _slot = client_slots(1).await;
    let network = Arc::new(Silent::default());
    let client = DirectClient::new(Arc::new(ClientKeys::default()), network.clone());
    let (link, _) = invite();
    client.inspect(link.expose()).unwrap();
    for (count, name, expected) in [
        (1, "", Error::Invalid),
        (1, "Laptop", Error::Disabled),
        (2, "Laptop", Error::Limit),
    ] {
        network.timeouts.store(count, Ordering::SeqCst);
        let profile = Profile {
            name: name.into(),
            kind: DeviceKind::Computer,
        };
        let result = client
            .pair(
                SecretLink::new(link.expose().to_owned()),
                profile,
                CancellationToken::new(),
            )
            .await;
        assert_eq!(result.err(), Some(expected));
        client.inspect(link.expose()).unwrap();
    }
    assert_eq!(network.connects.load(Ordering::SeqCst), 0);
}
