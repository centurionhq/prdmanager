//! The headings each kind of document must carry (`domain/required-sections.ts`).

use std::collections::HashSet;

use super::frontmatter_js::js_trim;
use super::validate_data::RULES;

fn required(kind: &str) -> &'static [String] {
    RULES.required_sections.get(kind).map_or(&[], Vec::as_slice)
}

/// The required headings that no line of the body is.
#[must_use]
pub fn missing_sections(kind: &str, body: &str) -> Vec<&'static str> {
    let lines: HashSet<&str> = body.split('\n').map(js_trim).collect();
    required(kind)
        .iter()
        .map(String::as_str)
        .filter(|heading| !lines.contains(heading))
        .collect()
}

/// The required headings that are there with nothing under them.
#[must_use]
pub fn empty_sections(kind: &str, body: &str) -> Vec<&'static str> {
    let lines: Vec<&str> = body.split('\n').map(js_trim).collect();
    required(kind)
        .iter()
        .map(String::as_str)
        .filter(|heading| {
            lines
                .iter()
                .position(|line| line == heading)
                .is_some_and(|start| {
                    lines[start + 1..]
                        .iter()
                        .take_while(|line| {
                            !line.strip_prefix("##").is_some_and(|rest| {
                                rest.starts_with(super::frontmatter_js::is_js_space)
                            })
                        })
                        .all(|line| line.is_empty())
                })
        })
        .collect()
}

#[must_use]
pub fn missing_sections_message(id: &str, missing: &[&str]) -> String {
    format!(
        "{id} is missing required section(s): {}",
        missing.join(", ")
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn finds_the_sections_node_finds() {
        let cases: Value = serde_json::from_str(include_str!("../../shared/cases.json")).unwrap();
        for case in cases["sections"].as_array().unwrap() {
            let kind = case["kind"].as_str().unwrap();
            let body = case["body"].as_str().unwrap();
            assert_eq!(
                serde_json::json!(missing_sections(kind, body)),
                case["missing"]
            );
            assert_eq!(serde_json::json!(empty_sections(kind, body)), case["empty"]);
        }
        assert_eq!(
            missing_sections_message("BC-001", &["## Problema", "## Costo estimado"]),
            cases["missingSectionsMessage"]
        );
    }
}
