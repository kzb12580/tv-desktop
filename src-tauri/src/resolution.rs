use crate::net::{detect_proxy, HttpPool};
use crate::proxy_server::{get_m3u8_base_url, resolve_playlist_url};
use crate::models::Settings;
use aes::cipher::{generic_array::GenericArray, BlockDecryptMut, KeyIvInit};
use futures_util::StreamExt;
use once_cell::sync::Lazy;
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, RANGE, USER_AGENT};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::Semaphore;

type Aes128CbcDec = cbc::Decryptor<aes::Aes128>;

const PROBE_UA: &str = "AptvPlayer/1.4.10";
const CACHE_TTL: Duration = Duration::from_secs(30 * 60);
const MAX_SEG_BYTES: usize = 131_072; // 128 KB prefix is enough for first keyframe SPS

static RES_TAG_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)RESOLUTION\s*=\s*(\d+)\s*x\s*(\d+)").expect("res tag regex"));
static KEY_METHOD_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)METHOD\s*=\s*([A-Z0-9-]+)").expect("key method regex"));
static KEY_URI_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"URI\s*=\s*"([^"]+)""#).expect("key uri regex"));
static KEY_IV_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)IV\s*=\s*0x([0-9a-f]+)").expect("key iv regex"));
static MEDIA_SEQ_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)#EXT-X-MEDIA-SEQUENCE\s*:\s*(\d+)").expect("media seq regex"));

static RES_CACHE: Lazy<Mutex<HashMap<String, (Option<(u32, u32)>, Instant)>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolutionProbeInput {
    pub id: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolutionProbeOutput {
    pub id: String,
    pub width: u32,
    pub height: u32,
    pub label: String,
}

pub fn format_resolution_tier(width: u32, height: u32) -> String {
    if width == 0 && height == 0 {
        return String::new();
    }
    if width >= 3600 || height >= 2000 {
        "4K".to_string()
    } else if width >= 2400 || height >= 1400 {
        "2K".to_string()
    } else if width >= 1800 || height >= 1000 {
        "1080P".to_string()
    } else if width >= 1200 || height >= 700 {
        "720P".to_string()
    } else if width >= 900 || height >= 500 {
        "540P".to_string()
    } else if width >= 760 || height >= 440 {
        "480P".to_string()
    } else if width >= 580 || height >= 330 {
        "360P".to_string()
    } else {
        format!("{height}P")
    }
}

fn cache_get(url: &str) -> Option<Option<(u32, u32)>> {
    let now = Instant::now();
    let mut map = RES_CACHE.lock().ok()?;
    if let Some(&(val, exp)) = map.get(url) {
        if exp > now {
            return Some(val);
        }
        map.remove(url);
    }
    None
}

fn cache_set(url: &str, val: Option<(u32, u32)>) {
    if let Ok(mut map) = RES_CACHE.lock() {
        if map.len() > 500 {
            let now = Instant::now();
            map.retain(|_, &mut (_, exp)| exp > now);
        }
        map.insert(url.to_string(), (val, Instant::now() + CACHE_TTL));
    }
}

fn parse_master_resolution(playlist: &str) -> Option<(u32, u32)> {
    let mut best: Option<(u32, u32)> = None;
    for cap in RES_TAG_RE.captures_iter(playlist) {
        let w: u32 = cap[1].parse().ok()?;
        let h: u32 = cap[2].parse().ok()?;
        if w >= 160 && h >= 90 {
            if best.map(|(bw, bh)| (w * h) > (bw * bh)).unwrap_or(true) {
                best = Some((w, h));
            }
        }
    }
    best
}

fn parse_hex_iv(hex_str: &str) -> Option<[u8; 16]> {
    let padded = format!("{hex_str:0>32}");
    if padded.len() != 32 {
        return None;
    }
    let mut iv = [0u8; 16];
    for i in 0..16 {
        iv[i] = u8::from_str_radix(&padded[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(iv)
}

fn decrypt_aes128_cbc_prefix(data: &[u8], key: &[u8], iv: &[u8; 16]) -> Option<Vec<u8>> {
    if key.len() != 16 || data.len() < 16 {
        return None;
    }
    let aligned_len = (data.len() / 16) * 16;
    let mut buf = data[..aligned_len].to_vec();
    let mut decryptor = Aes128CbcDec::new_from_slices(key, iv).ok()?;
    for chunk in buf.chunks_exact_mut(16) {
        let block = GenericArray::from_mut_slice(chunk);
        decryptor.decrypt_block_mut(block);
    }
    Some(buf)
}

struct BitReader<'a> {
    data: &'a [u8],
    bit_pos: usize,
}

impl<'a> BitReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, bit_pos: 0 }
    }

    fn read_bit(&mut self) -> Option<u32> {
        let byte_idx = self.bit_pos / 8;
        if byte_idx >= self.data.len() {
            return None;
        }
        let bit_offset = 7 - (self.bit_pos % 8);
        self.bit_pos += 1;
        Some(((self.data[byte_idx] >> bit_offset) & 1) as u32)
    }

    fn read_bits(&mut self, n: usize) -> Option<u32> {
        if n == 0 {
            return Some(0);
        }
        if n > 32 {
            return None;
        }
        let mut val = 0u32;
        for _ in 0..n {
            val = (val << 1) | self.read_bit()?;
        }
        Some(val)
    }

    fn skip_bits(&mut self, n: usize) -> Option<()> {
        if self.bit_pos + n > self.data.len() * 8 {
            return None;
        }
        self.bit_pos += n;
        Some(())
    }

    fn read_ue(&mut self) -> Option<u32> {
        let mut zeros = 0usize;
        while self.read_bit()? == 0 {
            zeros += 1;
            if zeros > 31 {
                return None;
            }
        }
        if zeros == 0 {
            return Some(0);
        }
        let suffix = self.read_bits(zeros)?;
        Some(((1u32 << zeros) - 1).checked_add(suffix)?)
    }

    fn read_se(&mut self) -> Option<i32> {
        let ue = self.read_ue()?;
        let sign = if ue & 1 == 1 { 1i32 } else { -1i32 };
        Some(sign * (((ue + 1) >> 1) as i32))
    }
}

fn remove_emulation_prevention(rbsp: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(rbsp.len());
    let mut zeros = 0usize;
    for &b in rbsp {
        if zeros >= 2 && b == 3 {
            zeros = 0;
            continue;
        }
        out.push(b);
        if b == 0 {
            zeros += 1;
        } else {
            zeros = 0;
        }
    }
    out
}

fn parse_h264_sps(nal_body: &[u8]) -> Option<(u32, u32)> {
    let rbsp = remove_emulation_prevention(nal_body);
    let mut br = BitReader::new(&rbsp);

    let profile_idc = br.read_bits(8)?;
    br.skip_bits(8)?; // constraint flags + reserved
    br.skip_bits(8)?; // level_idc
    let _sps_id = br.read_ue()?;

    let mut chroma_format_idc = 1u32;
    let mut separate_colour_plane_flag = 0u32;
    if matches!(
        profile_idc,
        100 | 110 | 122 | 244 | 44 | 83 | 86 | 118 | 128 | 138 | 139 | 134 | 135
    ) {
        chroma_format_idc = br.read_ue()?;
        if chroma_format_idc == 3 {
            separate_colour_plane_flag = br.read_bit()?;
        }
        let _bit_depth_luma = br.read_ue()?;
        let _bit_depth_chroma = br.read_ue()?;
        br.skip_bits(1)?; // qpprime_y_zero_transform_bypass_flag
        let seq_scaling_matrix_present = br.read_bit()?;
        if seq_scaling_matrix_present == 1 {
            let count = if chroma_format_idc != 3 { 8 } else { 12 };
            for i in 0..count {
                if br.read_bit()? == 1 {
                    let size = if i < 6 { 16 } else { 64 };
                    let mut last_scale = 8i32;
                    let mut next_scale = 8i32;
                    for _ in 0..size {
                        if next_scale != 0 {
                            let delta = br.read_se()?;
                            next_scale = (last_scale + delta + 256) % 256;
                        }
                        last_scale = if next_scale == 0 {
                            last_scale
                        } else {
                            next_scale
                        };
                    }
                }
            }
        }
    }

    let _log2_max_frame_num = br.read_ue()?;
    let pic_order_cnt_type = br.read_ue()?;
    if pic_order_cnt_type == 0 {
        let _ = br.read_ue()?;
    } else if pic_order_cnt_type == 1 {
        br.skip_bits(1)?;
        let _ = br.read_se()?;
        let _ = br.read_se()?;
        let n = br.read_ue()?;
        if n > 255 {
            return None;
        }
        for _ in 0..n {
            let _ = br.read_se()?;
        }
    }
    let _max_num_ref_frames = br.read_ue()?;
    br.skip_bits(1)?; // gaps_in_frame_num_value_allowed_flag

    let pic_width_in_mbs_minus1 = br.read_ue()?;
    let pic_height_in_map_units_minus1 = br.read_ue()?;
    let frame_mbs_only_flag = br.read_bit()?;
    if frame_mbs_only_flag == 0 {
        br.skip_bits(1)?; // mb_adaptive_frame_field_flag
    }
    br.skip_bits(1)?; // direct_8x8_inference_flag

    let mut width = (pic_width_in_mbs_minus1 + 1).checked_mul(16)?;
    let mut height = (pic_height_in_map_units_minus1 + 1)
        .checked_mul(16)?
        .checked_mul(2 - frame_mbs_only_flag)?;

    if br.read_bit()? == 1 {
        let left = br.read_ue()?;
        let right = br.read_ue()?;
        let top = br.read_ue()?;
        let bottom = br.read_ue()?;
        let (crop_unit_x, crop_unit_y) = if separate_colour_plane_flag == 1 {
            (1u32, 2 - frame_mbs_only_flag)
        } else {
            let sub_x = if chroma_format_idc == 1 || chroma_format_idc == 2 {
                2
            } else {
                1
            };
            let sub_y = if chroma_format_idc == 1 { 2 } else { 1 };
            (sub_x, sub_y * (2 - frame_mbs_only_flag))
        };
        width = width.saturating_sub((left + right).saturating_mul(crop_unit_x));
        height = height.saturating_sub((top + bottom).saturating_mul(crop_unit_y));
    }

    if (160..=7680).contains(&width) && (90..=4320).contains(&height) {
        Some((width, height))
    } else {
        None
    }
}

fn parse_hevc_sps(nal_body: &[u8]) -> Option<(u32, u32)> {
    let rbsp = remove_emulation_prevention(nal_body);
    let mut br = BitReader::new(&rbsp);

    br.skip_bits(4)?; // sps_video_parameter_set_id
    let max_sub_layers_minus1 = br.read_bits(3)?;
    br.skip_bits(1)?; // sps_temporal_id_nesting_flag

    // profile_tier_level(1, max_sub_layers_minus1)
    br.skip_bits(2 + 1 + 5 + 32 + 48 + 8)?;
    let mut sub_layer_profile = [0u32; 8];
    let mut sub_layer_level = [0u32; 8];
    let sub_count = max_sub_layers_minus1 as usize;
    if sub_count > 6 {
        return None;
    }
    for i in 0..sub_count {
        sub_layer_profile[i] = br.read_bit()?;
        sub_layer_level[i] = br.read_bit()?;
    }
    if max_sub_layers_minus1 > 0 {
        for _ in sub_count..8 {
            br.skip_bits(2)?;
        }
    }
    for i in 0..sub_count {
        if sub_layer_profile[i] == 1 {
            br.skip_bits(88)?;
        }
        if sub_layer_level[i] == 1 {
            br.skip_bits(8)?;
        }
    }

    let _sps_id = br.read_ue()?;
    let chroma_format_idc = br.read_ue()?;
    if chroma_format_idc == 3 {
        br.skip_bits(1)?; // separate_colour_plane_flag
    }
    let mut width = br.read_ue()?;
    let mut height = br.read_ue()?;
    if br.read_bit()? == 1 {
        let left = br.read_ue()?;
        let right = br.read_ue()?;
        let top = br.read_ue()?;
        let bottom = br.read_ue()?;
        let sub_x = if chroma_format_idc == 1 || chroma_format_idc == 2 {
            2
        } else {
            1
        };
        let sub_y = if chroma_format_idc == 1 { 2 } else { 1 };
        width = width.saturating_sub((left + right).saturating_mul(sub_x));
        height = height.saturating_sub((top + bottom).saturating_mul(sub_y));
    }

    if (160..=7680).contains(&width) && (90..=4320).contains(&height) {
        Some((width, height))
    } else {
        None
    }
}

fn scan_annex_b_for_sps(es: &[u8]) -> Option<(u32, u32)> {
    let mut i = 0usize;
    let len = es.len();
    let mut nal_starts: Vec<usize> = Vec::new();
    while i + 3 < len {
        if es[i] == 0 && es[i + 1] == 0 {
            if es[i + 2] == 1 {
                nal_starts.push(i + 3);
                i += 3;
                continue;
            } else if i + 4 < len && es[i + 2] == 0 && es[i + 3] == 1 {
                nal_starts.push(i + 4);
                i += 4;
                continue;
            }
        }
        i += 1;
    }

    let mut ranges: Vec<(usize, usize)> = nal_starts
        .windows(2)
        .map(|w| (w[0], w[1].saturating_sub(3)))
        .collect();
    if let Some(&last_start) = nal_starts.last() {
        ranges.push((last_start, len));
    }
    for (start, end) in ranges {
        if start >= end || start >= len {
            continue;
        }
        let nal = &es[start..end.min(len)];
        if nal.len() < 4 {
            continue;
        }
        let h264_type = nal[0] & 0x1F;
        if h264_type == 7 {
            if let Some(dim) = parse_h264_sps(&nal[1..]) {
                return Some(dim);
            }
        }
        let hevc_type = (nal[0] >> 1) & 0x3F;
        if hevc_type == 33 && (nal[0] & 0x01) == 0 && (nal[1] & 0xF8) == 0 {
            if let Some(dim) = parse_hevc_sps(&nal[2..]) {
                return Some(dim);
            }
        }
    }
    None
}

fn extract_ts_video_dimensions(ts: &[u8]) -> Option<(u32, u32)> {
    // Locate first 3 consecutive MPEG-TS sync bytes (0x47) at stride 188
    let mut sync_offset = None;
    let scan_limit = ts.len().saturating_sub(188 * 3).min(4096);
    for off in 0..=scan_limit {
        if ts[off] == 0x47 && ts[off + 188] == 0x47 && ts[off + 376] == 0x47 {
            sync_offset = Some(off);
            break;
        }
    }
    let start = sync_offset?;
    let mut pid_buffers: HashMap<u16, Vec<u8>> = HashMap::new();
    let mut video_pids: HashMap<u16, bool> = HashMap::new();

    let mut pos = start;
    while pos + 188 <= ts.len() {
        let pkt = &ts[pos..pos + 188];
        pos += 188;
        if pkt[0] != 0x47 {
            continue;
        }
        let pusi = (pkt[1] & 0x40) != 0;
        let pid = (((pkt[1] & 0x1F) as u16) << 8) | (pkt[2] as u16);
        if pid == 0 || pid == 0x1FFF {
            continue;
        }
        let afc = (pkt[3] >> 4) & 0x03;
        let mut idx = 4usize;
        if afc == 2 {
            continue;
        }
        if afc == 3 {
            let af_len = pkt[4] as usize;
            idx = 5 + af_len;
            if idx >= 188 {
                continue;
            }
        }
        let payload = &pkt[idx..188];

        if pusi && payload.len() >= 9 && payload[0] == 0 && payload[1] == 0 && payload[2] == 1 {
            let stream_id = payload[3];
            if (0xE0..=0xEF).contains(&stream_id) {
                if let Some(prev) = pid_buffers.get(&pid) {
                    if let Some(dim) = scan_annex_b_for_sps(prev) {
                        return Some(dim);
                    }
                }
                let header_data_len = payload[8] as usize;
                let es_start = 9 + header_data_len;
                video_pids.insert(pid, true);
                let buf = pid_buffers.entry(pid).or_default();
                buf.clear();
                if es_start < payload.len() {
                    buf.extend_from_slice(&payload[es_start..]);
                }
            }
        } else if video_pids.contains_key(&pid) {
            if let Some(buf) = pid_buffers.get_mut(&pid) {
                if buf.len() < 98_304 {
                    buf.extend_from_slice(payload);
                }
            }
        }
    }

    for buf in pid_buffers.values() {
        if let Some(dim) = scan_annex_b_for_sps(buf) {
            return Some(dim);
        }
    }
    None
}

async fn read_prefix_bytes(resp: reqwest::Response, max_bytes: usize) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(max_bytes.min(65_536));
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| e.to_string())?;
        let remaining = max_bytes.saturating_sub(out.len());
        if remaining == 0 {
            break;
        }
        if bytes.len() >= remaining {
            out.extend_from_slice(&bytes[..remaining]);
            break;
        }
        out.extend_from_slice(&bytes);
    }
    Ok(out)
}

async fn probe_single_m3u8(
    http: &HttpPool,
    settings: &Settings,
    detected_proxy: Option<&str>,
    m3u8_url: &str,
) -> Option<(u32, u32)> {
    let (client, skip_dns) = http.video_client(settings, detected_proxy);
    let mut headers = HeaderMap::new();
    headers.insert(USER_AGENT, HeaderValue::from_static(PROBE_UA));

    let (resp, final_url) = http
        .safe_get(
            &client,
            m3u8_url,
            Some(headers.clone()),
            Duration::from_secs(5),
            3,
            skip_dns,
        )
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body_bytes = read_prefix_bytes(resp, 65_536).await.ok()?;
    let text = String::from_utf8_lossy(&body_bytes);

    // 1. Master playlist with explicit RESOLUTION=WxH
    if let Some(dim) = parse_master_resolution(&text) {
        return Some(dim);
    }

    // 2. Single-quality media playlist (or nested variant .m3u8 without RESOLUTION=)
    let mut active_text = text.into_owned();
    let mut base = get_m3u8_base_url(&final_url);
    let mut first_seg = active_text
        .lines()
        .map(str::trim)
        .find(|ln| !ln.is_empty() && !ln.starts_with('#'))?
        .to_string();

    if first_seg.split('?').next().unwrap_or("").to_lowercase().ends_with(".m3u8") {
        let variant_url = resolve_playlist_url(&base, &first_seg);
        let (vr, v_final) = http
            .safe_get(
                &client,
                &variant_url,
                Some(headers.clone()),
                Duration::from_secs(5),
                3,
                skip_dns,
            )
            .await
            .ok()?;
        if !vr.status().is_success() {
            return None;
        }
        let vb = read_prefix_bytes(vr, 65_536).await.ok()?;
        active_text = String::from_utf8_lossy(&vb).into_owned();
        if let Some(dim) = parse_master_resolution(&active_text) {
            return Some(dim);
        }
        base = get_m3u8_base_url(&v_final);
        first_seg = active_text
            .lines()
            .map(str::trim)
            .find(|ln| !ln.is_empty() && !ln.starts_with('#'))?
            .to_string();
    }

    let seg_url = resolve_playlist_url(&base, &first_seg);

    // Check if first segment is AES-128 encrypted
    let mut aes_key_uri: Option<String> = None;
    let mut aes_iv: Option<[u8; 16]> = None;
    let media_seq: u128 = MEDIA_SEQ_RE
        .captures(&active_text)
        .and_then(|c| c[1].parse().ok())
        .unwrap_or(0);

    for line in active_text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("#EXT-X-KEY:") {
            let method = KEY_METHOD_RE
                .captures(trimmed)
                .map(|c| c[1].to_uppercase())
                .unwrap_or_default();
            if method == "AES-128" {
                if let Some(uri_cap) = KEY_URI_RE.captures(trimmed) {
                    aes_key_uri = Some(resolve_playlist_url(&base, &uri_cap[1]));
                }
                if let Some(iv_cap) = KEY_IV_RE.captures(trimmed) {
                    aes_iv = parse_hex_iv(&iv_cap[1]);
                }
            }
            break;
        }
    }

    // Fetch AES key if encrypted
    let aes_key_bytes = if let Some(ref key_url) = aes_key_uri {
        let (kr, _) = http
            .safe_get(
                &client,
                key_url,
                Some(headers.clone()),
                Duration::from_secs(4),
                3,
                skip_dns,
            )
            .await
            .ok()?;
        if !kr.status().is_success() {
            return None;
        }
        let kb = kr.bytes().await.ok()?;
        if kb.len() != 16 {
            return None;
        }
        Some(kb.to_vec())
    } else {
        None
    };

    // Fetch first 128 KB of first segment via Range request
    let mut seg_headers = headers;
    seg_headers.insert(
        RANGE,
        HeaderValue::from_static("bytes=0-131071"),
    );
    let (sr, _) = http
        .safe_get(
            &client,
            &seg_url,
            Some(seg_headers),
            Duration::from_secs(5),
            3,
            skip_dns,
        )
        .await
        .ok()?;
    if !sr.status().is_success() {
        return None;
    }
    let raw_seg = read_prefix_bytes(sr, MAX_SEG_BYTES).await.ok()?;
    let ts_data = if let Some(ref key) = aes_key_bytes {
        let iv = aes_iv.unwrap_or_else(|| media_seq.to_be_bytes());
        decrypt_aes128_cbc_prefix(&raw_seg, key, &iv)?
    } else {
        raw_seg
    };

    extract_ts_video_dimensions(&ts_data)
}

pub async fn probe_batch(
    inputs: Vec<ResolutionProbeInput>,
    http: Arc<HttpPool>,
    settings: Settings,
) -> Vec<ResolutionProbeOutput> {
    let detected = if settings.proxy_for_video && settings.proxy_mode == "auto" {
        let info = detect_proxy(&settings).await;
        if info.detected {
            Some(info.url)
        } else {
            None
        }
    } else {
        None
    };

    let sem = Arc::new(Semaphore::new(6));
    let mut handles = Vec::with_capacity(inputs.len());

    for item in inputs {
        let http = http.clone();
        let settings = settings.clone();
        let detected = detected.clone();
        let sem = sem.clone();

        handles.push(tokio::spawn(async move {
            let url = item.url.trim().to_string();
            if !url.to_lowercase().contains(".m3u8") {
                return ResolutionProbeOutput {
                    id: item.id,
                    width: 0,
                    height: 0,
                    label: String::new(),
                };
            }
            if let Some(cached) = cache_get(&url) {
                let (w, h) = cached.unwrap_or((0, 0));
                return ResolutionProbeOutput {
                    id: item.id,
                    width: w,
                    height: h,
                    label: format_resolution_tier(w, h),
                };
            }

            let _permit = match sem.acquire_owned().await {
                Ok(p) => p,
                Err(_) => {
                    return ResolutionProbeOutput {
                        id: item.id,
                        width: 0,
                        height: 0,
                        label: String::new(),
                    };
                }
            };
            let dim = tokio::time::timeout(
                Duration::from_secs(9),
                probe_single_m3u8(&http, &settings, detected.as_deref(), &url),
            )
            .await
            .ok()
            .flatten();
            cache_set(&url, dim);

            let (w, h) = dim.unwrap_or((0, 0));
            ResolutionProbeOutput {
                id: item.id,
                width: w,
                height: h,
                label: format_resolution_tier(w, h),
            }
        }));
    }

    let mut out = Vec::with_capacity(handles.len());
    for h in handles {
        if let Ok(item) = h.await {
            out.push(item);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_cinema_and_standard_resolution_tiers() {
        assert_eq!(format_resolution_tier(1920, 1080), "1080P");
        assert_eq!(format_resolution_tier(1920, 804), "1080P"); // 2.39:1 cropped
        assert_eq!(format_resolution_tier(1280, 720), "720P");
        assert_eq!(format_resolution_tier(1280, 536), "720P");
        assert_eq!(format_resolution_tier(960, 540), "540P");
        assert_eq!(format_resolution_tier(854, 480), "480P");
        assert_eq!(format_resolution_tier(3840, 2160), "4K");
        assert_eq!(format_resolution_tier(0, 0), "");
    }

    #[test]
    fn parses_master_playlist_highest_resolution() {
        let m3u8 = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=960x540\n540.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1920x1080\n1080.m3u8\n";
        assert_eq!(parse_master_resolution(m3u8), Some((1920, 1080)));
    }

    #[test]
    fn parses_h264_sps_1280x720() {
        // Standard Baseline/High H.264 1280x720 SPS (profile 64, level 31, 80x45 MBs)
        // profile=0x42, flags=0x00, level=0x1f, sps_id=0(1), log2_max_frame_num=0(1),
        // poc_type=0(1), log2_max_poc=0(1), max_ref=1(010), gaps=0,
        // pic_width_mbs_minus1=79(0000001010000), pic_height_map_units_minus1=44(00000101101),
        // frame_mbs_only=1, direct_8x8=0, crop=0
        let sps_body: Vec<u8> = [
            0x42, 0x00, 0x1F,
            // 1 1 1 1 010 0 | 00000010 | 10000 000 | 00 101101 | 1 0 0 00000
            0b11110100, 0b00000010, 0b10000000, 0b00101101, 0b10000000,
        ]
        .to_vec();
        assert_eq!(parse_h264_sps(&sps_body), Some((1280, 720)));
    }
}
