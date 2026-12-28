//! Optional stderr records from the SSH updater. Only the final stdout report determines success.
use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "phase", rename_all = "lowercase")]
pub enum Phase {
    Downloading {
        downloaded: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        total: Option<u64>,
    },
    Installing,
    Restarting,
    Reconnecting,
}

#[derive(Default)]
pub(super) struct Reader {
    line: Vec<u8>,
    last: Option<Phase>,
}

impl Reader {
    /// SSH messages can split or combine lines. Keep only a bounded prefix of diagnostics
    /// and never forward arbitrary remote text to the webview.
    pub(super) fn feed(&mut self, data: &[u8], mut emit: impl FnMut(Phase)) {
        const MAX: usize = 160;
        for &byte in data {
            if byte != b'\n' {
                if self.line.len() <= MAX {
                    self.line.push(byte);
                }
                continue;
            }
            if self.line.len() <= MAX {
                if let Some(phase) = std::str::from_utf8(&self.line).ok().and_then(parse) {
                    if advances(self.last, phase) {
                        self.last = Some(phase);
                        emit(phase);
                    }
                }
            }
            self.line.clear();
        }
    }
}

fn advances(last: Option<Phase>, next: Phase) -> bool {
    use Phase::*;
    match (last, next) {
        (None, _) => true,
        (
            Some(Downloading { downloaded, total }),
            Downloading {
                downloaded: bytes,
                total: size,
            },
        ) => {
            (total.is_none() && size.is_some())
                || (total == size
                    && bytes > downloaded
                    && size.is_some_and(|n| bytes * 100 / n > downloaded * 100 / n))
        }
        (Some(Downloading { .. }), Installing | Restarting) | (Some(Installing), Restarting) => {
            true
        }
        _ => false,
    }
}

const PREFIX: &str = "octoboard-update-v1 ";

pub(super) fn is_record(line: &str) -> bool {
    line.starts_with(PREFIX) && parse(line.trim_end_matches('\n')).is_some()
}

fn parse(line: &str) -> Option<Phase> {
    let line = line.strip_suffix('\r').unwrap_or(line);
    // Older versions announce the start of the download but do not report byte counts.
    if line
        == concat!(
            "downloading ",
            env!("OCTOBOARD_APP_NAME"),
            " ",
            env!("CARGO_PKG_VERSION")
        )
    {
        return Some(Phase::Downloading {
            downloaded: 0,
            total: None,
        });
    }
    match line.strip_prefix(PREFIX)? {
        "installing" => Some(Phase::Installing),
        "restarting" => Some(Phase::Restarting),
        record => {
            let (bytes, length) = record.strip_prefix("downloading ")?.split_once(' ')?;
            let downloaded = bytes.parse::<u64>().ok()?;
            let total = length.parse::<u64>().ok()?;
            if downloaded > (1 << 53) - 1
                || total > (1 << 53) - 1
                || (total != 0 && downloaded > total)
            {
                return None;
            }
            Some(Phase::Downloading {
                downloaded,
                total: (total != 0).then_some(total),
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_older_updater_announces_a_download_of_unknown_size() {
        let mut reader = Reader::default();
        let mut phases = Vec::new();
        let line = format!(
            "downloading {} {}\r\n",
            crate::menu::APP_NAME,
            super::super::octoboardd::LOCAL_VERSION,
        );
        reader.feed(line.as_bytes(), |phase| phases.push(phase));
        assert_eq!(
            phases,
            [Phase::Downloading {
                downloaded: 0,
                total: None
            }]
        );
    }

    #[test]
    fn a_download_and_following_phases_survive_ssh_message_boundaries() {
        let mut reader = Reader::default();
        let mut phases = Vec::new();
        reader.feed(b"octoboard-update-v1 download", |phase| phases.push(phase));
        assert!(phases.is_empty());
        reader.feed(
            b"ing 25 100\r\n\
                       octoboard-update-v1 downloading 90 100\n\
                       octoboard-update-v1 installing\n\
                       octoboard-update-v1 restarting\n",
            |phase| phases.push(phase),
        );
        assert_eq!(
            phases,
            [
                Phase::Downloading {
                    downloaded: 25,
                    total: Some(100)
                },
                Phase::Downloading {
                    downloaded: 90,
                    total: Some(100)
                },
                Phase::Installing,
                Phase::Restarting,
            ]
        );
    }

    #[test]
    fn a_download_without_a_content_length_keeps_its_size_unknown() {
        let mut reader = Reader::default();
        let mut phases = Vec::new();
        reader.feed(b"octoboard-update-v1 downloading 25 0\n", |phase| {
            phases.push(phase)
        });
        assert_eq!(
            phases,
            [Phase::Downloading {
                downloaded: 25,
                total: None
            }]
        );
    }

    #[test]
    fn diagnostics_and_invalid_records_cannot_set_progress() {
        let mut reader = Reader::default();
        let mut phases = Vec::new();
        for noise in [
            b"diagnostic: octoboard-update-v1 installing\n".as_slice(),
            b"octoboard-update-v1 installing /private/path\n",
            b"octoboard-update-v1 downloading 101 100\n",
            b"octoboard-update-v1 downloading -1 10\n",
            b"octoboard-update-v1 downloading 1 18014398509481984\n",
            b"octoboard-update-v1 downloading 1 \xff\n",
            b"octoboard-update-v2 restarting\n",
            b"octoboard-update-v1 reconnecting\n",
        ] {
            reader.feed(noise, |phase| phases.push(phase));
        }
        // The suffix of an oversized diagnostic cannot be an independent record.
        reader.feed(&[b'x'; 2048], |phase| phases.push(phase));
        reader.feed(b"octoboard-update-v1 installing\n", |phase| {
            phases.push(phase)
        });
        assert!(phases.is_empty());
        reader.feed(b"octoboard-update-v1 installing\n", |phase| {
            phases.push(phase)
        });
        assert_eq!(phases, [Phase::Installing]);
    }

    #[test]
    fn download_counts_and_phases_cannot_go_backwards() {
        let mut reader = Reader::default();
        let mut phases = Vec::new();
        reader.feed(
            b"octoboard-update-v1 downloading 25 100\n\
                       octoboard-update-v1 downloading 20 100\n\
                       octoboard-update-v1 installing\n\
                       octoboard-update-v1 downloading 90 100\n\
                       octoboard-update-v1 restarting\n\
                       octoboard-update-v1 installing\n",
            |phase| phases.push(phase),
        );
        assert_eq!(
            phases,
            [
                Phase::Downloading {
                    downloaded: 25,
                    total: Some(100)
                },
                Phase::Installing,
                Phase::Restarting,
            ]
        );
    }
}
