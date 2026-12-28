use super::*;
use crate::{path::Channel, tls::Certificate};
use quinn::{Endpoint, TokioRuntime};

impl Side {
    async fn pair(route: Route) -> (Self, Self) {
        let (a, b) = Keys::pair();
        let (left, right) = Dial::new(route).introduce(&a, &b).await;
        (left.unwrap(), right.unwrap())
    }

    async fn select(self) -> Result<Channel> {
        path::race(
            self.paths,
            None,
            &self.peer,
            &self.cert,
            deadline(),
            || async { Ok(()) },
        )
        .await
    }

    // Let the dial deadline alone bound the client while the test withholds
    // the v4 peer until the v6 handshake reaches the specified event.
    async fn race_until_deadline(self) -> Result<Channel> {
        path::TEST_PUNCH_ATTEMPTS
            .scope(usize::MAX, self.select())
            .await
    }

    // Take over one path at the socket handoff to control handshake ordering.
    async fn endpoint(&mut self, index: usize) -> (Endpoint, SocketAddr) {
        let udp = self.paths.remove(index).socket;
        let addr = self.peer.candidates[index].unwrap();
        path::punch(&udp, addr, &self.peer).await.unwrap();
        let pin = tls::Pin::new(self.peer.fingerprint);
        let server =
            (self.peer.local_role == Role::Computer).then(|| self.cert.server(pin).unwrap());
        let endpoint = Endpoint::new(
            quinn::EndpointConfig::default(),
            server,
            udp.into_std().unwrap(),
            Arc::new(TokioRuntime),
        )
        .unwrap();
        (endpoint, addr)
    }

    fn dial(&self, endpoint: &Endpoint, addr: SocketAddr, cert: &Certificate) -> quinn::Connecting {
        let config = cert.client(tls::Pin::new(self.peer.fingerprint)).unwrap();
        endpoint.connect_with(config, addr, tls::NAME).unwrap()
    }
}

#[tokio::test]
async fn an_unauthenticated_close_only_ends_the_losing_family() {
    within(async {
        let (mut host, client) = Side::pair(Route::Both).await;
        if host.paths.len() != 2 {
            return;
        }
        let refuse_first = async {
            // Do not even punch v4 until the other handshake received an Initial.
            let (endpoint, _) = host.endpoint(1).await;
            endpoint.accept().await.unwrap().refuse();
            let chosen = host.select().await.unwrap();
            assert!(chosen.connection.remote_address().is_ipv4());
            chosen
        };
        let (_host, chosen) = tokio::join!(refuse_first, client.race_until_deadline());
        assert!(chosen.unwrap().connection.remote_address().is_ipv4());
    })
    .await;
}

#[tokio::test]
async fn only_local_pin_failure_reports_tls_mismatch() {
    within(async {
        let (mut host, client) = Side::pair(Route::V4).await;
        host.cert = Certificate::generate().unwrap();
        let refused = async {
            let (endpoint, _) = host.endpoint(0).await;
            assert!(endpoint.accept().await.unwrap().await.is_err());
        };
        let (_, caller) = tokio::join!(refused, client.select());
        assert_eq!(caller.err(), Some(Error::TlsMismatch));

        let (mut host, client) = Side::pair(Route::V4).await;
        let closed = async {
            let (endpoint, _) = host.endpoint(0).await;
            endpoint.accept().await.unwrap().refuse();
            endpoint.wait_idle().await;
        };
        let (_, caller) = tokio::join!(closed, client.select());
        assert_eq!(caller.err(), Some(Error::Unreachable));
    })
    .await;
}

#[tokio::test]
async fn invalid_probes_are_ignored_with_a_per_family_budget() {
    within(async {
        for count in [1, 15, 16] {
            let (host, client) = Side::pair(Route::V4).await;
            let addr = client.peer.candidates[0].unwrap();
            let udp = &client.paths[0].socket;
            udp.send_to(&[0; 1200], addr).await.unwrap();
            let mut probe = [0; 65];
            for _ in 0..count {
                udp.send_to(&probe, addr).await.unwrap();
            }
            probe[1..].copy_from_slice(&client.peer.probe);
            udp.send_to(&probe, addr).await.unwrap();
            let result = path::punch(
                &host.paths[0].socket,
                host.peer.candidates[0].unwrap(),
                &host.peer,
            )
            .await;
            if count == 16 {
                assert_eq!(result, Err(Error::Unreachable));
            } else {
                result.unwrap();
            }
        }
    })
    .await;
}

#[tokio::test]
async fn a_bad_first_certificate_cannot_take_the_only_slot() {
    within(async {
        let (host, mut client) = Side::pair(Route::V4).await;
        let reconnect = async {
            let (endpoint, addr) = client.endpoint(0).await;
            let wrong = Certificate::generate().unwrap();
            let first = client.dial(&endpoint, addr, &wrong).await.unwrap();
            assert!(first.accept_bi().await.is_err());
            let genuine = client.dial(&endpoint, addr, &client.cert).await.unwrap();
            let (mut tx, mut rx) = genuine.accept_bi().await.unwrap();
            let mut ready = [0];
            rx.read_exact(&mut ready).await.unwrap();
            assert_eq!(ready, [1]);
            let mut early = pin!(genuine.open_bi());
            poll_fn(|cx| {
                assert!(early.as_mut().poll(cx).is_pending());
                Poll::Ready(())
            })
            .await;
            tx.write_all(&[2]).await.unwrap();
            tx.finish().unwrap();
            assert_eq!(rx.read_to_end(1).await.unwrap(), [3]);
            let _stream = early.await.unwrap();
            (endpoint, genuine.clone())
        };
        let (host, _endpoint) = tokio::join!(host.select(), reconnect);
        host.unwrap();
    })
    .await;
}

#[tokio::test]
async fn all_initials_rejected_by_the_computer_exhaust_its_budget() {
    within(async {
        let (host, mut client) = Side::pair(Route::V4).await;
        let wrong = Certificate::generate().unwrap();
        let reject = async {
            let (endpoint, addr) = client.endpoint(0).await;
            for _ in 0..path::MAX_HANDSHAKES {
                let first = client.dial(&endpoint, addr, &wrong).await.unwrap();
                assert!(first.accept_bi().await.is_err());
            }
        };
        let (host, _) = tokio::join!(host.select(), reject);
        assert_eq!(host.err(), Some(Error::TlsMismatch));
    })
    .await;
}

#[tokio::test]
async fn a_pin_failure_on_one_family_does_not_cancel_the_other() {
    within(async {
        let (mut host, client) = Side::pair(Route::Both).await;
        if host.paths.len() != 2 {
            return;
        }
        let reject_first = async {
            let original = std::mem::replace(&mut host.cert, Certificate::generate().unwrap());
            let (endpoint, _) = host.endpoint(1).await;
            // The client's TLS alert is the barrier. The matching certificate
            // cannot arrive on v4 until the client has rejected the v6 pin.
            assert!(endpoint.accept().await.unwrap().await.is_err());
            host.cert = original;
            host.select().await.unwrap()
        };
        let (_host, chosen) = tokio::join!(reject_first, client.race_until_deadline());
        assert!(chosen.unwrap().connection.remote_address().is_ipv4());
    })
    .await;
}

#[tokio::test]
async fn a_real_client_only_grants_the_computer_one_selection_stream() {
    within(async {
        let (host, client) = Side::pair(Route::V4).await;
        let (host, client) = tokio::join!(host.select(), client.select());
        let (host, _client) = (host.unwrap(), client.unwrap());
        let mut extra = pin!(host.connection.open_bi());
        poll_fn(|cx| {
            assert!(extra.as_mut().poll(cx).is_pending());
            Poll::Ready(())
        })
        .await;
    })
    .await;
}

async fn fail_once<T>(size: usize, work: impl Future<Output = T>) -> T {
    stun::FAIL_NEXT_SEND
        .scope(std::cell::Cell::new(Some(size)), async {
            let outcome = work.await;
            assert!(stun::FAIL_NEXT_SEND.with(|slot| slot.get().is_none()));
            outcome
        })
        .await
}

#[tokio::test]
async fn failed_udp_sends_consume_only_the_current_attempt() {
    within(async {
        let _connected = fail_once(20, peers(Route::V4, CancellationToken::new()))
            .await
            .unwrap();
        for size in [1, 65] {
            let (host, client) = Side::pair(Route::V4).await;
            let (host, client) = tokio::join!(
                fail_once(size, host.select()),
                fail_once(65, client.select())
            );
            host.unwrap();
            client.unwrap();
        }
    })
    .await;
}
