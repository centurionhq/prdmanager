//! The writes of `projects.ts`: create, settings, archive and project members.

use std::sync::LazyLock;

use axum::{
    extract::{Path, State},
    Json,
};
use regex::Regex;
use serde_json::{json, Map, Value};
use uuid::Uuid;

use super::{
    conflict_if_taken,
    input::{invalid, length, string, Payload},
    Caller,
};
use crate::{
    auth::{self, OrgAccess, ProjectAccess},
    error::ApiError,
    orgs::{ProjectRow, ProjectSummary},
    permissions::{Action, ProjectRole},
    state::AppState,
};

type Reply = Result<Json<Value>, ApiError>;

const SLUG_TAKEN: &str = "a project with this slug already exists";
/// `Number.MAX_SAFE_INTEGER`, the most `z.number().int()` takes.
const SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

fn pattern(text: &str) -> Regex {
    Regex::new(text).expect("the pattern is valid")
}

static SLUG: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[a-z0-9]+(-[a-z0-9]+)*$"));
static SHA: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[0-9a-f]{7,40}$"));
static HASH: LazyLock<Regex> = LazyLock::new(|| pattern(r"^[0-9a-f]{64}$"));
static DOC_ID: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"^(MRD|PRD|FR|SDD|ADR|WO|ART|FB)-[0-9]{3,9}$"));
static REPOSITORY: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r"^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?/[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$")
});

/// A field of `projectSettingsSchema`.
enum Field {
    /// An object with these fields and no other.
    Object(&'static [(&'static str, Field)]),
    List(&'static Field),
    /// A string of `min..=max` characters.
    Text(usize, usize),
    Matching(&'static LazyLock<Regex>),
    Bool,
    Number {
        min: f64,
        max: f64,
        integer: bool,
    },
    OrNull(&'static Field),
    /// Inside a list, a field that cannot be left out.
    Required(&'static Field),
}

const fn integer(min: f64, max: f64) -> Field {
    Field::Number {
        min,
        max,
        integer: true,
    }
}

const FOLDER: Field = Field::Text(1, usize::MAX);
const POSITIVE: Field = integer(1.0, SAFE_INTEGER);

/// `projectSettingsSchema` of `packages/contracts`.
const SETTINGS: Field = Field::Object(&[
    (
        "folders",
        Field::Object(&[
            ("MRD", FOLDER),
            ("PRD", FOLDER),
            ("FR", FOLDER),
            ("SDD", FOLDER),
            ("ADR", FOLDER),
            ("WO", FOLDER),
            ("ART", FOLDER),
            ("FB", FOLDER),
        ]),
    ),
    ("ignore", Field::List(&FOLDER)),
    (
        "git",
        Field::Object(&[
            ("max_commits", integer(1.0, 100_000.0)),
            ("enforce_refs", Field::Bool),
            ("enforce_refs_since", Field::OrNull(&Field::Matching(&SHA))),
        ]),
    ),
    (
        "triage",
        Field::Object(&[
            (
                "auto_link_min_score",
                Field::Number {
                    min: f64::MIN_POSITIVE,
                    max: f64::MAX,
                    integer: false,
                },
            ),
            (
                "auto_link_margin",
                Field::Number {
                    min: 1.0,
                    max: f64::MAX,
                    integer: false,
                },
            ),
            ("max_candidates", integer(1.0, 50.0)),
            ("min_matched_terms", integer(0.0, SAFE_INTEGER)),
        ]),
    ),
    (
        "lifecycle",
        Field::Object(&[(
            "grandfathered",
            Field::List(&Field::Object(&[
                ("id", Field::Required(&Field::Matching(&DOC_ID))),
                ("hash", Field::Required(&Field::Matching(&HASH))),
            ])),
        )]),
    ),
    ("default_branch", Field::Text(1, 255)),
    (
        "github_repository",
        Field::OrNull(&Field::Matching(&REPOSITORY)),
    ),
    ("github_repository_id", Field::OrNull(&POSITIVE)),
    ("github_owner_id", Field::OrNull(&POSITIVE)),
    ("hash_algo_version", POSITIVE),
]);

/// The value as zod would give it, without the defaults: an integer written `5.0` comes out as `5`.
fn checked(field: &Field, value: &Value) -> Option<Value> {
    match field {
        Field::Object(fields) => {
            let object = value.as_object()?;
            let required_are_there = fields.iter().all(|(name, field)| {
                !matches!(field, Field::Required(_)) || object.contains_key(*name)
            });
            if !required_are_there {
                return None;
            }
            object
                .iter()
                .map(|(name, value)| {
                    let (_, field) = fields.iter().find(|(known, _)| known == name)?;
                    Some((name.clone(), checked(field, value)?))
                })
                .collect::<Option<Map<_, _>>>()
                .map(Value::Object)
        }
        Field::List(item) => value
            .as_array()?
            .iter()
            .map(|value| checked(item, value))
            .collect::<Option<Vec<_>>>()
            .map(Value::Array),
        Field::Text(min, max) => {
            let fits = (*min..=*max).contains(&length(value.as_str()?));
            fits.then(|| value.clone())
        }
        Field::Matching(pattern) => pattern.is_match(value.as_str()?).then(|| value.clone()),
        Field::Bool => value.is_boolean().then(|| value.clone()),
        Field::Number { min, max, integer } => {
            let number = value.as_f64()?;
            if number < *min || number > *max || (*integer && number.fract() != 0.0) {
                return None;
            }
            if *integer {
                #[allow(clippy::cast_possible_truncation)] // within the safe integers
                Some(Value::from(number as i64))
            } else {
                Some(value.clone())
            }
        }
        Field::OrNull(inner) => {
            if value.is_null() {
                Some(Value::Null)
            } else {
                checked(inner, value)
            }
        }
        Field::Required(inner) => checked(inner, value),
    }
}

/// `settings` parsed, with every default filled in, as it is stored.
fn settings(value: &Value) -> Result<Value, ApiError> {
    let value = checked(&SETTINGS, value).ok_or_else(invalid)?;
    let settings: crate::orgs::Settings = serde_json::from_value(value).map_err(|_| invalid())?;
    serde_json::to_value(settings).map_err(ApiError::internal)
}

fn summary(row: ProjectRow) -> Reply {
    Ok(Json(json!({ "project": ProjectSummary::try_from(row)? })))
}

fn project_id(access: &ProjectAccess) -> Result<Uuid, ApiError> {
    Uuid::parse_str(&access.project_id).map_err(ApiError::internal)
}

pub(super) async fn create(
    State(state): State<AppState>,
    org: OrgAccess,
    caller: Caller,
    payload: Payload,
) -> Reply {
    if !org.role.is_admin() {
        return Err(ApiError::forbidden());
    }
    let body = payload.object()?;
    let slug = string(body, "slug")?;
    let name = string(body, "name")?;
    if !SLUG.is_match(slug) || slug.len() > 64 || length(name) > 100 {
        return Err(invalid());
    }
    let settings = settings(body.get("settings").unwrap_or(&json!({})))?;
    let graph_project_id = format!("prj_{}", auth::hex(&auth::random_bytes::<8>()));
    let mut tx = state.tenant(&org.org_id).await?;
    let row: ProjectRow = sqlx::query_as(
        "INSERT INTO projects (org_id, slug, name, graph_project_id, settings)
         VALUES ($1,$2,$3,$4,$5)
         RETURNING id::text, slug, name, graph_project_id, settings, archived_at",
    )
    .bind(&org.org_id)
    .bind(slug)
    .bind(name)
    .bind(graph_project_id)
    .bind(sqlx::types::Json(&settings))
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| conflict_if_taken(error, SLUG_TAKEN))?;
    let id = Uuid::parse_str(&row.id).map_err(ApiError::internal)?;
    caller
        .audit_project(
            &mut tx,
            id,
            &org.session.user_id,
            "project.created",
            &row.id,
            json!({ "slug": row.slug }),
        )
        .await?;
    tx.commit().await?;
    summary(row)
}

pub(super) async fn update_settings(
    State(state): State<AppState>,
    access: ProjectAccess,
    caller: Caller,
    payload: Payload,
) -> Reply {
    access.require(Action::ManageProjectSettings)?;
    let new = settings(payload.object()?.get("settings").ok_or_else(invalid)?)?;
    let id = project_id(&access)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let before: sqlx::types::Json<Value> =
        sqlx::query_scalar("SELECT settings FROM projects WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    let row: ProjectRow = sqlx::query_as(
        "UPDATE projects SET settings = $2 WHERE id = $1
         RETURNING id::text, slug, name, graph_project_id, settings, archived_at",
    )
    .bind(id)
    .bind(sqlx::types::Json(&new))
    .fetch_one(&mut *tx)
    .await?;
    caller
        .audit_project(
            &mut tx,
            id,
            &access.user_id,
            "project.settings.updated",
            &row.id,
            json!({ "before": before.0, "after": new }),
        )
        .await?;
    tx.commit().await?;
    summary(row)
}

/// Idempotent: in the requested state nothing is written or audited.
async fn set_archived(
    state: &AppState,
    access: &ProjectAccess,
    caller: &Caller,
    archived: bool,
) -> Reply {
    access.require(Action::Archive)?;
    let id = project_id(access)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let changed: Option<ProjectRow> = sqlx::query_as(
        "UPDATE projects SET archived_at = CASE WHEN $2 THEN now() END
         WHERE id = $1 AND (archived_at IS NULL) = $2
         RETURNING id::text, slug, name, graph_project_id, settings, archived_at",
    )
    .bind(id)
    .bind(archived)
    .fetch_optional(&mut *tx)
    .await?;
    let row = if let Some(row) = changed {
        let action = if archived {
            "project.archived"
        } else {
            "project.unarchived"
        };
        let metadata = json!({ "slug": row.slug });
        caller
            .audit_project(&mut tx, id, &access.user_id, action, &row.id, metadata)
            .await?;
        row
    } else {
        sqlx::query_as(
            "SELECT id::text, slug, name, graph_project_id, settings, archived_at FROM projects
             WHERE id = $1",
        )
        .bind(id)
        .fetch_one(&mut *tx)
        .await?
    };
    tx.commit().await?;
    summary(row)
}

pub(super) async fn archive(
    State(state): State<AppState>,
    access: ProjectAccess,
    caller: Caller,
) -> Reply {
    set_archived(&state, &access, &caller, true).await
}

pub(super) async fn unarchive(
    State(state): State<AppState>,
    access: ProjectAccess,
    caller: Caller,
) -> Reply {
    set_archived(&state, &access, &caller, false).await
}

fn role_of(body: &Map<String, Value>) -> Result<&'static str, ApiError> {
    ProjectRole::parse(string(body, "role")?)
        .map(ProjectRole::as_str)
        .ok_or_else(invalid)
}

/// Writes the role, and closes what its user has open if they already had another.
async fn write_member(
    state: &AppState,
    access: &ProjectAccess,
    caller: &Caller,
    user_id: &str,
    role: &str,
    must_exist: bool,
) -> Reply {
    let id = project_id(access)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let before: Option<String> = sqlx::query_scalar(
        "SELECT role::text FROM project_members WHERE project_id = $1 AND user_id = $2 FOR UPDATE",
    )
    .bind(id)
    .bind(user_id)
    .fetch_optional(&mut *tx)
    .await?;
    if must_exist && before.is_none() {
        return Err(ApiError::not_found());
    }
    sqlx::query(
        "INSERT INTO project_members (project_id, org_id, user_id, role)
         VALUES ($1,$2,$3,$4::project_role)
         ON CONFLICT (project_id, user_id) DO UPDATE SET role = excluded.role",
    )
    .bind(id)
    .bind(&access.org_id)
    .bind(user_id)
    .bind(role)
    .execute(&mut *tx)
    .await?;
    let action = if must_exist {
        "project.member.role_changed"
    } else {
        "project.member.added"
    };
    caller
        .audit_project(
            &mut tx,
            id,
            &access.user_id,
            action,
            user_id,
            json!({ "role": role }),
        )
        .await?;
    if before.is_some() {
        auth::sessions::announce_revoked(&mut *tx, user_id).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({ "userId": user_id, "role": role })))
}

pub(super) async fn add_member(
    State(state): State<AppState>,
    access: ProjectAccess,
    caller: Caller,
    payload: Payload,
) -> Reply {
    access.require(Action::ManageMembers)?;
    let body = payload.object()?;
    let user_id = string(body, "userId")?;
    let role = role_of(body)?;
    let member: bool = sqlx::query_scalar(
        r#"SELECT EXISTS(SELECT 1 FROM "member" WHERE "organizationId" = $1 AND "userId" = $2)"#,
    )
    .bind(&access.org_id)
    .bind(user_id)
    .fetch_one(state.pool())
    .await?;
    if !member {
        return Err(ApiError::validation(
            "the user is not a member of this organization",
        ));
    }
    write_member(&state, &access, &caller, user_id, role, false).await
}

pub(super) async fn change_member(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path((_, _, user_id)): Path<(String, String, String)>,
    caller: Caller,
    payload: Payload,
) -> Reply {
    access.require(Action::ManageMembers)?;
    let role = role_of(payload.object()?)?;
    write_member(&state, &access, &caller, &user_id, role, true).await
}

/// The membership, the personal tokens scoped to the project and what is open, in one transaction.
pub(super) async fn remove_member(
    State(state): State<AppState>,
    access: ProjectAccess,
    Path((_, _, user_id)): Path<(String, String, String)>,
    caller: Caller,
) -> Reply {
    access.require(Action::ManageMembers)?;
    let id = project_id(&access)?;
    let mut tx = state.tenant(&access.org_id).await?;
    let removed = sqlx::query("DELETE FROM project_members WHERE project_id = $1 AND user_id = $2")
        .bind(id)
        .bind(&user_id)
        .execute(&mut *tx)
        .await?;
    if removed.rows_affected() == 0 {
        return Err(ApiError::not_found());
    }
    caller
        .audit_project(
            &mut tx,
            id,
            &access.user_id,
            "project.member.removed",
            &user_id,
            json!({}),
        )
        .await?;
    sqlx::query(
        "UPDATE api_tokens SET revoked_at = now()
         WHERE org_id = $1 AND kind = 'personal' AND user_id = $2 AND revoked_at IS NULL
           AND project_ids @> ARRAY[$3]",
    )
    .bind(&access.org_id)
    .bind(&user_id)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    auth::sessions::announce_revoked(&mut *tx, &user_id).await?;
    tx.commit().await?;
    Ok(Json(json!({ "userId": user_id })))
}
