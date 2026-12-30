//! The lifecycle, station and line rules answer what Node answers (`shared/lifecycle.json`).

use chrono::NaiveDate;
use prdm_server::rules::drift::{Issue, Severity};
use prdm_server::rules::frontmatter_document::ParsedDoc as Doc;
use prdm_server::rules::lifecycle::{check_lifecycle, passage_exceptions, Grandfathered, Mode};
use prdm_server::rules::lifecycle_attribution::{attribute_issue, compute_andon};
use prdm_server::rules::lifecycle_capacities::compute_capacities;
use prdm_server::rules::lifecycle_close::{
    describe_failures, evaluate_readiness, split_failures, Bypassable,
};
use prdm_server::rules::lifecycle_station::derive_line_board;
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{json, Value};

fn shared() -> Value {
    serde_json::from_str(include_str!("../shared/lifecycle.json")).unwrap()
}

fn read<T: DeserializeOwned>(value: &Value) -> T {
    serde_json::from_value(value.clone()).unwrap()
}

fn same<T: Serialize>(ours: T, theirs: &Value) {
    assert_eq!(serde_json::to_value(ours).unwrap(), *theirs);
}

#[test]
fn the_lifecycle_issues_are_those_of_node() {
    let cases = shared();
    let docs: Vec<Doc> = read(&cases["docs"]);
    let grandfathered: Vec<Grandfathered> = read(&cases["grandfathered"]);
    same(
        check_lifecycle(&docs, &grandfathered, Mode::Edit),
        &cases["edit"],
    );
    same(
        check_lifecycle(&docs, &grandfathered, Mode::Publish),
        &cases["publish"],
    );
    same(passage_exceptions(&docs), &cases["passageExceptions"]);
    let today: NaiveDate = cases["now"].as_str().unwrap()[..10].parse().unwrap();
    same(compute_capacities(&docs, today), &cases["capacities"]);
}

#[test]
fn the_line_board_and_the_andon_are_those_of_node() {
    let cases = shared();
    let docs: Vec<Doc> = read(&cases["docs"]);
    same(derive_line_board(&docs), &cases["lineBoard"]);

    let mut attributed = Vec::new();
    for case in cases["attributions"].as_array().unwrap() {
        let issue: Issue = read(&case["issue"]);
        let attribution = attribute_issue(&issue, &docs);
        same(&attribution, &case["attribution"]);
        attributed.push((issue.severity, attribution));
    }
    same(
        compute_andon(&attributed, derive_line_board(&docs)),
        &cases["andon"],
    );
    attributed.retain(|(severity, _)| *severity == Severity::Warning);
    same(
        compute_andon(&attributed, derive_line_board(&docs)),
        &cases["andonFromWarnings"],
    );
}

#[test]
fn closure_readiness_is_that_of_node() {
    let cases = shared();
    let docs: Vec<Doc> = read(&cases["docs"]);
    for case in cases["readiness"].as_array().unwrap() {
        let result = &case["result"];
        let errors = usize::try_from(case["errorCount"].as_u64().unwrap()).unwrap();
        let feature = result["featureId"].as_str().unwrap();
        same(evaluate_readiness(&docs, feature, &[], errors), result);
    }
}

#[test]
fn a_forced_close_never_skips_the_feature_checks() {
    let readiness = evaluate_readiness(&[], "FR-001", &[], 1);
    let (blocking, bypassed) = split_failures(
        &readiness,
        &[
            Bypassable::BlueprintsHaveWorkOrders,
            Bypassable::WorkOrdersDone,
            Bypassable::ProjectClean,
        ],
    );
    let names: Vec<_> = blocking.iter().map(|c| c.name).collect();
    assert_eq!(json!(names), json!(["feature_exists", "feature_approved"]));
    assert_eq!(
        describe_failures(&bypassed),
        "project_clean: refresh reports 1 error-level issue(s)/invalid document(s)"
    );
}
