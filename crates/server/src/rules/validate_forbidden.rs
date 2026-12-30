//! The fields a draft may not set (`authoring/forbidden-fields.ts`).

use serde_json::{Map, Value};

use super::frontmatter_js::{js_entries, stringify};
use super::validate_data::RULES;
use super::validate_issue::ValidationIssue;

fn is_terminal(status: &str) -> bool {
    RULES.forbidden_terminal_status.iter().any(|s| s == status)
}

fn refusal(field: &str, message: String) -> ValidationIssue {
    ValidationIssue::error("forbidden_field", message).on(field)
}

fn terminal_status(status: &str) -> ValidationIssue {
    refusal(
        "status",
        format!("status \"{status}\" is lifecycle-managed and cannot be set from a draft"),
    )
}

/// The fields of a draft that only the lifecycle writes.
#[must_use]
pub fn forbidden_field_issues(fields: &Map<String, Value>) -> Vec<ValidationIssue> {
    let mut issues = Vec::new();
    for (key, value) in js_entries(fields.iter()) {
        if RULES.forbidden_static_fields.contains(key) {
            let message = format!("\"{key}\" cannot be set from a draft; it is lifecycle-managed");
            issues.push(refusal(key, message));
        } else if let Some(status) = value.as_str().filter(|s| key == "status" && is_terminal(s)) {
            issues.push(terminal_status(status));
        }
    }
    issues
}

/// The same check over the frontmatter that was parsed back from the rendered document, against the
/// one it started from.
pub(crate) fn injection_issues(
    rendered: &Map<String, Value>,
    base: Option<&Map<String, Value>>,
) -> Vec<ValidationIssue> {
    let changed = |key: &str| {
        rendered.get(key).map(stringify) != base.and_then(|b| b.get(key)).map(stringify)
    };
    let mut issues: Vec<_> = RULES
        .forbidden_static_fields
        .iter()
        // `id` and `type` are always assigned anew, never changed by the draft.
        .filter(|key| *key != "id" && *key != "type" && changed(key))
        .map(|key| {
            let message =
                format!("\"{key}\" cannot be changed from a draft; it is lifecycle-managed");
            refusal(key, message)
        })
        .collect();
    let status = rendered.get("status").and_then(Value::as_str);
    if let Some(status) = status.filter(|s| is_terminal(s) && changed("status")) {
        issues.push(terminal_status(status));
    }
    issues
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_the_fields_node_refuses() {
        let cases: Value = serde_json::from_str(include_str!("../../shared/cases.json")).unwrap();
        for case in cases["forbiddenFields"].as_array().unwrap() {
            let issues = forbidden_field_issues(case["fields"].as_object().unwrap());
            assert_eq!(serde_json::json!(issues), case["issues"]);
        }
    }
}
