//! The lanes of the one queue, and who runs each. A lane has a single owner: the Node server leaves
//! alone those named in [`RUST_LANES_VAR`], and among Rust processes a session lock in Postgres
//! decides.

use sqlx::{Connection, PgConnection, PgPool};

/// Both servers read it: the lanes Node does not run. Unset, Node runs them all.
pub const RUST_LANES_VAR: &str = "PRDM_RUST_JOB_LANES";

/// What a runner takes: a kind of job, or `video`, the exports that record one (migration 0112).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lane {
    Design,
    Export,
    Video,
}

impl Lane {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Design => "design",
            Self::Export => "export",
            Self::Video => "video",
        }
    }
}

/// The value of [`RUST_LANES_VAR`].
///
/// # Errors
/// If it names something that is not a lane: a typo would leave a lane to both servers, or to none.
pub fn rust_lanes(value: Option<&str>) -> Result<Vec<Lane>, String> {
    value
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(|name| {
            [Lane::Design, Lane::Export, Lane::Video]
                .into_iter()
                .find(|lane| lane.as_str() == name)
                .ok_or_else(|| format!("{RUST_LANES_VAR} takes design, export and video"))
        })
        .collect()
}

/// The right to run a lane, held while its connection lives.
pub struct LaneOwner {
    lane: Lane,
    connection: PgConnection,
}

impl LaneOwner {
    /// `None` while another process holds the lane.
    ///
    /// # Errors
    /// If the database fails.
    pub async fn acquire(pool: &PgPool, lane: Lane) -> sqlx::Result<Option<Self>> {
        // Its own connection, out of the pool: the lock is of the session.
        let mut connection = pool.acquire().await?.detach();
        let locked: bool =
            sqlx::query_scalar("SELECT pg_try_advisory_lock(hashtextextended($1, 0))")
                .bind(format!("prdm:agent-lane:{}", lane.as_str()))
                .fetch_one(&mut connection)
                .await?;
        Ok(locked.then_some(Self { lane, connection }))
    }

    #[must_use]
    pub fn lane(&self) -> Lane {
        self.lane
    }

    /// Fails once the connection, and so the lock, is gone.
    pub(super) async fn still_held(&mut self) -> sqlx::Result<()> {
        self.connection.ping().await
    }

    /// # Errors
    /// If the connection does not close cleanly; the lock goes with it either way.
    pub async fn release(self) -> sqlx::Result<()> {
        self.connection.close().await
    }
}
