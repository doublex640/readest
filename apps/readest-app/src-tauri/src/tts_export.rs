//! Offline-audio export.
//!
//! A chapter's offline audio is already one plain MP3 file: the per-section
//! packs are concatenated MPEG frame streams, and every pack of a book shares
//! the same encoder settings (same voice, same sample rate, same bitrate), so
//! joining them is byte concatenation — no decoding, no re-encoding, nothing
//! lost. Audio never crosses the IPC bridge either; only the pack paths and
//! the destination do (see backup_zip.rs for the measurement behind that).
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

/// Concatenate `parts` (pack files, in reading order) into `dest`.
///
/// Returns the number of bytes written. The caller owns the `.part` contract:
/// it passes a temporary destination and renames it once this resolves, so a
/// cancelled or failed export never leaves a playable-looking half file.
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
        let mut written: u64 = 0;
        for (index, part) in parts.iter().enumerate() {
            let mut source = File::open(part).map_err(|e| format!("open {part}: {e}"))?;
            written += io::copy(&mut source, &mut writer).map_err(|e| e.to_string())?;
            let _ = on_progress.send(ExportProgress {
                written,
                parts_done: index as u32 + 1,
                parts_total,
            });
        }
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
