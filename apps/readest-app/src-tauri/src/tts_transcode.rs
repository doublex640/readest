//! Cross-engine offline-audio export.
//!
//! A cached section pack is the per-sentence audio concatenated in reading
//! order, and one pack can mix engines (and therefore encodings) sentence by
//! sentence: Edge/MTran/Doubao are MP3, Xunfei/Hunyuan are WAV, and Doubao
//! prepends an ID3v2 tag to every sentence. Joining whole packs byte-for-byte
//! only works while one engine produced the whole file; that path stays in
//! `tts_export.rs` untouched.
//!
//! This module works one sentence (slice) at a time:
//!  * `probe_audio_groups` reads only slice headers to tell the UI whether a
//!    selection is one raw-joinable encoding (`original`) or mixes encodings;
//!  * `concat_original_segments` joins raw MP3 frames / PCM without re-encoding
//!    when every slice shares one container and parameters;
//!  * `transcode_audio` decodes every slice to PCM, normalises to 24 kHz mono,
//!    trims trailing silence to the export gap and encodes one continuous
//!    MP3 (CBR 64/96/128) or WAV (24 kHz / 16-bit mono) stream.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};

use rusty_mp3::{Error as Mp3Error, Mp3Decoder, Mp3Encoder, Mp3EncoderConfig};
use tauri::ipc::Channel;
use tauri::{AppHandle, Runtime};
use tauri_plugin_fs::OpenOptions;

use crate::backup_zip::{open_location, release_location};
use crate::tts_export::ExportProgress;

pub const TARGET_RATE: u32 = 24_000;
const PCM_BITS: u16 = 16;
const PCM_CHANNELS: u16 = 1;

/// One sentence's audio inside a pack file.
#[derive(Clone, Debug, serde::Deserialize)]
pub struct AudioSlice {
    pub path: String,
    pub offset: u64,
    pub length: u64,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupProbe {
    /// "mp3" | "wav" | "mixed" | "unknown" | "empty"
    pub kind: String,
    /// Shared raw-join descriptor when every slice has the same container and
    /// parameters; None when the slices differ or are unknown.
    pub descriptor: Option<String>,
    pub total_bytes: u64,
    pub duration_ms: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct WavParams {
    channels: u16,
    sample_rate: u32,
    bits_per_sample: u16,
    byte_rate: u32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum SliceFormat {
    Mp3 {
        descriptor: String,
        sample_rate: u32,
        channels: u16,
        bitrate_kbps: u32,
        audio_bytes: u64,
    },
    Wav {
        descriptor: String,
        params: WavParams,
    },
    Unknown,
}

impl SliceFormat {
    fn descriptor(&self) -> Option<&str> {
        match self {
            SliceFormat::Mp3 { descriptor, .. } => Some(descriptor),
            SliceFormat::Wav { descriptor, .. } => Some(descriptor),
            SliceFormat::Unknown => None,
        }
    }

    fn kind(&self) -> Option<&'static str> {
        match self {
            SliceFormat::Mp3 { .. } => Some("mp3"),
            SliceFormat::Wav { .. } => Some("wav"),
            SliceFormat::Unknown => None,
        }
    }
}

struct FileCache {
    files: HashMap<String, File>,
}

impl FileCache {
    fn new() -> Self {
        Self {
            files: HashMap::new(),
        }
    }

    fn file(&mut self, path: &str) -> Result<&mut File, String> {
        if !self.files.contains_key(path) {
            let file = File::open(path).map_err(|e| format!("open {path}: {e}"))?;
            self.files.insert(path.to_string(), file);
        }
        Ok(self.files.get_mut(path).expect("just inserted"))
    }

    fn read_range(&mut self, path: &str, offset: u64, length: u64) -> Result<Vec<u8>, String> {
        let file = self.file(path)?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|e| format!("seek {path}: {e}"))?;
        let mut bytes = vec![0u8; length as usize];
        file.read_exact(&mut bytes)
            .map_err(|e| format!("read {path} @ {offset}+{length}: {e}"))?;
        Ok(bytes)
    }
}

/// Length of an ID3v2 tag at the start of `bytes`, 0 when there is none.
fn id3v2_len(bytes: &[u8]) -> usize {
    if bytes.len() < 10 || &bytes[..3] != b"ID3" || bytes[3] > 0x04 || bytes[4] > 0x01 {
        return 0;
    }
    let size = ((bytes[6] as usize) & 0x7f) << 21
        | ((bytes[7] as usize) & 0x7f) << 14
        | ((bytes[8] as usize) & 0x7f) << 7
        | ((bytes[9] as usize) & 0x7f);
    if 10 + size <= bytes.len() {
        10 + size
    } else {
        0
    }
}

fn strip_id3_tags(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len());
    let mut pos = 0;
    while pos < bytes.len() {
        let len = id3v2_len(&bytes[pos..]);
        if len > 0 {
            pos += len;
        } else {
            out.push(bytes[pos]);
            pos += 1;
        }
    }
    out
}

/// Absolute offset of the first MPEG frame sync after any leading ID3v2 tags.
fn first_audio_byte(bytes: &[u8]) -> usize {
    let mut pos = 0;
    while pos < bytes.len() {
        let len = id3v2_len(&bytes[pos..]);
        if len > 0 {
            pos += len;
            continue;
        }
        if pos + 1 < bytes.len() && bytes[pos] == 0xff && (bytes[pos + 1] & 0xe0) == 0xe0 {
            return pos;
        }
        return bytes.len();
    }
    bytes.len()
}

fn parse_mp3_header(bytes: &[u8]) -> Option<SliceFormat> {
    parse_mp3_header_len(bytes, bytes.len() as u64)
}

fn parse_mp3_header_len(bytes: &[u8], full_len: u64) -> Option<SliceFormat> {
    let at = first_audio_byte(bytes);
    if at + 4 > bytes.len() {
        return None;
    }
    let h = &bytes[at..at + 4];
    if h[0] != 0xff || (h[1] & 0xe0) != 0xe0 {
        return None;
    }
    let version_bits = (h[1] >> 3) & 3;
    let layer_bits = (h[1] >> 1) & 3;
    if layer_bits != 1 {
        return None; // Layer III only
    }
    let (version, sample_rates): (&str, [u32; 3]) = match version_bits {
        3 => ("1", [44_100, 48_000, 32_000]),
        2 => ("2", [22_050, 24_000, 16_000]),
        0 => ("2.5", [11_025, 12_000, 8_000]),
        _ => return None,
    };
    let br_idx = ((h[2] >> 4) & 0x0f) as usize;
    let sr_idx = ((h[2] >> 2) & 0x03) as usize;
    if br_idx == 0 || br_idx == 15 || sr_idx == 3 {
        return None;
    }
    const MPEG1_L3: [u32; 16] = [
        0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0,
    ];
    const MPEG2_L3: [u32; 16] = [
        0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0,
    ];
    let bitrate_kbps = if version_bits == 3 {
        MPEG1_L3[br_idx]
    } else {
        MPEG2_L3[br_idx]
    };
    if bitrate_kbps == 0 {
        return None;
    }
    let sample_rate = sample_rates[sr_idx];
    let channels: u16 = if ((h[3] >> 6) & 3) == 3 { 1 } else { 2 };
    let descriptor = format!("mp3:v{version}:l3:{sample_rate}:{channels}");
    Some(SliceFormat::Mp3 {
        descriptor,
        sample_rate,
        channels,
        bitrate_kbps,
        audio_bytes: full_len.saturating_sub(at as u64),
    })
}

/// Parse the RIFF chunks of a single WAV sentence. `head` may be just the
/// beginning of the slice: only `fmt ` is needed to identify the encoding;
/// the PCM payload is located separately by `wav_data_range`.
fn parse_wav_header(head: &[u8]) -> Option<(u16, WavParams)> {
    if head.len() < 12 || &head[..4] != b"RIFF" || &head[8..12] != b"WAVE" {
        return None;
    }
    let mut cursor = 12usize;
    while cursor + 8 <= head.len() {
        let id = &head[cursor..cursor + 4];
        let size = u32::from_le_bytes(head[cursor + 4..cursor + 8].try_into().ok()?) as usize;
        let body = cursor + 8;
        if id == b"fmt " {
            if size < 16 || body + 16 > head.len() {
                return None;
            }
            let format_tag = u16::from_le_bytes(head[body..body + 2].try_into().ok()?);
            let channels = u16::from_le_bytes(head[body + 2..body + 4].try_into().ok()?);
            let sample_rate = u32::from_le_bytes(head[body + 4..body + 8].try_into().ok()?);
            let byte_rate = u32::from_le_bytes(head[body + 8..body + 12].try_into().ok()?);
            let bits = u16::from_le_bytes(head[body + 14..body + 16].try_into().ok()?);
            return Some((
                format_tag,
                WavParams {
                    channels,
                    sample_rate,
                    bits_per_sample: bits,
                    byte_rate,
                },
            ));
        }
        let body_end = body.checked_add(size)?;
        if body_end > head.len() {
            return None;
        }
        cursor = body_end + (size & 1);
    }
    None
}

fn wav_data_range(bytes: &[u8]) -> Option<(usize, usize)> {
    if bytes.len() < 12 || &bytes[..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }
    let mut cursor = 12usize;
    while cursor + 8 <= bytes.len() {
        let id = &bytes[cursor..cursor + 4];
        let size = u32::from_le_bytes(bytes[cursor + 4..cursor + 8].try_into().ok()?) as usize;
        let body = cursor + 8;
        let body_end = body.checked_add(size)?;
        if body_end > bytes.len() {
            return None;
        }
        if id == b"data" {
            return Some((body, body_end));
        }
        cursor = body_end + (size & 1);
    }
    None
}

/// Parse one sentence WAV slice (a complete RIFF file, not a chain).
fn parse_wav(bytes: &[u8]) -> Option<(WavParams, &[u8])> {
    let (tag, params) = parse_wav_header(bytes)?;
    let (start, stop) = wav_data_range(bytes)?;
    if tag != 1 || params.channels == 0 || params.sample_rate == 0 || params.bits_per_sample == 0 {
        return None;
    }
    Some((params, &bytes[start..stop]))
}

fn classify_slice(bytes: &[u8]) -> SliceFormat {
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        return match parse_wav_header(bytes) {
            Some((1, params)) => {
                let descriptor = format!(
                    "wav:pcm:{}:{}:{}",
                    params.sample_rate, params.channels, params.bits_per_sample
                );
                SliceFormat::Wav { descriptor, params }
            }
            _ => SliceFormat::Unknown,
        };
    }
    parse_mp3_header(bytes).unwrap_or(SliceFormat::Unknown)
}

/// Probe classification from a short header read; duration uses the full
/// slice length so probing never reads whole audio slices.
fn classify_header(head: &[u8], full_len: u64) -> SliceFormat {
    if head.len() >= 12 && &head[..4] == b"RIFF" && &head[8..12] == b"WAVE" {
        return match parse_wav_header(head) {
            Some((1, params)) => {
                let descriptor = format!(
                    "wav:pcm:{}:{}:{}",
                    params.sample_rate, params.channels, params.bits_per_sample
                );
                SliceFormat::Wav { descriptor, params }
            }
            _ => SliceFormat::Unknown,
        };
    }
    parse_mp3_header_len(head, full_len).unwrap_or(SliceFormat::Unknown)
}

fn slice_duration_ms(format: &SliceFormat, length: u64) -> f64 {
    match format {
        SliceFormat::Mp3 {
            bitrate_kbps,
            audio_bytes,
            ..
        } => {
            if *bitrate_kbps == 0 {
                0.0
            } else {
                (*audio_bytes as f64) * 8.0 / (*bitrate_kbps as f64)
            }
        }
        SliceFormat::Wav { params, .. } => {
            if params.byte_rate == 0 {
                0.0
            } else {
                (length as f64) * 1000.0 / (params.byte_rate as f64)
            }
        }
        SliceFormat::Unknown => 0.0,
    }
}

fn probe_groups_core(groups: &[Vec<AudioSlice>]) -> Vec<GroupProbe> {
    let mut cache = FileCache::new();
    let mut out = Vec::with_capacity(groups.len());
    for group in groups {
        if group.is_empty() {
            out.push(GroupProbe {
                kind: "empty".to_string(),
                descriptor: None,
                total_bytes: 0,
                duration_ms: 0.0,
            });
            continue;
        }
        let mut total_bytes = 0u64;
        let mut duration_ms = 0.0;
        let mut kinds: Vec<&'static str> = Vec::new();
        let mut descriptors: Vec<String> = Vec::new();
        let mut saw_unknown = false;
        for slice in group {
            total_bytes += slice.length;
            let format = match cache.read_range(&slice.path, slice.offset, slice.length.min(1024)) {
                Ok(head) => classify_header(&head, slice.length),
                Err(_) => SliceFormat::Unknown,
            };
            duration_ms += slice_duration_ms(&format, slice.length);
            match format.kind() {
                Some(kind) => {
                    if !kinds.contains(&kind) {
                        kinds.push(kind);
                    }
                    descriptors.push(format.descriptor().unwrap_or("").to_string());
                }
                None => saw_unknown = true,
            }
        }
        let kind = if saw_unknown {
            "unknown"
        } else if kinds.len() == 1 {
            kinds[0]
        } else if kinds.is_empty() {
            "unknown"
        } else {
            "mixed"
        };
        let descriptor = if kind == "mp3" || kind == "wav" {
            let first = descriptors.first().cloned();
            if descriptors.iter().all(|d| Some(d) == first.as_ref()) {
                first
            } else {
                None
            }
        } else {
            None
        };
        out.push(GroupProbe {
            kind: kind.to_string(),
            descriptor,
            total_bytes,
            duration_ms,
        });
    }
    out
}

#[tauri::command]
pub async fn probe_audio_groups(groups: Vec<Vec<AudioSlice>>) -> Result<Vec<GroupProbe>, String> {
    tauri::async_runtime::spawn_blocking(move || probe_groups_core(&groups))
        .await
        .map_err(|e| format!("probe join error: {e}"))
}

fn wav_header(pcm_len: usize) -> Result<Vec<u8>, String> {
    let block_align = (PCM_CHANNELS as u32)
        .checked_mul(PCM_BITS as u32 / 8)
        .ok_or("WAV block align overflow")?;
    let byte_rate = block_align
        .checked_mul(TARGET_RATE)
        .ok_or("WAV byte rate overflow")?;
    let mut h = Vec::with_capacity(44);
    h.extend_from_slice(b"RIFF");
    h.extend_from_slice(&(36u32.checked_add(pcm_len as u32).ok_or("WAV size overflow")?).to_le_bytes());
    h.extend_from_slice(b"WAVE");
    h.extend_from_slice(b"fmt ");
    h.extend_from_slice(&16u32.to_le_bytes());
    h.extend_from_slice(&1u16.to_le_bytes()); // PCM
    h.extend_from_slice(&PCM_CHANNELS.to_le_bytes());
    h.extend_from_slice(&TARGET_RATE.to_le_bytes());
    h.extend_from_slice(&byte_rate.to_le_bytes());
    h.extend_from_slice(&(block_align as u16).to_le_bytes());
    h.extend_from_slice(&PCM_BITS.to_le_bytes());
    h.extend_from_slice(b"data");
    h.extend_from_slice(&(pcm_len as u32).to_le_bytes());
    Ok(h)
}

/// Join sentence slices without re-encoding. Every slice must share one
/// descriptor; MP3 slices keep their own bitrate but must share version,
/// layer, sample rate and channel count. WAV slices must share exact format.
fn join_original_core<W: Write + Seek>(
    segments: &[AudioSlice],
    writer: &mut W,
    mut on_part: impl FnMut(u64, u32, u32),
) -> Result<u64, String> {
    if segments.is_empty() {
        return Ok(0);
    }
    let mut cache = FileCache::new();
    let total_parts = segments.len() as u32;
    let mut first_kind: Option<&'static str> = None;
    let mut first_descriptor: Option<String> = None;
    let mut is_wav = false;
    let mut wav_params: Option<WavParams> = None;

    if segments.len() > 0 {
        let head = cache.read_range(&segments[0].path, segments[0].offset, segments[0].length)?;
        match classify_slice(&head) {
            SliceFormat::Mp3 { descriptor, .. } => {
                first_kind = Some("mp3");
                first_descriptor = Some(descriptor);
            }
            SliceFormat::Wav { descriptor, params } => {
                first_kind = Some("wav");
                first_descriptor = Some(descriptor);
                is_wav = true;
                wav_params = Some(params);
            }
            SliceFormat::Unknown => {
                return Err("first audio slice is neither WAV nor MP3".to_string());
            }
        }
    }

    let mut written: u64 = 0;
    if is_wav {
        // Placeholder header, patched once the PCM total is known.
        let placeholder = wav_header(0)?;
        writer.write_all(&placeholder).map_err(|e| e.to_string())?;
        let mut pcm_total: u64 = 0;
        for (index, slice) in segments.iter().enumerate() {
            let bytes = cache.read_range(&slice.path, slice.offset, slice.length)?;
            let (params, pcm) = parse_wav(&bytes).ok_or_else(|| {
                format!("{}: WAV slice {index} is not a valid PCM WAV", slice.path)
            })?;
            if params != wav_params.expect("params set") {
                return Err(format!("{}: WAV slice {index} has different format", slice.path));
            }
            writer.write_all(pcm).map_err(|e| e.to_string())?;
            pcm_total += pcm.len() as u64;
            written = pcm_total + 44;
            on_part(written, index as u32 + 1, total_parts);
        }
        let header = wav_header(pcm_total as usize)?;
        writer.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
        writer.write_all(&header).map_err(|e| e.to_string())?;
        writer.flush().map_err(|e| e.to_string())?;
        return Ok(written);
    }

    let expect_descriptor = first_descriptor.expect("descriptor set");
    for (index, slice) in segments.iter().enumerate() {
        let bytes = cache.read_range(&slice.path, slice.offset, slice.length)?;
        match classify_slice(&bytes) {
            SliceFormat::Mp3 { descriptor, .. } => {
                if first_kind != Some("mp3") || descriptor != expect_descriptor {
                    return Err(format!("{}: MP3 slice {index} has different format", slice.path));
                }
                let clean = strip_id3_tags(&bytes);
                writer.write_all(&clean).map_err(|e| e.to_string())?;
                written += clean.len() as u64;
            }
            _ => {
                return Err(format!("{}: mixed audio encodings cannot be raw-joined", slice.path));
            }
        }
        on_part(written, index as u32 + 1, total_parts);
    }
    Ok(written)
}

#[tauri::command]
pub async fn concat_original_segments<R: Runtime>(
    app: AppHandle<R>,
    dest: String,
    segments: Vec<AudioSlice>,
    on_progress: Channel<ExportProgress>,
) -> Result<u64, String> {
    let mut opts = OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    let out = open_location(&app, &dest, opts)?;
    let parts_total = segments.len() as u32;
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<u64, String> {
        let mut writer = BufWriter::new(out);
        let written = join_original_core(&segments, &mut writer, |written, parts_done, _| {
            let _ = on_progress.send(ExportProgress {
                written,
                parts_done,
                parts_total,
            });
        })?;
        writer.flush().map_err(|e| e.to_string())?;
        Ok(written)
    })
    .await
    .map_err(|e| format!("join error: {e}"));
    release_location(&app, &dest);
    result?
}

// ── Transcoding ────────────────────────────────────────────────────────────

fn decode_mp3(bytes: &[u8]) -> Result<(u32, Vec<f32>), String> {
    let mut decoder = Mp3Decoder::new();
    decoder.push(bytes);
    decoder.flush();
    let mut sample_rate = 0u32;
    let mut mono: Vec<f32> = Vec::new();
    loop {
        match decoder.next_frame() {
            Ok(frame) => {
                if sample_rate == 0 {
                    sample_rate = frame.sample_rate;
                } else if frame.sample_rate != sample_rate {
                    return Err("MP3 slice changes sample rate mid-stream".to_string());
                }
                let ch = frame.channels.max(1) as usize;
                if ch == 1 {
                    mono.extend_from_slice(&frame.samples);
                } else {
                    for chunk in frame.samples.chunks_exact(ch) {
                        let sum: f32 = chunk.iter().sum();
                        mono.push(sum / ch as f32);
                    }
                }
            }
            Err(Mp3Error::Again | Mp3Error::Eof) => break,
            Err(err) => return Err(format!("MP3 decode failed: {err:?}")),
        }
    }
    Ok((sample_rate, mono))
}

fn decode_wav_mono(bytes: &[u8]) -> Result<(u32, Vec<f32>), String> {
    let (params, pcm) =
        parse_wav(bytes).ok_or_else(|| "unsupported WAV slice (PCM only)".to_string())?;
    let channels = params.channels as usize;
    let bits = params.bits_per_sample as usize;
    let bytes_per_sample = bits / 8;
    if !matches!(bits, 8 | 16 | 24 | 32) || bytes_per_sample == 0 || channels == 0 {
        return Err(format!("unsupported WAV bit depth {bits}"));
    }
    let frame_bytes = bytes_per_sample * channels;
    let frames = pcm.len() / frame_bytes;
    let mut mono = Vec::with_capacity(frames);
    for frame in 0..frames {
        let base = frame * frame_bytes;
        let mut sum = 0.0f32;
        for ch in 0..channels {
            let at = base + ch * bytes_per_sample;
            let sample = match bits {
                8 => (pcm[at] as f32 - 128.0) / 128.0,
                16 => i16::from_le_bytes([pcm[at], pcm[at + 1]]) as f32 / 32768.0,
                24 => {
                    let v = ((pcm[at] as i32)
                        | ((pcm[at + 1] as i32) << 8)
                        | ((pcm[at + 2] as i8 as i32) << 16)) as f32;
                    v / 8_388_608.0
                }
                _ => {
                    let v = i32::from_le_bytes([
                        pcm[at],
                        pcm[at + 1],
                        pcm[at + 2],
                        pcm[at + 3],
                    ]) as f32;
                    v / 2_147_483_648.0
                }
            };
            sum += sample;
        }
        mono.push(sum / channels as f32);
    }
    Ok((params.sample_rate, mono))
}

/// Decode a sentence slice to 24 kHz mono f32 PCM.
fn decode_slice_to_24k(bytes: &[u8]) -> Result<Vec<f32>, String> {
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        let (rate, mono) = decode_wav_mono(bytes)?;
        return resample_to_target(rate, mono);
    }
    match parse_mp3_header(bytes) {
        Some(SliceFormat::Mp3 { .. }) => {
            let (rate, mono) = decode_mp3(bytes)?;
            resample_to_target(rate, mono)
        }
        _ => Err("unrecognized audio slice (neither WAV nor MP3)".to_string()),
    }
}

fn resample_to_target(rate: u32, mono: Vec<f32>) -> Result<Vec<f32>, String> {
    if rate == 0 {
        return Err("audio slice has no sample rate".to_string());
    }
    if rate == TARGET_RATE {
        return Ok(mono);
    }
    if mono.is_empty() {
        return Ok(mono);
    }
    let ratio = TARGET_RATE as f64 / rate as f64;
    let out_len = ((mono.len() as f64) * ratio).round() as usize;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let pos = i as f64 / ratio;
        let idx = pos.floor() as usize;
        let frac = (pos - idx as f64) as f32;
        let a = mono.get(idx).copied().unwrap_or(0.0);
        let b = mono.get(idx + 1).copied().unwrap_or(a);
        out.push(a + (b - a) * frac);
    }
    Ok(out)
}

const SILENCE_THRESHOLD: f32 = 0.005;
const HEAD_PAD_SEC: f32 = 0.02;
const TAIL_PAD_SEC: f32 = 0.15;
const GAP_SEC: f32 = 0.24;
const MIN_RUN_SEC: f32 = 0.03;
const CLUSTER_GAP_SEC: f32 = 0.03;

/// Trim a decoded sentence to its speech bounds (same thresholds as playback's
/// `pcm.ts`), keeping a short head pad and a generous tail pad so comma-cut
/// clause endings are not clipped. All-silence slices pass through unchanged.
fn trim_sentence(pcm: &[f32]) -> Vec<f32> {
    if pcm.is_empty() {
        return Vec::new();
    }
    let first = pcm.iter().position(|v| v.abs() > SILENCE_THRESHOLD);
    let Some(first) = first else {
        return pcm.to_vec();
    };
    let gap_samples = ((CLUSTER_GAP_SEC * TARGET_RATE as f32).round() as usize).max(1);
    let min_run = ((MIN_RUN_SEC * TARGET_RATE as f32).round() as usize).max(1);
    let mut runs: Vec<(usize, usize)> = Vec::new();
    let mut current: Option<(usize, usize)> = None;
    let mut quiet = 0usize;
    for (i, value) in pcm.iter().enumerate().skip(first) {
        if value.abs() > SILENCE_THRESHOLD {
            match current {
                Some((start, _)) => current = Some((start, i)),
                None => current = Some((i, i)),
            }
            quiet = 0;
        } else if let Some((start, end)) = current {
            quiet += 1;
            if quiet >= gap_samples {
                runs.push((start, end));
                current = None;
                quiet = 0;
            } else {
                current = Some((start, end));
            }
        }
    }
    if let Some(run) = current {
        runs.push(run);
    }
    let sustained_end = runs
        .iter()
        .rev()
        .find(|(start, end)| end.saturating_sub(*start) + 1 >= min_run)
        .map(|(_, end)| *end)
        .unwrap_or_else(|| {
            pcm.iter()
                .rposition(|v| v.abs() > SILENCE_THRESHOLD)
                .unwrap_or(first)
        });
    let head_pad = (HEAD_PAD_SEC * TARGET_RATE as f32).round() as usize;
    let tail_pad = (TAIL_PAD_SEC * TARGET_RATE as f32).round() as usize;
    let start = first.saturating_sub(head_pad);
    let end = (sustained_end + 1 + tail_pad).min(pcm.len());
    if end <= start {
        return pcm.to_vec();
    }
    pcm[start..end].to_vec()
}

fn gap_silence_samples() -> usize {
    let head = (HEAD_PAD_SEC * TARGET_RATE as f32).round() as usize;
    let tail = (TAIL_PAD_SEC * TARGET_RATE as f32).round() as usize;
    let total = (GAP_SEC * TARGET_RATE as f32).round() as usize;
    total.saturating_sub(head + tail)
}

fn drain_mp3_packets<W: Write>(
    encoder: &mut Mp3Encoder,
    writer: &mut W,
    first_packet: &mut Option<(u64, usize)>,
    written: &mut u64,
) -> Result<(), String> {
    loop {
        match encoder.next_packet() {
            Ok(packet) => {
                if first_packet.is_none() {
                    *first_packet = Some((*written, packet.len()));
                }
                writer.write_all(&packet).map_err(|e| e.to_string())?;
                *written += packet.len() as u64;
            }
            Err(Mp3Error::Again | Mp3Error::Eof) => return Ok(()),
            Err(err) => return Err(format!("MP3 encode failed: {err:?}")),
        }
    }
}

struct WavWriter<W: Write + Seek> {
    writer: W,
    pcm_bytes: u64,
}

impl<W: Write + Seek> WavWriter<W> {
    fn new(mut writer: W) -> Result<Self, String> {
        let placeholder = wav_header(0)?;
        writer.write_all(&placeholder).map_err(|e| e.to_string())?;
        Ok(Self { writer, pcm_bytes: 0 })
    }

    fn write_pcm(&mut self, pcm: &[f32]) -> Result<(), String> {
        let mut bytes = Vec::with_capacity(pcm.len() * 2);
        for &sample in pcm {
            let value = (sample.clamp(-1.0, 1.0) * 32767.0).round() as i16;
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        self.writer.write_all(&bytes).map_err(|e| e.to_string())?;
        self.pcm_bytes += bytes.len() as u64;
        Ok(())
    }

    fn write_silence(&mut self, frames: usize) -> Result<(), String> {
        let zeros = vec![0u8; frames * 2];
        self.writer.write_all(&zeros).map_err(|e| e.to_string())?;
        self.pcm_bytes += zeros.len() as u64;
        Ok(())
    }

    fn finish(mut self) -> Result<u64, String> {
        self.writer.flush().map_err(|e| e.to_string())?;
        let header = wav_header(self.pcm_bytes as usize)?;
        self.writer
            .seek(SeekFrom::Start(0))
            .map_err(|e| e.to_string())?;
        self.writer.write_all(&header).map_err(|e| e.to_string())?;
        self.writer.flush().map_err(|e| e.to_string())?;
        Ok(44 + self.pcm_bytes)
    }
}

fn transcode_core<W: Write + Seek>(
    segments: &[AudioSlice],
    target: &str,
    bitrate_kbps: u32,
    writer: W,
    mut on_part: impl FnMut(u64, u32, u32),
) -> Result<u64, String> {
    if segments.is_empty() {
        return Ok(0);
    }
    let mut cache = FileCache::new();
    let total_parts = segments.len() as u32;
    let gap_frames = gap_silence_samples();
    let gap_zeros = vec![0f32; gap_frames];
    match target {
        "mp3" => {
            if !matches!(bitrate_kbps, 64 | 96 | 128) {
                return Err(format!("unsupported MP3 bitrate {bitrate_kbps} kbps"));
            }
            let mut encoder = Mp3Encoder::new(Mp3EncoderConfig {
                bitrate_kbps,
                vbr_quality: None,
            });
            let mut writer = writer;
            let mut first_packet: Option<(u64, usize)> = None;
            let mut written: u64 = 0;
            for (index, slice) in segments.iter().enumerate() {
                let bytes = cache.read_range(&slice.path, slice.offset, slice.length)?;
                let pcm = decode_slice_to_24k(&bytes)
                    .map_err(|e| format!("{}: slice {}: {e}", slice.path, index))?;
                let trimmed = trim_sentence(&pcm);
                if !trimmed.is_empty() {
                    encoder
                        .push_pcm_f32(&trimmed, 1, TARGET_RATE)
                        .map_err(|e| format!("MP3 encode failed: {e:?}"))?;
                }
                drain_mp3_packets(&mut encoder, &mut writer, &mut first_packet, &mut written)?;
                if index + 1 < segments.len() {
                    encoder
                        .push_pcm_f32(&gap_zeros, 1, TARGET_RATE)
                        .map_err(|e| format!("MP3 encode failed: {e:?}"))?;
                    drain_mp3_packets(&mut encoder, &mut writer, &mut first_packet, &mut written)?;
                }
                on_part(written, index as u32 + 1, total_parts);
            }
            encoder.finish();
            drain_mp3_packets(&mut encoder, &mut writer, &mut first_packet, &mut written)?;
            if let (Some((offset, len)), Some(tag)) = (first_packet, encoder.lame_tag_frame()) {
                if tag.len() == len {
                    writer
                        .seek(SeekFrom::Start(offset))
                        .map_err(|e| e.to_string())?;
                    writer.write_all(tag).map_err(|e| e.to_string())?;
                    writer.seek(SeekFrom::End(0)).map_err(|e| e.to_string())?;
                }
            }
            writer.flush().map_err(|e| e.to_string())?;
            Ok(written)
        }
        "wav" => {
            let mut out = WavWriter::new(writer)?;
            for (index, slice) in segments.iter().enumerate() {
                let bytes = cache.read_range(&slice.path, slice.offset, slice.length)?;
                let pcm = decode_slice_to_24k(&bytes)
                    .map_err(|e| format!("{}: slice {}: {e}", slice.path, index))?;
                let trimmed = trim_sentence(&pcm);
                out.write_pcm(&trimmed)?;
                if index + 1 < segments.len() && gap_frames > 0 {
                    out.write_silence(gap_frames)?;
                }
                on_part(44 + out.pcm_bytes, index as u32 + 1, total_parts);
            }
            out.finish()
        }
        other => Err(format!("unsupported export format {other}")),
    }
}

#[tauri::command]
pub async fn transcode_audio<R: Runtime>(
    app: AppHandle<R>,
    dest: String,
    segments: Vec<AudioSlice>,
    target: String,
    bitrate_kbps: u32,
    on_progress: Channel<ExportProgress>,
) -> Result<u64, String> {
    let mut opts = OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    let out = open_location(&app, &dest, opts)?;
    let parts_total = segments.len() as u32;
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<u64, String> {
        let mut writer = BufWriter::new(out);
        let written =
            transcode_core(&segments, &target, bitrate_kbps, &mut writer, |written, parts_done, _| {
                let _ = on_progress.send(ExportProgress {
                    written,
                    parts_done,
                    parts_total,
                });
            })?;
        writer.flush().map_err(|e| e.to_string())?;
        Ok(written)
    })
    .await
    .map_err(|e| format!("transcode join error: {e}"));
    release_location(&app, &dest);
    result?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn scratch_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "readest-tts-transcode-{tag}-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("scratch dir");
        dir
    }

    fn encode_mp3(pcm: &[f32], bitrate: u32) -> Vec<u8> {
        let mut enc = Mp3Encoder::new(Mp3EncoderConfig {
            bitrate_kbps: bitrate,
            vbr_quality: None,
        });
        enc.push_pcm_f32(pcm, 1, TARGET_RATE).unwrap();
        enc.finish();
        let mut out = Vec::new();
        while let Ok(p) = enc.next_packet() {
            out.extend_from_slice(&p);
        }
        out
    }

    fn tone(rate: u32, secs: f32, freq: f32) -> Vec<f32> {
        (0..(rate as f32 * secs) as usize)
            .map(|i| 0.3 * (2.0 * std::f32::consts::PI * freq * i as f32 / rate as f32).sin())
            .collect()
    }

    fn wav_sentence(pcm: &[f32]) -> Vec<u8> {
        let mut out = wav_header(0).unwrap();
        let mut data = Vec::with_capacity(pcm.len() * 2);
        for &s in pcm {
            data.extend_from_slice(&((s.clamp(-1.0, 1.0) * 32767.0) as i16).to_le_bytes());
        }
        let len = data.len() as u32;
        out[4..8].copy_from_slice(&(36 + len).to_le_bytes());
        out[40..44].copy_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&data);
        out
    }

    #[test]
    fn probe_reports_uniform_and_mixed_groups() {
        let dir = scratch_dir("probe");
        let mp3 = dir.join("a.mp3");
        let wav = dir.join("b.wav");
        let pcm = tone(TARGET_RATE, 0.5, 220.0);
        let mp3_bytes = encode_mp3(&pcm, 96);
        std::fs::write(&mp3, &mp3_bytes).unwrap();
        std::fs::write(&wav, wav_sentence(&pcm)).unwrap();
        let slice = |p: &std::path::Path, len: u64| AudioSlice {
            path: p.to_string_lossy().to_string(),
            offset: 0,
            length: len,
        };
        let groups = vec![
            vec![slice(&mp3, mp3_bytes.len() as u64)],
            vec![slice(&wav, (44 + pcm.len() * 2) as u64)],
            vec![
                slice(&mp3, mp3_bytes.len() as u64),
                slice(&wav, (44 + pcm.len() * 2) as u64),
            ],
        ];
        let out = probe_groups_core(&groups);
        assert_eq!(out[0].kind, "mp3");
        assert!(out[0].descriptor.as_deref().unwrap().starts_with("mp3:"));
        assert_eq!(out[1].kind, "wav");
        assert_eq!(out[1].descriptor.as_deref(), Some("wav:pcm:24000:1:16"));
        assert_eq!(out[2].kind, "mixed");
        assert!(out[2].descriptor.is_none());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn original_join_strips_id3_and_keeps_frames() {
        let dir = scratch_dir("orig-mp3");
        let tag = {
            let mut t = vec![0u8; 45];
            t[..3].copy_from_slice(b"ID3");
            t[3] = 0x04;
            t[9] = 0x23;
            t
        };
        let frame = [0xffu8, 0xf3, 0x84, 0xc4, 1, 2, 3, 4, 5, 6, 7, 8];
        let mut pack = Vec::new();
        pack.extend_from_slice(&tag);
        pack.extend_from_slice(&frame);
        pack.extend_from_slice(&tag);
        pack.extend_from_slice(&frame);
        let path = dir.join("p.mp3");
        std::fs::write(&path, &pack).unwrap();
        let segments = vec![
            AudioSlice {
                path: path.to_string_lossy().to_string(),
                offset: 0,
                length: 45 + 12,
            },
            AudioSlice {
                path: path.to_string_lossy().to_string(),
                offset: 57,
                length: 45 + 12,
            },
        ];
        let mut out = Cursor::new(Vec::new());
        let written = join_original_core(&segments, &mut out, |_, _, _| {}).unwrap();
        let bytes = out.into_inner();
        assert!(!bytes.windows(3).any(|w| w == b"ID3"));
        assert_eq!(bytes.len(), 24);
        assert_eq!(written, 24);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn original_join_rejects_mixed_slices() {
        let dir = scratch_dir("orig-mixed");
        let mp3 = dir.join("a.mp3");
        let wav = dir.join("b.wav");
        std::fs::write(&mp3, encode_mp3(&tone(TARGET_RATE, 0.2, 220.0), 64)).unwrap();
        std::fs::write(&wav, wav_sentence(&tone(TARGET_RATE, 0.2, 220.0))).unwrap();
        let segments = vec![
            AudioSlice {
                path: mp3.to_string_lossy().to_string(),
                offset: 0,
                length: std::fs::metadata(&mp3).unwrap().len(),
            },
            AudioSlice {
                path: wav.to_string_lossy().to_string(),
                offset: 0,
                length: std::fs::metadata(&wav).unwrap().len(),
            },
        ];
        let mut out = Cursor::new(Vec::new());
        assert!(join_original_core(&segments, &mut out, |_, _, _| {}).is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn transcode_mixed_make_a_playable_wav_with_expected_duration() {
        let dir = scratch_dir("trans-wav");
        let mp3 = dir.join("a.mp3");
        let wav = dir.join("b.wav");
        let pcm = tone(TARGET_RATE, 0.6, 220.0);
        let mp3_bytes = encode_mp3(&pcm, 96);
        let wav_bytes = wav_sentence(&pcm);
        std::fs::write(&mp3, &mp3_bytes).unwrap();
        std::fs::write(&wav, &wav_bytes).unwrap();
        let segments = vec![
            AudioSlice {
                path: mp3.to_string_lossy().to_string(),
                offset: 0,
                length: mp3_bytes.len() as u64,
            },
            AudioSlice {
                path: wav.to_string_lossy().to_string(),
                offset: 0,
                length: wav_bytes.len() as u64,
            },
        ];
        let mut out = Cursor::new(Vec::new());
        transcode_core(&segments, "wav", 96, &mut out, |_, _, _| {}).unwrap();
        let bytes = out.into_inner();
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        let data_len = u32::from_le_bytes(bytes[40..44].try_into().unwrap()) as usize;
        assert_eq!(data_len, bytes.len() - 44);
        let seconds = data_len as f32 / (TARGET_RATE as f32 * 2.0);
        // Two 0.6 s tones + 0.07 s inserted gap (trimming only removes silence).
        assert!(seconds > 1.1 && seconds < 1.6, "duration {seconds}");
        let (rate, decoded) = decode_wav_mono(&bytes).unwrap();
        assert_eq!(rate, TARGET_RATE);
        assert!(decoded.len() > 20_000);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn transcode_mixed_makes_a_decodable_mp3_at_each_bitrate() {
        let dir = scratch_dir("trans-mp3");
        let mp3 = dir.join("a.mp3");
        let wav = dir.join("b.wav");
        let pcm = tone(TARGET_RATE, 0.5, 220.0);
        let mp3_bytes = encode_mp3(&pcm, 96);
        let wav_bytes = wav_sentence(&pcm);
        std::fs::write(&mp3, &mp3_bytes).unwrap();
        std::fs::write(&wav, &wav_bytes).unwrap();
        let segments = vec![
            AudioSlice {
                path: mp3.to_string_lossy().to_string(),
                offset: 0,
                length: mp3_bytes.len() as u64,
            },
            AudioSlice {
                path: wav.to_string_lossy().to_string(),
                offset: 0,
                length: wav_bytes.len() as u64,
            },
        ];
        for bitrate in [64u32, 96, 128] {
            let mut out = Cursor::new(Vec::new());
            let written = transcode_core(&segments, "mp3", bitrate, &mut out, |_, _, _| {}).unwrap();
            let bytes = out.into_inner();
            assert_eq!(written as usize, bytes.len());
            assert!(bytes.len() > 3_000, "bitrate {bitrate} produced {}", bytes.len());
            let (rate, decoded) = decode_mp3(&bytes).unwrap();
            assert_eq!(rate, TARGET_RATE);
            assert!(!decoded.is_empty());
        }
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn original_join_wav_strips_headers_and_writes_one_header() {
        let dir = scratch_dir("orig-wav");
        let wav = dir.join("b.wav");
        let a = wav_sentence(&tone(TARGET_RATE, 0.2, 220.0));
        let b = wav_sentence(&tone(TARGET_RATE, 0.2, 330.0));
        let mut pack = Vec::new();
        pack.extend_from_slice(&a);
        pack.extend_from_slice(&b);
        std::fs::write(&wav, &pack).unwrap();
        let segments = vec![
            AudioSlice {
                path: wav.to_string_lossy().to_string(),
                offset: 0,
                length: a.len() as u64,
            },
            AudioSlice {
                path: wav.to_string_lossy().to_string(),
                offset: a.len() as u64,
                length: b.len() as u64,
            },
        ];
        let mut out = Cursor::new(Vec::new());
        let written = join_original_core(&segments, &mut out, |_, _, _| {}).unwrap();
        let bytes = out.into_inner();
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(written as usize, bytes.len());
        assert_eq!(bytes.windows(4).filter(|w| *w == b"RIFF").count(), 1);
        assert_eq!(bytes.len(), 44 + (a.len() - 44) + (b.len() - 44));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn resamples_non_target_rate_to_24k() {
        let input = tone(16_000, 0.5, 220.0);
        let out = resample_to_target(16_000, input).unwrap();
        assert_eq!(out.len(), 12_000);
        std::fs::remove_dir_all(scratch_dir("noop")).ok();
    }
}
