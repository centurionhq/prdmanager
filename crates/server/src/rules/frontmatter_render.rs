//! `renderDocument` of `packages/core/src/util/ids.ts`: JSON-encoded values, which are valid YAML.

use serde_json::{Map, Value};

use super::frontmatter_js::{js_entries, js_trim, stringify};

fn is_field_key(key: &str) -> bool {
    key.starts_with(|c: char| c.is_ascii_lowercase())
        && key
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

/// The document of these fields and body. Null fields are left out.
///
/// # Errors
/// On a key that is not a plain `snake_case` identifier: it could smuggle in another field.
pub fn render_document(fields: &Map<String, Value>, body: &str) -> Result<String, String> {
    let mut lines = Vec::new();
    for (key, value) in js_entries(fields.iter()) {
        if value.is_null() {
            continue;
        }
        if !is_field_key(key) {
            return Err(format!(
                "invalid frontmatter field key: {}",
                stringify(&Value::from(key.as_str()))
            ));
        }
        lines.push(format!("{key}: {}", stringify(value)));
    }
    Ok(format!(
        "---\n{}\n---\n\n{}\n",
        lines.join("\n"),
        js_trim(body)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_as_node_does() {
        let cases: Value = serde_json::from_str(include_str!("../../shared/cases.json")).unwrap();
        for case in cases["render"].as_array().unwrap() {
            let fields = case["fields"].as_object().unwrap();
            let body = case["body"].as_str().unwrap();
            assert_eq!(render_document(fields, body).unwrap(), case["rendered"]);
        }
    }

    #[test]
    fn refuses_a_key_that_is_not_an_identifier() {
        let fields = serde_json::json!({"tags: []\nstatus": "x"});
        assert_eq!(
            render_document(fields.as_object().unwrap(), "").unwrap_err(),
            "invalid frontmatter field key: \"tags: []\\nstatus\""
        );
    }
}
