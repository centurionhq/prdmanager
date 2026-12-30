//! What every handler of the gateway shares: the Postgres pool, the graph store and the settings they
//! come from.

use std::{net::IpAddr, str::FromStr, sync::Arc, time::Duration};

use axum::extract::FromRef;
use falkordb::{
    FalkorAsyncClient, FalkorClientBuilder, FalkorConnectionInfo, FalkorValue, RetryPolicy,
};
use futures_util::StreamExt;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use reqwest::Url;
use serde_json::Value;
use sqlx::{
    postgres::{PgConnectOptions, PgPoolOptions},
    PgPool, Postgres, Transaction,
};
use tokio::sync::OnceCell;

use crate::{
    auth::{mail::Mailer, session_cookie_name, BearerAuth, SessionAuth},
    collab::live::LiveDocs,
    error::ApiError,
    store::graph::GraphPublisher,
};

/// The query parameters [`AppState::graph_rows`] takes.
pub use falkordb::IntoFalkorParams;

/// Longer than the longest query the server lets run, so only a mute server reaches it.
const RESPONSE_TIMEOUT: Duration = Duration::from_secs(65);
/// Attempts of a graph read that meets dropped connections: more than the pool holds.
const GRAPH_ATTEMPTS: u32 = 10;

/// What the routes served here read from the environment. It holds secrets: its `Debug` shows none.
#[derive(Clone)]
pub struct Settings {
    database: PgConnectOptions,
    pub(crate) secret: String,
    pub(crate) public_url: Url,
    /// `PRDM_PUBLIC_URL` as it was written: the audience of the OIDC tokens.
    pub(crate) audience: String,
    /// `PRDM_PREVIEW_URL`, as an origin.
    pub(crate) preview_origin: Option<String>,
    falkor_url: String,
    /// `PRDM_TRUSTED_ORIGINS`: who may send a request that writes.
    trusted_origins: Vec<String>,
    namespace: Option<String>,
    /// `PRDM_GATEWAY_COLLAB_INTERNAL_URL` and `PRDM_COLLAB_INTERNAL_SECRET`: without both, a write
    /// that reaches an open document is left to Node.
    pub(crate) live_docs: Option<LiveDocs>,
    /// `PRDM_GATEWAY_LIVEDOC=1`: the routes that need the live document are served here, never by
    /// Node. Only with `live_docs`, once Rust owns the collaboration.
    pub(crate) live_routes: bool,
    pub(crate) node_env: Option<String>,
    /// `/api/auth/*`, served here. `None`, the default, forwards it to Node.
    pub(crate) auth: Option<AuthRoutes>,
    /// `PRDM_GATEWAY_DESIGN=1`: the design routes are served here. Off by default.
    pub(crate) design: bool,
    /// What the design routes read besides the flag.
    pub(crate) design_env: crate::design::Env,
    /// `PRDM_GATEWAY_ROUTES=1`: the MCP methods and routes of the app that were left to Node
    /// (WO-1364). Off by default.
    pub(crate) routes: bool,
    /// Design exports and previews (WO-1362). Off by default.
    pub(crate) exports: crate::exports::Flags,
    /// The chat of the document agent, served here. `None`, the default, forwards it to Node.
    pub(crate) agent: Option<std::sync::Arc<crate::agent::Settings>>,
    /// The `design` job lane, run here. `None`, the default, leaves it to Node.
    pub(crate) design_lane: Option<std::sync::Arc<crate::designgen::Settings>>,
}

/// What `/api/auth/*` needs besides the rest.
#[derive(Clone)]
pub(crate) struct AuthRoutes {
    pub(crate) mailer: Mailer,
    /// `PRDM_TRUSTED_ORIGINS` and `BETTER_AUTH_TRUSTED_ORIGINS`.
    pub(crate) trusted_origins: Vec<String>,
}

impl std::fmt::Debug for Settings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("state::Settings")
    }
}

/// The link to `prdm-collab`, and whether the routes of the live document are served here.
fn live_documents(
    var: impl Fn(&str) -> Option<String>,
) -> Result<(Option<LiveDocs>, bool), String> {
    let live_docs = match (
        var("PRDM_GATEWAY_COLLAB_INTERNAL_URL"),
        var("PRDM_COLLAB_INTERNAL_SECRET"),
    ) {
        (Some(url), Some(secret)) => Some(
            crate::config::loopback_origin(&url)
                .and_then(|url| LiveDocs::new(&url, &secret))
                .ok_or("PRDM_GATEWAY_COLLAB_INTERNAL_URL must be http://<loopback ip>:<port>")?,
        ),
        _ => None,
    };
    let routes = flag(
        "PRDM_GATEWAY_LIVEDOC",
        var("PRDM_GATEWAY_LIVEDOC").as_deref(),
    )?;
    if routes && live_docs.is_none() {
        return Err("PRDM_GATEWAY_LIVEDOC=1 needs PRDM_GATEWAY_COLLAB_INTERNAL_URL and PRDM_COLLAB_INTERNAL_SECRET".into());
    }
    Ok((live_docs, routes))
}

/// A preview on the app's own origin would put a design next to the session (ADR-013 D2).
fn own_origin(preview: Option<&str>, public_url: &Url, trusted: &[String]) -> Result<(), String> {
    let trusted = trusted.iter().filter_map(|origin| Url::parse(origin).ok());
    let mut taken = std::iter::once(public_url.clone()).chain(trusted);
    if taken.any(|url| preview == Some(url.origin().ascii_serialization().as_str())) {
        return Err("PRDM_PREVIEW_URL must be an origin of its own".into());
    }
    Ok(())
}

/// The URL of the graph store of `FALKORDB_HOST` and `PRDM_FALKORDB_PORT`, with its password.
pub(crate) fn falkor_url(
    var: impl Fn(&str) -> Option<String>,
    password: &str,
) -> Result<String, String> {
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
    let password = utf8_percent_encode(password, NON_ALPHANUMERIC);
    Ok(format!("falkor://:{password}@{host}:{port}"))
}

/// A switch that is off unless it says `1`.
fn flag(name: &str, value: Option<&str>) -> Result<bool, String> {
    match value {
        None | Some("0") => Ok(false),
        Some("1") => Ok(true),
        Some(_) => Err(format!("{name} must be 0 or 1")),
    }
}

impl Settings {
    /// `None` unless `DATABASE_URL` (role `prdm_app`), `BETTER_AUTH_SECRET`, `PRDM_PUBLIC_URL` and
    /// `FALKORDB_PASSWORD` are all set: without them nothing is served here and all is proxied.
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
        let (live_docs, live_routes) = live_documents(var)?;
        let audience = public_url.clone();
        let public_url = Url::parse(&public_url).map_err(|_| "PRDM_PUBLIC_URL is not a URL")?;
        let preview_origin = var("PRDM_PREVIEW_URL")
            .map(|value| {
                Url::parse(&value)
                    .ok()
                    .filter(|url| matches!(url.scheme(), "http" | "https"))
                    .map(|url| url.origin().ascii_serialization())
                    .ok_or("PRDM_PREVIEW_URL is not an http(s) origin")
            })
            .transpose()?;
        let falkor_url = falkor_url(var, &password)?;
        let list = |name: &str| {
            var(name)
                .unwrap_or_default()
                .split(',')
                .map(str::trim)
                .filter(|origin| !origin.is_empty())
                .map(str::to_owned)
                .collect::<Vec<_>>()
        };
        let trusted_origins = list("PRDM_TRUSTED_ORIGINS");
        own_origin(preview_origin.as_deref(), &public_url, &trusted_origins)?;
        let auth = match var("PRDM_GATEWAY_AUTH").as_deref() {
            None | Some("0") => None,
            Some("1") => Some(AuthRoutes {
                mailer: Mailer::from_vars(var).map_err(|error| error.to_string())?,
                trusted_origins: [trusted_origins.clone(), list("BETTER_AUTH_TRUSTED_ORIGINS")]
                    .concat(),
            }),
            Some(_) => return Err("PRDM_GATEWAY_AUTH must be 0 or 1".into()),
        };
        let design = flag("PRDM_GATEWAY_DESIGN", var("PRDM_GATEWAY_DESIGN").as_deref())?;
        let routes = flag("PRDM_GATEWAY_ROUTES", var("PRDM_GATEWAY_ROUTES").as_deref())?;
        Ok(Some(Self {
            routes,
            database,
            secret,
            public_url,
            audience,
            preview_origin,
            falkor_url,
            trusted_origins,
            auth,
            design,
            design_env: crate::design::Env::from_vars(var)?,
            exports: crate::exports::Flags::from_vars(var)?,
            agent: crate::agent::Settings::from_vars(var)?,
            design_lane: crate::designgen::Settings::from_vars(var)?,
            namespace: var("FALKORDB_GRAPH_NAMESPACE"),
            live_docs,
            live_routes,
            node_env: var("NODE_ENV"),
        }))
    }
}

impl Settings {
    /// Where the writes publish the graph; `None` leaves it to Node.
    pub(crate) fn graph_publisher(&self) -> Option<GraphPublisher> {
        let url = self.falkor_url.replacen("falkor://", "redis://", 1);
        GraphPublisher::new(&url, self.namespace.clone()).ok()
    }
}

/// Cheap to clone. Nothing connects until the first request that needs it.
#[derive(Clone)]
pub struct AppState {
    pool: PgPool,
    auth: SessionAuth,
    bearer: BearerAuth,
    /// Connects on the first read, and again on the next one if that fails.
    falkor: Arc<OnceCell<FalkorAsyncClient>>,
    settings: Arc<Settings>,
    /// Where the writes publish the graph.
    graph: Option<GraphPublisher>,
    /// `PRDM_TRUST_PROXY`.
    trust_proxy: bool,
}

impl FromRef<AppState> for SessionAuth {
    fn from_ref(state: &AppState) -> Self {
        state.auth.clone()
    }
}

impl FromRef<AppState> for BearerAuth {
    fn from_ref(state: &AppState) -> Self {
        state.bearer.clone()
    }
}

impl AppState {
    pub(crate) fn settings(&self) -> &Settings {
        &self.settings
    }

    pub(crate) fn new(settings: &Settings, trust_proxy: bool) -> Self {
        let pool = PgPoolOptions::new()
            .max_connections(10)
            .acquire_timeout(Duration::from_secs(5))
            .connect_lazy_with(settings.database.clone());
        let cookie =
            session_cookie_name(settings.node_env.as_deref(), settings.public_url.as_str());
        Self {
            auth: SessionAuth::new(pool.clone(), &settings.secret, cookie)
                .with_trusted_origins(&settings.trusted_origins),
            bearer: BearerAuth::new(pool.clone(), trust_proxy, &settings.trusted_origins),
            pool,
            falkor: Arc::default(),
            settings: Arc::new(settings.clone()),
            trust_proxy,
            // The same server and password as the reads, in the scheme of the `redis` client.
            graph: GraphPublisher::new(
                &settings.falkor_url.replacen("falkor:", "redis:", 1),
                settings.namespace.clone(),
            )
            .map_err(|error| tracing::error!(%error, "writes of the graph are left to Node"))
            .ok(),
        }
    }

    pub(crate) fn graph_publisher(&self) -> Option<&GraphPublisher> {
        self.graph.as_ref()
    }

    pub(crate) fn live_docs(&self) -> Option<&LiveDocs> {
        self.settings.live_docs.as_ref()
    }

    pub(crate) fn trust_proxy(&self) -> bool {
        self.trust_proxy
    }

    /// The `prdm_app` pool, for the tables without row level security (`user`, `organization`,
    /// `member`...). Anything that belongs to an organization goes through [`AppState::tenant`].
    #[must_use]
    pub fn pool(&self) -> &PgPool {
        &self.pool
    }

    /// A transaction that sees the rows of `org_id`, like `withTenantTx` in Node. Take the id from an
    /// access extractor, never from the request. Dropping it rolls it back.
    ///
    /// # Errors
    /// If there is no connection to be had.
    pub async fn tenant(&self, org_id: &str) -> Result<Transaction<'static, Postgres>, ApiError> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("SELECT set_config('app.org_id', $1, true)")
            .bind(org_id)
            .execute(&mut *tx)
            .await?;
        Ok(tx)
    }

    /// Where the reads that find a project dirty publish its graph.
    ///
    /// # Errors
    /// If the settings of the graph store do not hold.
    pub(crate) fn publisher(&self) -> Result<GraphPublisher, ApiError> {
        let url = self
            .settings
            .falkor_url
            .replacen("falkor://", "redis://", 1);
        GraphPublisher::new(&url, self.settings.namespace.clone()).map_err(ApiError::internal)
    }

    /// Runs a read-only query on the graph of one project and returns its rows as JSON values.
    /// `$projectId` is always bound, as in Node; every `MATCH` must filter by it. A project that was
    /// never written has no rows. Nodes and edges cannot be returned whole: project their fields.
    ///
    /// # Errors
    /// If the store cannot be reached, refuses the query or returns another kind of value.
    pub async fn graph_rows<P: IntoFalkorParams>(
        &self,
        graph_project_id: &str,
        cypher: &str,
        params: P,
    ) -> Result<Vec<Vec<Value>>, ApiError> {
        let client = self
            .falkor
            .get_or_try_init(|| async {
                let info = FalkorConnectionInfo::try_from(self.settings.falkor_url.as_str())?;
                FalkorClientBuilder::new_async()
                    .with_connection_info(info)
                    .with_response_timeout(Some(RESPONSE_TIMEOUT))
                    // A dropped connection is replaced on the query that finds it, which fails: after a
                    // restart of the store that is one per connection of the pool (8).
                    .with_retry_policy(RetryPolicy::read_only().max_attempts(GRAPH_ATTEMPTS))
                    .build()
                    .await
            })
            .await?;
        let key = match self.settings.namespace.as_deref() {
            Some(namespace) => format!("prdm:{namespace}:{{{graph_project_id}}}"),
            None => format!("prdm:{{{graph_project_id}}}"),
        };
        let mut graph = client.select_graph(key);
        let reply = graph
            .ro_query(cypher)
            .with_param("projectId", graph_project_id)
            .with_params(params)
            .execute()
            .await;
        let mut stream = match reply {
            Ok(reply) => reply.data,
            Err(error) if error.to_string().contains("empty key") => return Ok(Vec::new()),
            Err(error) => return Err(error.into()),
        };
        let mut rows = Vec::new();
        while let Some(row) = stream.next().await {
            let columns = row?.into_values().into_iter().map(to_json);
            rows.push(
                columns
                    .collect::<Result<_, _>>()
                    .map_err(ApiError::internal)?,
            );
        }
        Ok(rows)
    }
}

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
