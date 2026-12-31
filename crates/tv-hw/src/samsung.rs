//! Native pure-Rust Samsung LAN WebSocket TV controller (`tokio-tungstenite`)
//! connecting to `wss://<tv-ip>:8002/api/v2/channels/samsung.remote.control`
//! (or `ws://<tv-ip>:8001/...`) with persisted pairing token storage and optional
//! LAN self-signed certificate support for Samsung TVs on `:8002`.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, Error as TlsError, SignatureScheme};
use serde_json::json;
use tokio::sync::Mutex;
use tokio_tungstenite::Connector;
use tokio_tungstenite::tungstenite::Message;

use crate::error::{HwError, HwResult};
use crate::tv::TvController;

#[derive(Debug, Clone)]
pub struct SamsungWsConfig {
    /// Runtime-configured TV IP or LAN host (never hardcoded).
    pub tv_host: String,
    pub port: u16,
    pub use_tls: bool,
    /// Samsung TVs serve a self-signed TLS certificate on port 8002; enable for LAN TVs.
    pub accept_invalid_certs: bool,
    pub client_name: String,
    /// Path where Samsung's paired session token is persisted across reboots.
    pub token_path: Option<PathBuf>,
    /// Primary HDMI physical address mapped to `KEY_HDMI1`.
    pub primary_phys_addr: String,
    /// Intermission HDMI physical address mapped to `KEY_HDMI2`.
    pub intermission_phys_addr: String,
}

impl SamsungWsConfig {
    #[must_use]
    pub fn build_endpoint_url(&self, token: Option<&str>) -> String {
        let scheme = if self.use_tls { "wss" } else { "ws" };
        let name_b64 =
            base64::engine::general_purpose::STANDARD.encode(self.client_name.as_bytes());
        let mut url = format!(
            "{scheme}://{}:{}/api/v2/channels/samsung.remote.control?name={name_b64}",
            self.tv_host.trim(),
            self.port
        );
        if let Some(tok) = token.map(str::trim).filter(|t| !t.is_empty()) {
            url.push_str("&token=");
            url.push_str(tok);
        }
        url
    }

    /// Builds a `tokio-tungstenite` TLS connector supporting Samsung TVs' LAN self-signed certs.
    pub fn build_tls_connector(&self) -> HwResult<Option<Connector>> {
        if !self.use_tls || !self.accept_invalid_certs {
            return Ok(None);
        }
        let provider = Arc::new(rustls::crypto::aws_lc_rs::default_provider());
        let verifier = Arc::new(LanSelfSignedCertVerifier {
            provider: provider.clone(),
        });
        let tls_cfg = ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .map_err(|e| HwError::SamsungWs(format!("rustls protocol init failed: {e}")))?
            .dangerous()
            .with_custom_certificate_verifier(verifier)
            .with_no_client_auth();
        Ok(Some(Connector::Rustls(Arc::new(tls_cfg))))
    }
}

#[derive(Debug)]
struct LanSelfSignedCertVerifier {
    provider: Arc<rustls::crypto::CryptoProvider>,
}

impl ServerCertVerifier for LanSelfSignedCertVerifier {
    fn verify_server_cert(
        &self,
        _end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, TlsError> {
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        rustls::crypto::verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        rustls::crypto::verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

pub struct SamsungWsController {
    cfg: SamsungWsConfig,
    token: Arc<Mutex<Option<String>>>,
}

impl SamsungWsController {
    #[must_use]
    pub fn new(cfg: SamsungWsConfig) -> Self {
        let initial_token = cfg
            .token_path
            .as_ref()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        Self {
            cfg,
            token: Arc::new(Mutex::new(initial_token)),
        }
    }

    pub async fn send_remote_key(&self, key: &str) -> HwResult<()> {
        let current_token = self.token.lock().await.clone();
        let url = self.cfg.build_endpoint_url(current_token.as_deref());
        let connector = self.cfg.build_tls_connector()?;
        let connect_fut =
            tokio_tungstenite::connect_async_tls_with_config(&url, None, false, connector);
        let (mut ws, _) = tokio::time::timeout(Duration::from_secs(4), connect_fut)
            .await
            .map_err(|_| HwError::SamsungWs(format!("timeout connecting to Samsung TV at {url}")))?
            .map_err(|e| HwError::SamsungWs(format!("connect failed: {e}")))?;

        if let Ok(Some(Ok(Message::Text(txt)))) =
            tokio::time::timeout(Duration::from_secs(2), ws.next()).await
            && let Ok(val) = serde_json::from_str::<serde_json::Value>(&txt)
            && let Some(new_tok) = val
                .get("data")
                .and_then(|d| d.get("token"))
                .and_then(serde_json::Value::as_str)
                .map(str::trim)
                .filter(|t| !t.is_empty())
        {
            *self.token.lock().await = Some(new_tok.to_string());
            if let Some(ref path) = self.cfg.token_path {
                if let Some(parent) = path.parent() {
                    let _ = tokio::fs::create_dir_all(parent).await;
                }
                let _ = tokio::fs::write(path, new_tok).await;
            }
        }

        let payload = json!({
            "method": "ms.remote.control",
            "params": {
                "Cmd": "Click",
                "DataOfCmd": key,
                "Option": "false",
                "TypeOfRemote": "SendRemoteKey"
            }
        });
        ws.send(Message::Text(payload.to_string().into()))
            .await
            .map_err(|e| HwError::SamsungWs(format!("send key '{key}' failed: {e}")))?;
        let _ = ws.close(None).await;
        Ok(())
    }
}

#[async_trait]
impl TvController for SamsungWsController {
    async fn set_active_source(&self, phys_addr: &str) -> HwResult<()> {
        let key = if phys_addr.trim() == self.cfg.primary_phys_addr.trim() {
            "KEY_HDMI1"
        } else if phys_addr.trim() == self.cfg.intermission_phys_addr.trim() {
            "KEY_HDMI2"
        } else {
            "KEY_SOURCE"
        };
        self.send_remote_key(key).await
    }

    async fn set_mute(&self, _muted: bool) -> HwResult<()> {
        self.send_remote_key("KEY_MUTE").await
    }

    async fn send_power_on(&self) -> HwResult<()> {
        self.send_remote_key("KEY_POWERON").await
    }

    fn driver_name(&self) -> &'static str {
        "samsung_ws"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_samsung_ws_url_and_lan_tls_connector() {
        let cfg = SamsungWsConfig {
            tv_host: "tv.lan.example".into(),
            port: 8002,
            use_tls: true,
            accept_invalid_certs: true,
            client_name: "SentinelTV".into(),
            token_path: None,
            primary_phys_addr: "1.0.0.0".into(),
            intermission_phys_addr: "2.0.0.0".into(),
        };
        let url = cfg.build_endpoint_url(Some("12345678"));
        assert!(
            url.starts_with(
                "wss://tv.lan.example:8002/api/v2/channels/samsung.remote.control?name="
            )
        );
        assert!(url.ends_with("&token=12345678"));

        let conn = cfg.build_tls_connector();
        assert!(conn.is_ok());
        assert!(conn.ok().flatten().is_some());

        let strict_cfg = SamsungWsConfig {
            accept_invalid_certs: false,
            ..cfg
        };
        assert!(strict_cfg.build_tls_connector().ok().flatten().is_none());
    }
}
