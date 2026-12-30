//! The drift port against `crates/server/shared/drift-cases.json`, generated from TypeScript.

use prdm_server::rules::{drift, drift_glob, drift_summary};
use serde::Deserialize;
use serde_json::Value;

fn cases() -> Value {
    serde_json::from_str(include_str!("../shared/drift-cases.json")).unwrap()
}

fn read<T: for<'a> Deserialize<'a>>(value: &Value) -> T {
    T::deserialize(value).unwrap()
}

#[test]
fn globs_match_what_picomatch_matches() {
    let cases = cases();
    let paths: Vec<String> = read(&cases["paths"]);
    let mut wrong = Vec::new();
    for case in cases["globs"].as_array().unwrap() {
        let pattern = case["pattern"].as_str().unwrap();
        let expected: Vec<String> = read(&case["matches"]);
        let got: Vec<String> = paths
            .iter()
            .filter(|path| drift_glob::is_governed_path(path, [pattern]))
            .cloned()
            .collect();
        if got != expected {
            wrong.push(format!("{pattern}: {got:?} instead of {expected:?}"));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn the_governed_cases_of_the_document_rules_match_too() {
    let cases: Value = serde_json::from_str(include_str!("../shared/cases.json")).unwrap();
    let paths: Vec<String> = read(&cases["paths"]);
    for case in cases["governed"].as_array().unwrap() {
        let pattern = case["pattern"].as_str().unwrap();
        let got: Vec<&String> = paths
            .iter()
            .filter(|path| drift_glob::is_governed_path(path, [pattern]))
            .collect();
        assert_eq!(
            serde_json::to_value(got).unwrap(),
            case["matches"],
            "{pattern}"
        );
    }
}

#[test]
fn drift_and_acknowledge_answer_as_node_does() {
    for case in cases()["drift"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let input: drift::Input = read(&case["input"]);
        let result = serde_json::to_value(drift::detect(&input)).unwrap();
        assert_eq!(result, case["result"], "{name}");
        for ack in case["acknowledge"].as_array().unwrap() {
            let target = ack["target"].as_str().unwrap();
            match drift::acknowledge(&input, target) {
                Ok(ok) => assert_eq!(
                    serde_json::to_value(ok).unwrap(),
                    ack["ok"],
                    "{name} {target}"
                ),
                Err(error) => assert_eq!(ack["error"], error, "{name} {target}"),
            }
        }
    }
}

#[test]
fn the_summary_is_the_one_node_gives() {
    let cases = cases();
    let report: drift_summary::Report = read(&cases["report"]);
    for case in cases["summaries"].as_array().unwrap() {
        // Node ignores a limit below 1, and so does `summarize`.
        let summary = drift_summary::summarize(&report, read(&case["options"]));
        assert_eq!(
            serde_json::to_value(summary).unwrap(),
            case["summary"],
            "{}",
            case["options"]
        );
    }
}
