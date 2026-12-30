//! `GET .../graph/full` served here instead of by Node (`packages/server/src/api/graph.ts`), with the
//! same session and role checks and the same body. It only reads: the session is not renewed.

use std::{net::IpAddr, str::FromStr, sync::Arc, time::Duration};

use axum::{
    extract::{FromRef, State},
    http::{header, HeaderName, HeaderValue},
    middleware,
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use falkordb::{FalkorAsyncClient, FalkorClientBuilder, FalkorConnectionInfo, FalkorValue};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use serde_json::{json, Value};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use tokio::sync::OnceCell;
use tower_http::compression::{predicate::SizeAbove, CompressionLayer};

use crate::auth::{session_cookie_name, AuthError, ProjectAccess, SessionAuth};

const PATH: &str = "/api/app/organizations/{org_slug}/projects/{project_slug}/graph/full";

/// `FULL_GRAPH` of `packages/core/src/graph/falkor/queries.ts`, with its projection written out.
const FULL_GRAPH: &str = "
  CALL { MATCH (n) WHERE (n:Node OR n:CodeRef OR n:Commit) AND n.project_id = $projectId RETURN collect(n) AS ns }
  CALL {
    MATCH (a)-[r:EVOLVES_FROM|ARCHITECTS|IMPLEMENTS|PROVIDES_CONTEXT_FOR|INFORMS|JUSTIFIED_BY|GOVERNED_BY|RESOLVES]->(b)
    WHERE a.project_id = $projectId AND b.project_id = $projectId
    RETURN collect(r) AS rs
  }
  RETURN [n IN ns | {ref: n.ref, label: [l IN labels(n) WHERE l <> 'Node'][0], kind: n.kind, title: coalesce(n.title, n.subject, n.key, n.id), status: n.status, date: n.date, sha: n.sha}] AS nodes,
         [r IN rs | {from: startNode(r).ref, to: endNode(r).ref, type: type(r), status: r.status, reviewNeeded: coalesce(r.review_needed, false)}] AS edges";

/// Longer than the longest query the server lets run, so only a mute server reaches it.
const RESPONSE_TIMEOUT: Duration = Duration::from_secs(65);

/// What the route reads from the environment. It holds secrets: its `Debug` shows none.
#[derive(Clone)]
pub struct Settings {
    database: PgConnectOptions,
    secret: String,
    cookie_name: &'static str,
    falkor_url: String,
    namespace: Option<String>,
    production: bool,
}

impl std::fmt::Debug for Settings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("graph::Settings")
    }
}

impl Settings {
    /// `None` unless `DATABASE_URL` (role `prdm_app`), `BETTER_AUTH_SECRET`, `PRDM_PUBLIC_URL` and
    /// `FALKORDB_PASSWORD` are all set.
    ///
    /// # Errors
    /// Returns a message naming the variable that is set to an invalid value, never the value.
    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Option<Self>, String> {
        let var = |name: &str| var(name).filter(|value| !value.is_empty());
        let (Some(database), Some(secret), Some(public_url), Some(password)) = (
            var("DATABASE_URL"),
            var("BETTER_AUTH_SECRET"),
            var("PRDM_PUBLIC_URL"),
            var("FALKORDB_PASSWORD"),
        ) else {
            return Ok(None);
        };
        let database = PgConnectOptions::from_str(&database)
            .map_err(|_| "DATABASE_URL is not a postgres URL")?;
        if secret.len() < 32 {
            return Err("BETTER_AUTH_SECRET must be at least 32 bytes".into());
        }
        let host = var("FALKORDB_HOST").unwrap_or_else(|| "127.0.0.1".into());
        // The password travels in clear: another machine needs the same opt-in as in Node.
        let local = host == "localhost" || host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback());
        if !local && var("PRDM_ALLOW_REMOTE_FALKORDB").as_deref() != Some("1") {
            return Err("FALKORDB_HOST is not this machine".into());
        }
        let port: u16 = var("PRDM_FALKORDB_PORT")
            .map_or(Ok(6379), |port| port.parse())
            .map_err(|_| "PRDM_FALKORDB_PORT is not a valid port")?;
        let host = if host.contains(':') {
            format!("[{host}]")
        } else {
            host
        };
        let password = utf8_percent_encode(&password, NON_ALPHANUMERIC);
        let node_env = var("NODE_ENV");
        Ok(Some(Self {
            database,
            secret,
            cookie_name: session_cookie_name(node_env.as_deref(), &public_url),
            falkor_url: format!("falkor://:{password}@{host}:{port}"),
            namespace: var("FALKORDB_GRAPH_NAMESPACE"),
            production: node_env.as_deref() == Some("production"),
        }))
    }
}

#[derive(Clone)]
struct Graph {
    auth: SessionAuth,
    /// Connects on the first read, and again on the next one if that fails.
    falkor: Arc<OnceCell<FalkorAsyncClient>>,
    settings: Arc<Settings>,
}

impl FromRef<Graph> for SessionAuth {
    fn from_ref(graph: &Graph) -> Self {
        graph.auth.clone()
    }
}

/// The route. Methods it does not serve go to `proxy`, like every other path.
pub(crate) fn router(settings: &Settings, proxy: Router) -> Router {
    let pool = PgPoolOptions::new()
        .max_connections(5)
        .acquire_timeout(Duration::from_secs(5))
        .connect_lazy_with(settings.database.clone());
    let state = Graph {
        auth: SessionAuth::new(pool, &settings.secret, settings.cookie_name),
        falkor: Arc::default(),
        settings: Arc::new(settings.clone()),
    };
    let route = get(full_graph)
        .layer(CompressionLayer::new().compress_when(SizeAbove::new(1024)))
        .layer(middleware::map_response_with_state(
            state.clone(),
            security_headers,
        ))
        .fallback_service(proxy);
    Router::new().route(PATH, route).with_state(state)
}

/// The headers Node puts on every response, with a policy that fits a JSON body.
async fn security_headers(State(graph): State<Graph>, mut response: Response) -> Response {
    let headers = response.headers_mut();
    let mut set = |name: HeaderName, value| headers.insert(name, HeaderValue::from_static(value));
    set(
        header::CONTENT_SECURITY_POLICY,
        "default-src 'none'; frame-ancestors 'none'",
    );
    set(header::X_CONTENT_TYPE_OPTIONS, "nosniff");
    set(header::REFERRER_POLICY, "no-referrer");
    if graph.settings.production {
        set(
            header::STRICT_TRANSPORT_SECURITY,
            "max-age=63072000; includeSubDomains; preload",
        );
    }
    response
}

async fn full_graph(State(graph): State<Graph>, access: ProjectAccess) -> Response {
    match graph.read(&access.graph_project_id).await {
        Ok(body) => Json(body).into_response(),
        Err(error) => {
            tracing::error!(%error, "graph read failed");
            AuthError::Internal.into_response()
        }
    }
}

impl Graph {
    async fn read(&self, project_id: &str) -> Result<Value, String> {
        let client = self
            .falkor
            .get_or_try_init(|| async {
                let info = FalkorConnectionInfo::try_from(self.settings.falkor_url.as_str())?;
                FalkorClientBuilder::new_async()
                    .with_connection_info(info)
                    .with_response_timeout(Some(RESPONSE_TIMEOUT))
                    .build()
                    .await
            })
            .await
            .map_err(|error| error.to_string())?;
        let namespace = self.settings.namespace.as_deref();
        let key = match namespace {
            Some(namespace) => format!("prdm:{namespace}:{{{project_id}}}"),
            None => format!("prdm:{{{project_id}}}"),
        };
        let mut graph = client.select_graph(key);
        let reply = graph
            .ro_query(FULL_GRAPH)
            .with_params([("projectId", project_id)])
            .execute()
            .await;
        let mut rows = match reply {
            Ok(reply) => reply.data,
            // A project that was never written has no graph to read.
            Err(error) if error.to_string().contains("empty key") => {
                return Ok(json!({ "nodes": [], "edges": [] }))
            }
            Err(error) => return Err(error.to_string()),
        };
        let row = futures_util::StreamExt::next(&mut rows)
            .await
            .ok_or("the graph query returned no row")?
            .map_err(|error| error.to_string())?;
        let mut columns = row.into_values().into_iter().map(to_json);
        match (columns.next(), columns.next()) {
            (Some(nodes), Some(edges)) => Ok(json!({ "nodes": nodes?, "edges": edges? })),
            _ => Err("the graph query returned other columns".into()),
        }
    }
}

/// Only what the query can return.
fn to_json(value: FalkorValue) -> Result<Value, String> {
    Ok(match value {
        FalkorValue::None => Value::Null,
        FalkorValue::Bool(value) => value.into(),
        FalkorValue::I64(value) => value.into(),
        FalkorValue::F64(value) => value.into(),
        FalkorValue::String(value) => value.into(),
        FalkorValue::Array(values) => values
            .into_iter()
            .map(to_json)
            .collect::<Result<Vec<_>, _>>()?
            .into(),
        FalkorValue::Map(entries) => entries
            .into_iter()
            .map(|(key, value)| Ok((key, to_json(value)?)))
            .collect::<Result<serde_json::Map<_, _>, String>>()?
            .into(),
        other => return Err(format!("unexpected graph value: {other:?}")),
    })
}
