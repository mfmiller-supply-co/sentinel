//! WebAssembly acceleration kernels for the Sentinel 3D Digital Twin.
//!
//! Zero external dependencies so the compiled `wasm32-unknown-unknown` binary stays tiny (~15 KB)
//! and instantiates directly via standard `WebAssembly.instantiate` with zero JS glue bloat.

use std::alloc::{Layout, alloc, dealloc};

/// Allocates a byte buffer in WASM linear memory (4-byte aligned for `f32`/`u32` typed-array views).
#[unsafe(no_mangle)]
pub extern "C" fn wasm_alloc(byte_len: usize) -> *mut u8 {
    let size = byte_len.max(4);
    let Ok(layout) = Layout::from_size_align(size, 4) else {
        return std::ptr::null_mut();
    };
    // SAFETY: layout has non-zero size and power-of-two alignment 4.
    unsafe { alloc(layout) }
}

/// Frees a buffer previously returned by `wasm_alloc`.
#[unsafe(no_mangle)]
pub extern "C" fn wasm_free(ptr: *mut u8, byte_len: usize) {
    if ptr.is_null() {
        return;
    }
    let size = byte_len.max(4);
    if let Ok(layout) = Layout::from_size_align(size, 4) {
        // SAFETY: caller passes pointer + original byte_len from `wasm_alloc`.
        unsafe { dealloc(ptr, layout) };
    }
}

// ── Kernel 1: STPK v1 Binary Floor-Pack Validator & Offset Indexer ────────────

/// Validates a `STPK` v1 binary pack and writes `[path_off, path_len, body_off, body_len]` (4 x u32)
/// per entry into `out_table_ptr` (capacity `max_entries * 4` u32s).
///
/// Returns the number of entries indexed (>= 0), or `-1` on invalid header/bounds,
/// or `-(required_entries + 2)` if `max_entries` is too small.
#[unsafe(no_mangle)]
pub extern "C" fn index_spack_v1(
    buf_ptr: *const u8,
    buf_len: usize,
    out_table_ptr: *mut u32,
    max_entries: usize,
) -> i32 {
    if buf_ptr.is_null() || buf_len < 12 {
        return -1;
    }
    // SAFETY: caller guarantees `buf_ptr` is valid for `buf_len` bytes in WASM memory.
    let data = unsafe { std::slice::from_raw_parts(buf_ptr, buf_len) };
    let out = if out_table_ptr.is_null() || max_entries == 0 {
        &mut [][..]
    } else {
        // SAFETY: caller guarantees `out_table_ptr` has capacity `max_entries * 4` u32s.
        unsafe { std::slice::from_raw_parts_mut(out_table_ptr, max_entries * 4) }
    };
    index_spack_v1_slice(data, out)
}

pub fn index_spack_v1_slice(data: &[u8], out_quads: &mut [u32]) -> i32 {
    if data.len() < 12 || &data[0..4] != b"STPK" {
        return -1;
    }
    let version = u32::from_le_bytes([data[4], data[5], data[6], data[7]]);
    if version != 1 {
        return -1;
    }
    let count = u32::from_le_bytes([data[8], data[9], data[10], data[11]]) as usize;
    if count * 4 > out_quads.len() {
        return -((count as i32) + 2);
    }

    let mut offset = 12usize;
    for i in 0..count {
        if offset + 2 > data.len() {
            return -1;
        }
        let path_len = u16::from_le_bytes([data[offset], data[offset + 1]]) as usize;
        offset += 2;
        let path_off = offset;
        if path_off.checked_add(path_len).is_none_or(|end| end + 4 > data.len()) {
            return -1;
        }
        offset += path_len;
        let body_len = u32::from_le_bytes([
            data[offset],
            data[offset + 1],
            data[offset + 2],
            data[offset + 3],
        ]) as usize;
        offset += 4;
        let body_off = offset;
        if body_off.checked_add(body_len).is_none_or(|end| end > data.len()) {
            return -1;
        }
        offset += body_len;

        let base = i * 4;
        out_quads[base] = path_off as u32;
        out_quads[base + 1] = path_len as u32;
        out_quads[base + 2] = body_off as u32;
        out_quads[base + 3] = body_len as u32;
    }
    count as i32
}

// ── Kernel 2: ITU-R P.2040 3D RF Wi-Fi Heatmap Raytracer ─────────────────────

#[inline(always)]
fn intersect_ray_wall_2d(
    ax: f32,
    ay: f32,
    bx: f32,
    by: f32,
    p0x: f32,
    p0y: f32,
    p1x: f32,
    p1y: f32,
    wall_len: f32,
) -> Option<(f32, f32)> {
    let rdx = bx - ax;
    let rdy = by - ay;
    let wdx = p1x - p0x;
    let wdy = p1y - p0y;
    let denom = rdx * wdy - rdy * wdx;
    if denom.abs() < 1e-7 {
        return None;
    }
    let inv_denom = 1.0 / denom;
    let qpx = p0x - ax;
    let qpy = p0y - ay;
    let t = (qpx * wdy - qpy * wdx) * inv_denom;
    if t <= 0.002 || t >= 0.998 {
        return None;
    }
    let u = (qpx * rdy - qpy * rdx) * inv_denom;
    if !(0.0..=1.0).contains(&u) {
        return None;
    }
    Some((t, u * wall_len))
}

#[inline(always)]
#[allow(clippy::too_many_arguments)]
fn segment_intersects_aabb(
    ax: f32,
    ay: f32,
    az: f32,
    dx: f32,
    dy: f32,
    dz: f32,
    min_x: f32,
    min_y: f32,
    min_z: f32,
    max_x: f32,
    max_y: f32,
    max_z: f32,
) -> bool {
    let mut t_min = 0.001_f32;
    let mut t_max = 0.999_f32;

    if dx.abs() < 1e-7 {
        if ax < min_x || ax > max_x {
            return false;
        }
    } else {
        let inv = 1.0 / dx;
        let mut t1 = (min_x - ax) * inv;
        let mut t2 = (max_x - ax) * inv;
        if t1 > t2 {
            std::mem::swap(&mut t1, &mut t2);
        }
        t_min = t_min.max(t1);
        t_max = t_max.min(t2);
        if t_min > t_max {
            return false;
        }
    }

    if dy.abs() < 1e-7 {
        if ay < min_y || ay > max_y {
            return false;
        }
    } else {
        let inv = 1.0 / dy;
        let mut t1 = (min_y - ay) * inv;
        let mut t2 = (max_y - ay) * inv;
        if t1 > t2 {
            std::mem::swap(&mut t1, &mut t2);
        }
        t_min = t_min.max(t1);
        t_max = t_max.min(t2);
        if t_min > t_max {
            return false;
        }
    }

    if dz.abs() < 1e-7 {
        if az < min_z || az > max_z {
            return false;
        }
    } else {
        let inv = 1.0 / dz;
        let mut t1 = (min_z - az) * inv;
        let mut t2 = (max_z - az) * inv;
        if t1 > t2 {
            std::mem::swap(&mut t1, &mut t2);
        }
        t_min = t_min.max(t1);
        t_max = t_max.min(t2);
        if t_min > t_max {
            return false;
        }
    }

    t_max >= t_min
}

#[inline(always)]
fn rssi_to_rgba(dbm: f32) -> [u8; 4] {
    if dbm < -86.0 {
        return [0, 0, 0, 0];
    }
    let t = ((dbm + 86.0) / 42.0).clamp(0.0, 1.0);
    let (r, g, b) = if t >= 0.72 {
        let k = (t - 0.72) / 0.28;
        (16.0 + k * 36.0, 185.0 + k * 42.0, 129.0 + k * 24.0)
    } else if t >= 0.48 {
        let k = (t - 0.48) / 0.24;
        (34.0 - k * 18.0, 211.0 - k * 26.0, 238.0 - k * 109.0)
    } else if t >= 0.24 {
        let k = (t - 0.24) / 0.24;
        (245.0 - k * 211.0, 158.0 + k * 53.0, 11.0 + k * 227.0)
    } else {
        let k = t / 0.24;
        (239.0 + k * 6.0, 68.0 + k * 90.0, 68.0 - k * 57.0)
    };
    let a = ((0.18 + t * 0.46) * 255.0).round() as u8;
    [r.round() as u8, g.round() as u8, b.round() as u8, a]
}

/// Computes an ITU-R P.2040 RF signal heatmap into `out_rgba_ptr` (`width * height * 4` bytes).
///
/// Flat input layouts (`f32`):
/// - `emitters`: 4 floats/emitter `[ex, ey, ez, eirp_dbm]`
/// - `walls`: 10 floats/wall `[p0x, p0y, p1x, p1y, len, z_bottom, height, atten_db, op_start, op_count]`
/// - `openings`: 5 floats/opening `[s_min, s_max, sill_local, head_local, atten_db]`
/// - `barriers`: 7 floats/barrier `[min_x, min_y, min_z, max_x, max_y, max_z, atten_db]`
///
/// Returns `strong_coverage_pct` (0..=100).
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn compute_rf_heatmap(
    min_x: f32,
    max_x: f32,
    min_y: f32,
    max_y: f32,
    eval_z: f32,
    fspl_1m_db: f32,
    width: usize,
    height: usize,
    emitters_ptr: *const f32,
    emitter_count: usize,
    walls_ptr: *const f32,
    wall_count: usize,
    openings_ptr: *const f32,
    opening_count: usize,
    barriers_ptr: *const f32,
    barrier_count: usize,
    out_rgba_ptr: *mut u8,
) -> u32 {
    if width == 0 || height == 0 || emitter_count == 0 || emitters_ptr.is_null() || out_rgba_ptr.is_null() {
        return 0;
    }
    // SAFETY: caller allocates buffers via `wasm_alloc` with exact counts.
    let emitters = unsafe { std::slice::from_raw_parts(emitters_ptr, emitter_count * 4) };
    let walls = if wall_count == 0 || walls_ptr.is_null() {
        &[][..]
    } else {
        unsafe { std::slice::from_raw_parts(walls_ptr, wall_count * 10) }
    };
    let openings = if opening_count == 0 || openings_ptr.is_null() {
        &[][..]
    } else {
        unsafe { std::slice::from_raw_parts(openings_ptr, opening_count * 5) }
    };
    let barriers = if barrier_count == 0 || barriers_ptr.is_null() {
        &[][..]
    } else {
        unsafe { std::slice::from_raw_parts(barriers_ptr, barrier_count * 7) }
    };
    let out_rgba = unsafe { std::slice::from_raw_parts_mut(out_rgba_ptr, width * height * 4) };

    compute_rf_heatmap_slices(
        min_x, max_x, min_y, max_y, eval_z, fspl_1m_db, width, height, emitters, walls, openings,
        barriers, out_rgba,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn compute_rf_heatmap_slices(
    min_x: f32,
    max_x: f32,
    min_y: f32,
    max_y: f32,
    eval_z: f32,
    fspl_1m_db: f32,
    width: usize,
    height: usize,
    emitters: &[f32],
    walls: &[f32],
    openings: &[f32],
    barriers: &[f32],
    out_rgba: &mut [u8],
) -> u32 {
    let emitter_count = emitters.len() / 4;
    let wall_count = walls.len() / 10;
    let opening_count = openings.len() / 5;
    let barrier_count = barriers.len() / 7;
    if emitter_count == 0 || width == 0 || height == 0 {
        return 0;
    }

    let span_x = max_x - min_x;
    let span_y = max_y - min_y;
    let inv_w = 1.0 / (width as f32);
    let inv_h = 1.0 / (height as f32);
    let mut strong_cells = 0u32;

    for row in 0..height {
        let v_frac = 1.0 - ((row as f32) + 0.5) * inv_h;
        let py = min_y + v_frac * span_y;
        let row_offset = row * width * 4;

        for col in 0..width {
            let u_frac = ((col as f32) + 0.5) * inv_w;
            let px = min_x + u_frac * span_x;
            let mut best_dbm = -120.0_f32;

            for e_idx in 0..emitter_count {
                let eb = e_idx * 4;
                let ex = emitters[eb];
                let ey = emitters[eb + 1];
                let ez = emitters[eb + 2];
                let eirp = emitters[eb + 3];

                let dx = px - ex;
                let dy = py - ey;
                let dz = eval_z - ez;
                let dist = (dx * dx + dy * dy + dz * dz).sqrt().max(0.45);
                let mut loss_db = fspl_1m_db + 21.5 * dist.log10();

                // Fast early-out: if free-space loss alone is already worse than current best_dbm, skip wall raycasts
                if eirp - loss_db <= best_dbm {
                    continue;
                }

                for w_idx in 0..wall_count {
                    let wb = w_idx * 10;
                    let w_len = walls[wb + 4];
                    if w_len < 0.1 {
                        continue;
                    }
                    let Some((t_ray, s_wall)) = intersect_ray_wall_2d(
                        ex,
                        ey,
                        px,
                        py,
                        walls[wb],
                        walls[wb + 1],
                        walls[wb + 2],
                        walls[wb + 3],
                        w_len,
                    ) else {
                        continue;
                    };
                    let z_bottom = walls[wb + 5];
                    let height_m = walls[wb + 6];
                    let z_at_hit = ez + dz * t_ray;
                    if z_at_hit < z_bottom - 0.05 || z_at_hit > z_bottom + height_m + 0.05 {
                        continue;
                    }

                    let op_start = walls[wb + 8] as usize;
                    let op_count = walls[wb + 9] as usize;
                    let mut applied_opening = false;
                    if op_count > 0 && op_start + op_count <= opening_count {
                        let z_local = z_at_hit - z_bottom;
                        for o_idx in op_start..(op_start + op_count) {
                            let ob = o_idx * 5;
                            if s_wall >= openings[ob]
                                && s_wall <= openings[ob + 1]
                                && z_local >= openings[ob + 2]
                                && z_local <= openings[ob + 3]
                            {
                                loss_db += openings[ob + 4];
                                applied_opening = true;
                                break;
                            }
                        }
                    }
                    if !applied_opening {
                        loss_db += walls[wb + 7];
                    }
                }

                for b_idx in 0..barrier_count {
                    let bb = b_idx * 7;
                    if segment_intersects_aabb(
                        ex,
                        ey,
                        ez,
                        dx,
                        dy,
                        dz,
                        barriers[bb],
                        barriers[bb + 1],
                        barriers[bb + 2],
                        barriers[bb + 3],
                        barriers[bb + 4],
                        barriers[bb + 5],
                    ) {
                        loss_db += barriers[bb + 6];
                    }
                }

                let dbm = eirp - loss_db;
                if dbm > best_dbm {
                    best_dbm = dbm;
                }
            }

            if best_dbm >= -65.0 {
                strong_cells += 1;
            }
            let rgba = rssi_to_rgba(best_dbm);
            let out_idx = row_offset + col * 4;
            out_rgba[out_idx] = rgba[0];
            out_rgba[out_idx + 1] = rgba[1];
            out_rgba[out_idx + 2] = rgba[2];
            out_rgba[out_idx + 3] = rgba[3];
        }
    }

    let total_cells = (width * height).max(1) as f32;
    ((strong_cells as f32 / total_cells) * 100.0).round() as u32
}

// ── Kernel 3: Fast In-Place Vertex Position & Normal Batch Transformer ────────

/// Transforms `vertex_count` 3D positions by column-major 4x4 `mat4_ptr` and (optionally)
/// `vertex_count` 3D normals by column-major 3x3 `norm_mat3_ptr` with unit normalization.
#[unsafe(no_mangle)]
pub extern "C" fn transform_vertices_batch(
    positions_ptr: *mut f32,
    normals_ptr: *mut f32,
    vertex_count: usize,
    mat4_ptr: *const f32,
    norm_mat3_ptr: *const f32,
) {
    if positions_ptr.is_null() || mat4_ptr.is_null() || vertex_count == 0 {
        return;
    }
    // SAFETY: caller guarantees valid slices of `vertex_count * 3` floats and matrix sizes.
    let pos = unsafe { std::slice::from_raw_parts_mut(positions_ptr, vertex_count * 3) };
    let m = unsafe { std::slice::from_raw_parts(mat4_ptr, 16) };
    let norms = if normals_ptr.is_null() || norm_mat3_ptr.is_null() {
        None
    } else {
        Some((
            unsafe { std::slice::from_raw_parts_mut(normals_ptr, vertex_count * 3) },
            unsafe { std::slice::from_raw_parts(norm_mat3_ptr, 9) },
        ))
    };
    transform_vertices_batch_slices(pos, m, norms);
}

pub fn transform_vertices_batch_slices(
    pos: &mut [f32],
    m: &[f32],
    norms: Option<(&mut [f32], &[f32])>,
) {
    let m0 = m[0];
    let m1 = m[1];
    let m2 = m[2];
    let m4 = m[4];
    let m5 = m[5];
    let m6 = m[6];
    let m8 = m[8];
    let m9 = m[9];
    let m10 = m[10];
    let m12 = m[12];
    let m13 = m[13];
    let m14 = m[14];

    for chunk in pos.chunks_exact_mut(3) {
        let x = chunk[0];
        let y = chunk[1];
        let z = chunk[2];
        chunk[0] = m0 * x + m4 * y + m8 * z + m12;
        chunk[1] = m1 * x + m5 * y + m9 * z + m13;
        chunk[2] = m2 * x + m6 * y + m10 * z + m14;
    }

    if let Some((n_slice, nm)) = norms {
        let n0 = nm[0];
        let n1 = nm[1];
        let n2 = nm[2];
        let n3 = nm[3];
        let n4 = nm[4];
        let n5 = nm[5];
        let n6 = nm[6];
        let n7 = nm[7];
        let n8 = nm[8];
        for chunk in n_slice.chunks_exact_mut(3) {
            let x = chunk[0];
            let y = chunk[1];
            let z = chunk[2];
            let nx = n0 * x + n3 * y + n6 * z;
            let ny = n1 * x + n4 * y + n7 * z;
            let nz = n2 * x + n5 * y + n8 * z;
            let len = (nx * nx + ny * ny + nz * nz).sqrt();
            if len > 1e-8 {
                let inv = 1.0 / len;
                chunk[0] = nx * inv;
                chunk[1] = ny * inv;
                chunk[2] = nz * inv;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indexes_valid_spack_v1_and_rejects_corrupt_header() {
        let mut buf = Vec::new();
        buf.extend_from_slice(b"STPK");
        buf.extend_from_slice(&1u32.to_le_bytes());
        buf.extend_from_slice(&2u32.to_le_bytes());
        let p0 = b"rooms/rm_ext.glb";
        let b0 = b"glTF_EXT_DATA";
        buf.extend_from_slice(&(p0.len() as u16).to_le_bytes());
        buf.extend_from_slice(p0);
        buf.extend_from_slice(&(b0.len() as u32).to_le_bytes());
        buf.extend_from_slice(b0);
        let p1 = b"models/tree.glb";
        let b1 = b"glTF_TREE";
        buf.extend_from_slice(&(p1.len() as u16).to_le_bytes());
        buf.extend_from_slice(p1);
        buf.extend_from_slice(&(b1.len() as u32).to_le_bytes());
        buf.extend_from_slice(b1);

        let mut out = [0u32; 8];
        let count = index_spack_v1_slice(&buf, &mut out);
        assert_eq!(count, 2);
        assert_eq!(&buf[out[0] as usize..(out[0] + out[1]) as usize], p0);
        assert_eq!(&buf[out[2] as usize..(out[2] + out[3]) as usize], b0);
        assert_eq!(&buf[out[4] as usize..(out[4] + out[5]) as usize], p1);
        assert_eq!(&buf[out[6] as usize..(out[6] + out[7]) as usize], b1);

        assert_eq!(index_spack_v1_slice(b"NOPE12345678", &mut out), -1);
    }

    #[test]
    fn computes_rf_heatmap_with_wall_attenuation_and_opening() {
        let emitters = [1.0_f32, 1.0, 2.0, 26.5];
        // Wall at x = 5.0 from y = 0..10, height 3.0, 12 dB solid loss, doorway at s = 4..6 (0.8 dB)
        let walls = [5.0_f32, 0.0, 5.0, 10.0, 10.0, 0.0, 3.0, 12.0, 0.0, 1.0];
        let openings = [4.0_f32, 6.0, 0.0, 2.2, 0.8];
        let barriers = [];
        let mut rgba = vec![0u8; 16 * 8 * 4];
        let pct = compute_rf_heatmap_slices(
            0.0, 10.0, 0.0, 10.0, 1.15, 46.42, 16, 8, &emitters, &walls, &openings, &barriers,
            &mut rgba,
        );
        assert!(pct > 20 && pct <= 100);
        // Pixel near emitter (bottom-left because row 0 is +Y north) must have non-zero alpha
        let near_idx = (7 * 16 + 1) * 4;
        assert!(rgba[near_idx + 3] > 100);
    }

    #[test]
    fn transforms_positions_and_normalizes_normals() {
        let mut pos = [1.0_f32, 2.0, 3.0];
        let mut norm = [0.0_f32, 2.0, 0.0];
        // Translation by (10, 20, 30) with uniform scale 2
        let m = [
            2.0, 0.0, 0.0, 0.0,
            0.0, 2.0, 0.0, 0.0,
            0.0, 0.0, 2.0, 0.0,
            10.0, 20.0, 30.0, 1.0,
        ];
        let nm = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
        transform_vertices_batch_slices(&mut pos, &m, Some((&mut norm, &nm)));
        assert_eq!(pos, [12.0, 24.0, 36.0]);
        assert!((norm[1] - 1.0).abs() < 1e-6);
    }
}
