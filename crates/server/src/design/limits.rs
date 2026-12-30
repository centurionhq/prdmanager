//! `DESIGN_LIMITS` and the path and content rules of `@prdm/contracts`.

use super::error::{DesignError, DesignErrorCode as Code};

pub const MAX_FILES: usize = 50;
pub const MAX_FILE_BYTES: usize = 1024 * 1024;
pub const MAX_TOTAL_BYTES: usize = 5 * 1024 * 1024;
/// Every version ever written is kept: this bounds what one design can pile up.
pub const MAX_VERSION_BYTES: i64 = 50 * 1024 * 1024;
pub const MAX_LOCKS: usize = 200;
pub(crate) const MAX_PATH_LENGTH: usize = 200;
pub(crate) const MAX_PATH_DEPTH: usize = 6;
const EXTENSIONS: [&str; 6] = ["html", "css", "svg", "md", "json", "txt"];

/// `isDesignPath`: text files only, and never a script.
#[must_use]
pub fn is_design_path(path: &str) -> bool {
    let segment = |part: &str| {
        let plain = |c: char| c.is_ascii_alphanumeric() || c == '_';
        part.starts_with(plain) && part.chars().all(|c| plain(c) || c == '.' || c == '-')
    };
    path.len() <= MAX_PATH_LENGTH
        && path.split('/').count() <= MAX_PATH_DEPTH
        && path.split('/').all(segment)
        && path
            .rsplit_once('.')
            .is_some_and(|(_, extension)| EXTENSIONS.contains(&extension))
}

pub(crate) fn assert_path(path: &str) -> Result<(), DesignError> {
    if is_design_path(path) {
        return Ok(());
    }
    Err(DesignError::new(
        Code::InvalidPath,
        r#"a relative path of letters, digits, "_", "-" and ".", ending in html, css, svg, md, json or txt"#,
    ))
}

/// Postgres cannot hold a NUL.
pub(crate) fn assert_content(content: &str) -> Result<(), DesignError> {
    if content.contains('\0') {
        return Err(DesignError::new(
            Code::InvalidContent,
            "the content must be well-formed text without NUL characters",
        ));
    }
    Ok(())
}

pub(crate) fn too_large_file() -> DesignError {
    let message = format!("a file holds at most {MAX_FILE_BYTES} bytes");
    DesignError::new(Code::FileTooLarge, message)
}

pub(crate) fn too_large_design() -> DesignError {
    let message = format!("a design holds at most {MAX_TOTAL_BYTES} bytes in all");
    DesignError::new(Code::DesignTooLarge, message)
}

pub(crate) fn too_many_files() -> DesignError {
    let message = format!("a design holds at most {MAX_FILES} files");
    DesignError::new(Code::TooManyFiles, message)
}
