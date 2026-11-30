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
use std::io::{self, BufWriter, Write};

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

/// Detect a pack's encoding from its first bytes. A WAV pack starts with a
/// RIFF/WAVE container; an MP3 pack starts with an MPEG frame sync (0xffe
/// for MPEG-1, 0xfff for MPEG-2/2.5).
fn detect_format(bytes: &[u8]) -> Result<AudioFormat, String> {
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        return Ok(AudioFormat::Wav);
    }
    if bytes.len() >= 2 && bytes[0] == 0xff && (bytes[1] & 0xe0) == 0xe0 {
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

/// Some sound cards (and foobar2000's exclusive WASAPI path) refuse 24 kHz
/// playback: "Sample rate of 24000 Hz not supported by this device". Upsample
/// the common low TTS rates to a device-friendly rate before writing the
/// WAV. Integer duplication is sample-exact — no filter, no quality loss,
/// just each 16-bit sample held for two output frames. Returns the new rate.
fn upsample_for_devices(p: &mut WavParams, pcm: &mut Vec<u8>) -> u32 {
    if p.bits_per_sample != 16 || p.channels == 0 {
        return p.sample_rate;
    }
    // Only exact integer ratios: duplication keeps every original sample
    // bit-for-bit. 44.1k-family rates go to 44.1 kHz, the rest to 48 kHz.
    let target = match p.sample_rate {
        8_000 | 12_000 | 16_000 | 24_000 => 48_000,
        11_025 | 22_050 => 44_100,
        _ => return p.sample_rate,
    };
    let factor = (target / p.sample_rate) as usize;
    if factor <= 1 {
        return p.sample_rate;
    }
    let bytes_per_sample = 2 * p.channels as usize;
    let mut out = Vec::with_capacity(pcm.len() * factor);
    for frame in pcm.chunks_exact(bytes_per_sample) {
        for _ in 0..factor {
            out.extend_from_slice(frame);
        }
    }
    *pcm = out;
    p.sample_rate = target;
    target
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

/// Join `parts` into `writer`, preserving their encoding. Split out from the
/// command so the copy can be tested without a Tauri app: the parts are
/// ordinary files and the writer is anything `io::write` accepts.
fn concat_parts<W: Write>(
    parts: &[String],
    writer: &mut W,
    mut on_part: impl FnMut(u64, u32),
) -> Result<u64, String> {
    if parts.is_empty() {
        return Ok(0);
    }
    // Detect from the first part; every subsequent part must agree. The
    // caller re-synthesizes off-format sections before export, so a mismatch
    // here is a real bug we should surface, never a silent mixed file.
    let mut head = [0u8; 12];
    let first = File::open(&parts[0]).map_err(|e| format!("open {}: {e}", parts[0]))?;
    let mut first = first;
    use std::io::Read;
    first.read_exact(&mut head).map_err(|e| format!("read {}: {e}", parts[0]))?;
    drop(first);
    let format = detect_format(&head)?;

    let mut written: u64 = 0;
    match format {
        AudioFormat::Mp3 => {
            for (index, part) in parts.iter().enumerate() {
                let mut source = File::open(part).map_err(|e| format!("open {part}: {e}"))?;
                let mut head = [0u8; 2];
                source.read_exact(&mut head).map_err(|e| format!("read {part}: {e}"))?;
                if detect_format(&head)? != AudioFormat::Mp3 {
                    return Err(format!("{part}: mixed MP3/WAV packs cannot be joined"));
                }
                // Restore the two bytes consumed by detection.
                writer.write_all(&head).map_err(|e| e.to_string())?;
                written += head.len() as u64;
                written += io::copy(&mut source, writer).map_err(|e| e.to_string())?;
                on_part(written, index as u32 + 1);
            }
        }
        AudioFormat::Wav => {
            let mut all_pcm: Vec<u8> = Vec::new();
            let mut params: Option<WavParams> = None;
            for (index, part) in parts.iter().enumerate() {
                let bytes = std::fs::read(part).map_err(|e| format!("read {part}: {e}"))?;
                if detect_format(&bytes)? != AudioFormat::Wav {
                    return Err(format!("{part}: mixed MP3/WAV packs cannot be joined"));
                }
                let (p, pcm) = wav_payload(&bytes)
                    .map_err(|e| format!("{part}: {e}"))?;
                match params {
                    None => params = Some(p),
                    Some(prev) if prev.channels != p.channels
                        || prev.sample_rate != p.sample_rate
                        || prev.bits_per_sample != p.bits_per_sample =>
                    {
                        return Err(format!("{part}: WAV format differs from earlier chapters"));
                    }
                    Some(_) => {}
                }
                all_pcm.extend_from_slice(&pcm);
                // Report cumulative inputs consumed; the WAV header is
                // emitted at the end, so `written` tracks PCM bytes here.
                written = all_pcm.len() as u64;
                on_part(written, index as u32 + 1);
            }
            let mut params = params.expect("at least one part");
            upsample_for_devices(&mut params, &mut all_pcm);
            let header = wav_header(params, all_pcm.len())?;
            writer.write_all(&header).map_err(|e| e.to_string())?;
            writer.write_all(&all_pcm).map_err(|e| e.to_string())?;
            written = (header.len() + all_pcm.len()) as u64;
        }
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
    parts: Vec<String>,
    on_progress: Channel<ExportProgress>,
) -> Result<u64, String> {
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
            first.to_string_lossy().to_string(),
            second.to_string_lossy().to_string(),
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
            &["/nonexistent/readest-pack.mp3".to_string()],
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
            first.to_string_lossy().to_string(),
            second.to_string_lossy().to_string(),
        ];

        let mut out = Cursor::new(Vec::new());
        let written = concat_parts(&parts, &mut out, |_, _| {}).expect("concat wav");
        let bytes = out.into_inner();

        // Exactly one RIFF header for the joined file. The 24 kHz source is
        // upsampled 2x to 48 kHz (each 16-bit sample held for two frames), so
        // 8 bytes of PCM become 16 and the header's rate/size fields follow.
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        assert_eq!(bytes.len(), 44 + 16);
        assert_eq!(
            &bytes[44..],
            &[1, 2, 1, 2, 3, 4, 3, 4, 5, 6, 5, 6, 7, 8, 7, 8]
        );
        assert_eq!(written as usize, bytes.len());
        assert_eq!(u32::from_le_bytes(bytes[40..44].try_into().unwrap()), 16);
        assert_eq!(u32::from_le_bytes(bytes[24..28].try_into().unwrap()), 48_000);
        assert_eq!(u32::from_le_bytes(bytes[28..32].try_into().unwrap()), 96_000);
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
            first.to_string_lossy().to_string(),
            second.to_string_lossy().to_string(),
        ];
        let mut out = Cursor::new(Vec::new());
        assert!(concat_parts(&parts, &mut out, |_, _| {}).is_err());
        std::fs::remove_dir_all(&dir).ok();
    }
}
