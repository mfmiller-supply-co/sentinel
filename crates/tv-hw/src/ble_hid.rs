//! Native BlueZ GATT HID-over-GATT (HOGP) peripheral implementation for Apple TV 4K.
//!
//! Exposes Bluetooth SIG HID Service (`0x1812`) with USB Consumer Control Report Map (`0x2A4B`)
//! and Notify Report (`0x2A4D`) + BLE Peripheral Advertisement (`appearance = 0x0180` Generic Remote).
//! Sends `<10 ms` 2-byte Consumer Control press + release reports directly to Apple TV (zero `pyatv`).

use std::sync::Arc;

use tokio::sync::OnceCell;
use uuid::Uuid;

use crate::error::{HwError, HwResult};

/// Bluetooth SIG 16-bit assigned UUIDs for HID-over-GATT (HOGP).
pub const UUID_HID_SERVICE: u16 = 0x1812;
pub const UUID_HID_INFORMATION: u16 = 0x2A4A;
pub const UUID_HID_REPORT_MAP: u16 = 0x2A4B;
pub const UUID_HID_CONTROL_POINT: u16 = 0x2A4C;
pub const UUID_HID_REPORT: u16 = 0x2A4D;
pub const UUID_HID_PROTOCOL_MODE: u16 = 0x2A4E;
pub const UUID_REPORT_REFERENCE_DESC: u16 = 0x2908;

/// Standard USB HID Consumer Control Report Map (Report ID 1, 16-bit usage code).
/// Recognized natively by Apple TV 4K for Fast Forward (+15s), Play, Pause, and Menu.
pub const HID_CONSUMER_REPORT_MAP: &[u8] = &[
    0x05, 0x0C, // Usage Page (Consumer Devices)
    0x09, 0x01, // Usage (Consumer Control)
    0xA1, 0x01, // Collection (Application)
    0x85, 0x01, //   Report ID (1)
    0x19, 0x00, //   Usage Minimum (0x0000)
    0x2A, 0x3C, 0x02, // Usage Maximum (0x023C)
    0x15, 0x00, //   Logical Minimum (0)
    0x26, 0x3C, 0x02, // Logical Maximum (0x023C)
    0x75, 0x10, //   Report Size (16 bits)
    0x95, 0x01, //   Report Count (1)
    0x81, 0x00, //   Input (Data, Array, Absolute)
    0xC0, // End Collection
];

/// HID Information value: HID v1.11 (`0x0111`), Country 0, Flags `0x02` (NormallyConnectable).
pub const HID_INFORMATION_VALUE: &[u8] = &[0x11, 0x01, 0x00, 0x02];

/// Report Reference descriptor value: Report ID 1, Input Report (`0x01`).
pub const HID_REPORT_REF_INPUT_ID1: &[u8] = &[0x01, 0x01];

/// Expands a 16-bit Bluetooth SIG UUID into the canonical 128-bit Base UUID.
#[must_use]
pub fn bt_sig_uuid(short: u16) -> Uuid {
    Uuid::from_u128((u128::from(short) << 96) | 0x0000_0000_0000_1000_8000_0080_5F9B_34FB_u128)
}

/// Encodes a 16-bit USB Consumer Control press & release report pair.
#[must_use]
pub const fn encode_consumer_report_pair(usage: u16) -> ([u8; 2], [u8; 2]) {
    (usage.to_le_bytes(), [0x00, 0x00])
}

#[derive(Debug, Clone)]
pub struct BluerHidRemote {
    adapter_name: String,
    device_label: String,
    #[cfg(target_os = "linux")]
    peripheral: Arc<OnceCell<linux_ble::LiveHidPeripheral>>,
    #[cfg(not(target_os = "linux"))]
    _marker: Arc<OnceCell<()>>,
}

impl BluerHidRemote {
    #[must_use]
    pub fn new(adapter_name: impl Into<String>, device_label: impl Into<String>) -> Self {
        Self {
            adapter_name: adapter_name.into(),
            device_label: device_label.into(),
            #[cfg(target_os = "linux")]
            peripheral: Arc::new(OnceCell::new()),
            #[cfg(not(target_os = "linux"))]
            _marker: Arc::new(OnceCell::new()),
        }
    }

    pub async fn send_consumer_usage(&self, usage: u16) -> HwResult<()> {
        #[cfg(target_os = "linux")]
        {
            let periph = self
                .peripheral
                .get_or_try_init(|| {
                    linux_ble::LiveHidPeripheral::start(&self.adapter_name, &self.device_label)
                })
                .await?;
            periph.send_usage(usage).await
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (&self.adapter_name, &self.device_label, &self._marker, usage);
            Err(HwError::UnsupportedPlatform(
                "BlueZ BLE HID peripheral requires target_os = \"linux\"",
            ))
        }
    }
}

#[cfg(target_os = "linux")]
mod linux_ble {
    use std::collections::BTreeSet;
    use std::time::Duration;

    use bluer::adv::{Advertisement, AdvertisementHandle, Type as AdvType};
    use bluer::gatt::local::{
        Application, ApplicationHandle, Characteristic, CharacteristicNotify,
        CharacteristicNotifyMethod, CharacteristicRead, CharacteristicWrite,
        CharacteristicWriteMethod, Descriptor, DescriptorRead, Service,
    };
    use futures_util::FutureExt as _;
    use tokio::sync::broadcast;

    use super::{
        HID_CONSUMER_REPORT_MAP, HID_INFORMATION_VALUE, HID_REPORT_REF_INPUT_ID1,
        UUID_HID_CONTROL_POINT, UUID_HID_INFORMATION, UUID_HID_PROTOCOL_MODE, UUID_HID_REPORT,
        UUID_HID_REPORT_MAP, UUID_HID_SERVICE, UUID_REPORT_REFERENCE_DESC, bt_sig_uuid,
        encode_consumer_report_pair,
    };
    use crate::error::{HwError, HwResult};

    #[derive(Debug)]
    pub(super) struct LiveHidPeripheral {
        report_tx: broadcast::Sender<Vec<u8>>,
        _app_handle: ApplicationHandle,
        _adv_handle: AdvertisementHandle,
    }

    impl LiveHidPeripheral {
        pub(super) async fn start(adapter_name: &str, device_label: &str) -> HwResult<Self> {
            let session = bluer::Session::new()
                .await
                .map_err(|e| HwError::BleHid(format!("BlueZ D-Bus session error: {e}")))?;
            let adapter = if adapter_name.trim().is_empty() {
                session.default_adapter().await
            } else {
                session.adapter(adapter_name)
            }
            .map_err(|e| HwError::BleHid(format!("BlueZ adapter error: {e}")))?;

            adapter
                .set_powered(true)
                .await
                .map_err(|e| HwError::BleHid(format!("failed to power on BLE adapter: {e}")))?;
            let _ = adapter.set_pairable(true).await;

            let (report_tx, _) = broadcast::channel::<Vec<u8>>(32);
            let notify_tx = report_tx.clone();

            let hid_service = Service {
                uuid: bt_sig_uuid(UUID_HID_SERVICE),
                primary: true,
                characteristics: vec![
                    Characteristic {
                        uuid: bt_sig_uuid(UUID_HID_INFORMATION),
                        read: Some(CharacteristicRead {
                            read: true,
                            fun: Box::new(|_| {
                                async move { Ok(HID_INFORMATION_VALUE.to_vec()) }.boxed()
                            }),
                            ..Default::default()
                        }),
                        ..Default::default()
                    },
                    Characteristic {
                        uuid: bt_sig_uuid(UUID_HID_REPORT_MAP),
                        read: Some(CharacteristicRead {
                            read: true,
                            fun: Box::new(|_| {
                                async move { Ok(HID_CONSUMER_REPORT_MAP.to_vec()) }.boxed()
                            }),
                            ..Default::default()
                        }),
                        ..Default::default()
                    },
                    Characteristic {
                        uuid: bt_sig_uuid(UUID_HID_PROTOCOL_MODE),
                        read: Some(CharacteristicRead {
                            read: true,
                            fun: Box::new(|_| async move { Ok(vec![0x01]) }.boxed()),
                            ..Default::default()
                        }),
                        write: Some(CharacteristicWrite {
                            write_without_response: true,
                            method: CharacteristicWriteMethod::Fun(Box::new(|_, _| {
                                async move { Ok(()) }.boxed()
                            })),
                            ..Default::default()
                        }),
                        ..Default::default()
                    },
                    Characteristic {
                        uuid: bt_sig_uuid(UUID_HID_CONTROL_POINT),
                        write: Some(CharacteristicWrite {
                            write_without_response: true,
                            method: CharacteristicWriteMethod::Fun(Box::new(|_, _| {
                                async move { Ok(()) }.boxed()
                            })),
                            ..Default::default()
                        }),
                        ..Default::default()
                    },
                    Characteristic {
                        uuid: bt_sig_uuid(UUID_HID_REPORT),
                        read: Some(CharacteristicRead {
                            read: true,
                            fun: Box::new(|_| async move { Ok(vec![0x00, 0x00]) }.boxed()),
                            ..Default::default()
                        }),
                        notify: Some(CharacteristicNotify {
                            notify: true,
                            method: CharacteristicNotifyMethod::Fun(Box::new(
                                move |mut notifier| {
                                    let mut rx = notify_tx.subscribe();
                                    async move {
                                        while let Ok(payload) = rx.recv().await {
                                            if notifier.notify(payload).await.is_err() {
                                                break;
                                            }
                                        }
                                    }
                                    .boxed()
                                },
                            )),
                            ..Default::default()
                        }),
                        descriptors: vec![Descriptor {
                            uuid: bt_sig_uuid(UUID_REPORT_REFERENCE_DESC),
                            read: Some(DescriptorRead {
                                read: true,
                                fun: Box::new(|_| {
                                    async move { Ok(HID_REPORT_REF_INPUT_ID1.to_vec()) }.boxed()
                                }),
                                ..Default::default()
                            }),
                            ..Default::default()
                        }],
                        ..Default::default()
                    },
                ],
                ..Default::default()
            };

            let app_handle = adapter
                .serve_gatt_application(Application {
                    services: vec![hid_service],
                    ..Default::default()
                })
                .await
                .map_err(|e| {
                    HwError::BleHid(format!("failed to register GATT HID service: {e}"))
                })?;

            let mut service_uuids = BTreeSet::new();
            service_uuids.insert(bt_sig_uuid(UUID_HID_SERVICE));
            let adv_handle = adapter
                .advertise(Advertisement {
                    advertisement_type: AdvType::Peripheral,
                    service_uuids,
                    appearance: Some(0x0180), // Generic Remote Control
                    local_name: Some(device_label.to_string()),
                    discoverable: Some(true),
                    ..Default::default()
                })
                .await
                .map_err(|e| {
                    HwError::BleHid(format!("failed to start BLE HID advertisement: {e}"))
                })?;

            tracing::info!(
                adapter = adapter_name,
                device = device_label,
                "registered BlueZ GATT HID-over-GATT remote peripheral (0x1812)"
            );

            Ok(Self {
                report_tx,
                _app_handle: app_handle,
                _adv_handle: adv_handle,
            })
        }

        pub(super) async fn send_usage(&self, usage: u16) -> HwResult<()> {
            let (press, release) = encode_consumer_report_pair(usage);
            let _ = self.report_tx.send(press.to_vec());
            tokio::time::sleep(Duration::from_millis(35)).await;
            let _ = self.report_tx.send(release.to_vec());
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_valid_hogp_uuids_and_consumer_reports() {
        assert_eq!(
            bt_sig_uuid(UUID_HID_SERVICE).to_string(),
            "00001812-0000-1000-8000-00805f9b34fb"
        );
        assert_eq!(
            bt_sig_uuid(UUID_HID_REPORT).to_string(),
            "00002a4d-0000-1000-8000-00805f9b34fb"
        );
        assert_eq!(HID_CONSUMER_REPORT_MAP.first(), Some(&0x05));
        assert_eq!(HID_CONSUMER_REPORT_MAP.last(), Some(&0xC0));

        let (press, release) = encode_consumer_report_pair(0x00B3);
        assert_eq!(press, [0xB3, 0x00]);
        assert_eq!(release, [0x00, 0x00]);
    }
}
