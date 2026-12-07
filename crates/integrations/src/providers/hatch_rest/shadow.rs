use serde_json::{Value, json};

use super::catalog::{
    RIOT_SOUNDS, iot_to_pct, iot_to_u8, rest_mini_sound_label, rest_plus_sound_label,
    riot_sound_label_with_catalog,
};
use super::types::HatchDeviceMeta;
use super::{NO_COLOR_ID, NO_SOUND_ID, RIOT_FLAG_CLOCK_ON};

// ── Shadow State Normalization ───────────────────────────────────────────────

pub(super) fn parse_hatch_shadow(meta: &HatchDeviceMeta, shadow: &Value) -> Value {
    // Support both standard `{ state: { reported } }` shadows AND AWS IoT
    // `update/documents` envelopes `{ previous: {...}, current: { state: { reported } } }`.
    let doc = shadow
        .get("current")
        .filter(|c| c.get("state").is_some())
        .unwrap_or(shadow);
    let reported = doc
        .pointer("/state/reported")
        .or_else(|| doc.pointer("/state/desired"))
        .unwrap_or(doc);

    let reachable = reported
        .get("connected")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let firmware = reported
        .pointer("/deviceInfo/f")
        .and_then(Value::as_str)
        .map(str::to_string);
    let battery_level = reported
        .pointer("/deviceInfo/b")
        .or_else(|| reported.get("batteryLevel"))
        .and_then(Value::as_i64);
    let charging_status = reported.get("chargingStatus").and_then(Value::as_i64);
    let toddler_lock = reported
        .get("toddlerLockOn")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let product = meta.product.as_str();
    let playing_source = reported
        .pointer("/current/playing")
        .and_then(Value::as_str)
        .unwrap_or("none")
        .to_string();
    let current_routine_id = reported
        .pointer("/current/srId")
        .and_then(Value::as_i64)
        .filter(|id| *id > 0);
    let current_step = reported
        .pointer("/current/step")
        .and_then(Value::as_i64)
        .filter(|s| *s > 0);
    let clock_flags = reported
        .pointer("/clock/flags")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let clock_brightness = reported
        .pointer("/clock/i")
        .and_then(Value::as_i64)
        .map(iot_to_pct)
        .unwrap_or(50);

    let active_routine = current_routine_id.and_then(|rid| {
        meta.routines
            .iter()
            .chain(meta.favorites.iter())
            .chain(meta.schedules.iter())
            .find(|r| r.id == rid)
    });
    let active_routine_name = active_routine.map(|r| r.display_name.clone());
    let active_step = active_routine.and_then(|r| {
        let idx = current_step
            .and_then(|s| usize::try_from(s.saturating_sub(1)).ok())
            .unwrap_or(0);
        r.steps.get(idx).or_else(|| r.steps.first())
    });

    let (is_playing, is_light_on, sound_id, sound_name, volume, brightness, rgb, clock_on) =
        if product == "restPlus" {
            let powered = reported
                .get("isPowered")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let track_id = reported
                .pointer("/a/t")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let vol = reported
                .pointer("/a/v")
                .and_then(Value::as_i64)
                .map(iot_to_pct)
                .unwrap_or(0);
            let r = reported
                .pointer("/c/r")
                .and_then(Value::as_i64)
                .map(iot_to_u8)
                .unwrap_or(255);
            let g = reported
                .pointer("/c/g")
                .and_then(Value::as_i64)
                .map(iot_to_u8)
                .unwrap_or(180);
            let b = reported
                .pointer("/c/b")
                .and_then(Value::as_i64)
                .map(iot_to_u8)
                .unwrap_or(100);
            let bri = reported
                .pointer("/c/i")
                .and_then(Value::as_i64)
                .map(iot_to_pct)
                .unwrap_or(0);
            let playing = powered && track_id > 0;
            let light_on = powered && bri > 0;
            (
                playing,
                light_on,
                track_id,
                rest_plus_sound_label(track_id).to_string(),
                vol,
                bri,
                [r, g, b],
                false,
            )
        } else if product == "restMini" {
            let track_id = reported
                .pointer("/current/sound/id")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            let vol = reported
                .pointer("/current/sound/v")
                .and_then(Value::as_i64)
                .map(iot_to_pct)
                .unwrap_or(0);
            let playing = playing_source != "none" && track_id > 0;
            (
                playing,
                false,
                track_id,
                rest_mini_sound_label(track_id).to_string(),
                vol,
                0,
                [0, 0, 0],
                false,
            )
        } else {
            // Rest 2nd Gen (riot / riotPlus), Rest Baby, Restore IoT / V4 / V5
            let active_source = !playing_source.is_empty() && playing_source != "none";
            let raw_track_id = reported
                .pointer("/current/sound/id")
                .and_then(Value::as_i64);
            let track_id = raw_track_id
                .filter(|&id| id != NO_SOUND_ID && id != 0)
                .or_else(|| {
                    if active_source {
                        active_step
                            .and_then(|s| s.sound_id)
                            .or_else(|| active_routine.and_then(|r| r.sound_id))
                    } else {
                        None
                    }
                })
                .unwrap_or(raw_track_id.unwrap_or(NO_SOUND_ID));
            let vol = reported
                .pointer("/current/sound/v")
                .and_then(Value::as_i64)
                .map(iot_to_pct)
                .or_else(|| {
                    if active_source {
                        active_step
                            .and_then(|s| s.volume)
                            .or_else(|| active_routine.and_then(|r| r.volume))
                    } else {
                        None
                    }
                })
                .unwrap_or(0);
            let raw_color_id = reported
                .pointer("/current/color/id")
                .and_then(Value::as_i64);
            let color_id = raw_color_id.unwrap_or(NO_COLOR_ID);
            let fallback_rgb = if active_source {
                active_step
                    .and_then(|s| s.rgb)
                    .or_else(|| active_routine.and_then(|r| r.rgb))
                    .unwrap_or([255, 170, 90])
            } else {
                [255, 170, 90]
            };
            let r = reported
                .pointer("/current/color/r")
                .and_then(Value::as_i64)
                .map(iot_to_u8)
                .unwrap_or(fallback_rgb[0]);
            let g = reported
                .pointer("/current/color/g")
                .and_then(Value::as_i64)
                .map(iot_to_u8)
                .unwrap_or(fallback_rgb[1]);
            let b = reported
                .pointer("/current/color/b")
                .and_then(Value::as_i64)
                .map(iot_to_u8)
                .unwrap_or(fallback_rgb[2]);
            let bri = reported
                .pointer("/current/color/i")
                .and_then(Value::as_i64)
                .map(iot_to_pct)
                .or_else(|| {
                    if active_source {
                        active_step
                            .and_then(|s| s.brightness)
                            .or_else(|| active_routine.and_then(|r| r.brightness))
                    } else {
                        None
                    }
                })
                .unwrap_or(0);
            let playing = active_source && track_id != NO_SOUND_ID && track_id != 0;
            let light_on = active_source
                && ((color_id != NO_COLOR_ID && color_id != 0)
                    || bri > 0
                    || (raw_color_id.is_none()
                        && (active_step.and_then(|s| s.brightness).unwrap_or(0) > 0
                            || active_routine.and_then(|r| r.brightness).unwrap_or(0) > 0)));
            let label = active_step
                .and_then(|s| {
                    if s.sound_id == Some(track_id) {
                        s.sound_name.clone()
                    } else {
                        None
                    }
                })
                .unwrap_or_else(|| riot_sound_label_with_catalog(track_id, &meta.sound_catalog));
            (
                playing,
                light_on,
                track_id,
                label,
                vol,
                bri,
                [r, g, b],
                (clock_flags & RIOT_FLAG_CLOCK_ON) != 0,
            )
        };

    let is_on = is_playing
        || is_light_on
        || (product != "restPlus" && !playing_source.is_empty() && playing_source != "none");
    let program_name = if let Some(rname) = active_routine_name.as_deref().filter(|_| is_on) {
        if is_playing {
            format!("{rname} · {sound_name} {volume}%")
        } else {
            format!("{rname} · Light {brightness}%")
        }
    } else if is_playing {
        format!("{sound_name} · {volume}%")
    } else if is_light_on {
        format!("Nightlight · {brightness}%")
    } else {
        "Standby".to_string()
    };

    let available_sounds: Vec<Value> = if !meta.sound_catalog.is_empty() {
        meta.sound_catalog
            .iter()
            .map(|s| json!({ "id": s.id, "key": s.key, "label": s.label }))
            .collect()
    } else {
        RIOT_SOUNDS
            .iter()
            .map(|s| json!({ "id": s.id, "key": s.key, "label": s.label }))
            .collect()
    };

    let live_color_name = reported
        .pointer("/current/color/id")
        .and_then(Value::as_i64)
        .and_then(|cid| meta.color_catalog.get(&cid))
        .map(|c| c.name.clone());

    json!({
        "on": is_on,
        "reachable": reachable,
        "appliance_type": "sound_machine",
        "operation_state": if is_on { "running" } else { "idle" },
        "program_name": program_name,
        "product": meta.product,
        "playing_source": playing_source,
        "current_routine_id": current_routine_id,
        "current_step": current_step,
        "active_routine_name": active_routine_name,
        "is_playing": is_playing,
        "is_light_on": is_light_on,
        "sound_id": sound_id,
        "sound_name": sound_name,
        "volume": volume,
        "brightness": brightness,
        "color_name": live_color_name,
        "rgb": rgb,
        "battery_level": battery_level,
        "charging_status": charging_status,
        "toddler_lock": toddler_lock,
        "clock_on": clock_on,
        "clock_brightness": clock_brightness,
        "firmware_version": firmware,
        "favorites": meta.favorites,
        "routines": meta.routines,
        "schedules": meta.schedules,
        "available_sounds": available_sounds,
    })
}
