//! Direct Linux kernel HDMI-CEC controller (`/dev/cec0`) via `nix` ioctls on `target_os = "linux"`.
//! Automatically claims a Playback logical address (`CEC_ADAP_G_LOG_ADDRS` / `CEC_ADAP_S_LOG_ADDRS`)
//! on first use so fresh Raspberry Pi boots work with zero manual `cec-ctl` setup.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU8, Ordering};

use async_trait::async_trait;

use crate::error::{HwError, HwResult};
use crate::tv::TvController;

const LOG_ADDR_UNCLAIMED: u8 = 0xFF;

/// Matches `<linux/cec.h>` `struct cec_msg` (56 bytes).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub(crate) struct CecMsg {
    pub tx_ts: u64,
    pub rx_ts: u64,
    pub len: u32,
    pub timeout: u32,
    pub sequence: u32,
    pub flags: u32,
    pub msg: [u8; 16],
    pub reply: u8,
    pub rx_status: u8,
    pub tx_status: u8,
    pub tx_arb_lost_cnt: u8,
    pub tx_nack_cnt: u8,
    pub tx_low_drive_cnt: u8,
    pub tx_error_cnt: u8,
    pub _pad: u8,
}

/// Matches `<linux/cec.h>` `struct cec_log_addrs` (92 bytes).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub(crate) struct CecLogAddrs {
    pub log_addr: [u8; 4],
    pub log_addr_mask: u16,
    pub cec_version: u8,
    pub num_log_addrs: u8,
    pub vendor_id: u32,
    pub flags: u32,
    pub osd_name: [u8; 15],
    pub primary_device_type: [u8; 4],
    pub log_addr_type: [u8; 4],
    pub all_device_types: [u8; 4],
    pub features: [[u8; 12]; 4],
    pub _pad: u8,
}

impl Default for CecLogAddrs {
    fn default() -> Self {
        Self {
            log_addr: [0x0F; 4],
            log_addr_mask: 0,
            cec_version: 0x05, // CEC 1.4
            num_log_addrs: 0,
            vendor_id: 0x00FF_FFFF, // CEC_VENDOR_ID_NONE
            flags: 0,
            osd_name: [0; 15],
            primary_device_type: [0; 4],
            log_addr_type: [0; 4],
            all_device_types: [0; 4],
            features: [[0; 12]; 4],
            _pad: 0,
        }
    }
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
impl CecLogAddrs {
    #[must_use]
    pub fn playback_device(osd: &str) -> Self {
        let mut addrs = Self {
            num_log_addrs: 1,
            cec_version: 0x05, // CEC_OP_CEC_VERSION_1_4
            ..Self::default()
        };
        let bytes = osd.as_bytes();
        let copy_len = bytes.len().min(14);
        addrs.osd_name[..copy_len].copy_from_slice(&bytes[..copy_len]);
        addrs.primary_device_type[0] = 0x04; // CEC_OP_PRIM_DEVTYPE_PLAYBACK
        addrs.log_addr_type[0] = 0x03; // CEC_LOG_ADDR_TYPE_PLAYBACK
        addrs.all_device_types[0] = 0x20; // CEC_OP_ALL_DEVTYPE_PLAYBACK
        addrs
    }
}

/// Parses a dotted HDMI physical address such as `"1.0.0.0"` or `"2.1.0.0"` into the 16-bit
/// big-endian CEC physical address (`0x1000`, `0x2100`).
pub fn parse_cec_phys_addr(raw: &str) -> HwResult<u16> {
    let parts: Vec<&str> = raw.trim().split('.').collect();
    if parts.len() != 4 {
        return Err(HwError::InvalidConfig(format!(
            "invalid HDMI physical address '{raw}' (expected A.B.C.D)"
        )));
    }
    let mut addr: u16 = 0;
    for (idx, p) in parts.iter().enumerate() {
        let nibble = u16::from_str_radix(p.trim(), 16)
            .map_err(|_| HwError::InvalidConfig(format!("invalid hex nibble '{p}' in '{raw}'")))?;
        if nibble > 0xF {
            return Err(HwError::InvalidConfig(format!(
                "nibble '{p}' out of range 0..=F in '{raw}'"
            )));
        }
        addr |= nibble << ((3 - idx) * 4);
    }
    Ok(addr)
}

#[derive(Debug, Clone)]
pub struct LinuxCecController {
    device_path: PathBuf,
    preferred_logical_addr: u8,
    claimed_logical_addr: Arc<AtomicU8>,
    osd_name: String,
}

impl LinuxCecController {
    #[must_use]
    pub fn new(device_path: impl Into<PathBuf>, logical_addr: u8) -> Self {
        Self {
            device_path: device_path.into(),
            preferred_logical_addr: logical_addr & 0x0F,
            claimed_logical_addr: Arc::new(AtomicU8::new(LOG_ADDR_UNCLAIMED)),
            osd_name: "SentinelTV".into(),
        }
    }

    #[must_use]
    pub fn default_device() -> Self {
        Self::new("/dev/cec0", 0x04) // Playback Device 1
    }

    async fn resolve_initiator(&self) -> HwResult<u8> {
        let cached = self.claimed_logical_addr.load(Ordering::Relaxed);
        if cached != LOG_ADDR_UNCLAIMED {
            return Ok(cached);
        }
        #[cfg(target_os = "linux")]
        {
            let path = self.device_path.clone();
            let osd = self.osd_name.clone();
            let fallback = self.preferred_logical_addr;
            let assigned = tokio::task::spawn_blocking(move || {
                linux_impl::ensure_playback_logical_addr(&path, &osd, fallback)
            })
            .await
            .map_err(|e| HwError::Cec(format!("cec init join error: {e}")))??;
            self.claimed_logical_addr.store(assigned, Ordering::Relaxed);
            Ok(assigned)
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (&self.device_path, &self.osd_name);
            Ok(self.preferred_logical_addr)
        }
    }

    /// Sends a raw CEC User Control Pressed + Released pair (e.g. Play, Pause, Fast Forward).
    pub async fn send_user_control(&self, dest_logical: u8, key_code: u8) -> HwResult<()> {
        let initiator = self.resolve_initiator().await?;
        let header = (initiator << 4) | (dest_logical & 0x0F);
        self.transmit(&[header, 0x44, key_code]).await?;
        self.transmit(&[header, 0x45]).await
    }

    #[cfg(target_os = "linux")]
    async fn transmit(&self, frame: &[u8]) -> HwResult<()> {
        let path = self.device_path.clone();
        let bytes = frame.to_vec();
        tokio::task::spawn_blocking(move || linux_impl::cec_transmit(&path, &bytes))
            .await
            .map_err(|e| HwError::Cec(format!("cec worker join error: {e}")))?
    }

    #[cfg(not(target_os = "linux"))]
    async fn transmit(&self, _frame: &[u8]) -> HwResult<()> {
        let _ = (&self.device_path, self.preferred_logical_addr);
        Err(HwError::UnsupportedPlatform(
            "Linux /dev/cec0 ioctls are only available on target_os = \"linux\"",
        ))
    }
}

#[async_trait]
impl TvController for LinuxCecController {
    async fn set_active_source(&self, phys_addr: &str) -> HwResult<()> {
        let pa = parse_cec_phys_addr(phys_addr)?;
        let hi = (pa >> 8) as u8;
        let lo = (pa & 0xFF) as u8;
        let initiator = self.resolve_initiator().await?;
        let header = (initiator << 4) | 0x0F;
        self.transmit(&[header, 0x82, hi, lo]).await
    }

    async fn set_mute(&self, muted: bool) -> HwResult<()> {
        let key = if muted { 0x65 } else { 0x66 };
        let _ = self.send_user_control(0x05, key).await;
        self.send_user_control(0x00, key).await
    }

    async fn send_power_on(&self) -> HwResult<()> {
        let initiator = self.resolve_initiator().await?;
        let header = initiator << 4;
        self.transmit(&[header, 0x04]).await
    }

    fn driver_name(&self) -> &'static str {
        "linux_cec"
    }
}

#[cfg(target_os = "linux")]
mod linux_impl {
    use std::fs::OpenOptions;
    use std::os::fd::AsRawFd;
    use std::path::Path;

    use super::{CecLogAddrs, CecMsg};
    use crate::error::{HwError, HwResult};

    #[allow(unsafe_code)]
    mod ioctl_bindings {
        use super::{CecLogAddrs, CecMsg};
        nix::ioctl_read!(cec_adap_g_log_addrs, b'a', 3, CecLogAddrs);
        nix::ioctl_readwrite!(cec_adap_s_log_addrs, b'a', 4, CecLogAddrs);
        nix::ioctl_readwrite!(cec_transmit_ioctl, b'a', 5, CecMsg);
    }

    pub(super) fn ensure_playback_logical_addr(
        device_path: &Path,
        osd_name: &str,
        fallback: u8,
    ) -> HwResult<u8> {
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(device_path)?;
        let mut current = CecLogAddrs::default();
        #[allow(unsafe_code)]
        unsafe {
            ioctl_bindings::cec_adap_g_log_addrs(file.as_raw_fd(), &mut current)
                .map_err(|e| HwError::Cec(format!("CEC_ADAP_G_LOG_ADDRS failed: {e}")))?;
        }
        if current.num_log_addrs > 0 && current.log_addr[0] <= 0x0E {
            return Ok(current.log_addr[0]);
        }

        let mut claim = CecLogAddrs::playback_device(osd_name);
        #[allow(unsafe_code)]
        unsafe {
            ioctl_bindings::cec_adap_s_log_addrs(file.as_raw_fd(), &mut claim)
                .map_err(|e| HwError::Cec(format!("CEC_ADAP_S_LOG_ADDRS failed: {e}")))?;
        }
        if claim.num_log_addrs > 0 && claim.log_addr[0] <= 0x0E {
            Ok(claim.log_addr[0])
        } else {
            Ok(fallback & 0x0F)
        }
    }

    pub(super) fn cec_transmit(device_path: &Path, payload: &[u8]) -> HwResult<()> {
        if payload.is_empty() || payload.len() > 16 {
            return Err(HwError::Cec(format!(
                "invalid CEC frame length {} (must be 1..=16)",
                payload.len()
            )));
        }
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(device_path)?;
        let mut msg = CecMsg {
            tx_ts: 0,
            rx_ts: 0,
            len: payload.len() as u32,
            timeout: 1000,
            sequence: 0,
            flags: 0,
            msg: [0u8; 16],
            reply: 0,
            rx_status: 0,
            tx_status: 0,
            tx_arb_lost_cnt: 0,
            tx_nack_cnt: 0,
            tx_low_drive_cnt: 0,
            tx_error_cnt: 0,
            _pad: 0,
        };
        msg.msg[..payload.len()].copy_from_slice(payload);

        #[allow(unsafe_code)]
        unsafe {
            ioctl_bindings::cec_transmit_ioctl(file.as_raw_fd(), &mut msg)
                .map_err(|e| HwError::Cec(format!("CEC_TRANSMIT ioctl failed: {e}")))?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_hdmi_physical_addresses_and_matches_linux_cec_abi() {
        assert_eq!(parse_cec_phys_addr("1.0.0.0").ok(), Some(0x1000));
        assert_eq!(parse_cec_phys_addr("2.0.0.0").ok(), Some(0x2000));
        assert_eq!(parse_cec_phys_addr("2.1.3.0").ok(), Some(0x2130));
        assert!(parse_cec_phys_addr("1.0.0").is_err());
        assert!(parse_cec_phys_addr("G.0.0.0").is_err());

        // Exact <linux/cec.h> C ABI struct sizes
        assert_eq!(std::mem::size_of::<CecMsg>(), 56);
        assert_eq!(std::mem::size_of::<CecLogAddrs>(), 92);

        let playback = CecLogAddrs::playback_device("SentinelTV");
        assert_eq!(playback.num_log_addrs, 1);
        assert_eq!(playback.primary_device_type[0], 0x04);
        assert_eq!(playback.log_addr_type[0], 0x03);
    }
}
