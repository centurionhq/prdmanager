//! The element the person selected (`read-design-element.ts`, `edit-design-element.ts`): selecting it is
//! what authorizes changing it without a card. The model names no design, screen or element, writes at
//! most once in a turn, and never over a version it has not read.

use std::collections::HashSet;

use prdm_agent::ToolError;
use prdm_design_html::{
    dom::{attribute, Document},
    element_css::{css_reaching, Subjects},
    lint::{lint_design, Severity},
    patch::{locate_element, Patch},
    paths::resolve_design_reference,
};
use serde_json::{json, Map, Value};
use uuid::Uuid;

use super::{
    super::tools::{cut, failed, ConstruirTools},
    refused, store_error, Element, Read,
};
use crate::design::{DesignError, DesignErrorCode, DesignFile};

const HTML_MAX: usize = 12_000;
const CSS_MAX: usize = 6_000;
/// Stylesheets looked at, and how much of them in all: each is up to 1 MB of the design's.
const SHEETS_MAX: usize = 20;
const SHEETS_MAX_LENGTH: usize = 2 * 1024 * 1024;
const ANCESTORS_MAX: usize = 20;
const ATTRIBUTE_MAX: usize = 200;
const MAX_CONFLICTS: u8 = 2;
/// What rewrites what the element holds: not allowed over content that was only read in part.
const REWRITES: [&str; 3] = ["replace-element", "set-rich-text", "set-text"];

fn describe(document: &Document, node: usize) -> Value {
    let mut said = Map::new();
    said.insert("tag".into(), document.tag(node).unwrap_or_default().into());
    for (key, name) in [
        ("elementId", "data-cn-id"),
        ("class", "class"),
        ("style", "style"),
    ] {
        if let Some(value) = attribute(document.attrs(node), name) {
            said.insert(key.into(), cut(value, ATTRIBUTE_MAX).into());
        }
    }
    said.into()
}

/// Its ancestors, nearest first.
fn ancestors(document: &Document, node: usize) -> Vec<usize> {
    let mut found = Vec::new();
    let mut at = document.nodes[node].parent;
    while let Some(parent) = at.filter(|parent| document.tag(*parent).is_some()) {
        found.push(parent);
        at = document.nodes[parent].parent;
    }
    found
}

fn subjects(document: &Document, nodes: &[usize]) -> Subjects {
    let mut tags = HashSet::new();
    let mut classes = HashSet::new();
    let mut ids = HashSet::new();
    for &node in nodes {
        tags.extend(document.tag(node).map(str::to_owned));
        let class = attribute(document.attrs(node), "class").unwrap_or_default();
        classes.extend(class.split_whitespace().map(str::to_owned));
        ids.extend(attribute(document.attrs(node), "id").map(str::to_owned));
    }
    Subjects { tags, classes, ids }
}

/// The screen's own `<style>`s, and the stylesheets of the design it links to, in the order they apply.
/// A linked one is named by its path, for the caller to read.
fn sheets_of(document: &Document, root: usize, path: &str) -> Vec<Result<String, String>> {
    let mut sheets = Vec::new();
    let mut linked = HashSet::new();
    for node in std::iter::once(root).chain(document.descendants(root)) {
        match document.tag(node) {
            Some("style") => sheets.push(Ok(document.nodes[node]
                .children
                .iter()
                .filter_map(|&child| document.text(child))
                .collect())),
            Some("link") => {
                let attr = |name| attribute(document.attrs(node), name).unwrap_or_default();
                if attr("rel").trim().to_lowercase() != "stylesheet" {
                    continue;
                }
                let target = resolve_design_reference(path, attr("href")).filter(|target| {
                    target
                        .rsplit_once('.')
                        .is_some_and(|(_, extension)| extension == "css")
                });
                if let Some(target) = target {
                    if linked.len() < SHEETS_MAX && linked.insert(target.clone()) {
                        sheets.push(Err(target));
                    }
                }
            }
            _ => {}
        }
    }
    sheets
}

/// The problems a change brought that the screen did not have.
fn new_problems(path: &str, before: &str, after: &str) -> Vec<Value> {
    let problems = |content: &str| {
        let mut found = lint_design(&[(path, content)], &[]);
        found.retain(|finding| finding.severity == Severity::P0);
        found
    };
    let known: HashSet<&str> = problems(before).iter().map(|finding| finding.id).collect();
    problems(after)
        .iter()
        .filter(|finding| !known.contains(finding.id))
        .map(|f| json!({ "id": f.id, "message": f.message, "fix": f.fix }))
        .collect()
}

impl ConstruirTools {
    /// The element of the turn and the file it is in, as they are now.
    async fn element_file(&self) -> Result<(&Element, DesignFile), ToolError> {
        let element = self.info()?.element.as_ref();
        let element =
            element.ok_or_else(|| refused("no_element", "no element is selected in this turn"))?;
        let file = self.store().read_file(element.design, &element.path).await;
        let file = file
            .map_err(store_error)?
            .ok_or_else(|| refused("file_not_found", format!("no file at {}", element.path)))?;
        Ok((element, file))
    }

    pub(super) async fn read_design_element(&self, input: &Value) -> Result<Value, ToolError> {
        let (element, file) = self.element_file().await?;
        let (html, above, sheets, subjects) = {
            let located = locate_element(&file.content, &element.id)
                .map_err(|error| refused(error.code.as_str(), error.message))?;
            let document = &located.document;
            let above = ancestors(document, located.node);
            let root = above.last().copied().unwrap_or(located.node);
            let mut named = vec![located.node];
            named.extend(&above);
            named.extend(document.descendants(located.node));
            let said: Vec<Value> = above
                .iter()
                .filter(|&&node| document.tag(node) != Some("html"))
                .take(ANCESTORS_MAX)
                .map(|&node| describe(document, node))
                .collect();
            let sheets = sheets_of(document, root, &element.path);
            (
                located.html.clone(),
                said,
                sheets,
                subjects(document, &named),
            )
        };
        let mut texts = Vec::new();
        let mut length = 0;
        for sheet in sheets {
            let sheet = match sheet {
                Ok(written) => Some(written),
                Err(path) => {
                    let file = self.store().read_file(element.design, &path).await;
                    file.map_err(store_error)?.map(|file| file.content)
                }
            };
            let Some(sheet) = sheet else { continue };
            length += sheet.encode_utf16().count();
            if texts.len() < SHEETS_MAX && length <= SHEETS_MAX_LENGTH {
                texts.push(sheet);
            }
        }
        let css = css_reaching(&texts, &subjects);
        if input["toChange"].as_bool() != Some(false) {
            if let Some(event) = self.scope.design.announce() {
                self.events.push(event);
            }
        }
        let over = |text: &str, max: usize| text.encode_utf16().count() > max;
        let long = over(&html, HTML_MAX);
        let truncated: Vec<&str> = [("html", long), ("css", over(&css, CSS_MAX))]
            .into_iter()
            .filter_map(|(name, over)| over.then_some(name))
            .collect();
        // Only what was read can be changed. The model learns the id from this result.
        let id = Uuid::new_v4().to_string();
        self.scope.design.done().read = Some(Read {
            id: id.clone(),
            version: file.version,
            truncated: long,
        });
        let mut said = json!({
            "readId": id, "path": element.path, "version": file.version, "elementId": element.id,
            "html": cut(&html, HTML_MAX), "ancestors": above, "css": cut(&css, CSS_MAX),
        });
        if !truncated.is_empty() {
            said["truncated"] = json!(truncated);
        }
        Ok(said)
    }

    async fn write_element(&self, input: &Value) -> Result<Value, ToolError> {
        let (element, file) = self.element_file().await?;
        let operations = input["operations"].as_array().cloned().unwrap_or_default();
        let (version, truncated) = self
            .scope
            .design
            .done()
            .read
            .as_ref()
            .filter(|read| input["readId"] == read.id.as_str())
            .map(|read| (read.version, read.truncated))
            .ok_or_else(|| refused("not_read", "read the element with read_design_element first, and give the readId it answers"))?;
        let mut kinds: Vec<&str> = Vec::new();
        for operation in &operations {
            let kind = operation["kind"].as_str().unwrap_or_default();
            if truncated && REWRITES.contains(&kind) {
                return Err(refused("too_large_to_rewrite", "the element was read only in part: change its style or attributes, or tell the person to select a smaller element"));
            }
            if !kinds.contains(&kind) {
                kinds.push(kind);
            }
        }
        let patches = operations
            .iter()
            .map(|operation| {
                let mut operation = operation.clone();
                operation["id"] = element.id.as_str().into();
                serde_json::from_value::<Patch>(operation).map_err(|_| {
                    refused("invalid_arguments", "tool arguments did not match the expected schema. Fix them and call the tool again")
                })
            })
            .collect::<Result<Vec<_>, _>>()?;
        self.assert_no_job(element.design).await?;
        let author = self.author(&self.info()?.request);
        let written = self
            .store()
            .edit_screen(element.design, &element.path, version, &patches, &author)
            .await;
        let written = match written {
            Ok(written) => written,
            Err(DesignError::Refused(DesignErrorCode::VersionConflict, _)) => {
                let mut done = self.scope.design.done();
                done.conflicts += 1;
                return Err(if done.conflicts >= MAX_CONFLICTS {
                    given_up()
                } else {
                    refused("version_conflict", "the person changed the screen meanwhile: read it again with read_design_element and try once more")
                });
            }
            Err(error) => return Err(store_error(error)),
        };
        let (_, after) = self.element_file().await?;
        let warnings = new_problems(&element.path, &file.content, &after.content);
        let mut result = json!({
            "designId": element.design, "path": element.path, "elementId": element.id,
            "revision": written.revision, "version": written.file.version,
            "summary": input["summary"], "changes": kinds,
        });
        self.events.push(json!({ "type": "design_edit", "edit": {
            "designId": element.design, "revision": written.revision, "screens": [element.path],
            "variables": [], "literals": [],
            "element": {
                "path": element.path, "elementId": element.id, "version": written.file.version,
                "summary": input["summary"], "changes": kinds,
            },
        }}));
        if !warnings.is_empty() {
            result["warnings"] = warnings.into();
        }
        Ok(result)
    }

    pub(super) async fn edit_design_element(&self, input: &Value) -> Result<Value, ToolError> {
        {
            let done = self.scope.design.done();
            if done.written == Some(true) {
                return Err(refused(
                    "already_changed",
                    "the element was already changed in this turn",
                ));
            }
            if done.conflicts >= MAX_CONFLICTS {
                return Err(given_up());
            }
        }
        if let Some(event) = self.scope.design.announce() {
            self.events.push(event);
        }
        let result = self.write_element(input).await;
        self.scope.design.done().written = Some(result.is_ok());
        result.map_err(|error| {
            if error.code == "tool_error" {
                failed(error.message)
            } else {
                error
            }
        })
    }
}

fn given_up() -> ToolError {
    refused("version_conflict", "the screen keeps changing while you work: do not try again, tell the person it was not changed")
}
