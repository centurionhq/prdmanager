//! Handing the conversation's designs to whoever builds, from the chat (`design-delivery.ts`).
//! Associating, publishing and approving only leave a card: the person's click does it. Looking at the
//! approved revision changes nothing.

use std::fmt::Write as _;

use prdm_agent::ToolError;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sqlx::PgConnection;
use uuid::Uuid;

use super::{
    super::tools::{failed, ConstruirTools},
    refused,
};
use crate::{
    agent::store,
    design::pins::{self, PinRecord, PinnedSystem, PINNED_KINDS},
    designs::iso,
    livedoc::{versions, Doc},
    permissions::{can, Action},
};

const WAITING: &str = "waiting for the person to confirm";

/// A design of this conversation, as its delivery reads it.
struct Delivered {
    id: Uuid,
    title: String,
    revision: i32,
    document: Option<Uuid>,
}

#[derive(sqlx::FromRow)]
struct Document {
    id: Uuid,
    doc_id: String,
    kind: String,
    state: String,
}

/// Which design system, and with which tokens, the card's designs were seen with.
fn stamp(system: Option<&PinnedSystem>) -> String {
    let seen = system.map_or(Value::Null, |system| {
        json!([system.id, system.version, system.tokens_css])
    });
    Sha256::digest(seen.to_string().as_bytes())
        .iter()
        .fold(String::new(), |mut hex, byte| {
            let _ = write!(hex, "{byte:02x}");
            hex
        })
}

/// The screens that differ between two revisions, by each file's own version.
fn changed_screens(
    before: &[(String, i32)],
    after: &[(String, i32)],
) -> Vec<(String, &'static str)> {
    let screens = |files: &[(String, i32)]| {
        files
            .iter()
            .filter(|(path, _)| pins::is_screen(path))
            .cloned()
            .collect::<std::collections::BTreeMap<_, _>>()
    };
    let (then, now) = (screens(before), screens(after));
    let mut changes: Vec<(String, &str)> = now
        .iter()
        .filter_map(|(path, version)| match then.get(path) {
            None => Some((path.clone(), "added")),
            Some(old) if old != version => Some((path.clone(), "modified")),
            Some(_) => None,
        })
        .chain(
            then.keys()
                .filter(|path| !now.contains_key(*path))
                .map(|path| (path.clone(), "removed")),
        )
        .collect();
    changes.sort();
    changes
}

async fn files_of(
    conn: &mut PgConnection,
    design: Uuid,
    revision: i32,
) -> Result<Vec<(String, i32)>, ToolError> {
    let files = pins::revision_files(conn, design, revision)
        .await
        .map_err(failed)?;
    Ok(files
        .unwrap_or_default()
        .into_iter()
        .map(|file| (file.path, file.version))
        .collect())
}

impl ConstruirTools {
    async fn delivery_tx(&self) -> Result<sqlx::Transaction<'static, sqlx::Postgres>, ToolError> {
        let org = &self.scope.access.org_id;
        self.scope.state.tenant(org).await.map_err(failed)
    }

    fn project(&self) -> Result<Uuid, ToolError> {
        Uuid::parse_str(&self.scope.access.project_id).map_err(failed)
    }

    /// A design of this conversation: a card cannot reach another one's.
    async fn own_design(&self, input: &Value) -> Result<Delivered, ToolError> {
        let id = input["designId"]
            .as_str()
            .and_then(|id| Uuid::parse_str(id).ok());
        let found: Option<(Uuid, String, i32, Option<Uuid>)> = sqlx::query_as(
            "SELECT id, title, revision, document_id FROM design_projects \
             WHERE id = $1 AND project_id = $2 AND conversation_id = $3",
        )
        .bind(id)
        .bind(self.project()?)
        .bind(self.scope.conversation)
        .fetch_optional(&mut *self.delivery_tx().await?)
        .await
        .map_err(failed)?;
        let (id, title, revision, document) = found.ok_or_else(|| {
            refused(
                "unknown_design",
                "this conversation has no design with that id",
            )
        })?;
        Ok(Delivered {
            id,
            title,
            revision,
            document,
        })
    }

    async fn document_row(&self, id: Uuid) -> Result<Option<Document>, ToolError> {
        sqlx::query_as(
            "SELECT id, doc_id, kind::text AS kind, workflow_state::text AS state \
             FROM documents WHERE id = $1 AND project_id = $2",
        )
        .bind(id)
        .bind(self.project()?)
        .fetch_optional(&mut *self.delivery_tx().await?)
        .await
        .map_err(failed)
    }

    /// The conversation's document, read again: an earlier call of the turn may have changed it.
    async fn document_now(&self) -> Result<Option<Document>, ToolError> {
        let id: Option<Uuid> =
            sqlx::query_scalar("SELECT document_id FROM agent_conversations WHERE id = $1")
                .bind(self.scope.conversation)
                .fetch_one(&mut *self.delivery_tx().await?)
                .await
                .map_err(failed)?;
        match id {
            Some(id) if self.scope.doc_id.get().is_some() => self.document_row(id).await,
            _ => Ok(None),
        }
    }

    /// The conversation's document, when designs are approved with it.
    async fn pinning_document(&self) -> Result<Document, ToolError> {
        let document = self
            .document_now()
            .await?
            .ok_or_else(|| refused("no_document", "this conversation has no document yet"))?;
        if !PINNED_KINDS.contains(&document.kind.as_str()) {
            return Err(refused(
                "kind_pins_nothing",
                format!(
                    "designs are not approved with a {}; offer this for an MRD, BC, PRD or FR",
                    document.kind
                ),
            ));
        }
        Ok(document)
    }

    async fn may_publish(&self) -> Result<bool, ToolError> {
        let access = &self.scope.access;
        let role = store::role(
            self.scope.state.pool(),
            &access.org_id,
            &access.project_id,
            &access.user_id,
        )
        .await
        .map_err(failed)?;
        Ok(role.is_some_and(|role| can(role, Action::Publish)))
    }

    async fn pinned_system(&self) -> Result<Option<PinnedSystem>, ToolError> {
        let org = &self.scope.access.org_id;
        pins::pinned_design_system(self.scope.state.pool(), org, self.project()?)
            .await
            .map_err(failed)
    }

    async fn preview_of(
        &self,
        document: Uuid,
        system: Option<&PinnedSystem>,
    ) -> Result<(Vec<Value>, Vec<String>), ToolError> {
        let system = system.map(|system| system.id.as_str());
        pins::publication_preview(
            &mut *self.delivery_tx().await?,
            self.project()?,
            document,
            system,
        )
        .await
        .map_err(failed)
    }

    async fn pin_of(&self, design: Uuid) -> Result<Option<PinRecord>, ToolError> {
        pins::ruling_pin(&mut *self.delivery_tx().await?, design)
            .await
            .map_err(failed)
    }

    pub(super) async fn propose_design_link(&self, input: &Value) -> Result<Value, ToolError> {
        let design = self.own_design(input).await?;
        let document = self.document_now().await?.ok_or_else(|| {
            refused(
                "no_document",
                "this conversation has no document to associate it with",
            )
        })?;
        let mut card =
            json!({ "title": design.title, "designId": design.id, "docId": document.doc_id });
        if let Some(anchor) = input["sectionAnchor"].as_str() {
            card["sectionAnchor"] = anchor.into();
        }
        self.confirm("link_design", card).await?;
        Ok(
            json!({ "proposed": "link_design", "title": design.title, "docId": document.doc_id, "status": WAITING }),
        )
    }

    pub(super) async fn propose_design_unlink(&self, input: &Value) -> Result<Value, ToolError> {
        let design = self.own_design(input).await?;
        let document = match design.document {
            Some(id) => self.document_row(id).await?,
            None => None,
        };
        let document = document.ok_or_else(|| {
            refused(
                "not_linked",
                "that design is not associated with any document",
            )
        })?;
        let mut card =
            json!({ "title": design.title, "designId": design.id, "docId": document.doc_id });
        if let Some(pin) = self.pin_of(design.id).await? {
            card["approved"] =
                json!({ "revision": pin.revision, "approvedAt": iso(pin.pinned_at) });
        }
        self.confirm("unlink_design", card).await?;
        Ok(
            json!({ "proposed": "unlink_design", "title": design.title, "docId": document.doc_id, "status": WAITING }),
        )
    }

    /// The version a publication would take: what the person typed by hand is in no version yet, so
    /// one that has it is captured.
    async fn version_to_publish(&self, document: &Document) -> Result<(String, String), ToolError> {
        let latest: Option<(String, String)> = sqlx::query_as(
            "SELECT id::text, content_hash FROM document_versions WHERE document_id = $1 \
             ORDER BY version_no DESC LIMIT 1",
        )
        .bind(document.id)
        .fetch_optional(&mut *self.delivery_tx().await?)
        .await
        .map_err(failed)?;
        let latest = latest.ok_or_else(|| {
            refused(
                "not_publishable",
                "the document has nothing written to publish",
            )
        })?;
        let typed: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM doc_updates WHERE document_id = $1 AND actor_kind IS DISTINCT FROM 'system' \
             AND received_at > (SELECT created_at FROM document_versions WHERE id::text = $2))",
        )
        .bind(document.id)
        .bind(&latest.0)
        .fetch_one(&mut *self.delivery_tx().await?)
        .await
        .map_err(failed)?;
        if !typed {
            return Ok(latest);
        }
        let access = self.scope.access.clone();
        let doc = Doc::find(self.scope.state.clone(), access, &document.doc_id)
            .await
            .map_err(failed)?;
        let hash = versions::content_hash(&doc).await.map_err(failed)?;
        if hash == latest.1 {
            return Ok(latest);
        }
        let captured = versions::capture(&doc, "review_request", None)
            .await
            .map_err(failed)?;
        Ok(captured.map_or(latest, |version| (version.id, version.content_hash)))
    }

    pub(super) async fn propose_publish(&self) -> Result<Value, ToolError> {
        if !self.may_publish().await? {
            return Err(refused(
                "cannot_publish",
                "this person may not publish; say a project admin has to",
            ));
        }
        let document = self.pinning_document().await?;
        if !matches!(document.state.as_str(), "draft" | "in_review") {
            return Err(refused(
                "not_publishable",
                format!(
                    "{} is {}; to approve its designs as they are now use propose_design_approval",
                    document.doc_id, document.state
                ),
            ));
        }
        let system = self.pinned_system().await?;
        let (designs, skipped) = self.preview_of(document.id, system.as_ref()).await?;
        if designs.is_empty() {
            return Err(refused("no_designs", "the document has no design with something to fix: the person publishes it from the editor, with «Revisar y publicar»"));
        }
        let (version, hash) = self.version_to_publish(&document).await?;
        let listed: Vec<Value> = designs
            .iter()
            .map(|d| json!({ "title": d["title"], "revision": d["revision"], "generating": d["generating"] }))
            .collect();
        self.confirm(
            "publish_document",
            json!({
                "title": document.doc_id, "docId": document.doc_id, "versionId": version,
                "contentHash": hash, "designs": designs, "skipped": skipped,
                "systemStamp": stamp(system.as_ref()),
            }),
        )
        .await?;
        Ok(
            json!({ "proposed": "publish_document", "title": document.doc_id, "designs": listed, "status": WAITING }),
        )
    }

    pub(super) async fn propose_design_approval(&self, input: &Value) -> Result<Value, ToolError> {
        let document = self.pinning_document().await?;
        if document.state != "published" {
            return Err(refused(
                "not_published",
                format!(
                    "{} is not published: publishing it approves its designs",
                    document.doc_id
                ),
            ));
        }
        let system = self.pinned_system().await?;
        let only = input["designId"].as_str().map(str::to_lowercase);
        let (designs, _) = self.preview_of(document.id, system.as_ref()).await?;
        let mut differing = Vec::new();
        for design in designs {
            let id = design["designId"].as_str().unwrap_or_default();
            if only.as_deref().is_some_and(|only| only != id) {
                continue;
            }
            let id = Uuid::parse_str(id).map_err(failed)?;
            let pin = self.pin_of(id).await?;
            if pin.as_ref().map(|pin| i64::from(pin.revision)) != design["revision"].as_i64() {
                differing.push((id, design, pin));
            }
        }
        if differing.is_empty() {
            return Err(refused(
                "nothing_to_approve",
                "what is approved is already what there is now",
            ));
        }
        if !self.may_publish().await? {
            let approved = match differing.as_slice() {
                [(_, _, pin)] => pin.as_ref().map(|pin| pin.revision),
                _ => None,
            };
            self.confirm(
                "approval_denied",
                json!({ "title": document.doc_id, "approved": approved }),
            )
            .await?;
            return Ok(
                json!({ "proposed": "approval_denied", "title": document.doc_id, "status": "this person may not approve; a project admin can" }),
            );
        }
        let mut designs = Vec::new();
        for (id, mut design, pin) in differing {
            if let Some(pin) = pin {
                let mut tx = self.delivery_tx().await?;
                let now = design["revision"]
                    .as_i64()
                    .and_then(|n| i32::try_from(n).ok());
                let before = files_of(&mut tx, id, pin.revision).await?;
                let after = files_of(&mut tx, id, now.unwrap_or_default()).await?;
                let changes = changed_screens(&before, &after);
                let count = |kind: &str| changes.iter().filter(|change| change.1 == kind).count();
                design["replaces"] = pin.revision.into();
                design["changes"] = json!({ "modified": count("modified"), "added": count("added"), "removed": count("removed") });
            }
            designs.push(design);
        }
        self.confirm(
            "approve_designs",
            json!({
                "title": document.doc_id, "docId": document.doc_id, "designs": designs,
                "systemStamp": stamp(system.as_ref()),
            }),
        )
        .await?;
        Ok(json!({ "proposed": "approve_designs", "title": document.doc_id, "status": WAITING }))
    }

    /// The design with its approved revision, or a refusal that says there is none.
    async fn approved_design(&self, input: &Value) -> Result<(Delivered, PinRecord), ToolError> {
        let design = self.own_design(input).await?;
        let pin = self
            .pin_of(design.id)
            .await?
            .ok_or_else(|| refused("no_approved_version", "that design has no approved version"))?;
        Ok((design, pin))
    }

    pub(super) async fn show_approved_design(&self, input: &Value) -> Result<Value, ToolError> {
        let (design, pin) = self.approved_design(input).await?;
        let files = files_of(&mut *self.delivery_tx().await?, design.id, pin.revision).await?;
        let html = |path: &str| path.rsplit_once('.').is_some_and(|(_, e)| e == "html");
        let path = files
            .iter()
            .find(|(path, _)| path == "index.html")
            .or_else(|| files.iter().find(|(path, _)| html(path)))
            .map(|(path, _)| path)
            .ok_or_else(|| refused("no_screens", "the approved revision has no screen"))?;
        self.events.push(json!({
            "type": "design_version", "designId": design.id, "path": path,
            "revision": pin.revision, "compare": false, "approved": true,
        }));
        Ok(json!({ "shown": pin.revision, "title": design.title }))
    }

    pub(super) async fn compare_with_approved(&self, input: &Value) -> Result<Value, ToolError> {
        let (design, pin) = self.approved_design(input).await?;
        let mut tx = self.delivery_tx().await?;
        let approved = files_of(&mut tx, design.id, pin.revision).await?;
        let current: Vec<(String, i32)> = sqlx::query_as(
            r#"SELECT path, version FROM design_files WHERE design_id = $1 ORDER BY path COLLATE "C""#,
        )
        .bind(design.id)
        .fetch_all(&mut *tx)
        .await
        .map_err(failed)?;
        let screens: Vec<Value> = changed_screens(&approved, &current)
            .iter()
            .map(|(path, change)| json!({ "path": path, "change": change }))
            .collect();
        let system = self.pinned_system().await?;
        let tokens_changed =
            system.as_ref().map_or("", |s| s.tokens_css.as_str()) != pin.tokens_css;
        if !screens.is_empty() || tokens_changed {
            let name = match &system {
                Some(system) => pins::system_name(&mut tx, &system.id)
                    .await
                    .map_err(failed)?,
                None => None,
            };
            self.events.push(json!({
                "type": "design_approval_compare", "designId": design.id, "approved": pin.revision,
                "current": design.revision, "screens": screens, "tokensChanged": tokens_changed,
                "designSystem": name,
            }));
        }
        Ok(
            json!({ "approved": pin.revision, "current": design.revision, "screens": screens, "tokensChanged": tokens_changed }),
        )
    }
}
