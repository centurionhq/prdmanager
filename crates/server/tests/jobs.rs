//! The job queue, its lanes and the runner against a real Postgres; see `tests/auth.rs` for the
//! variables: `cargo test --test jobs -- --ignored`.

#[path = "support/postgres.rs"]
mod postgres;

use std::{sync::Arc, time::Duration};

use futures_util::{future::BoxFuture, FutureExt};
use prdm_server::{
    design::NewDesign,
    jobs::{
        claim, queue_position, rust_lanes, Abort, Handler, Job, JobContext, JobError, JobKind,
        JobsError, Lane, LaneOwner, Limit, NewJob, Queue, Runner, RunnerOptions, Status,
    },
};
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

const SEED: &str = r#"
INSERT INTO "user" (id, name, email, "createdAt", "updatedAt") VALUES ('u', 'Ana', 'a@example.test', now(), now());
INSERT INTO organization (id, name, slug, "createdAt") VALUES ('o1', 'One', 'one', now()), ('o2', 'Two', 'two', now());
INSERT INTO projects (id, org_id, slug, name, graph_project_id) VALUES
  ('00000000-0000-0000-0000-000000000001', 'o1', 'p', 'P', 'prj_0000000000000001'),
  ('00000000-0000-0000-0000-000000000002', 'o2', 'p', 'P', 'prj_0000000000000002');
"#;

fn limit(max: i64) -> Limit<'static> {
    Limit {
        since: chrono::Utc::now() - chrono::Duration::hours(1),
        max,
        max_queued: Some(5),
        one_active_per_design: true,
        request_format: None,
        except_format: None,
    }
}

async fn job(queue: &Queue, project: u128, request: Value) -> Job {
    let design = NewDesign::new(Uuid::from_u128(project), "T", "web_prototype", "u");
    queue
        .create_with_new_design(&design, &request, "u", &limit(20))
        .await
        .unwrap()
        .unwrap()
}

#[test]
fn the_lanes_of_rust_are_named_and_none_by_default() {
    assert_eq!(rust_lanes(None).unwrap(), []);
    assert_eq!(
        rust_lanes(Some(" video, export ")).unwrap(),
        [Lane::Video, Lane::Export]
    );
    assert!(rust_lanes(Some("designs")).is_err());
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn limits_lanes_and_leases() {
    let pool = postgres::database(SEED).await;
    let one = Queue::new(pool.clone(), "o1");
    let two = Queue::new(pool.clone(), "o2");
    let first = job(&one, 1, json!({})).await;
    let second = job(&one, 1, json!({})).await;
    let other = job(&two, 2, json!({})).await;

    let again = NewJob::new(first.design_id, json!({}), "u");
    assert!(matches!(
        one.create(&again, &limit(20)).await,
        Err(JobsError::DesignBusy)
    ));
    let fresh = NewJob {
        kind: JobKind::Export,
        ..again.clone()
    };
    assert!(one.create(&fresh, &limit(0)).await.unwrap().is_none());
    let full = Limit {
        max_queued: Some(0),
        ..limit(20)
    };
    assert!(matches!(
        one.create(&fresh, &full).await,
        Err(JobsError::QueueFull)
    ));
    let video = NewJob {
        kind: JobKind::Export,
        request: json!({"format": "webm"}),
        ..again
    };
    let video = one.create(&video, &limit(20)).await.unwrap().unwrap();

    // One of each organization first.
    assert_eq!(queue_position(&pool, other.id).await.unwrap(), Some(2));
    assert_eq!(queue_position(&pool, second.id).await.unwrap(), Some(3));
    let taken = claim(&pool, "a", 60, 3, Lane::Design)
        .await
        .unwrap()
        .unwrap();
    assert_eq!((taken.job_id, taken.org_id.as_str()), (first.id, "o1"));
    let taken = claim(&pool, "a", 60, 3, Lane::Design)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(taken.job_id, other.id);
    assert!(claim(&pool, "a", 60, 3, Lane::Design)
        .await
        .unwrap()
        .is_none());
    assert!(claim(&pool, "a", 60, 1, Lane::Export)
        .await
        .unwrap()
        .is_none());
    assert_eq!(
        claim(&pool, "a", 60, 1, Lane::Video)
            .await
            .unwrap()
            .unwrap()
            .job_id,
        video.id
    );

    assert!(one.heartbeat(first.id, "b", 60).await.unwrap().is_none());
    assert!(!one.finish(first.id, "b", &Status::Succeeded).await.unwrap());
    assert_eq!(
        one.request_cancel(first.id).await.unwrap().unwrap().status,
        "running"
    );
    assert_eq!(one.heartbeat(first.id, "a", 60).await.unwrap(), Some(true));
    assert_eq!(
        one.request_cancel(second.id).await.unwrap().unwrap().status,
        "cancelled"
    );
    assert_eq!(
        one.append_event(first.id, &json!({"type": "progress", "step": 1}))
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        one.append_event(first.id, &json!({"type": "other"}))
            .await
            .unwrap(),
        2
    );
    assert_eq!(
        one.latest_event_of_type(first.id, "progress")
            .await
            .unwrap()
            .unwrap()["step"],
        1
    );
    assert_eq!(one.events_after(first.id, 1, 200).await.unwrap().len(), 1);
    assert!(two.find(first.id).await.unwrap().is_none());
}

/// Does what the request says.
struct Scripted;

impl Handler for Scripted {
    fn run(&self, job: Job, mut context: JobContext) -> BoxFuture<'static, Result<(), JobError>> {
        async move {
            match job.request["do"].as_str() {
                Some("fail") => Err(JobError::new("broken", false)),
                Some("retry") => Err(JobError::new("busy", true)),
                Some("panic") => panic!("scripted"),
                Some("wait") => {
                    context.emit(&json!({"type": "waiting"})).await.ok();
                    context.aborted().await;
                    Ok(())
                }
                _ => Ok(()),
            }
        }
        .boxed()
    }
}

async fn runner(pool: &PgPool) -> Runner {
    let owner = LaneOwner::acquire(pool, Lane::Design)
        .await
        .unwrap()
        .unwrap();
    let options = RunnerOptions {
        concurrency: 1,
        heartbeat: Duration::from_millis(20),
        ..RunnerOptions::default()
    };
    Runner::new(pool.clone(), owner, Arc::new(Scripted), options)
}

async fn until_waiting(queue: &Queue, id: Uuid) {
    while queue
        .latest_event_of_type(id, "waiting")
        .await
        .unwrap()
        .is_none()
    {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_lane_has_one_owner() {
    let pool = postgres::database(SEED).await;
    let owner = LaneOwner::acquire(&pool, Lane::Design)
        .await
        .unwrap()
        .unwrap();
    assert!(LaneOwner::acquire(&pool, Lane::Design)
        .await
        .unwrap()
        .is_none());
    assert!(LaneOwner::acquire(&pool, Lane::Export)
        .await
        .unwrap()
        .is_some());
    owner.release().await.unwrap();
    assert!(LaneOwner::acquire(&pool, Lane::Design)
        .await
        .unwrap()
        .is_some());
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn the_runner_ends_each_job_as_node_does() {
    let pool = postgres::database(SEED).await;
    let queue = Queue::new(pool.clone(), "o1");
    let mut runner = runner(&pool).await;
    for (script, status, error, attempt) in [
        ("ok", "succeeded", None, 1),
        ("fail", "failed", Some("broken"), 1),
        ("retry", "failed", Some("busy"), 3),
        ("panic", "failed", Some("internal_error"), 1),
    ] {
        let made = job(&queue, 1, json!({"do": script})).await;
        for _ in 0..attempt {
            runner.tick().await.unwrap();
            runner.idle().await;
        }
        let ended = queue.find(made.id).await.unwrap().unwrap();
        assert_eq!(
            (
                ended.status.as_str(),
                ended.error_code.as_deref(),
                ended.attempt
            ),
            (status, error, attempt)
        );
    }

    let cancelled = job(&queue, 1, json!({"do": "wait"})).await;
    runner.tick().await.unwrap();
    until_waiting(&queue, cancelled.id).await;
    queue.request_cancel(cancelled.id).await.unwrap();
    runner.idle().await;
    assert_eq!(
        queue.find(cancelled.id).await.unwrap().unwrap().status,
        "cancelled"
    );

    let stopped = job(&queue, 1, json!({"do": "wait"})).await;
    runner.tick().await.unwrap();
    until_waiting(&queue, stopped.id).await;
    runner.stop().await;
    assert_eq!(
        queue.find(stopped.id).await.unwrap().unwrap().status,
        "queued"
    );
    assert_ne!(Abort::Stopped, Abort::Lost);
}
