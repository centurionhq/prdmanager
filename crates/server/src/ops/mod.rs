//! The subcommands of `prdm-server` that operate an installation, instead of the scripts of
//! `packages/server` (PRD-050, `docs/model/node-removal.md`).

pub mod deploy;
pub(crate) mod env;
#[cfg(test)]
mod fake;
pub mod graph_rebuild;
pub mod migrate;
pub mod system;
pub mod tailnet;

use std::{collections::HashMap, path::PathBuf};

use sqlx::{postgres::PgConnectOptions, Connection, PgConnection, PgPool};

use crate::{state::falkor_url, store::graph::GraphPublisher};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

const USAGE: &str = "usage: prdm-server [--env-file <path>] [<command>]
  (no command)                    serve
  check-config                    say whether the environment would serve, and stop
  bootstrap-superadmin [--additional]
  migrate [--status]              apply the pending migrations (DATABASE_MIGRATION_URL)
  collab-owner [status|node|rust] who writes the collaborative state (DATABASE_MIGRATION_URL)
  graph-rebuild                   republish every project into FalkorDB
  smoke-check                     GET /api/health on this machine
  deploy                          build this checkout and restart its units
  rollback <sha>                  git revert, then deploy
  expose-tailnet [--dry-run|--revert]";

/// The variables of the process and, behind them, those of `--env-file`.
#[derive(Default)]
pub struct Vars {
    file: HashMap<String, String>,
}

impl Vars {
    #[must_use]
    pub fn get(&self, name: &str) -> Option<String> {
        std::env::var(name)
            .ok()
            .or_else(|| self.file.get(name).cloned())
            .filter(|value| !value.is_empty())
    }

    fn required(&self, name: &str) -> Result<String> {
        self.get(name)
            .ok_or_else(|| format!("{name} must be set").into())
    }
}

/// What the arguments ask for.
pub enum Invocation {
    /// Serve, or `check-config`: the caller's business, with these variables.
    Serve { check: bool, vars: Vars },
    /// A command that ran: the exit code of the process.
    Done(i32),
}

/// Runs the command the arguments name, if they name one. An unknown argument is refused: it must
/// not start a server.
pub async fn run(arguments: impl IntoIterator<Item = String>) -> Invocation {
    let mut arguments: Vec<String> = arguments.into_iter().collect();
    let mut vars = Vars::default();
    let mut env_file = PathBuf::from(".env");
    if arguments.first().is_some_and(|first| first == "--env-file") {
        if arguments.len() < 2 {
            eprintln!("{USAGE}");
            return Invocation::Done(2);
        }
        env_file = arguments[1].clone().into();
        arguments.drain(..2);
        match std::fs::read_to_string(&env_file) {
            Ok(content) => vars.file = env::parse(&content),
            Err(error) => {
                eprintln!("cannot read {}: {error}", env_file.display());
                return Invocation::Done(1);
            }
        }
    }
    let words: Vec<&str> = arguments.iter().map(String::as_str).collect();
    let outcome = match words.as_slice() {
        [] => return Invocation::Serve { check: false, vars },
        ["check-config"] => return Invocation::Serve { check: true, vars },
        ["bootstrap-superadmin", flags @ ..] if flags.iter().all(|f| *f == "--additional") => {
            crate::bootstrap_superadmin_command(!flags.is_empty(), |name| vars.get(name)).await
        }
        ["migrate"] => migrate_command(&vars, false).await,
        ["migrate", "--status"] => migrate_command(&vars, true).await,
        ["collab-owner"] => collab_owner(&vars, "status").await,
        ["collab-owner", wanted @ ("status" | "node" | "rust")] => {
            collab_owner(&vars, wanted).await
        }
        ["graph-rebuild"] => graph_rebuild_command(&vars).await,
        ["smoke-check"] => deploy::smoke_check(&mut machine(), &vars).await,
        ["deploy"] => deploy::deploy(&mut machine(), &vars).await,
        ["rollback", sha] => deploy::rollback(&mut machine(), &vars, sha).await,
        ["expose-tailnet", flags @ ..]
            if flags.iter().all(|f| matches!(*f, "--dry-run" | "--revert")) =>
        {
            expose_tailnet(&vars, env_file, flags).await
        }
        _ => {
            eprintln!("{USAGE}");
            return Invocation::Done(2);
        }
    };
    Invocation::Done(match outcome {
        Ok(()) => 0,
        Err(error) => {
            eprintln!("[prdm-server {}] {error}", words[0]);
            1
        }
    })
}

/// The checkout the command is run from.
fn machine() -> system::Machine {
    system::Machine { root: ".".into() }
}

async fn owner_connection(vars: &Vars) -> Result<PgConnection> {
    let url = vars.required("DATABASE_MIGRATION_URL")?;
    PgConnection::connect(&url)
        .await
        .map_err(|_| "cannot connect with DATABASE_MIGRATION_URL".into())
}

async fn migrate_command(vars: &Vars, dry: bool) -> Result<()> {
    let mut conn = owner_connection(vars).await?;
    let tags = migrate::migrate(&mut conn, dry).await?;
    let verb = if dry { "pending" } else { "applied" };
    for tag in &tags {
        println!("{verb}: {tag}");
    }
    println!("{} migration(s) {verb}", tags.len());
    if !dry {
        collab_owner(vars, "status").await?;
    }
    Ok(())
}

/// The switch waits for the writes under way; a server with documents open is not told.
async fn collab_owner(vars: &Vars, wanted: &str) -> Result<()> {
    let mut conn = owner_connection(vars).await?;
    let query = if wanted == "status" {
        "SELECT owner, epoch FROM collab_owner WHERE $1 = 'status'"
    } else {
        "SELECT owner, epoch FROM collab_switch_owner($1)"
    };
    let state: Option<(String, i64)> = sqlx::query_as(query)
        .bind(wanted)
        .fetch_optional(&mut conn)
        .await?;
    let (owner, epoch) = state.unwrap_or_else(|| ("node".into(), 0));
    println!("collaboration owner: {owner} (epoch {epoch})");
    Ok(())
}

async fn graph_rebuild_command(vars: &Vars) -> Result<()> {
    let database: PgConnectOptions = vars
        .required("DATABASE_URL")?
        .parse()
        .map_err(|_| "DATABASE_URL is not a postgres URL")?;
    let url = falkor_url(|name| vars.get(name), &vars.required("FALKORDB_PASSWORD")?)?;
    let graph = GraphPublisher::new(
        &url.replacen("falkor:", "redis:", 1),
        vars.get("FALKORDB_GRAPH_NAMESPACE"),
    )?;
    let pool = PgPool::connect_with(database)
        .await
        .map_err(|_| "cannot connect with DATABASE_URL")?;
    let report = graph_rebuild::rebuild(&pool, &graph, |line| println!("{line}")).await?;
    let failed = report.failed.len();
    println!(
        "graph rebuilt: {} project(s), {failed} failed",
        report.rebuilt
    );
    for failure in &report.failed {
        eprintln!("  {failure}");
    }
    if failed > 0 {
        return Err(format!("{failed} project(s) could not be published").into());
    }
    Ok(())
}

async fn expose_tailnet(vars: &Vars, env_file: PathBuf, flags: &[&str]) -> Result<()> {
    let home = std::env::var_os("HOME").ok_or("HOME is unset")?;
    let exposure = tailnet::Exposure {
        env_file,
        state_file: PathBuf::from(home).join(".local/state/prdmanager/tailnet-expose.json"),
        unit: deploy::service(vars),
    };
    let dry = flags.contains(&"--dry-run");
    if flags.contains(&"--revert") {
        exposure.revert(&mut machine(), dry).await
    } else {
        exposure.expose(&mut machine(), dry).await
    }
}
