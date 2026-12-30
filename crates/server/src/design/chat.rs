//! What a conversation of Construir asks of the designs beyond its own tools: what can be brought from
//! outside, and the design systems a confirmed card writes. The routes and these share their pieces.

use std::sync::Arc;

use axum::{body::Bytes, http::request::Parts};
use prdm_design_html::system::SystemDocument;
use serde_json::{json, Map, Value};
use uuid::Uuid;

use super::{
    catalog_routes, connector_routes, import_routes,
    routes::{Call, CommentRates},
    system_files as files, system_library,
    systems::{self, System, SystemDraft},
    NativeScreens,
};
use crate::{auth::ProjectAccess, designs::is_shipped_system, error::ApiError, state::AppState};

/// What `from_source` and `import_design` bring.
pub(crate) struct Gathered {
    pub title: String,
    pub files: Vec<(String, String)>,
    pub notes: Vec<String>,
}

/// Why nothing was brought.
pub(crate) enum Missed {
    /// The source refused or failed, in the words the person reads.
    Source(String),
    Broken(ApiError),
}

impl From<ApiError> for Missed {
    fn from(error: ApiError) -> Self {
        Self::Broken(error)
    }
}

fn call(state: &AppState, access: &ProjectAccess, slug: &str, parts: Parts) -> Call {
    let env = Arc::new(state.settings().design_env.clone());
    let params = vec![("org_slug".to_owned(), slug.to_owned())];
    let rates = CommentRates::default();
    Call::new(
        state.clone(),
        access.clone(),
        parts,
        Bytes::new(),
        params,
        rates,
        env,
    )
}

/// Why this server does not bring what `request` asks for; `None` when it does.
pub(crate) fn import_refusal(
    state: &AppState,
    access: &ProjectAccess,
    slug: &str,
    parts: Parts,
    request: &Value,
) -> Option<String> {
    import_routes::refusal(&call(state, access, slug, parts), request)
}

/// Reads what `request` asks for, through the single egress. A capture is one of `access`'s own files.
pub(crate) async fn gather(
    state: &AppState,
    access: &ProjectAccess,
    slug: &str,
    parts: Parts,
    request: &Value,
) -> Result<Gathered, Missed> {
    import_routes::gather(&call(state, access, slug, parts), request).await
}

/// A new design of the conversation with what was brought, or why the store would not keep it.
pub(crate) async fn create_imported(
    state: &AppState,
    access: &ProjectAccess,
    slug: &str,
    parts: Parts,
    title: &str,
    files: &[(String, String)],
    conversation: Uuid,
) -> Result<Uuid, ApiError> {
    let call = call(state, access, slug, parts);
    import_routes::keep(&call, title, files, Some(conversation)).await
}

/// A system of the project or one the server ships, as a conversation reads it.
pub(crate) struct Found {
    pub id: String,
    pub name: String,
    pub shipped: bool,
    pub approved: bool,
    /// Whether any of its versions was: what can be a project's default.
    pub ever_approved: bool,
    pub version: i32,
    pub category: String,
    pub document: Value,
}

fn project(access: &ProjectAccess) -> Result<Uuid, ApiError> {
    Uuid::parse_str(&access.project_id).map_err(ApiError::internal)
}

fn database(error: impl std::fmt::Display) -> ApiError {
    ApiError::internal(error.to_string())
}

/// `lookUpSystem`.
pub(crate) async fn find_system(
    state: &AppState,
    access: &ProjectAccess,
    id: &str,
) -> Result<Option<Found>, ApiError> {
    if is_shipped_system(id) {
        return Ok(
            system_library::shipped_document(id).map(|(name, document)| Found {
                id: id.to_owned(),
                name,
                shipped: true,
                approved: true,
                ever_approved: true,
                version: 1,
                category: document["category"].as_str().unwrap_or_default().to_owned(),
                document,
            }),
        );
    }
    let Ok(id) = Uuid::parse_str(id) else {
        return Ok(None);
    };
    let (pool, org, project) = (state.pool(), &access.org_id, project(access)?);
    let Some(system) = systems::find(pool, org, project, id)
        .await
        .map_err(database)?
    else {
        return Ok(None);
    };
    let document = systems::document(pool, org, project, id, system.version)
        .await
        .map_err(database)?;
    Ok(document.map(|document| Found {
        id: system.id.to_string(),
        name: system.name,
        shipped: false,
        approved: system.approved_version == Some(system.version),
        ever_approved: system.approved_version.is_some(),
        version: system.version,
        category: system.category,
        document,
    }))
}

/// The one the project designs with.
pub(crate) async fn default_system(
    state: &AppState,
    access: &ProjectAccess,
) -> Result<Option<String>, ApiError> {
    let (pool, org) = (state.pool(), &access.org_id);
    let found = crate::designgen::content::of_project(pool, org, project(access)?)
        .await
        .map_err(|error| ApiError::internal(error.to_string()))?;
    Ok(found.map(|system| system.id))
}

/// Every system: those the server ships, then the project's own.
pub(crate) async fn list_systems(
    state: &AppState,
    access: &ProjectAccess,
) -> Result<Vec<Value>, ApiError> {
    let mut all = Vec::new();
    for id in crate::designgen::content::ids() {
        if let Some((name, document)) = system_library::shipped_document(id) {
            all.push(json!({
                "id": id, "name": name, "category": document["category"], "source": "shipped",
                "status": "approved", "version": 1,
            }));
        }
    }
    let (pool, org) = (state.pool(), &access.org_id);
    for system in systems::list(pool, org, project(access)?)
        .await
        .map_err(database)?
    {
        let approved = system.approved_version == Some(system.version);
        all.push(json!({
            "id": system.id, "name": system.name, "category": system.category, "source": "project",
            "status": if approved { "approved" } else { "draft" }, "version": system.version,
        }));
    }
    Ok(all)
}

/// Taking a project's own system as the default, or leaving it, is the admin's call.
pub(crate) async fn activation_needs_admin(
    state: &AppState,
    access: &ProjectAccess,
    id: &str,
) -> Result<bool, ApiError> {
    if !is_shipped_system(id) {
        return Ok(true);
    }
    let (pool, org, project) = (state.pool(), &access.org_id, project(access)?);
    let current = systems::active_id(pool, org, project)
        .await
        .map_err(database)?;
    match current.filter(|current| !is_shipped_system(current)) {
        Some(current) => Ok(find_system(state, access, &current).await?.is_some()),
        None => Ok(false),
    }
}

/// An empty system with that name.
pub(crate) fn blank(name: &str) -> Value {
    serde_json::to_value(files::blank(name)).unwrap_or_default()
}

/// A system with the changes proposed in a conversation on it: what is not named stays as it was.
pub(crate) fn with_changes(mut document: Value, changes: &Value) -> Value {
    let Some(changes) = changes.as_object() else {
        return document;
    };
    for (key, value) in changes {
        match key.as_str() {
            "color" => {
                for scheme in ["light", "dark"] {
                    merge(&mut document["tokens"]["color"][scheme], &value[scheme]);
                }
            }
            "typography" | "spacing" | "radius" | "shadow" => {
                merge(&mut document["tokens"][key], value);
            }
            _ => document[key] = value.clone(),
        }
    }
    document
}

fn merge(into: &mut Value, from: &Value) {
    let Some(from) = from.as_object() else {
        return;
    };
    if !into.is_object() {
        *into = Value::Object(Map::new());
    }
    if let Some(into) = into.as_object_mut() {
        into.extend(from.clone());
    }
}

/// The document as it may be stored.
///
/// # Errors
/// What is wrong with it.
pub(crate) fn cleaned(document: Value) -> Result<Value, String> {
    let document: SystemDocument =
        serde_json::from_value(document).map_err(|_| "it is not a design system".to_owned())?;
    let document = document.cleaned()?;
    serde_json::to_value(document).map_err(|error| error.to_string())
}

/// A system read from attached or fetched text files.
pub(crate) fn from_files(name: &str, uploaded: &[(String, String)]) -> Option<Value> {
    let (document, _) = files::from_files(name, uploaded).ok()?;
    serde_json::to_value(document).ok()
}

/// The document of an exported `.zip`.
pub(crate) fn unpack(archive: &[u8]) -> Option<Value> {
    files::unpack(archive).ok()
}

/// Whether what was read from a site or a repository said anything at all.
pub(crate) fn says_nothing(document: &Value) -> bool {
    let empty = |value: &Value| value.as_object().is_none_or(Map::is_empty);
    let tokens = &document["tokens"];
    document["rules"] == ""
        && document["voice"] == ""
        && empty(&tokens["color"]["light"])
        && empty(&tokens["color"]["dark"])
        && ["typography", "spacing", "radius", "shadow"]
            .iter()
            .all(|group| empty(&tokens[group]))
}

/// What of a fetched design can say something about a system: its styles and texts.
pub(crate) fn readable(files: &[(String, String)]) -> Vec<(String, String)> {
    let style = regex::Regex::new(r"(?is)<style\b[^>]*>(.*?)</style>").ok();
    files
        .iter()
        .filter_map(|(path, content)| {
            if path.rsplit_once('.').is_none_or(|(_, end)| end != "html") {
                return Some((path.clone(), content.clone()));
            }
            let styles: Vec<&str> = style
                .as_ref()?
                .captures_iter(content)
                .filter_map(|found| Some(found.get(1)?.as_str()))
                .collect();
            (!styles.is_empty()).then(|| (format!("{path}.css"), styles.join("\n")))
        })
        .collect()
}

fn draft_of(document: Value) -> SystemDraft {
    let text = |key: &str| document[key].as_str().unwrap_or_default().to_owned();
    let (name, category) = (text("name"), text("category"));
    SystemDraft {
        document,
        name,
        category,
    }
}

/// A new draft system of an already cleaned document.
pub(crate) async fn create_system(
    state: &AppState,
    access: &ProjectAccess,
    document: Value,
    origin: &Value,
) -> Result<System, ApiError> {
    let (pool, org) = (state.pool(), &access.org_id);
    let draft = draft_of(document);
    let user = &access.user_id;
    systems::create(pool, org, project(access)?, &draft, origin, user)
        .await
        .map_err(database)
}

/// The next version of one, over `version`; `None` when somebody else wrote meanwhile.
pub(crate) async fn save_system(
    state: &AppState,
    access: &ProjectAccess,
    id: Uuid,
    version: i32,
    document: Value,
) -> Result<Option<System>, ApiError> {
    let (pool, org) = (state.pool(), &access.org_id);
    let draft = draft_of(document);
    let user = &access.user_id;
    match systems::save(pool, org, project(access)?, id, version, &draft, user).await {
        Ok(saved) => Ok(saved),
        Err(super::DesignError::Refused(..)) => Ok(None),
        Err(error) => Err(database(error)),
    }
}

/// Approves `version`, if it is still the latest.
pub(crate) async fn approve_system(
    state: &AppState,
    access: &ProjectAccess,
    id: Uuid,
    version: i32,
) -> Result<Option<System>, ApiError> {
    let (pool, org) = (state.pool(), &access.org_id);
    let user = &access.user_id;
    match systems::approve(pool, org, project(access)?, id, version, user).await {
        Ok(approved) => Ok(approved),
        Err(super::DesignError::Refused(..)) => Ok(None),
        Err(error) => Err(database(error)),
    }
}

pub(crate) async fn set_default(
    state: &AppState,
    access: &ProjectAccess,
    id: &str,
) -> Result<(), ApiError> {
    let (pool, org) = (state.pool(), &access.org_id);
    systems::set_active(pool, org, project(access)?, id, &access.user_id)
        .await
        .map_err(database)
}

/// What the store would refuse of these files.
pub(crate) fn storable(
    state: &AppState,
    org: &str,
    files: &[(String, String)],
) -> Result<(), String> {
    let store = super::DesignStore::new(state.pool().clone(), org, Arc::new(NativeScreens));
    let files: Vec<(&str, &str)> = files
        .iter()
        .map(|(path, content)| (path.as_str(), content.as_str()))
        .collect();
    store
        .assert_storable(&files)
        .map_err(|error| error.to_string())
}

fn quiet(state: &AppState, access: &ProjectAccess) -> Call {
    let (parts, ()) = axum::http::Request::new(()).into_parts();
    call(state, access, "", parts)
}

fn unread(_: super::routes::Stop) -> ApiError {
    ApiError::internal("the source could not be read")
}

/// The connectors of the project, as `(key, name, status)`.
pub(crate) async fn data_sources(
    state: &AppState,
    access: &ProjectAccess,
) -> Result<Vec<(String, String, &'static str)>, ApiError> {
    connector_routes::sources(&quiet(state, access))
        .await
        .map_err(unread)
}

/// What one connector answers now: `(data, fetched_at, down)`; `None` for a key the project has not.
pub(crate) async fn data_reading(
    state: &AppState,
    access: &ProjectAccess,
    key: &str,
) -> Result<Option<(Value, Option<String>, bool)>, ApiError> {
    connector_routes::reading(&quiet(state, access), key)
        .await
        .map_err(unread)
}

/// Whether the files of an own skill or template would be taken.
pub(crate) fn accepts_content(skill: bool, files: &[(String, String)], deck: bool) -> bool {
    catalog_routes::accepts(skill, files, deck)
}
