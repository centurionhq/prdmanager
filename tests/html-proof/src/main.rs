//! One JSON request per line in, one JSON answer per line out, for `diff.ts` to compare with Node.

mod dom;
mod edit;
mod parse;
mod replace;
mod sanitize;
mod serialize;

use std::collections::HashMap;
use std::io::{BufRead, Write};

use serde_json::{json, Value};

use dom::{Data, Dom};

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
    fn pair(&self, start: usize, end: usize) -> Value {
        json!([
            self.0[start.min(self.0.len() - 1)],
            self.0[end.min(self.0.len() - 1)]
        ])
    }
}

/// What the product reads of a parsed tree: names, attributes, text and where each is written.
fn dump(dom: &Dom, units: &Units, at: usize, out: &mut Vec<Value>, depth: usize) {
    let nodes = dom.nodes.borrow();
    let node = &nodes[at];
    match &node.data {
        Data::Element { name, attrs, .. } => {
            let attrs: Vec<Value> = attrs
                .iter()
                .map(|a| json!([a.prefix, a.name, a.value]))
                .collect();
            let loc = node.loc.as_ref().map(|l| {
                let mut written: Vec<&(String, (usize, usize))> = l.attrs.iter().collect();
                written.sort();
                json!([
                    units.pair(l.start, l.start_end),
                    l.end_tag.map(|(s, e)| units.pair(s, e)),
                    units.pair(l.end, l.end)[0],
                    written
                        .iter()
                        .map(|(n, (s, e))| json!([n, units.pair(*s, *e)]))
                        .collect::<Vec<_>>(),
                ])
            });
            out.push(json!([depth, &*name.ns, &*name.local, attrs, loc]));
        }
        Data::Text(value) => out.push(json!([
            depth,
            "#text",
            value,
            node.loc.as_ref().map(|l| units.pair(l.start, l.end))
        ])),
        _ => {}
    }
    for &child in &node.children {
        dump(dom, units, child, out, depth + 1);
    }
}

fn strings(value: &Value) -> HashMap<String, String> {
    value
        .as_object()
        .map(|o| {
            o.iter()
                .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned())))
                .collect()
        })
        .unwrap_or_default()
}

fn answer(request: &Value) -> Value {
    let source = request["source"].as_str().unwrap_or("");
    let path = request["path"].as_str().unwrap_or("index.html");
    let (resources, images) = (strings(&request["resources"]), strings(&request["images"]));
    let mut counter = 0u64;
    let mut create = || {
        counter += 1;
        format!("cn-{counter:012x}")
    };
    // For the timings: only what serving a screen does.
    if request["bench"] == true {
        return json!({ "sanitized": sanitize::sanitize_html(source, path, &resources, &images) });
    }
    let tree = parse::parse_document(source).ok().map(|dom| {
        let mut out = Vec::new();
        dump(&dom, &Units::new(source), 0, &mut out, 0);
        out
    });
    let assigned = edit::assign_ids(source, request["previous"].as_str(), &mut create).ok();
    let patches: Vec<Value> = request["patches"]
        .as_array()
        .map(|patches| {
            patches
                .iter()
                .map(|p| {
                    match edit::apply_patch(p["source"].as_str().unwrap_or(source), &p["patch"]) {
                        Ok(html) => json!({ "html": html }),
                        Err(code) => json!({ "code": code }),
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    json!({
        "tree": tree,
        "ids": assigned.map(|(html, lost)| json!({ "html": html, "lost": lost })),
        "sanitized": sanitize::sanitize_html(source, path, &resources, &images),
        "svg": sanitize::sanitize_svg(source),
        "patches": patches,
    })
}

fn main() {
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout().lock();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let request: Value = serde_json::from_str(&line).unwrap_or(Value::Null);
        let started = std::time::Instant::now();
        let mut reply = std::panic::catch_unwind(|| answer(&request))
            .unwrap_or_else(|_| json!({ "panic": true }));
        reply["micros"] = json!(started.elapsed().as_micros() as u64);
        if writeln!(stdout, "{reply}")
            .and_then(|()| stdout.flush())
            .is_err()
        {
            break;
        }
    }
}
