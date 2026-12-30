//! The publication of a project's graph, as `graph/falkor/write.ts`: the snapshot is written whole
//! into a shadow graph and `RENAME`d over the live one, watching it from before its owner is read.
//! It talks to `FalkorDB` through `redis`: the `falkordb` client has neither `WATCH` nor `MULTI`.

use std::{
    sync::LazyLock,
    time::{Duration, Instant},
};

use redis::{aio::MultiplexedConnection, AsyncConnectionConfig, Value as Reply};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use uuid::Uuid;

use super::{code_state::BaselineWindow, StoreError};
use crate::{
    engine::{GovernedRef, Project},
    rules::{
        drift::{Commit, ReviewNeeded},
        frontmatter_document::ParsedDoc,
        frontmatter_js::stringify,
    },
};

const BATCH: usize = 500;
/// A shadow graph abandoned by a killed process expires by itself.
const SHADOW_TTL_MS: i64 = 60 * 60 * 1000;
const PUBLISH_ATTEMPTS: u32 = 3;
const SCHEMA_TIMEOUT: Duration = Duration::from_secs(30);
/// Longer than the longest query the server lets run.
const RESPONSE_TIMEOUT: Duration = Duration::from_secs(65);

/// The statements of `queries.ts`, generated from the TypeScript source.
#[derive(Deserialize)]
struct Cypher {
    #[serde(rename = "INDEXES")]
    indexes: Vec<String>,
    #[serde(rename = "UNIQUE_CONSTRAINTS")]
    unique_constraints: Vec<(String, String)>,
    #[serde(rename = "PROJECT_FINGERPRINT_CHECK")]
    fingerprint: String,
    #[serde(rename = "PROJECT_UPSERT")]
    upsert: String,
    #[serde(rename = "mergeNodes")]
    nodes: Map<String, Value>,
    #[serde(rename = "mergeEdges")]
    edges: Map<String, Value>,
    #[serde(rename = "MERGE_ACTORS")]
    actors: String,
    #[serde(rename = "MERGE_GOVERNED")]
    governed: String,
    #[serde(rename = "MERGE_COMMITS")]
    commits: String,
    #[serde(rename = "MERGE_BELONGS_TO")]
    belongs_to: String,
}

static CYPHER: LazyLock<Cypher> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../shared/cypher.json"))
        .expect("cypher.json is generated")
});

/// What a publication writes (`GraphSnapshot`).
#[derive(Debug, Clone, Default)]
pub struct Snapshot {
    pub docs: Vec<ParsedDoc>,
    pub governed: Vec<GovernedRef>,
    pub review_needed: Vec<ReviewNeeded>,
    pub commits: Vec<Commit>,
    pub commits_window: Option<BaselineWindow>,
}

/// A parameter as the Node client writes it into the query: NULs are dropped, `"` and `\` escaped.
fn literal(out: &mut String, value: &Value) -> Result<(), StoreError> {
    match value {
        Value::Null | Value::Bool(_) | Value::Number(_) => out.push_str(&stringify(value)),
        Value::String(text) => {
            out.push('"');
            for c in text.chars().filter(|c| *c != '\0') {
                if matches!(c, '"' | '\\') {
                    out.push('\\');
                }
                out.push(c);
            }
            out.push('"');
        }
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                literal(out, item)?;
            }
            out.push(']');
        }
        Value::Object(map) => {
            out.push('{');
            for (i, (key, item)) in map.iter().enumerate() {
                let name = |c: char| c.is_ascii_alphanumeric() || c == '_';
                if !key.starts_with(|c: char| name(c) && !c.is_ascii_digit())
                    || !key.chars().all(name)
                {
                    return Err(StoreError::Refused(format!(
                        "invalid graph property name: {}",
                        stringify(&Value::from(key.as_str()))
                    )));
                }
                if i > 0 {
                    out.push(',');
                }
                out.push_str(key);
                out.push(':');
                literal(out, item)?;
            }
            out.push('}');
        }
    }
    Ok(())
}

/// The query with its `CYPHER name=value` header.
fn with_params(query: &str, params: &[(&str, &Value)]) -> Result<String, StoreError> {
    if params.is_empty() {
        return Ok(query.to_owned());
    }
    let mut out = String::from("CYPHER ");
    for (name, value) in params {
        out.push_str(name);
        out.push('=');
        literal(&mut out, value)?;
        out.push(' ');
    }
    out.push_str(query);
    Ok(out)
}

fn text(reply: &Reply) -> Option<String> {
    redis::from_redis_value::<String>(reply.clone()).ok()
}

/// The column `name` of a `GRAPH.RO_QUERY` reply: header, rows, statistics.
fn column(reply: &Reply, name: &str) -> Vec<Option<String>> {
    let Reply::Array(parts) = reply else {
        return Vec::new();
    };
    let (Some(Reply::Array(header)), Some(Reply::Array(rows))) = (parts.first(), parts.get(1))
    else {
        return Vec::new();
    };
    let Some(at) = header.iter().position(|h| text(h).as_deref() == Some(name)) else {
        return Vec::new();
    };
    rows.iter()
        .map(|row| match row {
            Reply::Array(cells) => cells.get(at).and_then(text),
            _ => None,
        })
        .collect()
}

async fn write(
    conn: &mut MultiplexedConnection,
    key: &str,
    query: &str,
    params: &[(&str, &Value)],
) -> Result<(), StoreError> {
    let query = with_params(query, params)?;
    redis::cmd("GRAPH.QUERY")
        .arg(key)
        .arg(query)
        .exec_async(conn)
        .await?;
    Ok(())
}

/// A graph that was never written has nothing to read.
async fn read(
    conn: &mut MultiplexedConnection,
    key: &str,
    query: &str,
    params: &[(&str, &Value)],
) -> Result<Reply, StoreError> {
    let query = with_params(query, params)?;
    let reply = redis::cmd("GRAPH.RO_QUERY")
        .arg(key)
        .arg(query)
        .query_async(conn)
        .await;
    match reply {
        Err(error) if error.to_string().contains("empty key") => Ok(Reply::Nil),
        other => Ok(other?),
    }
}

/// Another checkout bound to the same graph is never overwritten in silence.
async fn assert_owner(
    conn: &mut MultiplexedConnection,
    key: &str,
    project: &Project,
) -> Result<(), StoreError> {
    let id = Value::from(project.graph_project_id.as_str());
    let reply = read(conn, key, &CYPHER.fingerprint, &[("projectId", &id)]).await?;
    match column(&reply, "fingerprint").into_iter().next().flatten() {
        Some(bound) if !bound.is_empty() && bound != root(project.id) => {
            Err(StoreError::Refused(format!(
                "project {} is bound to {bound}; run `prdm project claim` if this checkout should take over",
                project.graph_project_id
            )))
        }
        _ => Ok(()),
    }
}

/// The fingerprint of a project of the server (`saasProjectRoot`).
#[must_use]
pub fn root(project: Uuid) -> String {
    format!("saas://project/{project}")
}

async fn create_schema(conn: &mut MultiplexedConnection, key: &str) -> Result<(), StoreError> {
    for statement in &CYPHER.indexes {
        write(conn, key, statement, &[]).await?;
    }
    for (label, property) in &CYPHER.unique_constraints {
        redis::cmd("GRAPH.CONSTRAINT")
            .arg(&[
                "CREATE",
                key,
                "UNIQUE",
                "NODE",
                label,
                "PROPERTIES",
                "1",
                property,
            ])
            .exec_async(conn)
            .await?;
    }
    // Constraints and indexes are built asynchronously.
    let started = Instant::now();
    loop {
        let constraints = read(conn, key, "CALL db.constraints()", &[]).await?;
        let indexes = read(
            conn,
            key,
            "CALL db.indexes() YIELD status RETURN status",
            &[],
        )
        .await?;
        let mut states = column(&constraints, "status");
        states.extend(column(&indexes, "status"));
        if states.iter().all(|s| s.as_deref() == Some("OPERATIONAL")) {
            return Ok(());
        }
        let failed = states.iter().any(|s| s.as_deref() == Some("FAILED"));
        if failed || started.elapsed() > SCHEMA_TIMEOUT {
            return Err(StoreError::Refused(
                "FalkorDB did not build the graph schema".to_owned(),
            ));
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// `buildNodeRows`.
fn node_row(project: &str, doc: &ParsedDoc) -> Value {
    let node = &doc.node;
    let mut props = node.props.clone();
    let fields = [
        ("id", json!(node.id)),
        ("ref", json!(node.id)),
        ("project_id", json!(project)),
        ("kind", json!(node.kind)),
        ("title", json!(node.title)),
        ("body", json!(node.body)),
        ("status", json!(node.status)),
        ("tags", json!(node.tags)),
        ("tags_text", json!(node.tags.join(" "))),
        ("source_path", json!(node.source_path)),
        ("created_at", json!(node.created_at)),
        ("content_hash", json!(node.content_hash)),
    ];
    props.extend(fields.map(|(key, value)| (key.to_owned(), value)));
    json!({ "id": node.id, "label": node.label, "props": props })
}

/// `groupActors`.
fn actor_rows(docs: &[ParsedDoc]) -> Vec<Value> {
    let mut actors: Vec<(&str, &str, Vec<&str>)> = Vec::new();
    for doc in docs {
        let Some(actor) = &doc.actor else { continue };
        match actors.iter_mut().find(|(id, ..)| *id == actor.id) {
            Some((.., work_orders)) => work_orders.push(doc.id()),
            None => actors.push((&actor.id, &actor.kind, vec![doc.id()])),
        }
    }
    actors
        .into_iter()
        .map(|(id, kind, orders)| json!({ "id": id, "kind": kind, "workOrders": orders }))
        .collect()
}

async fn each(
    conn: &mut MultiplexedConnection,
    key: &str,
    query: &str,
    project: &Value,
    name: &str,
    rows: &[Value],
) -> Result<(), StoreError> {
    for batch in rows.chunks(BATCH) {
        let batch = Value::from(batch.to_vec());
        write(conn, key, query, &[("projectId", project), (name, &batch)]).await?;
    }
    Ok(())
}

fn values<T: Serialize>(rows: &[T]) -> Result<Vec<Value>, StoreError> {
    rows.iter()
        .map(serde_json::to_value)
        .collect::<Result<_, _>>()
        .map_err(|error| StoreError::Refused(error.to_string()))
}

async fn fill(
    conn: &mut MultiplexedConnection,
    key: &str,
    project: &Project,
    snapshot: &Snapshot,
) -> Result<(), StoreError> {
    let id = Value::from(project.graph_project_id.as_str());
    create_schema(conn, key).await?;
    redis::cmd("PEXPIRE")
        .arg(key)
        .arg(SHADOW_TTL_MS)
        .exec_async(conn)
        .await?;

    let window = snapshot.commits_window.as_ref();
    let header = [
        ("projectId", id.clone()),
        ("name", json!(project.name)),
        ("root", json!(root(project.id))),
        (
            "updatedAt",
            json!(super::code_state::iso(chrono::Utc::now())),
        ),
        (
            "commitsBranch",
            json!(window.and_then(|w| w.branch.as_ref())),
        ),
        ("commitsSha", json!(window.map(|w| &w.sha))),
        (
            "commitsReportedAt",
            json!(window.and_then(|w| w.reported_at.as_ref())),
        ),
    ];
    let header: Vec<_> = header.iter().map(|(name, value)| (*name, value)).collect();
    write(conn, key, &CYPHER.upsert, &header).await?;

    let nodes: Vec<Value> = snapshot
        .docs
        .iter()
        .map(|doc| node_row(&project.graph_project_id, doc))
        .collect();
    for (label, query) in &CYPHER.nodes {
        let rows: Vec<Value> = nodes
            .iter()
            .filter(|n| n["label"] == label.as_str())
            .cloned()
            .collect();
        each(
            conn,
            key,
            query.as_str().unwrap_or_default(),
            &id,
            "nodes",
            &rows,
        )
        .await?;
    }
    for (rel, query) in &CYPHER.edges {
        let rows: Vec<Value> = snapshot
            .docs
            .iter()
            .flat_map(|doc| &doc.edges)
            .filter(|e| e.rel == *rel)
            .map(|e| {
                let props = if e.rel == "ARCHITECTS" {
                    let review = snapshot
                        .review_needed
                        .iter()
                        .any(|r| r.blueprint_id == e.from && r.feature_id == e.to);
                    json!({ "review_needed": review })
                } else {
                    json!({})
                };
                json!({ "from": e.from, "to": e.to, "type": e.rel, "props": props })
            })
            .collect();
        each(
            conn,
            key,
            query.as_str().unwrap_or_default(),
            &id,
            "edges",
            &rows,
        )
        .await?;
    }
    let actors = actor_rows(&snapshot.docs);
    each(conn, key, &CYPHER.actors, &id, "actors", &actors).await?;
    let governed = values(&snapshot.governed)?;
    each(conn, key, &CYPHER.governed, &id, "governed", &governed).await?;
    let commits = values(&snapshot.commits)?;
    each(conn, key, &CYPHER.commits, &id, "commits", &commits).await?;
    write(conn, key, &CYPHER.belongs_to, &[("projectId", &id)]).await
}

/// Where the graphs are published. Cheap to clone; it connects on each publication.
#[derive(Debug, Clone)]
pub struct GraphPublisher {
    client: redis::Client,
    namespace: Option<String>,
}

impl GraphPublisher {
    /// `url` is `redis://:password@host:port`; `namespace` is `FALKORDB_GRAPH_NAMESPACE`.
    ///
    /// # Errors
    /// If the URL does not hold.
    pub fn new(url: &str, namespace: Option<String>) -> Result<Self, StoreError> {
        Ok(Self {
            client: redis::Client::open(url)?,
            namespace: namespace.filter(|n| !n.is_empty()),
        })
    }

    /// The key of the graph of a project.
    #[must_use]
    pub fn key(&self, graph_project_id: &str) -> String {
        match &self.namespace {
            Some(namespace) => format!("prdm:{namespace}:{{{graph_project_id}}}"),
            None => format!("prdm:{{{graph_project_id}}}"),
        }
    }

    async fn connect(&self) -> Result<MultiplexedConnection, StoreError> {
        let config = AsyncConnectionConfig::new().set_response_timeout(Some(RESPONSE_TIMEOUT));
        Ok(self
            .client
            .get_multiplexed_async_connection_with_config(&config)
            .await?)
    }

    /// Replaces the graph of the project with the snapshot. A change of the live graph meanwhile
    /// aborts the swap and the snapshot is written again.
    ///
    /// # Errors
    /// If the graph belongs to another owner or `FalkorDB` fails; the live graph stays as it was.
    pub async fn publish(&self, project: &Project, snapshot: &Snapshot) -> Result<(), StoreError> {
        let live = self.key(&project.graph_project_id);
        let mut conn = self.connect().await?;
        for attempt in 1.. {
            let shadow = format!("{live}:tmp:{}", Uuid::new_v4());
            match self
                .attempt(&mut conn, &live, &shadow, project, snapshot)
                .await
            {
                Ok(true) => break,
                outcome => {
                    // Best effort: the publication's own error is the one to report.
                    let _ = redis::cmd("DEL").arg(&shadow).exec_async(&mut conn).await;
                    outcome?;
                    if attempt >= PUBLISH_ATTEMPTS {
                        return Err(StoreError::Refused(
                            "the graph kept changing while it was being published".to_owned(),
                        ));
                    }
                }
            }
        }
        Ok(())
    }

    /// `false` when the watched graph changed and nothing was swapped.
    async fn attempt(
        &self,
        conn: &mut MultiplexedConnection,
        live: &str,
        shadow: &str,
        project: &Project,
        snapshot: &Snapshot,
    ) -> Result<bool, StoreError> {
        // `WATCH` belongs to its connection: one of its own, dropped with the attempt.
        let mut watcher = self.connect().await?;
        redis::cmd("WATCH")
            .arg(live)
            .exec_async(&mut watcher)
            .await?;
        assert_owner(conn, live, project).await?;
        fill(conn, shadow, project, snapshot).await?;
        let swapped: Option<Vec<Reply>> = redis::pipe()
            .atomic()
            .cmd("PERSIST")
            .arg(shadow)
            .cmd("RENAME")
            .arg(shadow)
            .arg(live)
            .query_async(&mut watcher)
            .await?;
        Ok(swapped.is_some())
    }
}
