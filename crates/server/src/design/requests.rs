//! What the bodies of the design routes may be: the zod schemas of `@prdm/contracts`, with their limits.
//! `None` is a body this does not take; the route then leaves the request to Node, which refuses it in its
//! own words. So these may be stricter than Node's, never looser.

use std::{collections::HashSet, sync::LazyLock};

use prdm_design_html::{checks::is_style_value, patch::Patch, slides::Operation, tokens::Change};
use regex::Regex;
use serde_json::{Map, Value};

const MAX_OPERATIONS: usize = 50;
const MAX_TEXT: usize = 100_000;
const MAX_URL: usize = 1024 * 1024;
const MAX_VALUE: usize = 2_000;
const MAX_NAME: usize = 100;
const MAX_ENTRIES: usize = 50;
const MAX_REPLACE_HTML: usize = 40_000;
const MAX_RUNS: usize = 500;
const MAX_CHANGES: usize = 20;
const MAX_COMMENT: usize = 4_000;

macro_rules! pattern {
    ($name:ident, $source:literal) => {
        static $name: LazyLock<Option<Regex>> = LazyLock::new(|| Regex::new($source).ok());
    };
}

pattern!(ELEMENT_ID, r"\A[A-Za-z0-9_-]{1,64}\z");
pattern!(DOCUMENT_ID, r"\A[A-Z]{2,3}-[0-9]{3,9}\z");
pattern!(SLIDE_ID, r"\A[A-Za-z][A-Za-z0-9_-]{0,63}\z");
pattern!(VARIABLE_NAME, r"\A--[A-Za-z0-9_-]{1,64}\z");
pattern!(INSIDE_HREF, r"\A[^/\x00- \\:][^\x00- \\:]*\z");

fn is(pattern: &LazyLock<Option<Regex>>, value: &str) -> bool {
    pattern.as_ref().is_some_and(|p| p.is_match(value))
}

/// The id of a document, like `PRD-001`.
pub(super) fn is_document_id(value: &str) -> bool {
    is(&DOCUMENT_ID, value)
}

/// `z.strictObject`: all of `required`, any of `optional`, nothing else.
pub(super) fn object<'v>(
    value: &'v Value,
    required: &[&str],
    optional: &[&str],
) -> Option<&'v Map<String, Value>> {
    let object = value.as_object()?;
    let known = |key: &String| required.contains(&key.as_str()) || optional.contains(&key.as_str());
    (object.keys().all(known) && required.iter().all(|key| object.contains_key(*key)))
        .then_some(object)
}

/// A string of `min..=max` UTF-16 units, as JavaScript counts them.
pub(super) fn text(value: &Value, min: usize, max: usize) -> Option<&str> {
    let value = value.as_str()?;
    (min..=max)
        .contains(&value.encode_utf16().count())
        .then_some(value)
}

/// An integer of at least `min` that fits the database.
pub(super) fn integer(value: &Value, min: i32) -> Option<i32> {
    i32::try_from(value.as_i64()?).ok().filter(|n| *n >= min)
}

/// `designPathSchema` of a screen.
pub(super) fn screen(value: &Value) -> Option<&str> {
    value
        .as_str()
        .filter(|path| super::limits::is_design_path(path))
        .filter(|path| {
            path.rsplit_once('.')
                .is_some_and(|(_, extension)| extension == "html")
        })
}

pub(super) fn element_id(value: &Value) -> Option<&str> {
    value.as_str().filter(|id| is(&ELEMENT_ID, id))
}

/// A record of up to fifty names, each with a value `accepts` takes.
fn entries(value: &Value, accepts: impl Fn(&Value) -> bool) -> bool {
    value.as_object().is_some_and(|record| {
        record.len() <= MAX_ENTRIES
            && record.iter().all(|(name, value)| {
                (1..=MAX_NAME).contains(&name.encode_utf16().count()) && accepts(value)
            })
    })
}

fn runs(value: &Value) -> bool {
    let Some(runs) = value.as_array() else {
        return false;
    };
    let mut total = 0;
    let each = runs.iter().all(|run| {
        let Some(run) = object(
            run,
            &["text"],
            &["bold", "italic", "underline", "color", "href"],
        ) else {
            return false;
        };
        let Some(written) = text(&run["text"], 1, MAX_TEXT).filter(|t| !t.contains('\0')) else {
            return false;
        };
        total += written.encode_utf16().count();
        ["bold", "italic", "underline"]
            .iter()
            .all(|flag| run.get(*flag).is_none_or(Value::is_boolean))
            && run
                .get("color")
                .is_none_or(|color| text(color, 1, 200).is_some_and(is_style_value))
            && run.get("href").is_none_or(|href| {
                text(href, 0, MAX_VALUE).is_some_and(|href| is(&INSIDE_HREF, href))
            })
    });
    each && (1..=MAX_RUNS).contains(&runs.len()) && total <= MAX_TEXT
}

fn operation(value: &Value) -> Option<(Patch, &str)> {
    let kind = value.get("kind")?.as_str()?;
    let (required, optional): (&[&str], &[&str]) = match kind {
        "set-text" => (&["value"], &[]),
        "set-link" => (&["href"], &["text"]),
        "set-image" => (&["src", "alt"], &[]),
        "set-style" => (&["styles"], &[]),
        "set-attributes" => (&["attributes"], &[]),
        "remove" => (&[], &[]),
        "move" => (&["targetId", "position"], &[]),
        "replace-element" => (&["html"], &[]),
        "set-rich-text" => (&["runs"], &[]),
        "set-block" => (&["block"], &[]),
        _ => return None,
    };
    let required: Vec<&str> = ["kind", "id"].iter().chain(required).copied().collect();
    let fields = object(value, &required, optional)?;
    element_id(&fields["id"])?;
    let fits = fields.iter().all(|(key, value)| match key.as_str() {
        "value" | "text" => text(value, 0, MAX_TEXT).is_some(),
        "href" | "src" => text(value, 0, MAX_URL).is_some(),
        "alt" => text(value, 0, MAX_VALUE).is_some(),
        "styles" => entries(value, |v| text(v, 0, MAX_VALUE).is_some()),
        "attributes" => entries(value, |v| v.is_null() || text(v, 0, MAX_VALUE).is_some()),
        "targetId" => element_id(value).is_some(),
        "html" => text(value, 1, MAX_REPLACE_HTML).is_some(),
        "runs" => runs(value),
        "block" => matches!(
            value.as_str(),
            Some("p" | "h1" | "h2" | "h3" | "h4" | "ul" | "ol")
        ),
        _ => true,
    });
    let patch = fits.then(|| serde_json::from_value(value.clone()).ok())??;
    Some((patch, kind))
}

/// `designEditRequestSchema`.
pub(super) struct Edit {
    pub path: String,
    pub expected_version: i32,
    pub operations: Vec<Patch>,
    /// What the revision says was done.
    pub summary: String,
}

pub(super) fn edit(body: &Value) -> Option<Edit> {
    let body = object(body, &["path", "expectedVersion", "operations"], &[])?;
    let asked = body["operations"].as_array()?;
    if !(1..=MAX_OPERATIONS).contains(&asked.len()) {
        return None;
    }
    let mut operations = Vec::with_capacity(asked.len());
    let mut kinds: Vec<&str> = Vec::new();
    for value in asked {
        let (patch, kind) = operation(value)?;
        operations.push(patch);
        if !kinds.contains(&kind) {
            kinds.push(kind);
        }
    }
    Some(Edit {
        path: screen(&body["path"])?.to_owned(),
        expected_version: integer(&body["expectedVersion"], 1)?,
        operations,
        summary: format!("manual edit: {}", kinds.join(", ")),
    })
}

/// `deckEditRequestSchema`: the revision, the operation and its kind.
pub(super) fn slides(body: &Value) -> Option<(i32, Operation, &str)> {
    let body = object(body, &["expectedRevision", "operation"], &[])?;
    let asked = &body["operation"];
    let kind = asked.get("kind")?.as_str()?;
    let extra: &[&str] = match kind {
        "move" => &["kind", "slideId", "to"],
        "duplicate" | "delete" => &["kind", "slideId"],
        _ => return None,
    };
    let fields = object(asked, extra, &[])?;
    fields["slideId"].as_str().filter(|id| is(&SLIDE_ID, id))?;
    if kind == "move" {
        integer(&fields["to"], 1).filter(|to| *to <= 100)?;
    }
    let operation = serde_json::from_value(asked.clone()).ok()?;
    Some((integer(&body["expectedRevision"], 1)?, operation, kind))
}

/// `designStepRequestSchema`, and the body of a restore.
pub(super) fn step(body: &Value) -> Option<i32> {
    let body = object(body, &["expectedRevision"], &[])?;
    integer(&body["expectedRevision"], 0)
}

/// `designTweakRequestSchema`.
pub(super) fn tweaks(body: &Value) -> Option<(i32, Vec<Change>)> {
    let body = object(body, &["expectedRevision", "changes"], &[])?;
    let asked = body["changes"].as_array()?;
    if !(1..=MAX_CHANGES).contains(&asked.len()) {
        return None;
    }
    let mut names = HashSet::new();
    let changes = asked
        .iter()
        .map(|change| {
            let change = object(change, &["name", "value"], &[])?;
            let name = change["name"].as_str()?;
            (is(&VARIABLE_NAME, name) && names.insert(name)).then_some(())?;
            Some(Change {
                name: name.to_owned(),
                value: text(&change["value"], 1, 200)?.to_owned(),
            })
        })
        .collect::<Option<Vec<_>>>()?;
    Some((integer(&body["expectedRevision"], 0)?, changes))
}

/// `designLockTargetSchema`: the screen and the element.
pub(super) fn lock_target(body: &Value) -> Option<(&str, &str)> {
    let body = object(body, &["path", "elementId"], &[])?;
    Some((screen(&body["path"])?, element_id(&body["elementId"])?))
}

/// `createDesignCommentSchema`.
pub(super) struct NewComment<'v> {
    pub path: &'v str,
    pub anchor: &'v Value,
    pub body: &'v str,
}

fn anchor(value: &Value) -> Option<&Value> {
    let (required, optional): (&[&str], &[&str]) = match value.get("type")?.as_str()? {
        "element" => (&["type", "elementId"], &[]),
        "point" => (&["type", "x", "y"], &["elementId", "slideId"]),
        "area" => (
            &["type", "x", "y", "width", "height"],
            &["elementId", "slideId"],
        ),
        _ => return None,
    };
    let fields = object(value, required, optional)?;
    let fits = fields.iter().all(|(key, value)| match key.as_str() {
        "x" | "y" | "width" | "height" => value.as_f64().is_some_and(|n| (0.0..=1.0).contains(&n)),
        "elementId" => element_id(value).is_some(),
        "slideId" => value.as_str().is_some_and(|id| is(&SLIDE_ID, id)),
        _ => true,
    });
    fits.then_some(value)
}

/// `String#trim`.
pub(super) fn trimmed(value: &str) -> &str {
    value.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}')
}

pub(super) fn comment(body: &Value) -> Option<NewComment<'_>> {
    let body = object(body, &["path", "anchor", "body"], &[])?;
    let written = trimmed(body["body"].as_str()?);
    let length = written.encode_utf16().count();
    // Postgres cannot hold a NUL.
    ((1..=MAX_COMMENT).contains(&length) && !written.contains('\0')).then_some(())?;
    Some(NewComment {
        path: screen(&body["path"])?,
        anchor: anchor(&body["anchor"])?,
        body: written,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn edits(operation: &Value) -> bool {
        edit(&json!({ "path": "index.html", "expectedVersion": 1, "operations": [operation] }))
            .is_some()
    }

    #[test]
    fn an_edit_keeps_the_limits_of_the_request() {
        assert!(edits(
            &json!({ "kind": "set-text", "id": "a", "value": "x" })
        ));
        assert!(edits(
            &json!({ "kind": "move", "id": "a", "targetId": "b", "position": "inside" })
        ));
        for refused in [
            json!({ "kind": "set-text", "id": "a b", "value": "x" }),
            json!({ "kind": "set-text", "id": "a", "value": "x".repeat(MAX_TEXT + 1) }),
            json!({ "kind": "set-text", "id": "a", "value": "x", "other": 1 }),
            json!({ "kind": "set-link", "id": "a", "href": "#", "text": null }),
            json!({ "kind": "replace-element", "id": "a", "html": "" }),
            json!({ "kind": "set-rich-text", "id": "a", "runs": [{ "text": "x", "href": "/x" }] }),
            json!({ "kind": "set-rich-text", "id": "a", "runs": [{ "text": "x", "color": "url(x)" }] }),
            json!({ "kind": "set-block", "id": "a", "block": "h5" }),
        ] {
            assert!(!edits(&refused), "{refused}");
        }
        let many: Vec<Value> = (0..=MAX_OPERATIONS)
            .map(|_| json!({ "kind": "remove", "id": "a" }))
            .collect();
        let body = json!({ "path": "index.html", "expectedVersion": 1, "operations": many });
        assert!(edit(&body).is_none());
    }

    #[test]
    fn comments_changes_and_slides_are_held_to_their_schemas() {
        let body =
            |anchor: Value, text: &str| json!({ "path": "a.html", "anchor": anchor, "body": text });
        let point = json!({ "type": "point", "x": 0.5, "y": 1 });
        assert_eq!(
            comment(&body(point.clone(), " hola ")).unwrap().body,
            "hola"
        );
        assert!(comment(&body(point, "  ")).is_none());
        assert!(comment(&body(json!({ "type": "point", "x": 2, "y": 0 }), "a")).is_none());
        let change = json!({ "name": "--a", "value": "red" });
        assert!(tweaks(&json!({ "expectedRevision": 0, "changes": [change] })).is_some());
        assert!(tweaks(&json!({ "expectedRevision": 0, "changes": [change, change] })).is_none());
        let operation = json!({ "kind": "move", "slideId": "s", "to": 101 });
        assert!(slides(&json!({ "expectedRevision": 1, "operation": operation })).is_none());
    }
}
