//! An SSH agent on a Unix socket holding keys, for the tests: it answers the two requests a
//! sign-in makes, the list of its keys and a signature.

use std::path::Path;
use std::sync::Arc;

use russh::keys::ssh_encoding::Encode;
use russh::keys::PrivateKey;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Notify;

fn string(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    out.extend_from_slice(bytes);
}

/// Serves `keys` at `path`, signing at once.
pub fn serve(path: &Path, keys: Vec<PrivateKey>) {
    serve_gated(path, keys, None);
}

/// Serves `keys` at `path`; where there is a `approval`, a signature waits for it to be notified,
/// as the user approving the key does (1Password's prompt), so that a test sees an approval take
/// as long as it likes without a delay.
pub fn serve_gated(path: &Path, keys: Vec<PrivateKey>, approval: Option<Arc<Notify>>) {
    let listener = tokio::net::UnixListener::bind(path).unwrap();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let keys = keys.clone();
            let approval = approval.clone();
            tokio::spawn(async move {
                loop {
                    let mut length = [0u8; 4];
                    if stream.read_exact(&mut length).await.is_err() {
                        return;
                    }
                    let mut request = vec![0u8; u32::from_be_bytes(length) as usize];
                    if stream.read_exact(&mut request).await.is_err() {
                        return;
                    }
                    let mut answer = Vec::new();
                    match request[0] {
                        // SSH_AGENTC_REQUEST_IDENTITIES
                        11 => {
                            answer.push(12);
                            answer.extend_from_slice(&(keys.len() as u32).to_be_bytes());
                            for key in &keys {
                                string(&mut answer, &key.public_key().to_bytes().unwrap());
                                string(&mut answer, b"test");
                            }
                        }
                        // SSH_AGENTC_SIGN_REQUEST
                        13 => {
                            if let Some(approval) = &approval {
                                approval.notified().await;
                            }
                            let mut rest = &request[1..];
                            let mut take = || {
                                let length =
                                    u32::from_be_bytes(rest[..4].try_into().unwrap()) as usize;
                                let value = rest[4..4 + length].to_vec();
                                rest = &rest[4 + length..];
                                value
                            };
                            let blob = take();
                            let data = take();
                            let key = keys
                                .iter()
                                .find(|key| key.public_key().to_bytes().unwrap() == blob)
                                .unwrap();
                            let signature: russh::keys::ssh_key::Signature =
                                russh::keys::signature::Signer::sign(key, &data);
                            let mut encoded = Vec::new();
                            signature.encode(&mut encoded).unwrap();
                            answer.push(14);
                            string(&mut answer, &encoded);
                        }
                        _ => answer.push(5),
                    }
                    let mut framed = (answer.len() as u32).to_be_bytes().to_vec();
                    framed.extend(answer);
                    if stream.write_all(&framed).await.is_err() {
                        return;
                    }
                }
            });
        }
    });
}
