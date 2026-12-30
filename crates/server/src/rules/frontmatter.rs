//! The frontmatter block of a document, split off as `gray-matter` does it.

use super::frontmatter_hash::js_regex;
use super::frontmatter_js::js_trim;
use super::frontmatter_yaml::{load, Yaml};

/// The YAML of the opening block and the text after it; `None` when the content opens none.
///
/// # Errors
/// When the YAML cannot be read.
#[must_use]
pub fn read_frontmatter(content: &str) -> Option<Result<(Yaml, String), String>> {
    let normalized = content.replace("\r\n", "\n").replace('\r', "\n");
    let block = normalized.strip_prefix("---")?;
    if !block.starts_with('\n') {
        return None;
    }
    let (yaml, rest) = block.split_once("\n---").unwrap_or((block, ""));
    // A block with only comments is empty, not null.
    let comments = js_regex(r"(?m)^[{s}]*#[^\n]+");
    let data = if js_trim(&comments.replace_all(yaml, "")).is_empty() {
        Ok(Yaml::Map(Vec::new()))
    } else {
        load(yaml)
    };
    let body = rest.strip_prefix('\n').unwrap_or(rest).to_string();
    Some(data.map(|data| (data, body)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_the_block_off() {
        let (data, body) = read_frontmatter("---\r\nid: A\r\n---\r\n\r\ntext\r\n")
            .unwrap()
            .unwrap();
        assert_eq!(data.get("id").and_then(Yaml::as_str), Some("A"));
        assert_eq!(body, "\ntext\n");
        assert!(read_frontmatter("# Title\n").is_none());
        assert!(read_frontmatter("----\n").is_none());
        let empty = read_frontmatter("---\n# c\n---\n").unwrap().unwrap().0;
        assert_eq!(empty, Yaml::Map(Vec::new()));
        assert!(read_frontmatter("---\ntype: [BC\n---\n").unwrap().is_err());
    }
}
