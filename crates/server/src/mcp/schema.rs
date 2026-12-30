//! The input of a tool against its JSON schema (`shared/mcp.json`), with the messages zod gives in the
//! SDK of Node. The schemas do not hold the custom messages or `trim`, which are named here.

use serde_json::{Map, Value};

use crate::{design::limits::is_design_path, rules::frontmatter_js::js_trim};

const DESIGN_PATH: &str = "a relative path of letters, digits, \"_\", \"-\" and \".\", ending in html, css, svg, md, json, txt";

/// Whether a tool of a project takes these arguments.
pub(super) fn holds(tool: &str, arguments: &Map<String, Value>) -> bool {
    let served = super::native::SHARED["project"]["tools/list"]["tools"].as_array();
    served
        .into_iter()
        .flatten()
        .find(|known| known["name"] == tool)
        .is_some_and(|known| check(tool, &known["inputSchema"], arguments).is_none())
}

/// `getParseErrorMessage` over every issue, in the order of the schema; `None` when the arguments hold.
pub(super) fn check(tool: &str, schema: &Value, arguments: &Map<String, Value>) -> Option<String> {
    let mut issues = Vec::new();
    let required = |name: &str| {
        schema["required"]
            .as_array()
            .is_some_and(|names| names.iter().any(|n| n == name))
    };
    for (name, property) in schema["properties"].as_object()? {
        let value = arguments.get(name);
        if value.is_none() && !required(name) {
            continue;
        }
        let trimmed = (name == "reason"
            && matches!(tool, "archive_work_order" | "sync_impacts_paths"))
            || (name == "title" && tool == "create_design");
        let value = value.map(|value| match value.as_str() {
            Some(text) if trimmed => Value::from(js_trim(text)),
            _ => value.clone(),
        });
        one(name, property, value.as_ref(), &mut issues);
        // `designPathSchema` is a refinement, which the JSON schema does not hold.
        let of_design = matches!(
            tool,
            "read_design_file" | "write_design_file" | "patch_design_file"
        );
        let path = value.as_ref().and_then(Value::as_str);
        if of_design && name == "path" && path.is_some_and(|path| !is_design_path(path)) {
            issues.push(format!("{DESIGN_PATH} at path"));
        }
    }
    if tool == "archive_work_order" {
        for issue in &mut issues {
            if issue.ends_with("characters at reason") && issue.starts_with("Too small") {
                "reason must not be empty at reason".clone_into(issue);
            }
        }
    }
    (!issues.is_empty()).then(|| issues.join("\n"))
}

fn received(value: Option<&Value>) -> &'static str {
    match value {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Number(_)) => "number",
        Some(Value::String(_)) => "string",
        Some(Value::Array(_)) => "array",
        Some(Value::Object(_)) => "object",
    }
}

#[allow(clippy::too_many_lines)] // one arm per type of the schemas
fn one(path: &str, schema: &Value, value: Option<&Value>, issues: &mut Vec<String>) {
    // `nullable()`.
    if let Some(of) = schema["anyOf"].as_array() {
        if value != Some(&Value::Null) {
            if let Some(inner) = of.iter().find(|s| s["type"] != "null") {
                one(path, inner, value, issues);
            }
        }
        return;
    }
    let mut issue = |message: String| issues.push(format!("{message} at {path}"));
    let expected = |kind: &str| {
        format!(
            "Invalid input: expected {kind}, received {}",
            received(value)
        )
    };
    if let Some(options) = schema["enum"].as_array() {
        if !value.is_some_and(|value| options.contains(value)) {
            let options: Vec<String> = options.iter().map(Value::to_string).collect();
            issue(format!(
                "Invalid option: expected one of {}",
                options.join("|")
            ));
        }
        return;
    }
    let bound = |name: &str| schema[name].as_i64();
    match schema["type"].as_str() {
        Some("string") => {
            let Some(text) = value.and_then(Value::as_str) else {
                return issue(expected("string"));
            };
            let length = i64::try_from(text.encode_utf16().count()).unwrap_or(i64::MAX);
            if schema["format"] == "uuid" {
                if !matches_pattern(schema, text) {
                    issue("Invalid UUID".to_owned());
                }
                return;
            }
            if let Some(min) = bound("minLength").filter(|min| length < *min) {
                issue(format!(
                    "Too small: expected string to have >={min} characters"
                ));
            }
            if let Some(max) = bound("maxLength").filter(|max| length > *max) {
                issue(format!(
                    "Too big: expected string to have <={max} characters"
                ));
            }
            if !matches_pattern(schema, text) {
                let pattern = schema["pattern"].as_str().unwrap_or_default();
                issue(if pattern.starts_with("^(MRD|") {
                    "invalid document id (expected e.g. PRD-001)".to_owned()
                } else if pattern == "^[0-9a-f]{7,40}$" {
                    "invalid commit sha".to_owned()
                } else {
                    format!("Invalid string: must match pattern /{pattern}/")
                });
            }
        }
        Some(kind @ ("integer" | "number")) => {
            let Some(number) = value.and_then(Value::as_f64) else {
                return issue(expected("number"));
            };
            if kind == "integer" && number.fract() != 0.0 {
                return issue("Invalid input: expected int, received number".to_owned());
            }
            #[allow(clippy::cast_precision_loss)] // the bounds of the schemas are small
            let limit = |name: &str| bound(name).map(|n| (n, n as f64));
            if let Some((min, _)) = limit("minimum").filter(|(_, min)| number < *min) {
                issue(format!("Too small: expected number to be >={min}"));
            }
            if let Some((min, _)) = limit("exclusiveMinimum").filter(|(_, min)| number <= *min) {
                issue(format!("Too small: expected number to be >{min}"));
            }
            if let Some((max, _)) = limit("maximum").filter(|(_, max)| number > *max) {
                issue(format!("Too big: expected number to be <={max}"));
            }
        }
        Some("boolean") if !value.is_some_and(Value::is_boolean) => issue(expected("boolean")),
        Some("array") => {
            let Some(items) = value.and_then(Value::as_array) else {
                return issue(expected("array"));
            };
            for (index, item) in items.iter().enumerate() {
                one(
                    &format!("{path}[{index}]"),
                    &schema["items"],
                    Some(item),
                    issues,
                );
            }
            let max = bound("maxItems")
                .filter(|max| usize::try_from(*max).is_ok_and(|max| items.len() > max));
            if let Some(max) = max {
                issues.push(format!(
                    "Too big: expected array to have <={max} items at {path}"
                ));
            }
        }
        Some("object") if !value.is_some_and(Value::is_object) => issue(expected("record")),
        _ => {}
    }
}

fn matches_pattern(schema: &Value, text: &str) -> bool {
    schema["pattern"].as_str().is_none_or(|pattern| {
        // `\d` of JavaScript is ASCII.
        regex::Regex::new(&pattern.replace(r"\d", "[0-9]")).is_ok_and(|p| p.is_match(text))
    })
}
