//! What the validation takes from `shared/rules.json`, generated from the TypeScript source.

use std::collections::HashMap;
use std::sync::LazyLock;

use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Rules {
    pub required_sections: HashMap<String, Vec<String>>,
    pub forbidden_static_fields: Vec<String>,
    pub forbidden_terminal_status: Vec<String>,
}

pub(crate) static RULES: LazyLock<Rules> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../shared/rules.json")).expect("rules.json is generated")
});
