//! Accept exactly the full, one-flight TLS 1.3 server profile emitted by
//! the daemon. Never sign a supplied digest or a re-encoded transcript.

use std::collections::BTreeMap;

use rustls::{pki_types::CertificateDer, server::Acceptor};

use super::{Error, Result};

const SERVER_NAME: u16 = 0;
const GROUPS: u16 = 10;
const SIGNATURE_ALGORITHMS: u16 = 13;
const ALPN: u16 = 16;
const PSK: u16 = 41;
const EARLY_DATA: u16 = 42;
const VERSIONS: u16 = 43;
const KEY_SHARE: u16 = 51;
const ENCRYPTED_CLIENT_HELLO: u16 = 0xfe0d;
const X25519: u16 = 29;
const AES_128_GCM_SHA256: u16 = 0x1301;
const ECDSA_P256_SHA256: u16 = 0x0403;
const TLS13: u16 = 0x0304;

pub(super) fn validate(bytes: &[u8], hostname: &str, chain: &[CertificateDer<'_>]) -> Result<()> {
    let mut transcript = Reader(bytes);
    let hello = transcript.message(1)?;
    check_client_hello(&bytes[..hello.len() + 4], hostname)?;
    let (session, alpn) = client(Reader(hello), hostname)?;
    server(Reader(transcript.message(2)?), session)?;
    let mut encrypted = extensions(Reader(transcript.message(8)?))?;
    require(encrypted.remove(&SERVER_NAME) == Some(&[][..]))?;
    if alpn {
        require(encrypted.remove(&ALPN) == Some(b"\x00\x09\x08http/1.1".as_slice()))?;
    }
    require(encrypted.is_empty())?;

    let mut certificate = Reader(transcript.message(11)?);
    require(certificate.vector(1)?.is_empty())?;
    let mut list = Reader(certificate.only_vector(3)?);
    for der in chain {
        require(list.vector(3)? == der.as_ref() && list.vector(2)?.is_empty())?;
    }
    require(list.0.is_empty() && transcript.0.is_empty())
}

// Re-parse the peer's untrusted ClientHello with rustls as well. Record
// fragmentation is immaterial to the hash. No key agreement is performed.
fn check_client_hello(mut hello: &[u8], hostname: &str) -> Result<()> {
    let mut acceptor = Acceptor::default();
    while !hello.is_empty() {
        let (chunk, rest) = hello.split_at(hello.len().min(16384));
        hello = rest;
        let mut record = vec![22, 3, 3];
        record.extend((chunk.len() as u16).to_be_bytes());
        record.extend(chunk);
        let mut part = record.as_slice();
        while !part.is_empty() {
            require(acceptor.read_tls(&mut part).map_err(|_| Error::Refused)? != 0)?;
            if let Some(parsed) = acceptor.accept().map_err(|_| Error::Refused)? {
                return require(
                    hello.is_empty()
                        && part.is_empty()
                        && parsed.client_hello().server_name() == Some(hostname),
                );
            }
        }
    }
    Err(Error::Refused)
}

fn client<'a>(mut hello: Reader<'a>, hostname: &str) -> Result<(&'a [u8], bool)> {
    require(hello.number(2)? == 0x0303)?;
    hello.take(32)?;
    let session = hello.vector(1)?;
    require(session.len() <= 32 && offered(hello.vector(2)?, AES_128_GCM_SHA256))?;
    require(hello.vector(1)? == [0])?;
    let ext = extensions(hello)?;
    for unsupported in [PSK, EARLY_DATA, ENCRYPTED_CLIENT_HELLO] {
        require(!ext.contains_key(&unsupported))?;
    }
    let get = |id| ext.get(&id).copied().map(Reader).ok_or(Error::Refused);
    let mut names = Reader(get(SERVER_NAME)?.only_vector(2)?);
    require(names.number(1)? == 0 && names.only_vector(2)? == hostname.as_bytes())?;
    require(offered(get(VERSIONS)?.only_vector(1)?, TLS13))?;
    require(offered(get(GROUPS)?.only_vector(2)?, X25519))?;
    require(offered(
        get(SIGNATURE_ALGORITHMS)?.only_vector(2)?,
        ECDSA_P256_SHA256,
    ))?;
    let mut shares = Reader(get(KEY_SHARE)?.only_vector(2)?);
    let mut x25519 = false;
    while !shares.0.is_empty() {
        let group = shares.number(2)?;
        let key = shares.vector(2)?;
        if group == usize::from(X25519) {
            require(!x25519 && valid_share(key))?;
            x25519 = true;
        }
    }
    require(x25519)?;
    if let Some(bytes) = ext.get(&ALPN) {
        let mut protocols = Reader(Reader(bytes).only_vector(2)?);
        let mut http = false;
        while !protocols.0.is_empty() {
            let name = protocols.vector(1)?;
            require(!name.is_empty())?;
            http |= name == b"http/1.1";
        }
        require(http)?;
    }
    Ok((session, ext.contains_key(&ALPN)))
}

fn server(mut hello: Reader<'_>, session: &[u8]) -> Result<()> {
    require(hello.number(2)? == 0x0303)?;
    // HelloRetryRequest has the ServerHello type but a reserved random.
    require(
        hello.take(32)?
            != [
                0xcf, 0x21, 0xad, 0x74, 0xe5, 0x9a, 0x61, 0x11, 0xbe, 0x1d, 0x8c, 0x02, 0x1e, 0x65,
                0xb8, 0x91, 0xc2, 0xa2, 0x11, 0x16, 0x7a, 0xbb, 0x8c, 0x5e, 0x07, 0x9e, 0x09, 0xe2,
                0xc8, 0xa8, 0x33, 0x9c,
            ],
    )?;
    require(hello.vector(1)? == session)?;
    require(hello.number(2)? == usize::from(AES_128_GCM_SHA256) && hello.number(1)? == 0)?;
    let mut ext = extensions(hello)?;
    require(ext.remove(&VERSIONS) == Some(TLS13.to_be_bytes().as_slice()))?;
    let mut share = Reader(ext.remove(&KEY_SHARE).ok_or(Error::Refused)?);
    require(
        share.number(2)? == usize::from(X25519)
            && valid_share(share.only_vector(2)?)
            && ext.is_empty(),
    )
}

fn valid_share(bytes: &[u8]) -> bool {
    bytes.len() == 32 && bytes != [0; 32]
}

fn offered(list: &[u8], id: u16) -> bool {
    let (items, rest) = list.as_chunks::<2>();
    rest.is_empty() && items.contains(&id.to_be_bytes())
}

fn extensions(input: Reader<'_>) -> Result<BTreeMap<u16, &[u8]>> {
    let mut ext = Reader(input.only_vector(2)?);
    let mut values = BTreeMap::new();
    while !ext.0.is_empty() {
        let id = ext.number(2)? as u16;
        require(values.len() < 128 && values.insert(id, ext.vector(2)?).is_none())?;
    }
    Ok(values)
}

fn require(ok: bool) -> Result<()> {
    ok.then_some(()).ok_or(Error::Refused)
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, len: usize) -> Result<&'a [u8]> {
        let (bytes, rest) = self.0.split_at_checked(len).ok_or(Error::Refused)?;
        self.0 = rest;
        Ok(bytes)
    }

    fn number(&mut self, width: usize) -> Result<usize> {
        Ok(self
            .take(width)?
            .iter()
            .fold(0, |n, b| (n << 8) | usize::from(*b)))
    }

    fn vector(&mut self, width: usize) -> Result<&'a [u8]> {
        let len = self.number(width)?;
        self.take(len)
    }

    fn only_vector(mut self, width: usize) -> Result<&'a [u8]> {
        let bytes = self.vector(width)?;
        require(self.0.is_empty())?;
        Ok(bytes)
    }

    fn message(&mut self, kind: usize) -> Result<&'a [u8]> {
        require(self.number(1)? == kind)?;
        self.vector(3)
    }
}
