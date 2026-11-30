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

/// Copy every part into `writer`, in order, reporting the running byte total
/// after each one. Split out from the command so the copy can be tested
/// without a Tauri app: the parts are ordinary files and the writer is
/// anything `io::copy` accepts.
fn concat_parts<W: Write>(
    parts: &[String],
    writer: &mut W,
    mut on_part: impl FnMut(u64, u32),
) -> Result<u64, String> {
    let mut written: u64 = 0;
    for (index, part) in parts.iter().enumerate() {
        let mut source = File::open(part).map_err(|e| format!("open {part}: {e}"))?;
        written += io::copy(&mut source, writer).map_err(|e| e.to_string())?;
        on_part(written, index as u32 + 1);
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
        std::fs::write(&first, [0xffu8, 0xf3, 0x41]).unwrap();
        std::fs::write(&second, [0xffu8, 0xf3, 0x42, 0x42]).unwrap();
        let parts = vec![
            first.to_string_lossy().to_string(),
            second.to_string_lossy().to_string(),
        ];

        let mut out = Cursor::new(Vec::new());
        let mut reported = Vec::new();
        let written = concat_parts(&parts, &mut out, |total, done| reported.push((total, done)))
            .expect("concat");

        assert_eq!(written, 7);
        assert_eq!(out.into_inner(), vec![0xff, 0xf3, 0x41, 0xff, 0xf3, 0x42, 0x42]);
        assert_eq!(reported, vec![(3, 1), (7, 2)]);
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
}
