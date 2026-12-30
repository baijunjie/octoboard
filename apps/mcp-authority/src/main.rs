//! Run separately from the relay. The only network entry point is the
//! authenticated signing protocol. Provisioning is local to this operator.

use std::{
    collections::VecDeque,
    env,
    fs::File,
    io::{self, BufRead, Read, Write},
    net::{SocketAddr, TcpListener},
    path::{Path, PathBuf},
    sync::Arc,
    thread,
    time::{Duration, Instant},
};

use octoboard_mcp_authority::{
    bridge,
    tls::{certificates, Credentials, Setup},
    Error, Operator, Result, Verifier,
};
use parking_lot::Mutex;
use ring::digest::{digest, SHA256};
use rustls::{pki_types::UnixTime, RootCertStore};
use zeroize::Zeroizing;

const MAX_FILES_BYTES: u64 = 256 * 1024;
const MAX_EXCHANGES: usize = 32;
const EXCHANGE_RATE_WINDOW: Duration = Duration::from_secs(1);
const RELOAD_INTERVAL: Duration = Duration::from_secs(60);

fn read(path: &Path) -> Result<Zeroizing<Vec<u8>>> {
    let mut bytes = Zeroizing::new(Vec::new());
    let file = File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err(Error::Configuration);
    }
    file.take(MAX_FILES_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() > MAX_FILES_BYTES as usize {
        return Err(Error::Configuration);
    }
    Ok(bytes)
}

fn setup(dir: &Path, zone: &str) -> Result<Setup> {
    let registry = Verifier::open(&dir.join("registry.sqlite"), zone)?;
    let mut roots = RootCertStore::empty();
    for cert in certificates(&read(&dir.join("issuer.pem"))?)? {
        roots.add(cert).map_err(|_| Error::Configuration)?;
    }
    Setup::new(
        registry,
        Credentials::from_pem(&read(&dir.join("channel.pem"))?)?,
        roots,
    )
}

// Count attempts before spawning a thread, including peers that disconnect
// during channel setup. Track exchange time separately from relay traffic.
#[derive(Default)]
struct Exchanges {
    recent: VecDeque<Instant>,
    active: usize,
    peak: usize,
    refused: u64,
    completed: u64,
    failed: u64,
    elapsed: Duration,
}

impl Exchanges {
    fn admit(&mut self, now: Instant) -> bool {
        while self
            .recent
            .front()
            .is_some_and(|at| now.duration_since(*at) >= EXCHANGE_RATE_WINDOW)
        {
            self.recent.pop_front();
        }
        if self.recent.len() >= 64 || self.active >= MAX_EXCHANGES {
            self.refused += 1;
            return false;
        }
        self.recent.push_back(now);
        self.active += 1;
        self.peak = self.peak.max(self.active);
        true
    }

    fn finish(&mut self, elapsed: Duration, success: bool) {
        self.active -= 1;
        self.completed += 1;
        self.elapsed += elapsed;
        if !success {
            self.failed += 1;
        }
    }

    fn report(&self, checks: u64) -> String {
        let mean = self
            .elapsed
            .as_micros()
            .checked_div(self.completed.into())
            .unwrap_or(0);
        format!(
            "MCP signer active={} peak={} completed={} failed={} refused={} mean_us={} reload_checks={}",
            self.active, self.peak, self.completed, self.failed, self.refused, mean, checks
        )
    }
}

// The worker owns the slot even if the thread unwinds or never starts.
struct Exchange {
    meter: Arc<Mutex<Exchanges>>,
    start: Instant,
    success: bool,
}

impl Exchange {
    fn begin(meter: &Arc<Mutex<Exchanges>>) -> Option<Self> {
        let start = Instant::now();
        if !meter.lock().admit(start) {
            return None;
        }
        Some(Self {
            meter: meter.clone(),
            start,
            success: false,
        })
    }
}

impl Drop for Exchange {
    fn drop(&mut self) {
        self.meter.lock().finish(self.start.elapsed(), self.success);
    }
}

fn serve(directory: &Path, zone: &str, address: SocketAddr) -> Result<()> {
    let path = directory.join("wildcard.pem");
    let pem = read(&path)?;
    let service = Arc::new(setup(directory, zone)?.start(Credentials::from_pem(&pem)?)?);
    let listener = TcpListener::bind(address)?;
    let mut current = digest(&SHA256, &pem);
    drop(pem);
    let reload = service.clone();
    let exchanges = Arc::new(Mutex::new(Exchanges::default()));
    let monitor = exchanges.clone();
    let mut checks = 0;
    thread::Builder::new()
        .name("renewal".into())
        .spawn(move || loop {
            thread::sleep(RELOAD_INTERVAL);
            let mut update = || -> Result<()> {
                let pem = read(&path)?;
                let next = digest(&SHA256, &pem);
                if current.as_ref() != next.as_ref() {
                    reload.rotate(Credentials::from_pem(&pem)?)?;
                    current = next;
                    eprintln!("Activated a replacement MCP certificate");
                }
                Ok(())
            };
            if update().is_err() {
                eprintln!("MCP certificate reload refused");
            }
            checks += 1;
            let report = monitor.lock().report(checks);
            eprintln!("{report}");
        })?;

    eprintln!("MCP signer listening on {}", listener.local_addr()?);
    for socket in listener.incoming() {
        let socket = socket?;
        let Some(mut exchange) = Exchange::begin(&exchanges) else {
            continue;
        };
        let signer = service.clone();
        thread::Builder::new().spawn(move || {
            exchange.success = signer.serve(socket).is_ok();
            drop(exchange);
        })?;
    }
    Ok(())
}

fn connect(directory: &Path, zone: &str, origin: &str) -> Result<()> {
    let directory = std::path::absolute(directory)?;
    let path = directory.join("registry.sqlite");
    Verifier::open(&path, zone)?;
    let mut roots = RootCertStore::empty();
    for cert in certificates(&read(&directory.join("relay-ca.pem"))?)? {
        roots.add(cert).map_err(|_| Error::Configuration)?;
    }
    let relay = octoboard_mcp_device::relay::Relay::new(origin, roots)?;
    let bytes = read(&directory.join("authority.key"))?;
    let secret = std::str::from_utf8(&bytes).map_err(|_| Error::Configuration)?;
    let secret = Zeroizing::new(secret.trim().to_owned());
    drop(bytes);
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?
        .block_on(bridge::run(
            &path,
            zone,
            relay,
            secret,
            tokio_util::sync::CancellationToken::new(),
        ))
}

/// An operator vouches for the exact public key over an independent channel.
/// Hold the single-use approval here, never in an HTTP or relay request.
fn enroll(
    directory: &Path,
    zone: &str,
    key: &str,
    reader: impl BufRead,
    mut out: impl Write,
) -> Result<()> {
    let public = serde_json::from_str(key).map_err(|_| Error::Configuration)?;
    let mut registry = Operator::open(&directory.join("registry.sqlite"), zone)?;
    let approval = registry.approve_enrollment(public)?;
    writeln!(
        out,
        "{}",
        serde_json::to_string(&approval.nonce()).map_err(|_| Error::Configuration)?
    )?;
    out.flush()?;
    let mut input = String::new();
    reader.take(513).read_line(&mut input)?;
    if input.len() > 512 {
        return Err(Error::Refused);
    }
    let proof: Vec<u8> = serde_json::from_str(&input).map_err(|_| Error::Refused)?;
    let route = registry.complete(
        approval,
        proof.as_slice().try_into().map_err(|_| Error::Refused)?,
    )?;
    writeln!(
        out,
        "{}",
        serde_json::to_string(&route).map_err(|_| Error::Configuration)?
    )?;
    Ok(())
}

fn run() -> Result<()> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let [mode, directory, zone, rest @ ..] = args.as_slice() else {
        return Err(Error::Configuration);
    };
    let directory = PathBuf::from(directory);
    let zone = zone.to_str().ok_or(Error::Configuration)?;
    match (mode.to_str(), rest) {
        (Some("provision"), []) => {
            Operator::create(&directory.join("registry.sqlite"), zone)?;
            Ok(())
        }
        (Some("enroll"), [key]) => enroll(
            &directory,
            zone,
            key.to_str().ok_or(Error::Configuration)?,
            io::stdin().lock(),
            io::stdout().lock(),
        ),
        (Some("check"), [candidate]) => {
            setup(&directory, zone)?.start(Credentials::from_pem(&read(Path::new(candidate))?)?)?;
            Ok(())
        }
        (Some("renewal-status"), []) => {
            let settings = setup(&directory, zone)?;
            let path = directory.join("wildcard.pem");
            let current = match path.symlink_metadata() {
                Ok(meta) if meta.is_file() => Some(Credentials::from_pem(&read(&path)?)?),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
                _ => return Err(Error::Configuration),
            };
            println!(
                "{}",
                if settings.renewal_due(current, UnixTime::now())? {
                    "due"
                } else {
                    "current"
                }
            );
            Ok(())
        }
        (Some("bridge"), [origin]) => connect(
            &directory,
            zone,
            origin.to_str().ok_or(Error::Configuration)?,
        ),
        (Some("serve"), [address]) => serve(
            &directory,
            zone,
            address
                .to_str()
                .and_then(|s| s.parse().ok())
                .ok_or(Error::Configuration)?,
        ),
        _ => Err(Error::Configuration),
    }
}

fn main() {
    if let Err(error) = run() {
        eprintln!("Cannot start MCP authority: {error}");
        std::process::exit(1);
    }
}

#[cfg(test)]
#[path = "main/tests.rs"]
mod tests;
