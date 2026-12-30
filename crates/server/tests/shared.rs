//! The data and reference cases of `crates/server/shared`, generated from TypeScript by
//! `packages/core/tests/unit/rust-shared.test.ts`, which fails when they are stale. Here: that the
//! gateway reads them and that they hold together. Each port adds its own test against `cases.json`.

use serde_json::Value;

fn read(text: &str) -> Value {
    serde_json::from_str(text).unwrap()
}

#[test]
fn the_shared_data_holds_together() {
    let rules = read(include_str!("../shared/rules.json"));
    for (kind, template) in rules["templates"].as_object().unwrap() {
        let lines: Vec<_> = template.as_str().unwrap().lines().map(str::trim).collect();
        for heading in rules["requiredSections"][kind].as_array().unwrap() {
            assert!(
                lines.contains(&heading.as_str().unwrap()),
                "{kind} {heading}"
            );
        }
    }
    let cypher = read(include_str!("../shared/cypher.json"));
    for label in rules["nodeLabels"].as_array().unwrap() {
        assert!(cypher["mergeNodes"][label.as_str().unwrap()].is_string());
    }
    for kind in rules["docRelTypes"].as_array().unwrap() {
        assert!(cypher["mergeEdges"][kind.as_str().unwrap()].is_string());
    }
    let cases = read(include_str!("../shared/cases.json"));
    for list in [
        "parse", "hash", "sections", "render", "validate", "governed",
    ] {
        assert!(!cases[list].as_array().unwrap().is_empty(), "{list}");
    }
}
