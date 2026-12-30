//! The comments and versions of the conversation's designs, from the chat (`design-comments.ts`,
//! `design-versions.ts`): reading changes nothing, and nothing is sent without the person's click.

use prdm_agent::ToolError;
use prdm_design_html::locks::all_under_lock;
use serde_json::{json, Map, Value};
use uuid::Uuid;

use super::{
    super::tools::{cut, failed, ConstruirTools},
    is_screen, refused, Own,
};
use crate::{design, designs::iso};

const LISTED_MAX: usize = 50;
const BODY_MAX: usize = 300;
/// `DESIGN_COMMENTS_SEND_MAX`.
const SEND_MAX: usize = 20;

struct Numbered {
    design: Own,
    comment: Value,
}

/// The design a tool means: the one it named, or the only one there is.
pub(super) fn named<'a>(designs: &[&'a Own], id: Option<&str>) -> Result<&'a Own, ToolError> {
    let found = match id {
        Some(id) => designs
            .iter()
            .find(|design| design.id.to_string() == id.to_lowercase()),
        None => (designs.len() == 1).then(|| &designs[0]),
    };
    found.copied().ok_or_else(|| {
        let ids: Vec<String> = designs.iter().map(|design| design.id.to_string()).collect();
        refused(
            "unknown_design",
            format!("say which design, in designId: {}", ids.join(", ")),
        )
    })
}

impl ConstruirTools {
    async fn own_designs(&self) -> Result<Vec<Own>, ToolError> {
        let mut tx = self
            .scope
            .state
            .tenant(&self.scope.access.org_id)
            .await
            .map_err(failed)?;
        super::of_conversation(
            &mut tx,
            &self.scope.access.project_id,
            self.scope.conversation,
        )
        .await
        .map_err(failed)
    }

    /// Numbered as the panel numbers them: across the conversation's designs, in the order they were
    /// written.
    async fn comments(&self) -> Result<Vec<Numbered>, ToolError> {
        let org = &self.scope.access.org_id;
        let store = self.store();
        let mut all = Vec::new();
        for design in self.own_designs().await? {
            let comments = design::comments::read(&self.scope.state, &store, org, design.id, None)
                .await
                .map_err(failed)?;
            all.extend(comments.into_iter().map(|comment| Numbered {
                design: design.clone(),
                comment,
            }));
        }
        let key = |entry: &Numbered| {
            (
                entry.comment["createdAt"].to_string(),
                entry.comment["id"].to_string(),
            )
        };
        all.sort_by_key(key);
        Ok(all)
    }

    pub(super) async fn list_design_comments(&self) -> Result<Value, ToolError> {
        let all = self.comments().await?;
        let open = all
            .iter()
            .filter(|entry| entry.comment["status"] == "open")
            .count();
        let first = all.len().saturating_sub(LISTED_MAX);
        let listed: Vec<Value> = all
            .iter()
            .enumerate()
            .skip(first)
            .map(|(index, Numbered { design, comment })| {
                json!({
                    "number": index + 1,
                    "designId": design.id,
                    "design": design.title,
                    "screen": comment["path"],
                    "author": comment["authorName"],
                    "status": comment["status"],
                    "anchorState": comment["anchorState"],
                    "comment": cut(comment["body"].as_str().unwrap_or_default(), BODY_MAX),
                })
            })
            .collect();
        Ok(json!({ "open": open, "total": all.len(), "comments": listed }))
    }

    pub(super) async fn propose_send_comments(&self, input: &Value) -> Result<Value, ToolError> {
        let mut open = self.comments().await?;
        open.retain(|entry| entry.comment["status"] == "open");
        let mut designs: Vec<&Own> = Vec::new();
        for entry in &open {
            if !designs.iter().any(|design| design.id == entry.design.id) {
                designs.push(&entry.design);
            }
        }
        if designs.is_empty() {
            return Err(refused(
                "no_open_comments",
                "there are no open comments to send",
            ));
        }
        let design = named(&designs, input["designId"].as_str())?;
        let sent: Vec<&Value> = open
            .iter()
            .filter(|entry| entry.design.id == design.id)
            .take(SEND_MAX)
            .map(|entry| &entry.comment)
            .collect();
        if self.all_locked(design.id, &sent).await? {
            return Err(refused(
                "element_locked",
                "those comments are on locked elements; the person has to unlock them first",
            ));
        }
        let ids: Vec<&Value> = sent.iter().map(|comment| &comment["id"]).collect();
        self.confirm(
            "send_comments",
            json!({ "title": design.title, "designId": design.id, "commentIds": ids }),
        )
        .await?;
        Ok(
            json!({ "proposed": ids.len(), "title": design.title, "status": "waiting for the person to confirm" }),
        )
    }

    /// All of them on locked elements: there would be nothing the designer could do.
    async fn all_locked(&self, design: Uuid, comments: &[&Value]) -> Result<bool, ToolError> {
        let mut targets = Map::new();
        for comment in comments {
            let Some(element) = comment["anchor"]["elementId"].as_str() else {
                return Ok(false);
            };
            let path = comment["path"].as_str().unwrap_or_default();
            if let Value::Array(ids) = targets.entry(path).or_insert_with(|| json!([])) {
                ids.push(element.into());
            }
        }
        let store = self.store();
        let locks = store.list_locks(design).await.map_err(failed)?;
        for (path, elements) in &targets {
            let locked: Vec<&str> = locks
                .iter()
                .filter(|lock| lock.path == *path)
                .map(|lock| lock.element_id.as_str())
                .collect();
            let elements: Vec<&str> = elements
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            let file = store.read_file(design, path).await.map_err(failed)?;
            let content = file.map_or_else(String::new, |file| file.content);
            if !all_under_lock(&content, &locked, &elements) {
                return Ok(false);
            }
        }
        Ok(true)
    }

    pub(super) async fn show_design_version(&self, input: &Value) -> Result<Value, ToolError> {
        let own = self.own_designs().await?;
        let design = named(&own.iter().collect::<Vec<_>>(), input["designId"].as_str())?;
        let mut tx = self
            .scope
            .state
            .tenant(&self.scope.access.org_id)
            .await
            .map_err(failed)?;
        let revisions: Vec<(i32, String, chrono::DateTime<chrono::Utc>, Value)> = sqlx::query_as(
            "SELECT number, origin::text, created_at, files FROM design_revisions \
             WHERE design_id = $1 ORDER BY number",
        )
        .bind(design.id)
        .fetch_all(&mut *tx)
        .await
        .map_err(failed)?;
        let Some(version) = input["version"].as_f64() else {
            let versions: Vec<Value> = revisions
                .iter()
                .skip(revisions.len().saturating_sub(LISTED_MAX))
                .map(|(number, origin, at, _)| {
                    json!({ "version": number, "origin": origin, "at": iso(*at) })
                })
                .collect();
            return Ok(
                json!({ "designId": design.id, "current": design.revision, "versions": versions }),
            );
        };
        let found = revisions
            .iter()
            .find(|revision| (f64::from(revision.0) - version).abs() < f64::EPSILON)
            .ok_or_else(|| {
                refused(
                    "unknown_version",
                    format!("this design has versions 1 to {}", design.revision),
                )
            })?;
        let screens: Vec<&str> = found
            .3
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|file| file["path"].as_str())
            .filter(|path| is_screen(path))
            .collect();
        let fallback = screens
            .iter()
            .find(|path| **path == "index.html")
            .or(screens.first())
            .copied();
        let path = input["screen"]
            .as_str()
            .or(fallback)
            .filter(|path| screens.contains(path))
            .ok_or_else(|| refused("unknown_screen", "that version has no such screen"))?;
        let compare = input["compare"].as_bool().unwrap_or(false);
        self.events.push(json!({
            "type": "design_version", "designId": design.id, "path": path,
            "revision": found.0, "compare": compare,
        }));
        Ok(json!({
            "designId": design.id, "screen": path, "shown": found.0,
            "current": design.revision, "compare": compare,
        }))
    }
}
