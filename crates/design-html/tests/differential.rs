//! The library against what the TypeScript of the product answered to the same screens, recorded while both existed
//! (WO-1367): each line of `fixtures/recorded.jsonl` is a request and its answer. The sanitizer is a security
//! barrier, so a change of behaviour must be seen and agreed to.

use std::io::Write;
use std::process::{Command, Stdio};

use serde_json::Value;

/// The ids a replacement makes are random: each one that `source` does not have reads the same.
fn new_ids(source: &str, html: &str) -> String {
    let mut parts = html.split("cn-");
    let mut out = parts.next().unwrap_or_default().to_owned();
    for part in parts {
        match part.get(..12) {
            Some(id) if id.bytes().all(|b| b.is_ascii_hexdigit()) => {
                if source.contains(&format!("cn-{id}")) {
                    out.push_str("cn-");
                    out.push_str(part);
                } else {
                    out.push_str("cn-new");
                    out.push_str(&part[12..]);
                }
            }
            _ => {
                out.push_str("cn-");
                out.push_str(part);
            }
        }
    }
    out
}

/// The record went through JavaScript, which writes `3.0` as `3`.
fn same_numbers(value: &mut Value) {
    match value {
        Value::Number(number) => *value = number.as_f64().into(),
        Value::Array(values) => values.iter_mut().for_each(same_numbers),
        Value::Object(entries) => entries.values_mut().for_each(same_numbers),
        _ => {}
    }
}

fn normalised(request: &Value, mut answer: Value) -> Value {
    same_numbers(&mut answer);
    if let Some(patches) = answer["patches"].as_array_mut() {
        for (at, patch) in patches.iter_mut().enumerate() {
            let source = request["patches"][at]["source"]
                .as_str()
                .unwrap_or_default();
            if let Some(html) = patch["html"].as_str() {
                patch["html"] = new_ids(source, html).into();
            }
        }
    }
    answer
}

#[test]
fn gives_what_node_gave() {
    // `cargo test` builds the examples into `target/<profile>/examples`, above the test binary; how far
    // above depends on the version of cargo.
    let test = std::env::current_exe().expect("the path of this test");
    let harness = test
        .ancestors()
        .map(|directory| directory.join("examples/differential"))
        .find(|candidate| candidate.is_file())
        .expect("the example `differential`, built with the tests");
    let recorded: Vec<(Value, Value)> = include_str!("fixtures/recorded.jsonl")
        .lines()
        .map(|line| serde_json::from_str(line).expect("a recorded pair"))
        .collect();
    let mut child = Command::new(harness)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("the harness runs");
    let mut input = child.stdin.take().expect("piped");
    let requests: String = recorded
        .iter()
        .map(|(request, _)| request.to_string() + "\n")
        .collect();
    let writer = std::thread::spawn(move || input.write_all(requests.as_bytes()));
    let run = child.wait_with_output().expect("the harness ends");
    writer
        .join()
        .expect("the writer")
        .expect("all requests read");
    assert!(run.status.success());
    let answers: Vec<&str> = std::str::from_utf8(&run.stdout)
        .expect("text")
        .lines()
        .collect();
    assert_eq!(answers.len(), recorded.len());
    for (at, ((request, expected), answer)) in recorded.into_iter().zip(answers).enumerate() {
        let answer = serde_json::from_str(answer).expect("an answer");
        let (answer, expected) = (normalised(&request, answer), normalised(&request, expected));
        for (check, value) in expected.as_object().expect("the checks") {
            let name = request["name"].as_str().unwrap_or("css");
            assert_eq!(&answer[check], value, "{check} of line {} ({name})", at + 1);
        }
    }
}
