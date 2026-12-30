//! Port of `export/zip.ts`: every name is checked, what goes in is cleaned and bounded.

use std::collections::HashSet;
use std::io::{Cursor, Write};
use std::sync::LazyLock;

use base64::{engine::general_purpose::STANDARD, Engine};
use regex::Regex;

use crate::page::standalone;
use crate::sanitize::{sanitize_css, sanitize_svg};
use crate::{Design, Error};

pub const MAX_BYTES: usize = 20 * 1024 * 1024;

const CLEANED: &str = "Las pantallas, hojas de estilo y dibujos van sin scripts ni direcciones de afuera; los enlaces entre pantallas quedan inactivos.";

fn is_archive_name(path: &str) -> bool {
    static SEGMENT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^[A-Za-z0-9_]([A-Za-z0-9._-]*[A-Za-z0-9_-])?$").expect("a constant pattern")
    });
    // Names Windows gives to devices, whatever their extension.
    static DEVICE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)").expect("a constant pattern")
    });
    static EXTENSION: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\.(html|css|svg|md|json|txt|png|jpg|gif|webp|tsx)$")
            .expect("a constant pattern")
    });
    let segments: Vec<&str> = path.split('/').collect();
    path.len() <= 200
        && segments.len() <= 6
        && EXTENSION.is_match(path)
        && segments
            .iter()
            .all(|s| SEGMENT.is_match(s) && !DEVICE.is_match(s))
}

/// The one place a ZIP of exported files is made.
///
/// # Errors
/// [`Error::UnsafeName`] or [`Error::ExportTooLarge`].
pub fn pack(entries: &[(String, Vec<u8>)]) -> Result<Vec<u8>, Error> {
    // Writing to memory only fails on what the checks above already refuse.
    let failed = |_| Error::ExportTooLarge;
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let (mut seen, mut bytes) = (HashSet::new(), 0);
    for (path, content) in entries {
        if !is_archive_name(path) || !seen.insert(path.to_lowercase()) {
            return Err(Error::UnsafeName);
        }
        bytes += content.len();
        if bytes > MAX_BYTES {
            return Err(Error::ExportTooLarge);
        }
        writer
            .start_file(path.as_str(), zip::write::SimpleFileOptions::default())
            .map_err(failed)?;
        writer
            .write_all(content)
            .map_err(|_| Error::ExportTooLarge)?;
    }
    Ok(writer.finish().map_err(failed)?.into_inner())
}

/// The design's files as one ZIP, with the notes of what was left out.
///
/// # Errors
/// As [`pack`], and those of a screen that cannot be made.
pub fn design_zip(design: &Design) -> Result<(Vec<u8>, Vec<String>), Error> {
    if design.files.is_empty() {
        return Err(Error::NoScreen);
    }
    let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
    let mut left = Vec::new();
    let mut bytes = 0;
    // Checked as it grows: a screen with its images embedded is large, and there can be many.
    let mut add = |path: &str, content: Vec<u8>| {
        bytes += content.len();
        entries.push((path.to_owned(), content));
        if bytes > MAX_BYTES {
            Err(Error::ExportTooLarge)
        } else {
            Ok(())
        }
    };
    for (path, source) in &design.files {
        if !is_archive_name(path) {
            return Err(Error::UnsafeName);
        }
        let content = if path.ends_with(".html") {
            Some(standalone(design, path, design.deck)?)
        } else if path.ends_with(".css") {
            Some(sanitize_css(source))
        } else if path.ends_with(".svg") {
            sanitize_svg(source)
        } else {
            Some(source.clone())
        };
        match content {
            Some(content) => add(path, content.into_bytes())?,
            None => left.push(path.as_str()),
        }
    }
    for (path, url) in &design.images {
        let encoded = url.split_once(',').map_or(url.as_str(), |(_, data)| data);
        let image = STANDARD.decode(encoded).map_err(|_| Error::UnsafeName)?;
        add(path, image)?;
    }
    let mut notes = vec![CLEANED.to_owned()];
    if !left.is_empty() {
        let note = format!(
            "No entraron, porque no se pudieron limpiar: {}.",
            left.join(", ")
        );
        notes.push(note.chars().take(500).collect());
    }
    Ok((pack(&entries)?, notes))
}
