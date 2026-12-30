use std::sync::mpsc as sync_mpsc;

use rustls::ServerConnection;

use super::*;

async fn capture(fixture: &Fixture, device: &Device) -> Vec<u8> {
    let (out, input) = sync_mpsc::channel();
    let signer = fixture.signer.clone();
    let listener = Listener::start(LOOPBACK, move |tcp| {
        let mut socket = Socket::new(tcp, Instant::now() + EXCHANGE_TIMEOUT)?;
        let mut connection = ServerConnection::new(signer.config.clone()).unwrap();
        connection.complete_io(&mut socket)?;
        let mut stream = StreamOwned::new(connection, socket);
        let _ = channel::receive(&mut stream, channel::MAX_BINDING)?;
        let chain = signer.active.read().unwrap().packed.clone();
        channel::send(&mut stream, &chain)?;
        let bytes = channel::receive(&mut stream, channel::MAX_TRANSCRIPT)?;
        let _ = out.send(bytes);
        Ok(())
    })
    .await;
    let endpoint = fixture.endpoint(device, listener.address);
    let cfg = client_config(fixture.external.roots(), &[HTTP1], true);
    let (client, server) = negotiate(&endpoint, endpoint.hostname(), cfg).await;
    assert!(client.is_err());
    assert_eq!(
        server.err().unwrap().to_string(),
        "MCP handshake signing failed"
    );
    assert!(endpoint.signing_failed());
    let transcript = tokio::task::spawn_blocking(move || input.recv_timeout(EXCHANGE_TIMEOUT))
        .await
        .unwrap()
        .unwrap();
    listener.stop().await;
    transcript
}

fn length(bytes: &[u8], offset: usize, width: usize) -> usize {
    bytes[offset..offset + width]
        .iter()
        .fold(0, |n, b| n * 256 + usize::from(*b))
}

fn with_client_extension(bytes: &[u8], edit: impl FnOnce(&mut Vec<u8>)) -> Vec<u8> {
    let end = 4 + length(bytes, 1, 3);
    let mut offset = 4 + 2 + 32;
    for width in [1, 2, 1] {
        offset += width + length(bytes, offset, width);
    }
    assert_eq!(end, offset + 2 + length(bytes, offset, 2));
    let mut extensions = bytes[offset + 2..end].to_vec();
    edit(&mut extensions);
    let size = offset + 2 + extensions.len() - 4;
    let mut modified = vec![1];
    modified.extend(&u32::try_from(size).unwrap().to_be_bytes()[1..]);
    modified.extend(&bytes[4..offset]);
    modified.extend(u16::try_from(extensions.len()).unwrap().to_be_bytes());
    modified.extend(extensions);
    modified.extend(&bytes[end..]);
    modified
}

fn duplicate_host(ext: &mut Vec<u8>) {
    let mut idx = 0;
    loop {
        let size = length(ext, idx + 2, 2);
        if ext[idx..idx + 2] == [0, 0] {
            let name = ext[idx + 6..idx + 4 + size].to_vec();
            let count = u16::try_from(name.len() * 2).unwrap();
            ext[idx + 2..idx + 4].copy_from_slice(&(count + 2).to_be_bytes());
            ext[idx + 4..idx + 6].copy_from_slice(&count.to_be_bytes());
            ext.splice(idx + 4 + size..idx + 4 + size, name);
            return;
        }
        idx += 4 + size;
    }
}

#[tokio::test]
async fn independent_validation_requires_the_full_unambiguous_tls_profile_and_active_chain() {
    let fixture = Fixture::new();
    let route = &fixture.first.route;
    let bytes = capture(&fixture, &fixture.first).await;
    let active = fixture.signer.active.read().unwrap().clone();
    let chain = active.chain();
    super::super::transcript::validate(&bytes, &route.hostname, chain).unwrap();

    let switched = fixture.external.wildcard(fixture.initial_end);
    for (bad, host, chain) in [
        (
            channel::transcript_hash(&bytes).to_vec(),
            &route.hostname,
            chain,
        ),
        (bytes[..bytes.len() - 1].to_vec(), &route.hostname, chain),
        ([bytes.clone(), vec![0]].concat(), &route.hostname, chain),
        (bytes.clone(), &fixture.second.route.hostname, chain),
        (bytes.clone(), &route.hostname, switched.chain.as_slice()),
        (
            with_client_extension(&bytes, duplicate_host),
            &route.hostname,
            chain,
        ),
        (
            with_client_extension(&bytes, |extensions| extensions.extend([0, 42, 0, 0])),
            &route.hostname,
            chain,
        ),
    ] {
        assert!(matches!(
            super::super::transcript::validate(&bad, host, chain),
            Err(Error::Refused)
        ));
    }

    let mut bad_suite = bytes.clone();
    let server_body = 8 + length(&bytes, 1, 3);
    let session = server_body + 2 + 32;
    let cipher = session + 1 + usize::from(bytes[session]);
    assert_eq!(&bad_suite[cipher..cipher + 2], &[0x13, 0x01]);
    bad_suite[cipher + 1] = 0x02;
    assert!(matches!(
        super::super::transcript::validate(&bad_suite, &route.hostname, chain),
        Err(Error::Refused)
    ));
}

#[tokio::test]
async fn the_signer_refuses_digest_only_submissions_and_device_proofs_for_another_exchange() {
    let fixture = Fixture::new();
    let bytes = capture(&fixture, &fixture.first).await;
    let mut listener = Listener::signer(fixture.signer.clone(), LOOPBACK).await;
    let address = listener.address;
    let route = fixture.first.route.clone();
    let roots = fixture.control.roots();
    let hash = channel::transcript_hash(&bytes);
    let transcript = bytes.clone();
    let key = fixture.first.key.clone();
    let other = fixture.second.key.clone();
    let db = fixture._directory.path().join("devices.sqlite");
    let first = tokio::task::spawn_blocking(move || {
        let mut replay = None;
        let mut attempts = Vec::new();
        for kind in [
            "valid",
            "digest only",
            "wrong device",
            "wrong transcript",
            "reused",
            "revoked",
        ] {
            let (peer, mut stream) = open_control(address, roots.clone());
            channel::send(&mut stream, &serde_json::to_vec(&route).unwrap()).unwrap();
            let packed = channel::receive(&mut stream, channel::MAX_CHAIN).unwrap();
            assert!(!packed.is_empty());
            channel::send(
                &mut stream,
                if kind == "digest only" {
                    &hash
                } else {
                    &transcript
                },
            )
            .unwrap();
            let mut nonce = [0; 32];
            if kind == "digest only" {
                assert_eq!(
                    stream.read_exact(&mut nonce).unwrap_err().kind(),
                    io::ErrorKind::UnexpectedEof
                );
                attempts.push((peer, false));
                continue;
            }
            stream.read_exact(&mut nonce).unwrap();
            let purpose = Purpose::Tls {
                route: &route,
                transcript_sha256: if kind == "wrong transcript" {
                    [0; 32]
                } else {
                    hash
                },
            };
            let proof = match kind {
                "wrong device" => other.prove(nonce, purpose),
                "reused" => replay.unwrap(),
                _ => key.prove(nonce, purpose),
            };
            if kind == "revoked" {
                Operator::open(&db, ZONE).unwrap().revoke(&route).unwrap();
            }
            stream.write_all(&proof).unwrap();
            stream.flush().unwrap();
            let result = channel::receive(&mut stream, 80);
            if kind == "valid" {
                assert!(!result.unwrap().is_empty());
                replay = Some(proof);
            } else {
                assert_eq!(
                    result.unwrap_err().kind(),
                    io::ErrorKind::UnexpectedEof,
                    "{kind}"
                );
            }
            attempts.push((peer, kind == "valid"));
        }
        attempts
    })
    .await
    .unwrap();

    for (peer, accepted) in first {
        let result = listener.for_peer(peer).await;
        if accepted {
            result.unwrap();
        } else {
            assert!(matches!(result, Err(Error::Refused)));
        }
    }
    listener.stop().await;
}

#[tokio::test]
async fn rotation_refuses_a_pending_proof_for_a_superseded_chain() {
    let fixture = Fixture::new();
    let bytes = capture(&fixture, &fixture.first).await;
    let mut listener = Listener::signer(fixture.signer.clone(), LOOPBACK).await;
    let address = listener.address;
    let signer = fixture.signer.clone();
    let roots = fixture.control.roots();
    let route = fixture.first.route.clone();
    let key = fixture.first.key.clone();
    let renewed = fixture.external.wildcard(fixture.initial_end + 60 * 60);
    let peer = tokio::task::spawn_blocking(move || {
        let (peer, mut stream) = open_control(address, roots);
        channel::send(&mut stream, &serde_json::to_vec(&route).unwrap()).unwrap();
        channel::receive(&mut stream, channel::MAX_CHAIN).unwrap();
        channel::send(&mut stream, &bytes).unwrap();
        let mut nonce = [0; 32];
        stream.read_exact(&mut nonce).unwrap();
        let proof = key.prove(
            nonce,
            Purpose::Tls {
                route: &route,
                transcript_sha256: channel::transcript_hash(&bytes),
            },
        );
        signer.rotate(renewed).unwrap();
        stream.write_all(&proof).unwrap();
        stream.flush().unwrap();
        assert_eq!(
            channel::receive(&mut stream, 80).unwrap_err().kind(),
            io::ErrorKind::UnexpectedEof
        );
        peer
    })
    .await
    .unwrap();
    assert!(matches!(listener.for_peer(peer).await, Err(Error::Refused)));

    let endpoint = fixture.endpoint(&fixture.first, address);
    let (client, server) = negotiate(
        &endpoint,
        endpoint.hostname(),
        client_config(fixture.external.roots(), &[HTTP1], true),
    )
    .await;
    http(&mut client.unwrap(), &mut server.unwrap()).await;
    listener.successful().await;
    listener.stop().await;
}

#[tokio::test]
async fn an_operator_write_lock_prevents_signing_and_fresh_handshakes_recover() {
    let fixture = Fixture::new();
    let bytes = capture(&fixture, &fixture.first).await;
    let mut listener = Listener::signer(fixture.signer.clone(), LOOPBACK).await;
    let address = listener.address;
    let roots = fixture.control.roots();
    let route = fixture.first.route.clone();
    let key = fixture.first.key.clone();
    let database = fixture._directory.path().join("devices.sqlite");
    let peer = tokio::task::spawn_blocking(move || {
        let (peer, mut stream) = open_control(address, roots);
        channel::send(&mut stream, &serde_json::to_vec(&route).unwrap()).unwrap();
        channel::receive(&mut stream, channel::MAX_CHAIN).unwrap();
        channel::send(&mut stream, &bytes).unwrap();
        let mut nonce = [0; 32];
        stream.read_exact(&mut nonce).unwrap();

        // Acquire the operator's write reservation only after the signer issued its challenge.
        let mut operator = rusqlite::Connection::open(database).unwrap();
        let lock = operator
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .unwrap();
        let proof = key.prove(
            nonce,
            Purpose::Tls {
                route: &route,
                transcript_sha256: channel::transcript_hash(&bytes),
            },
        );
        stream.write_all(&proof).unwrap();
        stream.flush().unwrap();
        assert_eq!(
            channel::receive(&mut stream, 80).unwrap_err().kind(),
            io::ErrorKind::UnexpectedEof
        );
        lock.rollback().unwrap();
        peer
    })
    .await
    .unwrap();
    assert!(matches!(
        listener.for_peer(peer).await,
        Err(Error::Storage(rusqlite::Error::SqliteFailure(error, _))) if error.code == rusqlite::ErrorCode::DatabaseBusy
    ));

    let endpoint = fixture.endpoint(&fixture.first, address);
    let (client, server) = negotiate(
        &endpoint,
        endpoint.hostname(),
        client_config(fixture.external.roots(), &[HTTP1], true),
    )
    .await;
    http(&mut client.unwrap(), &mut server.unwrap()).await;
    listener.successful().await;
    listener.stop().await;
}
