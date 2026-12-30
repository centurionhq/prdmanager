//! `setFrontmatterFields` of `packages/core/src/parser/frontmatter-edit.ts`: rewrites the given
//! top-level keys and keeps every other line.

use serde_json::{Map, Value};

use super::frontmatter_js::{is_js_space, js_entries, js_trim, stringify};

/// The key of a top-level `key:` line, plain or quoted; `None` for any other line.
fn top_level_key(line: &str) -> Option<&str> {
    let is_word = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    let (key, rest) = match line.chars().next()? {
        quote @ ('"' | '\'') => line[1..].split_once(quote)?,
        first if first.is_ascii_alphabetic() || first == '_' => {
            line.split_at(line.find(|c| !is_word(c)).unwrap_or(line.len()))
        }
        _ => return None,
    };
    rest.trim_start_matches(is_js_space)
        .starts_with(':')
        .then_some(key)
}

/// Where the block of the key at `start` ends: blank lines belong to it only if more of it follows.
fn block_end(lines: &[String], start: usize) -> usize {
    let mut end = start + 1;
    for (position, line) in lines.iter().enumerate().skip(start + 1) {
        if js_trim(line).is_empty() {
            continue;
        }
        if top_level_key(line).is_some() {
            break;
        }
        end = position + 1;
    }
    end
}

/// The opening block of a document: its YAML, what closes it (`"\n"` or nothing) and the rest.
fn split_block(text: &str) -> Option<(&str, &str, &str)> {
    let inner = text.strip_prefix("---\n")?;
    inner.match_indices("\n---").find_map(|(position, close)| {
        let after = &inner[position + close.len()..];
        let (newline, rest) = match after.strip_prefix('\n') {
            Some(rest) => ("\n", rest),
            None if after.is_empty() => ("", ""),
            None => return None,
        };
        Some((&inner[..position], newline, rest))
    })
}

/// The content with those keys set, in place when they exist and at the end of the block when not.
///
/// # Errors
/// Without a frontmatter block, or on a key that is not `[a-z_][a-z0-9_]*`.
pub fn set_frontmatter_fields(
    content: &str,
    fields: &Map<String, Value>,
) -> Result<String, String> {
    let normalized = content.replace("\r\n", "\n").replace('\r', "\n");
    let (block, newline, rest) =
        split_block(&normalized).ok_or("document has no frontmatter block")?;
    let mut lines: Vec<String> = block.split('\n').map(str::to_string).collect();
    for (key, value) in js_entries(fields.iter()) {
        let valid = key.starts_with(|c: char| c.is_ascii_lowercase() || c == '_')
            && key
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_');
        if !valid {
            return Err(format!("invalid frontmatter key: {key}"));
        }
        let rendered = format!("{key}: {}", stringify(value));
        match lines
            .iter()
            .position(|line| top_level_key(line) == Some(key))
        {
            Some(start) => {
                let end = block_end(&lines, start);
                lines.splice(start..end, [rendered]);
            }
            None => lines.push(rendered),
        }
    }
    Ok(format!("---\n{}\n---{newline}{rest}", lines.join("\n")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn sets_fields_as_node_does() {
        let cases: Value = serde_json::from_str(include_str!("../../shared/cases.json")).unwrap();
        for case in cases["setFields"].as_array().unwrap() {
            let content = case["content"].as_str().unwrap();
            let fields = case["fields"].as_object().unwrap();
            assert_eq!(
                set_frontmatter_fields(content, fields).unwrap(),
                case["result"]
            );
        }
    }

    #[test]
    fn needs_a_block_and_a_plain_key() {
        let status = json!({"status": "done"});
        let status = status.as_object().unwrap();
        assert!(set_frontmatter_fields("---\n---\n", status).is_err());
        let bad = json!({"a-b": 1});
        assert_eq!(
            set_frontmatter_fields("---\nid: x\n---", bad.as_object().unwrap()).unwrap_err(),
            "invalid frontmatter key: a-b"
        );
    }
}
