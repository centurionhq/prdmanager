//! The arguments of a tool against its JSON Schema, refused with the words zod uses in Node. It knows
//! the keywords of `shared/agent-tools.json`, which is written from those zod schemas.

use serde_json::Value;

/// `Number.MAX_SAFE_INTEGER`: what zod's `int` holds.
const MAX_SAFE: f64 = 9_007_199_254_740_991.0;
/// How many issues a refusal names.
const SHOWN: usize = 4;

fn kind(value: Option<&Value>) -> &'static str {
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

fn expected(what: &str, value: Option<&Value>) -> String {
    format!("Invalid input: expected {what}, received {}", kind(value))
}

fn at(path: &str, key: &str) -> String {
    if path.is_empty() {
        key.to_owned()
    } else {
        format!("{path}.{key}")
    }
}

fn number(schema: &Value, value: f64) -> Option<String> {
    let integer = schema["type"] == "integer";
    if integer && value.fract() != 0.0 {
        return Some("Invalid input: expected int, received number".into());
    }
    if integer && value > MAX_SAFE {
        return Some(format!("Too big: expected int to be <={MAX_SAFE}"));
    }
    let bound = |key: &str| schema[key].as_f64();
    if let Some(min) = bound("exclusiveMinimum").filter(|min| value <= *min) {
        return Some(format!("Too small: expected number to be >{min}"));
    }
    if let Some(min) = bound("minimum").filter(|min| value < *min) {
        return Some(format!("Too small: expected number to be >={min}"));
    }
    let max = bound("maximum").filter(|max| value > *max)?;
    Some(format!("Too big: expected number to be <={max}"))
}

/// The `length` of a string or an array against its bounds.
fn size(schema: &Value, keys: [&str; 2], length: usize, what: &str, unit: &str) -> Option<String> {
    let length = length as u64;
    if let Some(min) = schema[keys[0]].as_u64().filter(|min| length < *min) {
        return Some(format!("Too small: expected {what} to have >={min} {unit}"));
    }
    let max = schema[keys[1]].as_u64().filter(|max| length > *max)?;
    Some(format!("Too big: expected {what} to have <={max} {unit}"))
}

/// The words of zod for a string its `pattern` refuses.
fn unmatched(schema: &Value, text: &str) -> Option<String> {
    let pattern = schema["pattern"].as_str()?;
    if regex::Regex::new(pattern).ok()?.is_match(text) {
        return None;
    }
    Some(if schema["format"] == "uuid" {
        "Invalid UUID".into()
    } else if pattern == r"^[^\x00-\x1f\x7f]+$" {
        "title must not contain control characters or newlines".into()
    } else {
        format!("Invalid string: must match pattern /{pattern}/")
    })
}

fn check(schema: &Value, value: Option<&Value>, path: &str, issues: &mut Vec<String>) {
    let mut issue = |message: String| {
        let path = if path.is_empty() { "(root)" } else { path };
        issues.push(format!("{path}: {message}"));
    };
    // A union told apart by a constant property, as the operations over an element are.
    if let Some(options) = schema["oneOf"].as_array() {
        let chosen = options.iter().find(|option| {
            let kind = value.and_then(|value| value["kind"].as_str());
            kind.is_some() && option["properties"]["kind"]["const"].as_str() == kind
        });
        match chosen {
            Some(option) => check(option, value, path, issues),
            None => issue("Invalid input".into()),
        }
        return;
    }
    if let Some(options) = schema["anyOf"].as_array() {
        let holds = options.iter().any(|option| {
            let mut found = Vec::new();
            check(option, value, path, &mut found);
            found.is_empty()
        });
        if !holds {
            issue("Invalid input".into());
        }
        return;
    }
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
    match (schema["type"].as_str().unwrap_or_default(), value) {
        ("string", Some(Value::String(text))) => {
            let length = text.encode_utf16().count();
            let keys = ["minLength", "maxLength"];
            if let Some(message) = size(schema, keys, length, "string", "characters") {
                issue(message);
            }
            if let Some(message) = unmatched(schema, text) {
                issue(message);
            }
        }
        ("integer" | "number", Some(Value::Number(found))) => {
            if let Some(message) = found.as_f64().and_then(|found| number(schema, found)) {
                issue(message);
            }
        }
        ("boolean", Some(Value::Bool(_))) => {}
        ("array", Some(Value::Array(items))) => {
            let keys = ["minItems", "maxItems"];
            if let Some(message) = size(schema, keys, items.len(), "array", "items") {
                issue(message);
            }
            for (index, item) in items.iter().enumerate() {
                let path = at(path, &index.to_string());
                check(&schema["items"], Some(item), &path, issues);
            }
        }
        ("object", Some(Value::Object(object))) => {
            if let Some(properties) = schema["properties"].as_object() {
                let required = schema["required"].as_array();
                for (name, property) in properties {
                    let found = object.get(name);
                    let needed = required.is_some_and(|all| all.iter().any(|one| one == name));
                    if found.is_some() || needed {
                        check(property, found, &at(path, name), issues);
                    }
                }
            } else {
                for (name, found) in object {
                    let each = &schema["additionalProperties"];
                    check(each, Some(found), &at(path, name), issues);
                }
            }
        }
        ("integer" | "number", _) => issue(expected("number", value)),
        ("object", _) if schema["properties"].is_null() => issue(expected("record", value)),
        (wanted, _) => issue(expected(wanted, value)),
    }
}

/// # Errors
/// What the model is told is wrong: the fields and what was expected, never the values it sent.
pub(crate) fn validate(schema: &Value, arguments: &Value) -> Result<(), String> {
    let mut issues = Vec::new();
    check(schema, Some(arguments), "", &mut issues);
    if issues.is_empty() {
        return Ok(());
    }
    issues.truncate(SHOWN);
    Err(format!(
        "tool arguments did not match the expected schema — {}. Fix them and call the tool again",
        issues.join("; ")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_what_node_refuses_with_its_words() {
        let shared: Value =
            serde_json::from_str(include_str!("../../shared/agent-tools.json")).unwrap();
        let tools = shared["tools"].as_array().unwrap();
        let cases: Value =
            serde_json::from_str(include_str!("../../shared/agent-cases.json")).unwrap();
        for case in cases["refused"].as_array().unwrap() {
            let tool = tools.iter().find(|t| t["name"] == case["tool"]).unwrap();
            let node: Value = serde_json::from_str(case["result"].as_str().unwrap()).unwrap();
            let ours = validate(&tool["parameters"], &case["arguments"]);
            assert_eq!(
                ours.unwrap_err(),
                node["error"]["message"].as_str().unwrap(),
                "{case}"
            );
        }
    }
}
