//! The closure, metrics and triage ports against `crates/server/shared/analysis-cases.json`,
//! generated from TypeScript.

use chrono::{DateTime, Utc};
use prdm_server::rules::{
    frontmatter_document::ParsedDoc as Doc,
    lifecycle_close::{describe_failures, evaluate_readiness, split_failures, Bypassable},
    metrics, triage,
};
use serde::Deserialize;
use serde_json::{json, Value};

fn cases() -> Value {
    serde_json::from_str(include_str!("../shared/analysis-cases.json")).unwrap()
}

fn read<T: for<'a> Deserialize<'a>>(value: &Value) -> T {
    T::deserialize(value).unwrap()
}

fn list(value: &Value) -> &[Value] {
    value.as_array().unwrap()
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap()
}

#[test]
fn closure_answers_as_node_does() {
    let cases = cases();
    let docs: Vec<Doc> = read(&cases["docs"]);
    for case in list(&cases["closure"]) {
        let feature = text(&case["feature"]);
        let errors = usize::try_from(case["errors"].as_u64().unwrap()).unwrap();
        let readiness = evaluate_readiness(&docs, feature, &[], errors);
        assert_eq!(serde_json::to_value(&readiness).unwrap(), case["readiness"]);
        for forced in list(&case["forced"]) {
            let bypass: Vec<Bypassable> = read(&forced["bypass"]);
            let (blocking, bypassed) = split_failures(&readiness, &bypass);
            if blocking.is_empty() {
                let names: Vec<&str> = bypassed.iter().map(|c| c.name).collect();
                assert_eq!(json!(names), forced["ok"], "{feature} {bypass:?}");
            } else {
                let blocking = describe_failures(&blocking);
                let message = format!("{feature} is not ready to force-close: {blocking}");
                assert_eq!(forced["error"], message);
            }
        }
    }
}

#[test]
fn metrics_are_the_ones_node_computes() {
    let cases = cases();
    let now: DateTime<Utc> = read(&cases["now"]);
    for case in list(&cases["metrics"]["cases"]) {
        let raw: metrics::Raw = read(&case["raw"]);
        let docs: Vec<Doc> = read(&case["docs"]);
        let untraced = case["result"]["traceability"]["untracedCommits"].clone();
        let result = metrics::compute(&raw, untraced, &docs, now);
        assert_eq!(serde_json::to_value(result).unwrap(), case["result"]);
    }
    for case in list(&cases["metrics"]["traced"]) {
        let depth = usize::try_from(case["maxDepth"].as_u64().unwrap()).unwrap();
        let got = metrics::traced_features(read(&case["rows"]), depth);
        let got: Vec<(String, bool)> = got.into_iter().map(|f| (f.id, f.traced)).collect();
        let expected: Vec<(String, bool)> = list(&case["features"])
            .iter()
            .map(|f| (text(&f["id"]).to_owned(), f["traced"].as_bool().unwrap()))
            .collect();
        assert_eq!(got, expected);
    }
}

#[test]
fn text_triage_is_the_one_node_does() {
    let cases = &cases()["triage"];
    let settings: triage::Settings = read(&cases["settings"]);
    for case in list(&cases["decisions"]) {
        let input = text(&case["text"]);
        let mentions: Vec<String> = read(&case["mentions"]);
        // Node keeps the mentions that are features: only PRD-001 is one in these cases.
        let found = triage::feature_mentions(input);
        assert_eq!(
            found
                .iter()
                .filter(|id| *id == "PRD-001")
                .cloned()
                .collect::<Vec<_>>(),
            mentions
        );
        let candidates: Vec<triage::Candidate> = read(&case["candidates"]);
        let decision =
            serde_json::to_value(triage::decide(input, &mentions, &candidates, settings)).unwrap();
        for key in ["autoLinkTo", "reason", "proposal"] {
            assert_eq!(decision[key], case[key], "{input} {key}");
        }
    }
    for case in list(&cases["titles"]) {
        assert_eq!(
            triage::feedback_title(text(&case["text"])),
            text(&case["title"])
        );
    }
    for case in list(&cases["terms"]) {
        assert_eq!(
            json!(triage::query_terms(text(&case["text"]))),
            case["terms"]
        );
    }
}

fn same<T: serde::Serialize>(got: Result<T, String>, expected: &Value, context: &str) {
    match got {
        Ok(value) => assert_eq!(json!(value), expected["ok"], "{context}"),
        Err(error) => assert_eq!(expected["error"], error, "{context}"),
    }
}

#[test]
fn feedback_actions_accept_and_refuse_as_node_does() {
    let cases = cases();
    let docs: Vec<Doc> = read(&cases["docs"]);
    for case in list(&cases["triage"]["actions"]) {
        let id = text(&case["id"]);
        let asked = |input: &Value| -> (Vec<String>, Option<bool>) {
            let informs = input.get("informs").map(read).unwrap_or_default();
            (informs, input["root"].as_bool())
        };
        for step in list(&case["triage"]) {
            let (informs, root) = asked(&step["input"]);
            // Node drops repeats before anything else.
            same(triage::triage(&docs, id, &informs, root), step, id);
        }
        for step in list(&case["link"]) {
            let (informs, root) = asked(&step["input"]);
            same(triage::link(&docs, id, &informs, root), step, id);
        }
        let error = |result: Result<(), String>| json!(result.err());
        assert_eq!(error(triage::dismiss(&docs, id)), case["dismiss"], "{id}");
        assert_eq!(error(triage::close(&docs, id)), case["close"], "{id}");
        for step in list(&case["duplicate"]) {
            let of = text(&step["of"]);
            assert_eq!(
                error(triage::duplicate(&docs, id, of)),
                step["error"],
                "{id} {of}"
            );
        }
    }
}
