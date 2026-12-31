use thiserror::Error;

#[derive(Debug, Error)]
pub enum HwError {
    #[error("audio capture error: {0}")]
    Audio(String),

    #[error("hardware I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("CEC error: {0}")]
    Cec(String),

    #[error("Samsung LAN WebSocket error: {0}")]
    SamsungWs(String),

    #[error("BLE HID remote error: {0}")]
    BleHid(String),

    #[error("invalid configuration: {0}")]
    InvalidConfig(String),

    #[error("unsupported on this platform: {0}")]
    UnsupportedPlatform(&'static str),
}

pub type HwResult<T> = Result<T, HwError>;
