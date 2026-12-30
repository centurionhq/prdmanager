//! The Rust side of the differential: one JSON request per line in, one JSON answer per line out, for
//! `differential/diff.ts` to compare with Node. Not part of the library.

use std::collections::HashSet;
use std::io::{BufRead, Write};

use prdm_design_html::anchors::{Anchor, Reader};
use prdm_design_html::checks::PatchError;
use prdm_design_html::contrast::check_contrast;
use prdm_design_html::deck::{check_deck, read_deck, without_notes, Slide};
use prdm_design_html::dom::{Document, ROOT};
use prdm_design_html::element_css::{css_reaching, Subjects};
use prdm_design_html::ids::assign_ids_with;
use prdm_design_html::lint::{colors_in, lint_design, render_findings_for_model};
use prdm_design_html::parse::parse_document;
use prdm_design_html::patch::{apply_patch_with, locate_element, Patch};
use prdm_design_html::sanitize::{embedded_references, sanitize_html, sanitize_svg, Files};
use prdm_design_html::slides::{apply_operation, Operation};
use prdm_design_html::system::{is_token_value, TokenKind};
use prdm_design_html::tokens::{list_variables, replace_variables, Change, SourceFile};
use prdm_design_html::validate::validate_design;
use serde::de::DeserializeOwned;
use serde_json::{json, Value};

/// Byte offsets as the UTF-16 offsets parse5 gives, in one table per source.
struct Units(Vec<usize>);

impl Units {
    fn new(source: &str) -> Self {
        let mut table = vec![0; source.len() + 1];
        let mut units = 0;
        for (at, c) in source.char_indices() {
            table[at..at + c.len_utf8()].fill(units);
            units += c.len_utf16();
        }
        table[source.len()] = units;
        Units(table)
    }

    fn at(&self, offset: usize) -> usize {
        self.0[offset.min(self.0.len() - 1)]
    }

    fn pair(&self, start: usize, end: usize) -> Value {
        json!([self.at(start), self.at(end)])
    }
}

/// What the product reads of a parsed tree: names, attributes, text and where each is written.
fn dump(document: &Document, units: &Units, at: usize, out: &mut Vec<Value>, depth: usize) {
    let node = &document.nodes[at];
    if let Some(element) = document.element(at) {
        let attrs: Vec<Value> = element
            .attrs
            .iter()
            .map(|a| json!([a.prefix, a.name, a.value]))
            .collect();
        let loc = node.loc.as_ref().map(|l| {
            let mut written = l.attrs.clone();
            written.sort();
            json!([
                units.pair(l.start, l.start_end),
                l.end_tag.map(|(s, e)| units.pair(s, e)),
                units.at(l.end),
                written
                    .iter()
                    .map(|(n, (s, e))| json!([n, units.pair(*s, *e)]))
                    .collect::<Vec<_>>(),
            ])
        });
        out.push(json!([depth, element.ns, element.tag, attrs, loc]));
    } else if let Some(value) = document.text(at) {
        let loc = node.loc.as_ref().map(|l| units.pair(l.start, l.end));
        out.push(json!([depth, "#text", value, loc]));
    }
    for &child in &node.children {
        dump(document, units, child, out, depth + 1);
    }
}

fn read<T: DeserializeOwned + Default>(value: &Value) -> T {
    serde_json::from_value(value.clone()).unwrap_or_default()
}

fn outcome(result: Result<String, PatchError>) -> Value {
    match result {
        Ok(html) => json!({ "html": html }),
        Err(error) => json!({ "code": error.code.as_str(), "message": error.message }),
    }
}

fn slide(slide: &Slide, units: &Units) -> Value {
    json!({ "id": slide.id, "title": slide.title, "notes": slide.notes,
        "start": units.at(slide.start), "end": units.at(slide.end) })
}

fn patches(request: &Value, source: &str, create: &mut dyn FnMut() -> String) -> Vec<Value> {
    let asked: Vec<Value> = read(&request["patches"]);
    asked
        .iter()
        .map(|asked| {
            let source = asked["source"].as_str().unwrap_or(source);
            match serde_json::from_value::<Patch>(asked["patch"].clone()) {
                Ok(patch) => outcome(apply_patch_with(source, &patch, create)),
                Err(error) => json!({ "unreadable": error.to_string() }),
            }
        })
        .collect()
}

fn deck(request: &Value, source: &str) -> Value {
    let units = Units::new(source);
    let read_slides = read_deck(source)
        .ok()
        .map(|slides| slides.iter().map(|s| slide(s, &units)).collect::<Vec<_>>());
    let issues = check_deck(source).ok().map(|issues| {
        issues
            .iter()
            .map(|i| json!({ "code": i.code(), "message": i.message() }))
            .collect::<Vec<_>>()
    });
    let operations: Vec<Value> = read(&request["operations"]);
    let operations: Vec<Value> = operations
        .iter()
        .map(|asked| {
            let Ok(operation) = serde_json::from_value::<Operation>(asked.clone()) else {
                return json!({ "unreadable": true });
            };
            match apply_operation(source, &operation) {
                Ok(change) => json!({ "source": change.source, "slide": {
                    "id": change.slide.id, "title": change.slide.title,
                    "notes": change.slide.notes, "number": change.number } }),
                Err(error) => json!({ "code": error.code.as_str(), "message": error.message }),
            }
        })
        .collect();
    json!({ "read": read_slides, "check": issues, "withoutNotes": without_notes(source).ok(), "operations": operations })
}

/// The text functions that work over the files of a design.
fn design(request: &Value) -> Value {
    let files: Vec<SourceFile> = read(&request["files"]);
    let listed = list_variables(&files);
    let listed = json!({
        "variables": listed.variables.iter().map(|v| json!({ "name": v.name, "values": v.values, "screens": v.screens })).collect::<Vec<_>>(),
        "omitted": listed.omitted,
    });
    let changes: Vec<Change> = read(&request["changes"]);
    let replaced = if changes.is_empty() {
        Value::Null
    } else {
        match replace_variables(&files, &changes) {
            Ok(r) => json!({
                "files": r.files.iter().map(|f| json!({ "path": f.path, "content": f.content })).collect::<Vec<_>>(),
                "variables": r.variables.iter().map(|v| json!({ "name": v.name, "value": v.value, "previous": v.previous })).collect::<Vec<_>>(),
                "literals": r.literals.iter().map(|(value, count)| json!({ "value": value, "count": count })).collect::<Vec<_>>(),
                "screens": r.screens,
            }),
            Err(error) => json!({ "code": error.code.as_str(), "message": error.message }),
        }
    };
    let pairs: Vec<(&str, &str)> = files
        .iter()
        .map(|f| (f.path.as_str(), f.content.as_str()))
        .collect();
    let allowed: Vec<String> = read(&request["allowed"]);
    let findings = lint_design(&pairs, &allowed);
    let lint: Vec<Value> = findings
        .iter()
        .map(|f| {
            json!({ "severity": f.severity.as_str(), "id": f.id, "path": f.path,
                "message": f.message, "fix": f.fix, "snippet": f.snippet })
        })
        .collect();
    let subjects = Subjects {
        tags: read::<HashSet<String>>(&request["subjects"]["tags"]),
        classes: read::<HashSet<String>>(&request["subjects"]["classes"]),
        ids: read::<HashSet<String>>(&request["subjects"]["ids"]),
    };
    let sheets: Vec<String> = files.iter().map(|f| f.content.clone()).collect();
    let validated: Vec<Value> = validate_design(&pairs, false)
        .iter()
        .map(|i| json!({ "path": i.path, "code": i.code, "message": i.message }))
        .collect();
    let values: Vec<String> = read(&request["values"]);
    let token_values: Vec<Vec<bool>> = values
        .iter()
        .map(|value| {
            use TokenKind::{Color, Radius, Shadow, Spacing, Typography};
            [Color, Typography, Spacing, Radius, Shadow]
                .map(|kind| is_token_value(kind, value))
                .to_vec()
        })
        .collect();
    json!({
        "validated": validated,
        "contrast": check_contrast(&pairs),
        "tokenValues": token_values,
        "listed": listed,
        "replaced": replaced,
        "lint": lint,
        "rendered": render_findings_for_model(&findings),
        "colors": sheets.iter().map(|s| colors_in(s)).collect::<Vec<_>>(),
        "reaching": css_reaching(&sheets, &subjects),
    })
}

fn screen(request: &Value) -> Value {
    let source = request["source"].as_str().unwrap_or("");
    let path = request["path"].as_str().unwrap_or("index.html");
    let resources: Files = read(&request["resources"]);
    let images: Files = read(&request["images"]);
    // For the timings: only what serving a screen does.
    if request["bench"] == true {
        return json!({ "sanitized": sanitize_html(source, path, &resources, &images) });
    }
    // Numbered instead of random, as the Node side does; a replacement's apart, so as not to repeat one of those.
    let mut counter = 0u64;
    let mut numbered = |prefix: u64| {
        counter += 1;
        format!("cn-{:012x}", prefix + counter)
    };
    let tree = parse_document(source).ok().map(|document| {
        let mut out = Vec::new();
        dump(&document, &Units::new(source), ROOT, &mut out, 0);
        out
    });
    let assigned = assign_ids_with(source, request["previous"].as_str(), &mut || numbered(0)).ok();
    let locate = request["locate"].as_str().map(|id| {
        outcome(locate_element(assigned.as_ref().map_or(source, |a| &a.html), id).map(|l| l.html))
    });
    let anchored = request["anchored"].as_str().unwrap_or("");
    let reader = Reader::new(Some(anchored.to_owned()));
    let asked: Vec<Value> = read(&request["anchors"]);
    let anchors: Vec<_> = asked
        .iter()
        .map(|a| {
            reader.snapshot(Anchor {
                element_id: a["elementId"].as_str(),
                slide_id: a["slideId"].as_str(),
            })
        })
        .collect();
    json!({
        "anchors": anchors,
        "tree": tree,
        "ids": assigned.as_ref().map(|a| json!({ "html": a.html, "lost": a.lost })),
        "sanitized": sanitize_html(source, path, &resources, &images),
        "svg": sanitize_svg(source),
        "embedded": embedded_references(source, path),
        "patches": patches(request, source, &mut || numbered(0xf000_0000_0000)),
        "locate": locate,
        "deck": deck(request, source),
    })
}

fn main() {
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let request: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
        let started = std::time::Instant::now();
        let mut reply = std::panic::catch_unwind(|| {
            if request["files"].is_array() {
                design(&request)
            } else {
                screen(&request)
            }
        })
        .unwrap_or_else(|_| json!({ "panic": true }));
        reply["micros"] = json!(u64::try_from(started.elapsed().as_micros()).unwrap_or(u64::MAX));
        if writeln!(stdout, "{reply}")
            .and_then(|()| stdout.flush())
            .is_err()
        {
            break;
        }
    }
}
