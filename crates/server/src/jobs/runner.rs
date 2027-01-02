//! Runs the jobs of one lane (`jobs/runner.ts`): holds a lease on each while its handler runs, and
//! tells the handler to stop when the job is cancelled, the lease is lost or the server stops. A job
//! whose process died is taken over once its lease expires, and its handler runs again.

use std::{future::Future, sync::Arc, time::Duration};

use futures_util::future::BoxFuture;
use serde_json::Value;
use sqlx::PgPool;
use tokio::{sync::watch, task::JoinSet};
use uuid::Uuid;

use super::{claim, Claim, Job, LaneOwner, Queue, Status};

/// Why a handler was told to stop.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Abort {
    Cancelled,
    Lost,
    Stopped,
}

/// A failure the handler can name. `retryable` puts the job back while it has attempts left.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JobError {
    pub code: String,
    pub retryable: bool,
}

impl JobError {
    #[must_use]
    pub fn new(code: &str, retryable: bool) -> Self {
        Self {
            code: code.into(),
            retryable,
        }
    }
}

impl std::fmt::Display for JobError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.code)
    }
}

impl std::error::Error for JobError {}

/// What a handler is given beside its job.
pub struct JobContext {
    abort: watch::Receiver<Option<Abort>>,
    queue: Queue,
    job: Uuid,
}

impl JobContext {
    /// Resolves once the handler has to stop.
    pub async fn aborted(&mut self) -> Abort {
        match self.abort.wait_for(Option::is_some).await {
            Ok(cause) => cause.unwrap_or(Abort::Stopped),
            // The runner is gone.
            Err(_) => Abort::Stopped,
        }
    }

    /// The cause as it arrives, for work that cannot borrow the context while it waits.
    #[must_use]
    pub fn watch(&self) -> watch::Receiver<Option<Abort>> {
        self.abort.clone()
    }

    /// Records an event of the job; whoever follows it sees it.
    ///
    /// # Errors
    /// If the database fails.
    pub async fn emit(&self, data: &Value) -> sqlx::Result<()> {
        self.queue.append_event(self.job, data).await.map(drop)
    }
}

pub trait Handler: Send + Sync {
    fn run(&self, job: Job, context: JobContext) -> BoxFuture<'static, Result<(), JobError>>;
}

#[derive(Debug, Clone, Copy)]
pub struct RunnerOptions {
    pub concurrency: i32,
    pub lease_seconds: i32,
    pub heartbeat: Duration,
    pub poll: Duration,
}

impl Default for RunnerOptions {
    fn default() -> Self {
        Self {
            concurrency: 1,
            lease_seconds: 60,
            heartbeat: Duration::from_secs(5),
            poll: Duration::from_secs(2),
        }
    }
}

/// What the task of one job holds.
struct Run {
    queue: Queue,
    owner: String,
    handler: Arc<dyn Handler>,
    options: RunnerOptions,
    stopping: watch::Receiver<bool>,
}

impl Run {
    async fn run(self, id: Uuid) -> sqlx::Result<()> {
        // Before this one asks for its share of the day.
        if let Err(error) = self.queue.release_ended().await {
            tracing::error!(%error, "what ended jobs held could not be given back");
        }
        let Some(job) = self.queue.find(id).await? else {
            return Ok(());
        };
        let (abort, aborted) = watch::channel(None);
        // Cancelled while its previous owner was gone, or claimed while stopping: nothing to run.
        let skip = if job.cancel_requested {
            Some(Abort::Cancelled)
        } else {
            self.stopping.borrow().then_some(Abort::Stopped)
        };
        let (cause, failure) = match skip {
            Some(cause) => (Some(cause), None),
            None => self.handle(job.clone(), abort, aborted).await,
        };
        let status = match (cause, failure) {
            (Some(Abort::Lost), _) => return Ok(()),
            (Some(Abort::Cancelled), _) => Status::Cancelled,
            (Some(Abort::Stopped), _) => Status::Queued,
            (None, None) => Status::Succeeded,
            (None, Some(error)) if error.retryable && job.attempt < job.max_attempts => {
                Status::Queued
            }
            (None, Some(error)) => Status::Failed(error.code),
        };
        let over = !matches!(status, Status::Queued);
        // Whatever a handler left unsettled, or no handler ran to settle. Not when the job is no longer
        // ours: what it holds is then its successor's.
        if self.queue.finish(id, &self.owner, &status).await? && over {
            self.queue.release_quota(id).await?;
        }
        Ok(())
    }

    /// The handler runs in its own task, so a heartbeat never waits for it nor it for a heartbeat.
    async fn handle(
        &self,
        job: Job,
        abort: watch::Sender<Option<Abort>>,
        aborted: watch::Receiver<Option<Abort>>,
    ) -> (Option<Abort>, Option<JobError>) {
        let id = job.id;
        let context = JobContext {
            abort: aborted,
            queue: self.queue.clone(),
            job: id,
        };
        let mut work = tokio::spawn(self.handler.run(job, context));
        let mut heartbeat = tokio::time::interval(self.options.heartbeat);
        let mut stopping = self.stopping.clone();
        let tell = |cause| {
            abort.send_if_modified(|current| current.is_none() && current.replace(cause).is_none());
        };
        loop {
            tokio::select! {
                done = &mut work => {
                    let failure = done.unwrap_or_else(|error| {
                        tracing::error!(%error, "a job failed");
                        Err(JobError::new("internal_error", false))
                    });
                    return (*abort.borrow(), failure.err());
                }
                _ = heartbeat.tick() => {
                    match self.queue.heartbeat(id, &self.owner, self.options.lease_seconds).await {
                        Ok(None) => tell(Abort::Lost),
                        Ok(Some(true)) => tell(Abort::Cancelled),
                        Ok(Some(false)) => {}
                        Err(error) => tracing::error!(%error, "a job heartbeat failed"),
                    }
                }
                () = async { let _ = stopping.wait_for(|stop| *stop).await; }, if abort.borrow().is_none() => tell(Abort::Stopped),
            }
        }
    }
}

/// The runner of one lane; only the lane's owner can make one.
pub struct Runner {
    pool: PgPool,
    lane: LaneOwner,
    /// Unique to this runner: what its leases are held under.
    owner: String,
    handler: Arc<dyn Handler>,
    options: RunnerOptions,
    running: JoinSet<()>,
    stopping: watch::Sender<bool>,
}

impl Runner {
    /// `pool` is the `prdm_app` one.
    #[must_use]
    pub fn new(
        pool: PgPool,
        lane: LaneOwner,
        handler: Arc<dyn Handler>,
        options: RunnerOptions,
    ) -> Self {
        Self {
            pool,
            lane,
            owner: format!("rust:{}:{}", std::process::id(), Uuid::new_v4()),
            handler,
            options,
            running: JoinSet::new(),
            stopping: watch::Sender::new(false),
        }
    }

    /// Takes whatever can be taken right now.
    ///
    /// # Errors
    /// If the database fails, or the lane is no longer held.
    pub async fn tick(&mut self) -> sqlx::Result<()> {
        self.lane.still_held().await?;
        while self.running.try_join_next().is_some() {}
        let concurrency = usize::try_from(self.options.concurrency).unwrap_or(0);
        while !*self.stopping.borrow() && self.running.len() < concurrency {
            let next = claim(
                &self.pool,
                &self.owner,
                self.options.lease_seconds,
                self.options.concurrency,
                self.lane.lane(),
            )
            .await?;
            let Some(Claim { job_id, org_id }) = next else {
                break;
            };
            let run = Run {
                queue: Queue::new(self.pool.clone(), &org_id),
                owner: self.owner.clone(),
                handler: self.handler.clone(),
                options: self.options,
                stopping: self.stopping.subscribe(),
            };
            self.running.spawn(async move {
                if let Err(error) = run.run(job_id).await {
                    tracing::error!(%error, "a job could not be run");
                }
            });
        }
        Ok(())
    }

    /// Resolves when nothing this runner started is still running.
    pub async fn idle(&mut self) {
        while self.running.join_next().await.is_some() {}
    }

    /// Tells what is running to stop, which puts it back in line.
    pub async fn stop(&mut self) {
        self.stopping.send_replace(true);
        self.idle().await;
    }

    /// Polls the queue until `shutdown` resolves, then stops.
    pub async fn run(mut self, shutdown: impl Future<Output = ()> + Send) {
        let mut poll = tokio::time::interval(self.options.poll);
        tokio::pin!(shutdown);
        loop {
            tokio::select! {
                () = &mut shutdown => break,
                _ = poll.tick() => {
                    if let Err(error) = self.tick().await {
                        tracing::error!(%error, "the job queue could not be read");
                    }
                }
            }
        }
        self.stop().await;
    }
}
