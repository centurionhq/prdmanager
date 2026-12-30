//! The paths inside a design and what a reference of one of its files names.

use crate::js;

const EXTENSIONS: [&str; 6] = ["html", "css", "svg", "md", "json", "txt"];

fn is_segment(segment: &str) -> bool {
    let word = |b: u8| b.is_ascii_alphanumeric() || b == b'_';
    segment.bytes().next().is_some_and(word)
        && segment.bytes().all(|b| word(b) || b == b'.' || b == b'-')
}

/// A relative path inside a design. No segment starts with a dot, so none can be `.`, `..` or hidden.
#[must_use]
pub fn is_design_path(path: &str) -> bool {
    let segments: Vec<&str> = path.split('/').collect();
    let name = segments.last().copied().unwrap_or("");
    path.len() <= 200
        && segments.len() <= 6
        && segments.iter().all(|s| is_segment(s))
        && EXTENSIONS
            .iter()
            .any(|e| name.strip_suffix(e).is_some_and(|n| n.ends_with('.')))
}

/// `reference` as seen from the file at `from`, as a path inside the design; `None` if it is not one.
#[must_use]
pub fn resolve_design_reference(from: &str, reference: &str) -> Option<String> {
    let bare = js::trim(reference).split(['?', '#']).next().unwrap_or("");
    if bare.is_empty() || bare.starts_with('/') || bare.contains(':') || bare.contains('\\') {
        return None;
    }
    let mut segments: Vec<&str> = from.split('/').collect();
    segments.pop();
    for segment in bare.split('/') {
        match segment {
            "." => {}
            ".." => {
                segments.pop()?;
            }
            _ => segments.push(segment),
        }
    }
    Some(segments.join("/")).filter(|p| is_design_path(p))
}

/// `reference` as an attached image of the design (`assets/<name>`), seen from the file at `from`.
#[must_use]
pub fn resolve_image_reference(from: &str, reference: &str) -> Option<String> {
    let bare = js::trim(reference);
    let path = if from.contains('/') {
        bare
    } else {
        bare.strip_prefix("./").unwrap_or(bare)
    };
    let name = path.strip_prefix("assets/")?;
    let (stem, extension) = name.rsplit_once('.')?;
    let attached = is_segment(stem)
        && stem.len() <= 121
        && matches!(extension, "png" | "jpg" | "gif" | "webp" | "svg");
    attached.then(|| path.to_owned())
}
