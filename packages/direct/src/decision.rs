//! The first client stream belongs to the authenticated approval protocol.
//! Until the decision is complete this object owns the only connection handle.
use std::sync::Arc;

use futures_util::FutureExt;
use ring::hmac;
use serde::{Deserialize, Serialize};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

use crate::{signal::Selected, wire::*, Connection, Error, Profile, Reader, Result, Writer};

/// Only an authenticated decision stream carries one of these outcomes.
#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CloseReason {
    Cancelled,
    Expired,
    Disabled,
    Busy,
    Incompatible,
    Revoked,
    Rejected,
}

impl From<CloseReason> for Error {
    fn from(code: CloseReason) -> Self {
        match code {
            CloseReason::Cancelled => Self::Cancelled,
            CloseReason::Expired => Self::Expired,
            CloseReason::Disabled => Self::Disabled,
            CloseReason::Busy => Self::Limit,
            CloseReason::Incompatible => Self::Incompatible,
            CloseReason::Revoked => Self::Revoked,
            CloseReason::Rejected => Self::Rejected,
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    body: Message,
    exchange: String,
    v: u16,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Message {
    Enroll {
        client: String,
        commitment: String,
        profile: Profile,
    },
    Challenge {
        #[serde(rename = "Ns")]
        ns: String,
    },
    Reveal {
        #[serde(rename = "Nc")]
        nc: String,
    },
    Committed,
    Approved {
        device: String,
        room: String,
    },
    Resume {
        device: String,
    },
    Ready {
        device: String,
    },
    Close {
        code: CloseReason,
    },
}

pub(crate) fn device(identity: [u8; 32]) -> Result<[u8; 32]> {
    Ok(hash(&frame("device", &encode(identity))?))
}

pub(crate) fn comparison(secret: &[u8], exchange: &str, nc: &str, ns: &str) -> Result<[u8; 6]> {
    #[derive(Serialize)]
    struct Comparison<'a> {
        #[serde(rename = "Nc")]
        nc: &'a str,
        #[serde(rename = "Ns")]
        ns: &'a str,
        exchange: &'a str,
    }
    let bytes = frame("code", &Comparison { nc, ns, exchange })?;
    let tag = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, secret), &bytes);
    let mut n = u32::from_be_bytes(tag.as_ref()[..4].try_into().expect("HMAC-SHA256 prefix"));
    let mut code = [0; 6];
    for digit in code.iter_mut().rev() {
        *digit = b'0' + (n % 10) as u8;
        n /= 10;
    }
    Ok(code)
}

pub(crate) struct Decision {
    pub selected: Selected,
    io: Records,
}

pub(crate) struct Records {
    writer: Writer,
    reader: Reader,
    exchange: String,
}

impl Decision {
    pub async fn new(selected: Selected, client: bool) -> Result<Self> {
        let (writer, reader) = if client {
            selected.connection.open().await?
        } else {
            selected.connection.accept_decision().await?
        };
        let io = Records {
            writer,
            reader,
            exchange: encode(selected.exchange),
        };
        Ok(Self { selected, io })
    }

    pub async fn enroll(
        &mut self,
        profile: Profile,
        admission: [u8; 32],
        secret: &[u8],
    ) -> Result<[u8; 6]> {
        let nc = Zeroizing::new(fresh()?);
        self.io
            .send(Message::Enroll {
                client: encode(admission),
                commitment: encode(hash(&*nc)),
                profile,
            })
            .await?;
        let Message::Challenge { ns } = self.io.receive().await? else {
            return Err(Error::Invalid);
        };
        fixed::<32>(&ns)?;
        self.io.require_turn()?;
        let nc = encode(*nc);
        self.io.send(Message::Reveal { nc: nc.clone() }).await?;
        require(matches!(self.io.receive().await?, Message::Committed))?;
        comparison(secret, &self.io.exchange, &nc, &ns)
    }

    pub async fn enrollment(&mut self, secret: &[u8]) -> Result<(Profile, [u8; 32], [u8; 6])> {
        let Message::Enroll {
            profile,
            client,
            commitment,
        } = self.io.receive().await?
        else {
            return Err(Error::Invalid);
        };
        name(&profile.name)?;
        let admission = key(&client)?;
        require(admission != self.selected.peer)?;
        let expected = fixed::<32>(&commitment)?;
        self.io.require_turn()?;
        let ns = encode(fresh()?);
        self.io.send(Message::Challenge { ns: ns.clone() }).await?;
        let Message::Reveal { nc } = self.io.receive().await? else {
            return Err(Error::Invalid);
        };
        require(bool::from(expected.ct_eq(&hash(&fixed::<32>(&nc)?))))?;
        let code = comparison(secret, &self.io.exchange, &nc, &ns)?;
        self.io.require_turn()?;
        self.io.send(Message::Committed).await?;
        Ok((profile, admission, code))
    }

    pub async fn approved(&mut self, expected: [u8; 32]) -> Result<[u8; 32]> {
        let Message::Approved { device, room } = self.io.receive().await? else {
            return Err(Error::Invalid);
        };
        require(device == encode(expected))?;
        key(&room)
    }

    pub async fn resume(&mut self, expected: [u8; 32]) -> Result<()> {
        self.io
            .send(Message::Resume {
                device: encode(expected),
            })
            .await?;
        let Message::Ready { device } = self.io.receive().await? else {
            return Err(Error::Invalid);
        };
        require(device == encode(expected))
    }

    pub async fn expect_resume(&mut self, expected: [u8; 32]) -> Result<()> {
        let Message::Resume { device } = self.io.receive().await? else {
            return Err(Error::Invalid);
        };
        require(device == encode(expected))
    }

    pub async fn unexpected(&mut self) -> Error {
        self.io.receive().await.err().unwrap_or(Error::Invalid)
    }

    pub async fn send(&mut self, message: Message) -> Result<()> {
        self.io.send(message).await
    }

    pub fn require_turn(&mut self) -> Result<()> {
        self.io.require_turn()
    }

    pub async fn notify(self, code: CloseReason) {
        self.io.notify(code).await;
    }

    pub fn serve(self, mut close: tokio::sync::oneshot::Receiver<CloseReason>) -> Arc<Connection> {
        let Self { selected, mut io } = self;
        let connection = Arc::new(selected.connection);
        connection.allow_application();
        let retained = connection.clone();
        tokio::spawn(async move {
            tokio::select! {
                biased;
                reason = &mut close => if let Ok(code) = reason { io.notify(code).await; },
                _ = io.receive() => {},
            }
            retained.close();
        });
        connection
    }

    pub fn activate(self, id: crate::client::GrantId) -> (Arc<Connection>, crate::streams::Ending) {
        let (settle, ending) = tokio::sync::oneshot::channel();
        let Self { selected, mut io } = self;
        let connection = Arc::new(selected.connection);
        connection.allow_application();
        let weak = Arc::downgrade(&connection);
        tokio::spawn(async move {
            // A decision stream must remain open. Any further data (including
            // a peer close), reset or EOF terminates all application streams.
            let result = io.receive().await;
            let connection = weak.upgrade();
            let reason = match result {
                Err(Error::Revoked) => {
                    id.revoke();
                    Error::Revoked
                }
                Err(
                    e @ (Error::Expired
                    | Error::Disabled
                    | Error::Limit
                    | Error::Incompatible
                    | Error::Rejected
                    | Error::Cancelled),
                ) => e,
                _ if connection.as_ref().is_some_and(|c| c.cancelled()) => Error::Cancelled,
                _ => Error::Closed,
            };
            let _ = settle.send(reason);
            if let Some(connection) = connection {
                connection.close();
            }
        });
        (
            connection,
            ending
                .map(|result| result.unwrap_or(Error::Closed))
                .boxed()
                .shared(),
        )
    }
}

impl Records {
    // An already buffered next record (even a partial one) preceded our
    // challenge or acknowledgment. Never treat it as the response to it.
    fn require_turn(&mut self) -> Result<()> {
        require(self.reader.read(&mut [0]).now_or_never().is_none())
    }

    async fn notify(mut self, code: CloseReason) {
        let _ = tokio::time::timeout(std::time::Duration::from_millis(500), async {
            if self.send(Message::Close { code }).await.is_ok() {
                self.writer.finish_notified().await;
            }
        })
        .await;
    }

    async fn send(&mut self, body: Message) -> Result<()> {
        let bytes = json(&Record {
            body,
            exchange: self.exchange.clone(),
            v: 1,
        })?;
        require(bytes.len() <= 1024)?;
        for mut part in [&(bytes.len() as u32).to_be_bytes()[..], bytes.as_slice()] {
            while !part.is_empty() {
                let n = self.writer.write(part).await?;
                if n == 0 {
                    return Err(Error::Closed);
                }
                part = &part[n..];
            }
        }
        Ok(())
    }

    async fn exact(&mut self, mut out: &mut [u8]) -> Result<()> {
        while !out.is_empty() {
            let n = self
                .reader
                .read(out)
                .await?
                .filter(|n| *n > 0)
                .ok_or(Error::Closed)?;
            out = &mut out[n..];
        }
        Ok(())
    }

    async fn receive(&mut self) -> Result<Message> {
        let mut size = [0; 4];
        self.exact(&mut size).await?;
        let len = u32::from_be_bytes(size) as usize;
        require((1..=1024).contains(&len))?;
        let mut bytes = Zeroizing::new(vec![0; len]);
        self.exact(&mut bytes).await?;
        let record: Record = record(&bytes, 1024)?;
        version(record.v)?;
        require(record.exchange == self.exchange)?;
        if let Message::Close { code } = record.body {
            return Err(code.into());
        }
        Ok(record.body)
    }
}
