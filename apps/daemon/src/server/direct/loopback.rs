//! One paired stream carries one browser connection. No local credentials enter the stream.
use super::{Admission, AppState, Arc};
use axum::{
    extract::{Request, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Extension,
};
use std::{io::ErrorKind, time::Duration};
use tokio::{io::copy_bidirectional, net::TcpStream, time::timeout};

const PROTOCOL: &str = "octoboard-loopback-v1";

pub(super) async fn open(
    State(state): State<Arc<AppState>>,
    Extension(mut admission): Extension<Admission>,
    mut request: Request,
) -> Result<Response, StatusCode> {
    let target =
        crate::authority::direct_loopback(request.uri().path()).ok_or(StatusCode::FORBIDDEN)?;
    let headers = request.headers();
    if !matches!(admission.principal, crate::authority::Principal::Paired(_))
        || headers.get(header::UPGRADE).is_none_or(|v| v != PROTOCOL)
        || !headers
            .get(header::CONNECTION)
            .is_some_and(|v| v.as_bytes().eq_ignore_ascii_case(b"upgrade"))
        || target.port() == state.port
        || state.remote_access.serves_browser_on(target.port())
    {
        return Err(StatusCode::FORBIDDEN);
    }
    let mut socket = tokio::select! {
        biased;
        () = admission.revoked() => return Err(StatusCode::FORBIDDEN),
        result = timeout(Duration::from_secs(8), TcpStream::connect(target)) => {
            result.map_err(|_| StatusCode::GATEWAY_TIMEOUT)?.map_err(|error| match error.kind() {
                ErrorKind::ConnectionRefused | ErrorKind::AddrNotAvailable => StatusCode::BAD_GATEWAY,
                _ => StatusCode::SERVICE_UNAVAILABLE,
            })?
        }
    };
    // Browser access could have been enabled or moved while connect was pending.
    if state.remote_access.serves_browser_on(target.port()) {
        return Err(StatusCode::FORBIDDEN);
    }
    let upgrade = hyper::upgrade::on(&mut request);
    tokio::spawn(async move {
        tokio::select! {
            biased;
            () = admission.revoked() => {}
            () = async {
                if let Ok(stream) = upgrade.await {
                    let mut peer = hyper_util::rt::TokioIo::new(stream);
                    let _ = copy_bidirectional(&mut peer, &mut socket).await;
                }
            } => {}
        }
    });
    Ok((
        StatusCode::SWITCHING_PROTOCOLS,
        [(header::CONNECTION, "Upgrade"), (header::UPGRADE, PROTOCOL)],
    )
        .into_response())
}
