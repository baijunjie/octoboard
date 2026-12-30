//! One TLS-protected device-to-signer exchange per server handshake.
//! The channel uses its own server name and trust roots. The device proves
//! possession after both parties have seen the exact handshake bytes.

use std::{
    io::{self, Read, Write},
    net::TcpStream,
    time::{Duration, Instant},
};

use ring::digest::{digest, SHA256};
use rustls::pki_types::CertificateDer;

pub const PROTOCOL: &[u8] = b"octoboard-mcp-sign/1";
pub const MAX_BINDING: usize = 1024;
pub const MAX_TRANSCRIPT: usize = 96 * 1024;
pub const MAX_CHAIN: usize = 48 * 1024;
pub const EXCHANGE_TIMEOUT: Duration = Duration::from_secs(10);

/// A socket timeout alone starts over with every byte received.
pub struct Socket {
    stream: TcpStream,
    deadline: Instant,
}

impl Socket {
    pub fn new(stream: TcpStream, deadline: Instant) -> io::Result<Self> {
        stream.set_nodelay(true)?;
        Ok(Self { stream, deadline })
    }

    fn remaining(&self) -> io::Result<Duration> {
        self.deadline
            .checked_duration_since(Instant::now())
            .filter(|delay| !delay.is_zero())
            .ok_or(io::ErrorKind::TimedOut.into())
    }
}

impl Read for Socket {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.stream.set_read_timeout(Some(self.remaining()?))?;
        self.stream.read(buf)
    }
}

impl Write for Socket {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.stream.set_write_timeout(Some(self.remaining()?))?;
        self.stream.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.stream.flush()
    }
}

pub fn send(out: &mut impl Write, bytes: &[u8]) -> io::Result<()> {
    let len = u32::try_from(bytes.len()).map_err(|_| io::ErrorKind::InvalidInput)?;
    out.write_all(&len.to_be_bytes())?;
    out.write_all(bytes)?;
    out.flush()
}

pub fn receive(input: &mut impl Read, limit: usize) -> io::Result<Vec<u8>> {
    let mut len = [0; 4];
    input.read_exact(&mut len)?;
    let size = u32::from_be_bytes(len) as usize;
    if !(1..=limit).contains(&size) {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut data = vec![0; size];
    input.read_exact(&mut data)?;
    Ok(data)
}

pub fn pack_chain(chain: &[CertificateDer<'_>]) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    for cert in chain {
        send(&mut bytes, cert)?;
    }
    if chain.is_empty() || chain.len() > 8 || bytes.len() > MAX_CHAIN {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(bytes)
}

pub(crate) fn unpack_chain(mut bytes: &[u8]) -> io::Result<Vec<CertificateDer<'static>>> {
    let mut chain = Vec::new();
    while !bytes.is_empty() {
        if chain.len() == 8 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        chain.push(CertificateDer::from(receive(&mut bytes, MAX_CHAIN)?));
    }
    Ok(chain)
}

pub fn transcript_hash(bytes: &[u8]) -> [u8; 32] {
    digest(&SHA256, bytes)
        .as_ref()
        .try_into()
        .expect("SHA-256 length")
}

/// RFC 8446 `4.4.3, server CertificateVerify with the SHA-256 suite.
pub fn server_message(hash: [u8; 32]) -> Vec<u8> {
    let mut bytes = vec![0x20; 64];
    bytes.extend(b"TLS 1.3, server CertificateVerify\0");
    bytes.extend(hash);
    bytes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn framed_reads_refuse_empty_over_limit_and_truncated_inputs() {
        let payload = b"test frame";
        let mut bytes = Vec::new();
        send(&mut bytes, payload).unwrap();
        assert_eq!(
            receive(&mut bytes.as_slice(), payload.len()).unwrap(),
            payload
        );
        assert_eq!(
            receive(&mut bytes.as_slice(), payload.len() - 1)
                .unwrap_err()
                .kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(
            receive(&mut [0; 4].as_slice(), MAX_BINDING)
                .unwrap_err()
                .kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(
            receive(&mut &bytes[..bytes.len() - 1], MAX_BINDING)
                .unwrap_err()
                .kind(),
            io::ErrorKind::UnexpectedEof
        );
    }

    #[test]
    fn the_public_chain_is_bounded_in_length_and_certificate_count() {
        let certificates = [
            CertificateDer::from(vec![1, 2, 3]),
            CertificateDer::from(vec![4, 5]),
        ];
        assert_eq!(
            unpack_chain(&pack_chain(&certificates).unwrap()).unwrap(),
            certificates
        );
        let large = CertificateDer::from(vec![0; MAX_CHAIN]);
        assert_eq!(
            pack_chain(&[large]).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        let extra = vec![CertificateDer::from(vec![1]); 9];
        assert_eq!(
            pack_chain(&extra).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(
            pack_chain(&[]).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
    }
}
