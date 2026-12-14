//! Offline-audio export.
//!
//! A section's pack holds the per-sentence audio back-to-back. Two encodings
//! reach the cache, depending on the speech engine: a plain MPEG frame stream
//! (edge-tts) or a chain of complete WAV files, one per sentence, each with
//! its own 44-byte RIFF header (xunfei-tts). Export preserves the source
//! encoding — no transcoding — so a WAV run is joined by stripping every
//! sentence header, concatenating the PCM, and writing a single WAV header
//! that describes the whole run; an MP3 run is still straight byte
//! concatenation. Mixing the two in one file is impossible, so the caller
//! re-synthesizes any section whose encoding differs from the current voice
//! before asking us to join (see exportAudio.ts).
//!
//! Audio never crosses the IPC bridge either: only the pack paths and the
//! destination do (see backup_zip.rs for the measurement behind that).
//!
//! Mobile has no writable "save as" picker for an arbitrary path, so the two
//! platforms split here: desktop writes straight to the path the user chose,
//! Android collects the per-chapter files into one zip that the share sheet
//! can hand to Files/Downloads.

use std::fs::File;
use std::io::{self, BufWriter, Read, Seek, SeekFrom, Write};

use tauri::ipc::Channel;
use tauri::{AppHandle, Runtime};
use tauri_plugin_fs::OpenOptions;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::backup_zip::{open_location, release_location};

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgress {
    /// Bytes written so far.
    pub written: u64,
    pub parts_done: u32,
    pub parts_total: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum AudioFormat {
    Mp3,
    Wav,
}

/// Number of bytes an ID3v2 tag at the start of `bytes` occupies, or 0. Some
/// engines (e.g. Doubao) prepend a tag to the pack; the size field is synchsafe
/// (7 bits per byte) and the 10-byte header is included in the result.
fn id3v2_length(bytes: &[u8]) -> usize {
    if bytes.len() < 10 || &bytes[..3] != b"ID3" || bytes[3] > 0x04 || bytes[4] > 0x01 {
        return 0;
    }
    let size = ((bytes[6] as usize) & 0x7f) << 21
        | ((bytes[7] as usize) & 0x7f) << 14
        | ((bytes[8] as usize) & 0x7f) << 7
        | ((bytes[9] as usize) & 0x7f);
    if 10 + size <= bytes.len() { 10 + size } else { 0 }
}

/// Remove every leading ID3v2 tag from a byte stream, keeping the MPEG frames.
/// Used when an ID3-tagged pack is joined whole (no per-sentence trim ranges):
/// leaving the tags mid-stream decodes as clicks.
fn strip_id3_tags(bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len());
    let mut pos = 0;
    while pos < bytes.len() {
        let len = id3v2_length(&bytes[pos..]);
        if len > 0 {
            pos += len;
        } else {
            out.push(bytes[pos]);
            pos += 1;
        }
    }
    out
}

/// Detect a pack's encoding from its first bytes. A WAV pack starts with a
/// RIFF/WAVE container; an MP3 pack starts with an MPEG frame sync (0xffe
/// for MPEG-1, 0xfff for MPEG-2/2.5), optionally behind an ID3v2 tag.
fn detect_format(bytes: &[u8]) -> Result<AudioFormat, String> {
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        return Ok(AudioFormat::Wav);
    }
    let at = id3v2_length(bytes);
    if at < bytes.len() && bytes[at] == 0xff && (bytes[at + 1] & 0xe0) == 0xe0 {
        return Ok(AudioFormat::Mp3);
    }
    Err("unrecognized audio format (neither RIFF/WAVE nor MPEG frames)".to_string())
}

/// Parameters every WAV sentence in a pack must share. Read from the first
/// `fmt ` chunk; all engines produce one fixed format per pack.
#[derive(Clone, Copy, Debug)]
struct WavParams {
    channels: u16,
    sample_rate: u32,
    bits_per_sample: u16,
}

/// Pull the PCM payload out of one WAV pack. Each sentence in a pack is a
/// *complete* WAV file (its own RIFF header + fmt/data chunks), so walk the
/// chain of chunks and collect only the data bytes. Returns the parameters
/// from the first sentence so the joined file can get one correct header.
fn wav_payload(bytes: &[u8]) -> Result<(WavParams, Vec<u8>), String> {
    let mut params: Option<WavParams> = None;
    let mut pcm = Vec::with_capacity(bytes.len());
    let mut pos = 0usize;
    let mut sentences = 0usize;
    while pos + 12 <= bytes.len() {
        if &bytes[pos..pos + 4] != b"RIFF" {
            return Err(format!("WAV sentence {sentences} at byte {pos} has no RIFF header"));
        }
        let riff_size = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().unwrap()) as usize;
        if &bytes[pos + 8..pos + 12] != b"WAVE" {
            return Err(format!("WAV sentence {sentences} at byte {pos} is not WAVE"));
        }
        let end = pos
            .checked_add(8)
            .and_then(|v| v.checked_add(riff_size))
            .ok_or("WAV chunk size overflow")?;
        if end > bytes.len() {
            return Err(format!("WAV sentence {sentences} overruns the pack"));
        }
        let mut cursor = pos + 12;
        let mut fmt: Option<WavParams> = None;
        let mut data: Option<(usize, usize)> = None;
        while cursor + 8 <= end {
            let id = &bytes[cursor..cursor + 4];
            let size = u32::from_le_bytes(bytes[cursor + 4..cursor + 8].try_into().unwrap()) as usize;
            let body = cursor + 8;
            let body_end = body.saturating_add(size);
            if body_end > end {
                return Err(format!("WAV chunk {} overruns sentence {sentences}", String::from_utf8_lossy(id)));
            }
            if id == b"fmt " && body + 16 <= body_end {
                let f = WavParams {
                    channels: u16::from_le_bytes(bytes[body + 2..body + 4].try_into().unwrap()),
                    sample_rate: u32::from_le_bytes(bytes[body + 4..body + 8].try_into().unwrap()),
                    bits_per_sample: u16::from_le_bytes(bytes[body + 14..body + 16].try_into().unwrap()),
                };
                fmt = Some(f);
            } else if id == b"data" {
                data = Some((body, body_end));
            }
            cursor = body_end + (size & 1); // RIFF chunks are word-aligned
        }
        let (start, stop) = data.ok_or_else(|| format!("WAV sentence {sentences} has no data chunk"))?;
        let f = fmt.ok_or_else(|| format!("WAV sentence {sentences} has no fmt chunk"))?;
        match params {
            None => params = Some(f),
            Some(prev) if prev.channels != f.channels
                || prev.sample_rate != f.sample_rate
                || prev.bits_per_sample != f.bits_per_sample =>
            {
                return Err("WAV sentences have inconsistent formats".to_string());
            }
            Some(_) => {}
        }
        pcm.extend_from_slice(&bytes[start..stop]);
        sentences += 1;
        pos = end;
    }
    if sentences == 0 {
        return Err("WAV pack has no sentences".to_string());
    }
    Ok((params.expect("at least one sentence sets params"), pcm))
}

/// A canonical 44-byte PCM WAV header for `pcm_len` bytes of payload.
fn wav_header(p: WavParams, pcm_len: usize) -> Result<Vec<u8>, String> {
    if p.channels == 0 || p.bits_per_sample == 0 {
        return Err("invalid WAV parameters".to_string());
    }
    let block_align = (p.channels as u32)
        .checked_mul(p.bits_per_sample as u32 / 8)
        .ok_or("WAV block align overflow")?;
    let byte_rate = block_align
        .checked_mul(p.sample_rate)
        .ok_or("WAV byte rate overflow")?;
    let mut h = Vec::with_capacity(44);
    h.extend_from_slice(b"RIFF");
    h.extend_from_slice(&(36u32.checked_add(pcm_len as u32).ok_or("WAV size overflow")?).to_le_bytes());
    h.extend_from_slice(b"WAVE");
    h.extend_from_slice(b"fmt ");
    h.extend_from_slice(&16u32.to_le_bytes());
    h.extend_from_slice(&1u16.to_le_bytes()); // PCM
    h.extend_from_slice(&p.channels.to_le_bytes());
    h.extend_from_slice(&p.sample_rate.to_le_bytes());
    h.extend_from_slice(&byte_rate.to_le_bytes());
    h.extend_from_slice(&(block_align as u16).to_le_bytes());
    h.extend_from_slice(&p.bits_per_sample.to_le_bytes());
    h.extend_from_slice(b"data");
    h.extend_from_slice(&(pcm_len as u32).to_le_bytes());
    Ok(h)
}

/// One pack to join. `ranges`, when present, lists the byte ranges to keep from
/// it — frame-aligned by the exporter so each sentence keeps only a fixed
/// sliver of its baked-in silence (see mp3Trim.ts). Absent means the whole
/// file.
#[derive(Clone, Debug)]
pub struct AudioPart {
    pub path: String,
    pub ranges: Option<Vec<[u64; 2]>>,
}

/// What the frontend sends: a plain path, or a path plus kept ranges.
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(untagged)]
pub enum AudioPartSpec {
    Path(String),
    Ranged {
        path: String,
        #[serde(default)]
        ranges: Option<Vec<[u64; 2]>>,
    },
}

impl From<AudioPartSpec> for AudioPart {
    fn from(spec: AudioPartSpec) -> Self {
        match spec {
            AudioPartSpec::Path(path) => AudioPart { path, ranges: None },
            AudioPartSpec::Ranged { path, ranges } => AudioPart { path, ranges },
        }
    }
}

/// Join `parts` into `writer`, preserving their encoding. Split out from the
/// command so the copy can be tested without a Tauri app: the parts are
/// ordinary files and the writer is anything `io::write` accepts.
fn concat_parts<W: Write>(
    parts: &[AudioPart],
    writer: &mut W,
    mut on_part: impl FnMut(u64, u32),
) -> Result<u64, String> {
    if parts.is_empty() {
        return Ok(0);
    }
    // Detect from the first part; every subsequent part must agree. The
    // caller re-synthesizes off-format sections before export, so a mismatch
    // here is a real bug we should surface, never a silent mixed file.
    // Read enough to see past an ID3v2 tag (45 bytes for the engines that add
    // one) and reach the first MPEG frame sync.
    let mut head = [0u8; 64];
    let first = File::open(&parts[0].path).map_err(|e| format!("open {}: {e}", parts[0].path))?;
    let mut first = first;
    let head_len = first.read(&mut head).map_err(|e| format!("read {}: {e}", parts[0].path))?;
    drop(first);
    let format = detect_format(&head[..head_len])?;

    let mut written: u64 = 0;
    match format {
        AudioFormat::Mp3 => {
            for (index, part) in parts.iter().enumerate() {
                let mut source = File::open(&part.path).map_err(|e| format!("open {}: {e}", part.path))?;
                let mut head = [0u8; 64];
                let head_len = source.read(&mut head).map_err(|e| format!("read {}: {e}", part.path))?;
                if detect_format(&head[..head_len])? != AudioFormat::Mp3 {
                    return Err(format!("{}: mixed MP3/WAV packs cannot be joined", part.path));
                }
                written += copy_mp3_part(&mut source, part, writer)?;
                on_part(written, index as u32 + 1);
            }
        }
        AudioFormat::Wav => {
            let mut all_pcm: Vec<u8> = Vec::new();
            let mut params: Option<WavParams> = None;
            // WAV parts are joined as PCM and get one fresh header, so the
            // per-sentence cut the caller prepared (MP3 frames) does not apply;
            // the whole part is used.
            for (index, part) in parts.iter().enumerate() {
                let bytes = std::fs::read(&part.path).map_err(|e| format!("read {}: {e}", part.path))?;
                if detect_format(&bytes)? != AudioFormat::Wav {
                    return Err(format!("{}: mixed MP3/WAV packs cannot be joined", part.path));
                }
                let (p, pcm) = wav_payload(&bytes)
                    .map_err(|e| format!("{}: {e}", part.path))?;
                match params {
                    None => params = Some(p),
                    Some(prev) if prev.channels != p.channels
                        || prev.sample_rate != p.sample_rate
                        || prev.bits_per_sample != p.bits_per_sample =>
                    {
                        return Err(format!("{}: WAV format differs from earlier chapters", part.path));
                    }
                    Some(_) => {}
                }
                all_pcm.extend_from_slice(&pcm);
                // Report cumulative inputs consumed; the WAV header is
                // emitted at the end, so `written` tracks PCM bytes here.
                written = all_pcm.len() as u64;
                on_part(written, index as u32 + 1);
            }
            let header = wav_header(params.expect("at least one part"), all_pcm.len())?;
            writer.write_all(&header).map_err(|e| e.to_string())?;
            writer.write_all(&all_pcm).map_err(|e| e.to_string())?;
            written = (header.len() + all_pcm.len()) as u64;
        }
    }
    Ok(written)
}

/// Copy one MP3 part: the whole file, or just the frame-aligned byte ranges the
/// exporter kept after trimming each sentence's baked-in silence.
fn copy_mp3_part<W: Write>(
    source: &mut File,
    part: &AudioPart,
    writer: &mut W,
) -> Result<u64, String> {
    let Some(ranges) = part.ranges.as_ref() else {
        // `head` was consumed by format detection; re-read from the start.
        // An ID3-tagged pack (Doubao) is joined whole; strip the per-sentence
        // tags here, otherwise they land mid-stream and decode as clicks.
        source.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
        let mut bytes = Vec::new();
        source.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        let clean = strip_id3_tags(&bytes);
        writer.write_all(&clean).map_err(|e| e.to_string())?;
        return Ok(clean.len() as u64);
    };

    let mut written: u64 = 0;
    for range in ranges {
        let [start, end] = *range;
        if end <= start {
            continue;
        }
        source.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
        let length = end - start;
        let mut limited = Read::take(&mut *source, length);
        let copied = io::copy(&mut limited, writer).map_err(|e| e.to_string())?;
        if copied != length {
            return Err(format!(
                "{}: pack ends before the kept range {start}..{end}",
                part.path
            ));
        }
        written += copied;
    }
    Ok(written)
}

/// Concatenate `parts` (pack files, in reading order) into `dest`.
///
/// Returns the number of bytes written. The save dialog grants exactly the
/// path the user picked, so a cancelled run must delete `dest` rather than
/// leave a truncated file; that cleanup belongs to the caller.
#[tauri::command]
pub async fn concat_audio_files<R: Runtime>(
    app: AppHandle<R>,
    dest: String,
    parts: Vec<AudioPartSpec>,
    on_progress: Channel<ExportProgress>,
) -> Result<u64, String> {
    let parts: Vec<AudioPart> = parts.into_iter().map(AudioPart::from).collect();
    let mut opts = OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    let out = open_location(&app, &dest, opts)?;
    let parts_total = parts.len() as u32;
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<u64, String> {
        let mut writer = BufWriter::new(out);
        let written = concat_parts(&parts, &mut writer, |written, parts_done| {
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

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZipAudioEntry {
    /// Entry name inside the archive, forward slashes.
    pub name: String,
    /// Absolute path of the source MP3.
    pub path: String,
}

/// Pack the exported chapter files into one archive (Android's stand-in for a
/// folder picker). MP3s are already compressed, so entries are stored, not
/// deflated — the write is then a straight copy.
#[tauri::command]
pub async fn zip_audio_files<R: Runtime>(
    app: AppHandle<R>,
    dest: String,
    entries: Vec<ZipAudioEntry>,
    on_progress: Channel<ExportProgress>,
) -> Result<u64, String> {
    let mut opts = OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    let out = open_location(&app, &dest, opts)?;
    let parts_total = entries.len() as u32;
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<u64, String> {
        let mut writer = ZipWriter::new(BufWriter::new(out));
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let mut written: u64 = 0;
        for (index, entry) in entries.iter().enumerate() {
            writer
                .start_file(entry.name.clone(), options)
                .map_err(|e| e.to_string())?;
            let mut source = File::open(&entry.path).map_err(|e| format!("open {}: {e}", entry.path))?;
            written += io::copy(&mut source, &mut writer).map_err(|e| e.to_string())?;
            let _ = on_progress.send(ExportProgress {
                written,
                parts_done: index as u32 + 1,
                parts_total,
            });
        }
        writer.finish().map_err(|e| e.to_string())?;
        Ok(written)
    })
    .await
    .map_err(|e| format!("join error: {e}"));
    release_location(&app, &dest);
    result?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn scratch_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("readest-tts-export-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("scratch dir");
        dir
    }

    fn whole(path: impl Into<String>) -> AudioPart {
        AudioPart { path: path.into(), ranges: None }
    }

    #[test]
    fn whole_join_strips_id3_tags_so_no_clicks_land_mid_stream() {
        let dir = scratch_dir("id3-whole");
        let pack = dir.join("tagged.mp3");
        // Two sentences, each an ID3v2 tag (35-byte payload => 45 bytes) plus
        // one MPEG frame — the shape Doubao writes. This pack is exported whole
        // (no trim ranges), so the join must remove both tags.
        let mut tagged = Vec::new();
        for _ in 0..2 {
            let mut tag = vec![0u8; 45];
            tag[..3].copy_from_slice(b"ID3");
            tag[3] = 0x04;
            tag[9] = 0x23;
            tagged.extend_from_slice(&tag);
            tagged.extend_from_slice(&[0xff, 0xf3, 0x64, 0xc4, 1, 2, 3, 4, 5, 6, 7, 8]);
        }
        std::fs::write(&pack, &tagged).unwrap();
        let mut out = Cursor::new(Vec::new());
        let written = concat_parts(&[whole(pack.to_string_lossy().to_string())], &mut out, |_, _| {})
            .unwrap();
        let result = out.into_inner();
        assert!(!result.windows(3).any(|w| w == b"ID3"), "ID3 tag left in joined audio");
        assert_eq!(result.len(), 24, "both MPEG frames must survive");
        assert_eq!(written as usize, result.len());
    }

    #[test]
    fn detect_format_skips_id3v2_tag() {
        // Doubao prepends a 45-byte ID3v2 tag (10-byte header + 35-byte
        // synchsafe size) to each sentence; the MPEG sync sits at byte 45.
        let mut pack = vec![0u8; 45];
        pack[..3].copy_from_slice(b"ID3");
        pack[3] = 0x04;
        pack[6] = 0x00;
        pack[7] = 0x00;
        pack[8] = 0x00;
        pack[9] = 0x23; // 35
        pack.extend_from_slice(&[0xff, 0xf3, 0x64, 0xc4, 0, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(detect_format(&pack).unwrap(), AudioFormat::Mp3);
        // A truncated tag with no frame behind it is still unrecognized.
        assert!(detect_format(&pack[..40]).is_err());
    }

    #[test]
    fn kept_ranges_copy_only_the_bytes_asked_for() {
        let dir = scratch_dir("ranges");
        let pack = dir.join("a.mp3");
        std::fs::write(&pack, [0xffu8, 0xf3, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]).unwrap();
        // Keep two frame-sized ranges and drop the gap between them.
        let parts = vec![AudioPart {
            path: pack.to_string_lossy().to_string(),
            ranges: Some(vec![[0, 3], [5, 9]]),
        }];

        let mut out = Cursor::new(Vec::new());
        let written = concat_parts(&parts, &mut out, |_, _| {}).expect("concat ranges");

        // Format detection reads only the first two bytes, so the kept ranges
        // are copied verbatim.
        assert_eq!(written, 7);
        assert_eq!(out.into_inner(), vec![0xffu8, 0xf3, 1, 4, 5, 6, 7]);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_range_past_the_end_fails() {
        let dir = scratch_dir("range-overrun");
        let pack = dir.join("a.mp3");
        std::fs::write(&pack, [0xffu8, 0xf3, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]).unwrap();
        let parts = vec![AudioPart {
            path: pack.to_string_lossy().to_string(),
            ranges: Some(vec![[0, 99]]),
        }];
        let mut out = Cursor::new(Vec::new());
        assert!(concat_parts(&parts, &mut out, |_, _| {}).is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn concatenates_parts_in_the_order_given() {
        let dir = scratch_dir("order");
        let first = dir.join("a.mp3");
        let second = dir.join("b.mp3");
        // Two frame headers, so a swapped order would be visible in the bytes.
        // 12 bytes each: format detection reads a full RIFF-sized prefix.
        std::fs::write(&first, [0xffu8, 0xf3, 0x41, 0x00, 0, 0, 0, 0, 0, 0, 0, 0]).unwrap();
        std::fs::write(&second, [0xffu8, 0xf3, 0x42, 0x42, 0, 0, 0, 0, 0, 0, 0, 0]).unwrap();
        let parts = vec![
            whole(first.to_string_lossy()),
            whole(second.to_string_lossy()),
        ];

        let mut out = Cursor::new(Vec::new());
        let mut reported = Vec::new();
        let written = concat_parts(&parts, &mut out, |total, done| reported.push((total, done)))
            .expect("concat");

        assert_eq!(written, 24);
        assert_eq!(
            out.into_inner(),
            vec![
                0xff, 0xf3, 0x41, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                0xff, 0xf3, 0x42, 0x42, 0, 0, 0, 0, 0, 0, 0, 0,
            ]
        );
        assert_eq!(reported, vec![(12, 1), (24, 2)]);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_missing_part_fails_instead_of_silently_shortening() {
        let mut out = Cursor::new(Vec::new());
        let result = concat_parts(
            &[whole("/nonexistent/readest-pack.mp3")],
            &mut out,
            |_, _| {},
        );
        assert!(result.is_err());
        assert!(out.into_inner().is_empty());
    }

    #[test]
    fn empty_selection_writes_nothing() {
        let mut out = Cursor::new(Vec::new());
        let written = concat_parts(&[], &mut out, |_, _| {}).expect("concat");
        assert_eq!(written, 0);
    }

    /// Build a one-sentence WAV (44-byte header + PCM bytes).
    fn wav_sentence(pcm: &[u8]) -> Vec<u8> {
        let p = WavParams {
            channels: 1,
            sample_rate: 24_000,
            bits_per_sample: 16,
        };
        let mut h = wav_header(p, pcm.len()).expect("header");
        h.extend_from_slice(pcm);
        h
    }

    #[test]
    fn wav_packs_become_one_playable_wav() {
        let dir = scratch_dir("wav");
        // Two sentence WAVs, each with its own header, as xunfei stores them.
        let a = wav_sentence(&[1, 2, 3, 4]);
        let b = wav_sentence(&[5, 6, 7, 8]);
        let first = dir.join("a.mp3");
        let second = dir.join("b.mp3");
        std::fs::write(&first, &a).unwrap();
        std::fs::write(&second, &b).unwrap();
        let parts = vec![
            whole(first.to_string_lossy()),
            whole(second.to_string_lossy()),
        ];

        let mut out = Cursor::new(Vec::new());
        let written = concat_parts(&parts, &mut out, |_, _| {}).expect("concat wav");
        let bytes = out.into_inner();

        // Exactly one RIFF header for the joined file, and the payload is the
        // two sentences' PCM with no inner headers left behind.
        assert_eq!(bytes.iter().filter(|b| **b == b'R').count() >= 1, true);
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        assert_eq!(bytes.len(), 44 + 8);
        assert_eq!(&bytes[44..], &[1, 2, 3, 4, 5, 6, 7, 8]);
        assert_eq!(written as usize, bytes.len());
        // data chunk length = 8 bytes of PCM
        assert_eq!(u32::from_le_bytes(bytes[40..44].try_into().unwrap()), 8);
        // ensure the two inner RIFF headers were actually stripped
        assert_eq!(bytes.windows(4).filter(|w| *w == b"RIFF").count(), 1);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn mixed_wav_and_mp3_packs_are_rejected() {
        let dir = scratch_dir("mixed");
        let first = dir.join("a.mp3");
        let second = dir.join("b.mp3");
        // Ensure the MP3 part is seen first so the WAV part triggers the error.
        std::fs::write(&first, [0xffu8, 0xf3, 0x64, 0xc4]).unwrap();
        std::fs::write(&second, wav_sentence(&[1, 2])).unwrap();
        let parts = vec![
            whole(first.to_string_lossy()),
            whole(second.to_string_lossy()),
        ];
        let mut out = Cursor::new(Vec::new());
        assert!(concat_parts(&parts, &mut out, |_, _| {}).is_err());
        std::fs::remove_dir_all(&dir).ok();
    }
}
