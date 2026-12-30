//! Work order generation and publishing statuses answer what Node answers (`shared/workorders.json`).

use prdm_server::rules::frontmatter_document::ParsedDoc as Doc;
use prdm_server::rules::frontmatter_ids::slugify;
use prdm_server::rules::lifecycle::Grandfathered;
use prdm_server::rules::workorders::{generate_work_orders, published_status};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};

fn shared() -> Value {
    serde_json::from_str(include_str!("../shared/workorders.json")).unwrap()
}

fn read<T: DeserializeOwned>(value: &Value) -> T {
    serde_json::from_value(value.clone()).unwrap()
}

#[test]
fn work_orders_are_generated_as_node_does() {
    let cases = shared();
    let today = cases["today"].as_str().unwrap();
    for case in cases["generate"].as_array().unwrap() {
        let name = &case["name"];
        let docs: Vec<Doc> = read(&case["docs"]);
        let grandfathered: Vec<Grandfathered> = read(&case["grandfathered"]);
        let reserved: Vec<String> = read(&case["reservedIds"]);
        let result = generate_work_orders(
            &docs,
            case["blueprintId"].as_str().unwrap(),
            &grandfathered,
            &reserved,
            "docs/work-orders",
            today,
        );
        match result {
            Ok(generation) => {
                assert_eq!(json!(generation.created), case["created"], "{name}");
                assert_eq!(json!(generation.skipped), case["skipped"], "{name}");
            }
            Err(error) => assert_eq!(json!(error), case["error"], "{name}"),
        }
    }
}

#[test]
fn publishing_leaves_the_status_that_node_leaves() {
    for case in shared()["publishedStatus"].as_array().unwrap() {
        let kind = case["kind"].as_str().unwrap();
        let status = published_status(kind, case.get("current"));
        assert_eq!(status, case["status"], "{case}");
    }
}

#[test]
fn slugs_are_those_of_node() {
    let cases = shared();
    for case in cases["slugs"].as_array().unwrap() {
        let text = case["text"].as_str().unwrap();
        assert_eq!(json!(slugify(text)), case["slug"], "{text}");
    }
    for case in cases["accented"].as_array().unwrap() {
        let (character, plain): (String, String) = read(case);
        assert_eq!(slugify(&character), plain, "{character:?}");
    }
}
