//! The tools over the design of the turn (`design-files.ts`, `edit-design-source.ts`,
//! `design-tokens.ts`, `design-layers.ts`, `deck-slides.ts`).

use prdm_agent::ToolError;
use prdm_design_html::{
    anchors::{Anchor, Reader, Snapshot, State},
    deck::read_deck,
    dom::{Document, ROOT},
    parse::parse_document,
    slides::Operation,
    tokens::{list_variables, replace_variables, Change, Replacement, SourceFile},
};
use serde_json::{json, Value};
use uuid::Uuid;

use super::{
    super::tools::{cut, failed, ConstruirTools},
    refused, store_error,
};
use crate::design::{DesignError, DesignErrorCode, Patch};

const READ_MAX_CHARS: usize = 16_000;
const LAYERS_MAX: usize = 200;
const TEXT_MAX: usize = 60;
const MAX_SLIDE_CHANGES: u8 = 5;
/// The screen itself and the marks inside a text are not layers.
const NOT_LAYERS: [&str; 8] = ["html", "head", "body", "br", "b", "i", "u", "em"];

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or_default()
}

/// A whole number, written `2` or `2.0`.
#[allow(clippy::cast_possible_truncation, clippy::cast_sign_loss)] // the schema took it
fn whole(value: &Value) -> Option<usize> {
    value.as_f64().map(|value| value as usize)
}

/// The words of an element, stopping once there are enough.
fn words(document: &Document, node: usize, so: &mut String) {
    if so.encode_utf16().count() >= TEXT_MAX {
        return;
    }
    if let Some(found) = document.text(node) {
        so.push_str(found);
    } else if !matches!(document.tag(node), Some("script" | "style")) {
        for &child in &document.nodes[node].children {
            words(document, child, so);
        }
    }
}

fn layers(document: &Document, node: usize, depth: usize, found: &mut Vec<Value>) {
    for &child in &document.nodes[node].children {
        if found.len() >= LAYERS_MAX {
            return;
        }
        let tag = document.tag(child);
        let id = tag
            .filter(|tag| !NOT_LAYERS.contains(tag) && *tag != "strong")
            .and_then(|_| prdm_design_html::dom::attribute(document.attrs(child), "data-cn-id"));
        if let (Some(id), Some(tag)) = (id, tag) {
            let mut said = String::new();
            words(document, child, &mut said);
            let said = said.split_whitespace().collect::<Vec<_>>().join(" ");
            found.push(json!({
                "elementId": id, "tag": tag, "depth": depth, "text": cut(&said, TEXT_MAX),
            }));
        }
        layers(document, child, depth + usize::from(id.is_some()), found);
    }
}

impl ConstruirTools {
    fn active(&self) -> Result<Uuid, ToolError> {
        self.info()?
            .active()
            .ok_or_else(|| refused("no_design", "there is no design to work on in this turn"))
    }

    async fn design_row(&self, design: Uuid) -> Result<(String, String, i32), ToolError> {
        let mut tx = self
            .scope
            .state
            .tenant(&self.scope.access.org_id)
            .await
            .map_err(failed)?;
        sqlx::query_as(
            "SELECT kind::text, title, revision FROM design_projects \
             WHERE id = $1 AND project_id = $2::uuid",
        )
        .bind(design)
        .bind(&self.scope.access.project_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(failed)?
        .ok_or_else(|| refused("no_design", "the design of this turn no longer exists"))
    }

    async fn content_of(&self, design: Uuid, path: &str) -> Result<Option<String>, ToolError> {
        let file = self.store().read_file(design, path).await;
        Ok(file.map_err(store_error)?.map(|file| file.content))
    }

    pub(super) async fn list_design_files(&self) -> Result<Value, ToolError> {
        let design = self.active()?;
        let (kind, title, _) = self.design_row(design).await?;
        let mut tx = self
            .scope
            .state
            .tenant(&self.scope.access.org_id)
            .await
            .map_err(failed)?;
        let files: Vec<(String, i32, i32)> = sqlx::query_as(
            r#"SELECT path, version, bytes FROM design_files WHERE design_id = $1 ORDER BY path COLLATE "C""#,
        )
        .bind(design)
        .fetch_all(&mut *tx)
        .await
        .map_err(failed)?;
        // By name and size only, and only to the one who attached them.
        let images: Vec<(String, Option<i32>, Option<i32>)> = sqlx::query_as(
            "SELECT a.path, a.width, a.height FROM attachments a JOIN agent_conversations c ON c.id = a.conversation_id \
             WHERE a.conversation_id = $1 AND c.owner_id = $2 AND a.path IS NOT NULL ORDER BY a.created_at, a.id",
        )
        .bind(self.scope.conversation)
        .bind(&self.scope.access.user_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(failed)?;
        let files: Vec<Value> = files
            .into_iter()
            .map(|(path, version, bytes)| json!({ "path": path, "version": version, "bytes": bytes }))
            .collect();
        let mut answer = json!({ "kind": kind, "title": title, "files": files });
        if !images.is_empty() {
            answer["images"] = images
                .into_iter()
                .map(|(path, width, height)| json!({ "path": path, "width": width, "height": height }))
                .collect();
        }
        Ok(answer)
    }

    pub(super) async fn read_design_file(&self, input: &Value) -> Result<Value, ToolError> {
        let design = self.active()?;
        let path = text(input, "path");
        let file = self.store().read_file(design, path).await;
        let file = file
            .map_err(store_error)?
            .ok_or_else(|| refused("file_not_found", format!("no file at {path}")))?;
        // Counted in characters, never cut inside one.
        let offset = whole(&input["offset"]).unwrap_or(0);
        let limit = whole(&input["limit"]).unwrap_or(READ_MAX_CHARS);
        let total = file.content.chars().count();
        let content: String = file.content.chars().skip(offset).take(limit).collect();
        let mut answer = json!({
            "path": path, "version": file.version, "totalChars": total, "offset": offset,
            "content": content,
        });
        let end = offset.saturating_add(limit);
        if end < total {
            answer["nextOffset"] = end.into();
        }
        Ok(answer)
    }

    pub(super) async fn edit_design_source(&self, input: &Value) -> Result<Value, ToolError> {
        if self.scope.design.done().source_written {
            return Err(refused("already_changed", "the source was already changed in this turn; put every change in one call next time"));
        }
        let design = self.active()?;
        self.design_row(design).await?;
        self.assert_no_job(design).await?;
        let path = text(input, "path");
        let changes: Vec<Patch> = input["changes"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|change| Patch {
                path: path.to_owned(),
                expected_text: text(change, "expectedText").to_owned(),
                replacement: text(change, "replacement").to_owned(),
                occurrence: whole(&change["occurrence"]),
            })
            .collect();
        let version = whole(&input["version"]).and_then(|v| i32::try_from(v).ok());
        let author = self.author(&self.info()?.request);
        let written = self
            .store()
            .edit_source(design, version.unwrap_or(i32::MAX), &changes, &author)
            .await
            .map_err(store_error)?;
        self.scope.design.done().source_written = true;
        let summary = text(input, "summary");
        self.events.push(json!({ "type": "design_edit", "edit": {
            "designId": design, "revision": written.revision, "screens": [path],
            "variables": [], "literals": [], "source": { "path": path, "summary": summary },
        }}));
        Ok(
            json!({ "designId": design, "path": path, "revision": written.revision, "summary": summary }),
        )
    }

    /// The files whose styles the screens share.
    async fn styled(&self, design: Uuid) -> Result<Vec<SourceFile>, ToolError> {
        let mut tx = self
            .scope
            .state
            .tenant(&self.scope.access.org_id)
            .await
            .map_err(failed)?;
        let files: Vec<(String, String)> = sqlx::query_as(
            r#"SELECT path, content FROM design_files
               WHERE design_id = $1 AND (path LIKE '%.html' OR path LIKE '%.css') ORDER BY path COLLATE "C""#,
        )
        .bind(design)
        .fetch_all(&mut *tx)
        .await
        .map_err(failed)?;
        Ok(files
            .into_iter()
            .map(|(path, content)| SourceFile { path, content })
            .collect())
    }

    pub(super) async fn list_design_tokens(&self) -> Result<Value, ToolError> {
        let design = self.active()?;
        let (_, title, _) = self.design_row(design).await?;
        let listed = list_variables(&self.styled(design).await?);
        let variables: Vec<Value> = listed
            .variables
            .into_iter()
            .map(|v| json!({ "name": v.name, "values": v.values, "screens": v.screens }))
            .collect();
        let mut answer = json!({ "title": title, "variables": variables });
        if listed.omitted > 0 {
            answer["omitted"] = listed.omitted.into();
        }
        Ok(answer)
    }

    /// Computes the change on what the design has now and writes it against that revision. If someone
    /// changed the design in between, it is read again once, so nothing is written over.
    async fn replace_tokens(
        &self,
        design: Uuid,
        changes: &[Change],
    ) -> Result<(Replacement, i32), ToolError> {
        let author = self.author(&self.info()?.request);
        let mut attempt = 1;
        loop {
            let (_, _, revision) = self.design_row(design).await?;
            self.assert_no_job(design).await?;
            let replaced = replace_variables(&self.styled(design).await?, changes)
                .map_err(|error| refused(error.code.as_str(), error.message))?;
            if replaced.files.is_empty() {
                return Ok((replaced, revision));
            }
            let progress = |status: &str| json!({ "type": "design_progress", "designId": design, "screens": replaced.screens, "status": status });
            self.events.push(progress("working"));
            let files: Vec<(&str, &str)> = replaced
                .files
                .iter()
                .map(|file| (file.path.as_str(), file.content.as_str()))
                .collect();
            let written = self
                .store()
                .edit_files(design, revision, &files, &author)
                .await;
            match written {
                Ok((revision, _)) => {
                    self.events.push(progress("done"));
                    return Ok((replaced, revision));
                }
                Err(error) => {
                    self.events.push(progress("failed"));
                    let moved = matches!(
                        error,
                        DesignError::Refused(DesignErrorCode::VersionConflict, _)
                    );
                    if !moved || attempt > 1 {
                        return Err(store_error(error));
                    }
                }
            }
            attempt += 1;
        }
    }

    pub(super) async fn set_design_tokens(&self, input: &Value) -> Result<Value, ToolError> {
        if self.scope.design.done().tokens_written {
            return Err(refused("already_changed", "the design was already changed in this turn; put every change in one call next time"));
        }
        let changes: Vec<Change> =
            serde_json::from_value(input["changes"].clone()).map_err(failed)?;
        let mut names: Vec<&str> = changes.iter().map(|change| change.name.as_str()).collect();
        names.sort_unstable();
        names.dedup();
        if names.len() != changes.len() {
            return Err(refused("invalid_arguments", "tool arguments did not match the expected schema — changes: each variable once. Fix them and call the tool again"));
        }
        let design = self.active()?;
        let (replaced, revision) = self.replace_tokens(design, &changes).await?;
        let variables: Vec<Value> = replaced
            .variables
            .iter()
            .map(|v| json!({ "name": v.name, "value": v.value, "previous": v.previous }))
            .collect();
        let literals: Vec<Value> = replaced
            .literals
            .iter()
            .map(|(value, count)| json!({ "value": value, "count": count }))
            .collect();
        let touched = !replaced.files.is_empty();
        if touched {
            self.scope.design.done().tokens_written = true;
            self.events.push(json!({ "type": "design_edit", "edit": {
                "designId": design, "revision": revision, "screens": replaced.screens,
                "variables": variables, "literals": literals,
            }}));
        }
        Ok(json!({
            "designId": design,
            "screensChanged": if touched { replaced.screens.len() } else { 0 },
            "screens": replaced.screens,
            "variables": variables,
            "literalsNotChanged": literals,
            "revision": revision,
        }))
    }

    pub(super) async fn show_layers(&self, input: &Value) -> Result<Value, ToolError> {
        let info = self.info()?;
        let (design, screen) = match (info.active(), &info.element) {
            (Some(design), _) => (design, "index.html"),
            (None, Some(element)) => (element.design, element.path.as_str()),
            (None, None) => {
                return Err(refused(
                    "no_design",
                    "there is no design to work on in this turn",
                ))
            }
        };
        let path = input["screen"].as_str().unwrap_or(screen);
        let unknown = || refused("unknown_screen", "this design has no such screen");
        self.design_row(design).await.map_err(|_| unknown())?;
        let content = self.content_of(design, path).await?.ok_or_else(unknown)?;
        let elements = {
            let document = parse_document(&content)
                .map_err(|_| refused("screen_too_complex", "the screen is too complex to read"))?;
            let mut elements = Vec::new();
            layers(&document, ROOT, 0, &mut elements);
            elements
        };
        let picked = input["elementId"].as_str();
        if picked.is_some_and(|id| !elements.iter().any(|element| element["elementId"] == id)) {
            return Err(refused(
                "unknown_element",
                "the screen has no element with that id",
            ));
        }
        self.events.push(json!({ "type": "design_layers", "designId": design, "path": path, "elementId": picked }));
        Ok(json!({ "screen": path, "picked": picked, "elements": elements }))
    }

    /// The deck as it is now: its revision and its source.
    async fn deck(&self) -> Result<(Uuid, i32, String), ToolError> {
        let none = || refused("no_deck", "there is no deck to work on in this turn");
        let design = self.info()?.deck().ok_or_else(none)?;
        let (kind, _, revision) = self.design_row(design).await.map_err(|_| none())?;
        let content = self.content_of(design, "index.html").await?;
        let content = content.filter(|_| kind == "deck").ok_or_else(none)?;
        Ok((design, revision, content))
    }

    /// The comments that had a place in the deck before the change and have none after it.
    async fn lost_comments(
        &self,
        design: Uuid,
        before: &str,
        after: &str,
    ) -> Result<usize, ToolError> {
        let mut tx = self
            .scope
            .state
            .tenant(&self.scope.access.org_id)
            .await
            .map_err(failed)?;
        let rows: Vec<(Value, Value)> = sqlx::query_as(
            "SELECT anchor, snapshot FROM design_comments WHERE design_id = $1 AND path = 'index.html'",
        )
        .bind(design)
        .fetch_all(&mut *tx)
        .await
        .map_err(failed)?;
        let was = Reader::new(Some(before.to_owned()));
        let now = Reader::new(Some(after.to_owned()));
        Ok(rows
            .into_iter()
            .filter(|(anchor, snapshot)| {
                let Ok(snapshot) = serde_json::from_value::<Snapshot>(snapshot.clone()) else {
                    return false;
                };
                let anchor = || Anchor {
                    element_id: anchor["elementId"].as_str(),
                    slide_id: anchor["slideId"].as_str(),
                };
                !matches!(was.state(anchor(), &snapshot), State::Lost)
                    && matches!(now.state(anchor(), &snapshot), State::Lost)
            })
            .count())
    }

    pub(super) async fn edit_slides(&self, input: &Value) -> Result<Value, ToolError> {
        let action = text(input, "action");
        if action != "list" && self.scope.design.done().slide_changes >= MAX_SLIDE_CHANGES {
            return Err(refused(
                "too_many_changes",
                format!("at most {MAX_SLIDE_CHANGES} changes to the slides in one turn"),
            ));
        }
        let (design, revision, content) = self.deck().await?;
        let slides = read_deck(&content)
            .map_err(|_| refused("screen_too_complex", "the screen is too complex to read"))?;
        if action == "list" {
            let listed: Vec<Value> = slides
                .iter()
                .enumerate()
                .map(|(index, slide)| json!({ "number": index + 1, "title": slide.title }))
                .collect();
            return Ok(json!({ "slides": listed }));
        }
        let number = whole(&input["slide"]);
        let slide = number
            .and_then(|number| slides.get(number.checked_sub(1)?))
            .ok_or_else(|| {
                refused(
                    "unknown_slide",
                    format!("say which slide, by its number from 1 to {}", slides.len()),
                )
            })?;
        let slide_id = slide.id.clone();
        let operation = match action {
            "move" => {
                let to = whole(&input["to"]).ok_or_else(|| {
                    refused(
                        "invalid_arguments",
                        "move needs \"to\": the number the slide ends up with",
                    )
                })?;
                json!({ "kind": "move", "slideId": slide_id, "to": to })
            }
            kind => json!({ "kind": kind, "slideId": slide_id }),
        };
        let operation: Operation = serde_json::from_value(operation).map_err(failed)?;
        self.assert_no_job(design).await?;
        let author = self.author(&format!("slide {action}"));
        // Against the revision that was read: a change made in between is not written over.
        let (written, edited) = self
            .store()
            .edit_slides(design, revision, &operation, &author)
            .await
            .map_err(store_error)?;
        let after = self
            .content_of(design, "index.html")
            .await?
            .unwrap_or_default();
        self.scope.design.done().slide_changes += 1;
        let title = cut(&edited.title, 200);
        let lost = self.lost_comments(design, &content, &after).await?;
        if written != revision {
            self.events.push(json!({ "type": "design_edit", "edit": {
                "designId": design, "revision": written, "screens": ["index.html"], "variables": [], "literals": [],
                "slides": { "action": action, "title": title, "number": edited.number, "lostComments": lost },
            }}));
        }
        Ok(json!({
            "designId": design, "revision": written, "changed": written != revision, "action": action,
            "slide": { "number": edited.number, "title": title }, "lostComments": lost,
        }))
    }

    pub(super) async fn present_deck(&self) -> Result<Value, ToolError> {
        let (design, _, content) = self.deck().await?;
        let slides = read_deck(&content)
            .map_err(|_| refused("screen_too_complex", "the screen is too complex to read"))?;
        self.events
            .push(json!({ "type": "design_present", "designId": design }));
        Ok(json!({ "presenting": true, "slides": slides.len() }))
    }
}
