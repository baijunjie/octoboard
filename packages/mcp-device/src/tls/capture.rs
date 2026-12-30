//! rustls passes only the CertificateVerify message to its Signer. Mirror
//! the exact handshake bytes at its transcript hash boundary, forwarding
//! every hash operation unchanged to the selected ring suite.

use std::{cell::Cell, sync::LazyLock};

use rustls::{
    crypto::{
        hash::{Context, Hash, HashAlgorithm, Output},
        ring::cipher_suite::TLS13_AES_128_GCM_SHA256,
    },
    CipherSuiteCommon, SupportedCipherSuite, Tls13CipherSuite,
};

use crate::channel::MAX_TRANSCRIPT;

static SUITE: LazyLock<Tls13CipherSuite> = LazyLock::new(|| {
    let original = original();
    Tls13CipherSuite {
        common: CipherSuiteCommon {
            suite: original.common.suite,
            hash_provider: &Recording,
            confidentiality_limit: original.common.confidentiality_limit,
        },
        hkdf_provider: original.hkdf_provider,
        aead_alg: original.aead_alg,
        quic: None,
    }
});

fn original() -> &'static Tls13CipherSuite {
    TLS13_AES_128_GCM_SHA256
        .tls13()
        .expect("TLS 1.3 cipher suite")
}

pub(super) fn suite() -> SupportedCipherSuite {
    SupportedCipherSuite::Tls13(&SUITE)
}

// The hash provider must be static. rustls makes the hash snapshot and calls
// sign synchronously inside StartHandshake::into_stream. No await, thread
// migration or network callback can select another connection's snapshot.
thread_local! {
    static ACTIVE: Cell<bool> = const { Cell::new(false) };
    static SNAPSHOT: Cell<Option<Vec<u8>>> = const { Cell::new(None) };
}

pub(super) fn scoped<T>(start: impl FnOnce() -> T) -> T {
    struct Clear;
    impl Drop for Clear {
        fn drop(&mut self) {
            ACTIVE.set(false);
            SNAPSHOT.take();
        }
    }
    SNAPSHOT.take();
    ACTIVE.set(true);
    let _clear = Clear;
    start()
}

pub(super) fn take() -> Option<Vec<u8>> {
    SNAPSHOT.take()
}

struct Recording;

impl Hash for Recording {
    fn start(&self) -> Box<dyn Context> {
        Box::new(Transcript {
            hash: original().common.hash_provider.start(),
            bytes: Some(Vec::new()),
        })
    }

    fn hash(&self, data: &[u8]) -> Output {
        original().common.hash_provider.hash(data)
    }

    fn output_len(&self) -> usize {
        original().common.hash_provider.output_len()
    }

    fn algorithm(&self) -> HashAlgorithm {
        original().common.hash_provider.algorithm()
    }
}

struct Transcript {
    hash: Box<dyn Context>,
    bytes: Option<Vec<u8>>,
}

impl Context for Transcript {
    fn update(&mut self, data: &[u8]) {
        self.hash.update(data);
        if let Some(bytes) = &mut self.bytes {
            if data.len() > MAX_TRANSCRIPT - bytes.len() {
                self.bytes = None;
            } else {
                bytes.extend(data);
            }
        }
    }

    fn fork(&self) -> Box<dyn Context> {
        Box::new(Self {
            hash: self.hash.fork(),
            bytes: self.bytes.clone(),
        })
    }

    fn fork_finish(&self) -> Output {
        if ACTIVE.get() {
            SNAPSHOT.set(self.bytes.clone());
        }
        self.hash.fork_finish()
    }

    fn finish(self: Box<Self>) -> Output {
        self.hash.finish()
    }
}
