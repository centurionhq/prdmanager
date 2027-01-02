//! The design lane against a real Postgres with a model that answers from a script; see `tests/auth.rs`
//! for the variables: `cargo test --test design_jobs -- --ignored`.

#[path = "support/postgres.rs"]
mod postgres;

use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::Duration,
};

use prdm_agent::{ChatRequest, Llm, LlmEvent, LlmFinish, ReasoningEffort, Signal, ToolCall, Usage};
use prdm_server::{
    design::{DesignStore, NativeScreens, NewDesign},
    designgen::{handler, Critique, Options, Phases},
    jobs::{Job, Lane, LaneOwner, Limit, NewJob, Queue, Runner, RunnerOptions},
    quotas,
};
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

const SEED: &str = r#"
INSERT INTO "user" (id, name, email, "createdAt", "updatedAt") VALUES ('u', 'Ana', 'a@example.test', now(), now());
INSERT INTO organization (id, name, slug, "createdAt") VALUES ('o1', 'One', 'one', now());
INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ('m1', 'o1', 'u', 'owner', now());
INSERT INTO projects (id, org_id, slug, name, graph_project_id) VALUES
  ('00000000-0000-0000-0000-000000000001', 'o1', 'p', 'P', 'prj_0000000000000001');
"#;

/// What each call was asked and what it answers.
#[derive(Default)]
struct Scripted {
    answers: Mutex<VecDeque<Vec<LlmEvent>>>,
    asked: Mutex<Vec<String>>,
    efforts: Mutex<Vec<Option<ReasoningEffort>>>,
}

impl Llm for Scripted {
    async fn stream_chat(
        &self,
        request: ChatRequest<'_>,
        signal: &Signal,
        emit: &mut (dyn FnMut(LlmEvent) + Send),
    ) {
        self.efforts.lock().unwrap().push(request.reasoning_effort);
        self.asked
            .lock()
            .unwrap()
            .push(serde_json::to_string(request.messages).unwrap());
        let answer = self.answers.lock().unwrap().pop_front();
        let answer = answer.expect("a call that was not scripted");
        // An empty answer is a model that never answers.
        if answer.is_empty() {
            signal.fired().await;
        }
        for event in answer {
            emit(event);
        }
    }
}

fn answer(event: LlmEvent, finish_reason: LlmFinish) -> Vec<LlmEvent> {
    let usage = Usage {
        prompt_tokens: 100,
        completion_tokens: 10,
        total_tokens: 110,
        cache_hit_tokens: Some(40),
        cache_miss_tokens: Some(60),
        reasoning_tokens: None,
    };
    vec![
        event,
        LlmEvent::Usage(usage),
        LlmEvent::Done { finish_reason },
    ]
}

fn says(text: &str) -> Vec<LlmEvent> {
    answer(LlmEvent::Token { text: text.into() }, LlmFinish::Stop)
}

fn calls(name: &str, arguments: &Value) -> Vec<LlmEvent> {
    let tool_call = ToolCall {
        id: name.into(),
        name: name.into(),
        arguments_json: arguments.to_string(),
    };
    answer(LlmEvent::ToolCall { tool_call }, LlmFinish::ToolCalls)
}

const PAGE: &str = "<!doctype html><html lang=\"es\"><head><meta charset=\"utf-8\"><title>Ordenes</title></head><body><main><h1>Ordenes</h1><p>Pedidos abiertos: [dato pendiente]</p></main></body></html>";
const VERDICT: &str =
    r#"{"scores":{"hierarchy":8,"accessibility":8,"brand":8,"copy":8,"craft":8},"findings":[]}"#;

fn fails() -> Vec<LlmEvent> {
    vec![LlmEvent::Error {
        code: "llm_error",
        message: "the model failed",
    }]
}

fn loads() -> Vec<LlmEvent> {
    calls("load_skill", &json!({ "skill": "dashboard" }))
}

fn creates(content: &str) -> Vec<LlmEvent> {
    calls(
        "create_design_file",
        &json!({ "path": "index.html", "content": content }),
    )
}

async fn queued(queue: &Queue, request: Value) -> Job {
    let design = NewDesign::new(Uuid::from_u128(1), "Orders", "web_prototype", "u");
    let limit = Limit {
        since: chrono::Utc::now() - chrono::Duration::hours(1),
        max: 100,
        max_queued: Some(5),
        one_active_per_design: true,
        request_format: None,
        except_format: None,
    };
    queue
        .create_with_new_design(&design, &request, "u", &limit)
        .await
        .unwrap()
        .unwrap()
}

/// Runs the lane over `job` until it is no longer waiting or running, cancelling it once the model has
/// been asked `cancel_after` times.
async fn run(
    pool: &PgPool,
    queue: &Queue,
    job: Uuid,
    llm: &Arc<Scripted>,
    cancel_after: Option<usize>,
) -> (String, Vec<Value>) {
    let options = Options {
        model: "fake".into(),
        vision: false,
        quotas: quotas::Limits::default(),
        reservation: 250_000,
        critique: Some(Critique {
            max_rounds: 2,
            max_tokens: 200_000,
        }),
        phases: Phases::default(),
        retry_delay: Duration::from_millis(1),
    };
    let owner = LaneOwner::acquire(pool, Lane::Design)
        .await
        .unwrap()
        .unwrap();
    let runner = Runner::new(
        pool.clone(),
        owner,
        handler(pool.clone(), llm.clone(), options),
        RunnerOptions {
            poll: Duration::from_millis(50),
            heartbeat: Duration::from_millis(100),
            ..RunnerOptions::default()
        },
    );
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let running = tokio::spawn(runner.run(async {
        let _ = stopped.await;
    }));
    let mut cancel_after = cancel_after;
    let mut status = String::new();
    for _ in 0..200 {
        if cancel_after.is_some_and(|calls| llm.asked.lock().unwrap().len() >= calls) {
            cancel_after = None;
            queue.request_cancel(job).await.unwrap();
        }
        status = queue.find(job).await.unwrap().unwrap().status;
        if !matches!(status.as_str(), "queued" | "running") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    // Stopped, not aborted: the claim of an aborted tick still runs, and takes the next job for nobody.
    drop(stop);
    running.await.unwrap();
    let events = queue.events_after(job, 0, 200).await.unwrap();
    (status, events.into_iter().map(|(_, data)| data).collect())
}

async fn file(pool: &PgPool, design: Uuid) -> Option<String> {
    DesignStore::new(pool.clone(), "o1", Arc::new(NativeScreens))
        .read_file(design, "index.html")
        .await
        .unwrap()
        .map(|file| file.content)
}

fn scripted(answers: Vec<Vec<LlmEvent>>) -> Arc<Scripted> {
    let llm = Scripted::default();
    llm.answers.lock().unwrap().extend(answers);
    Arc::new(llm)
}

/// One after another: a lane has a single owner.
#[tokio::test]
#[ignore = "needs Postgres"]
#[allow(clippy::too_many_lines)] // one lane, one story
async fn the_life_of_design_jobs() {
    let pool = postgres::database(SEED).await;
    let queue = Queue::new(pool.clone(), "o1");
    let brief = json!({ "brief": "A list of orders" });

    // Corrected, reviewed and charged.
    let job = queued(&queue, brief.clone()).await;
    let llm = scripted(vec![
        says("done"),
        loads(),
        creates(PAGE),
        says("done"),
        says(VERDICT),
    ]);
    let (status, events) = run(&pool, &queue, job.id, &llm, None).await;
    assert_eq!(status, "succeeded", "{events:?}");
    let of = |kind: &str| events.iter().filter(|e| e["type"] == kind).count();
    assert_eq!(of("usage"), 5, "{events:?}");
    assert!(of("checkpoint") > 0 && of("progress") > 0, "{events:?}");
    let critique = events.iter().find(|e| e["type"] == "critique").unwrap();
    assert_eq!(critique["passed"], true);
    assert!(llm.asked.lock().unwrap()[1].contains("no_screen"));

    // A model that fails: the next attempt goes on from what was stored.
    let job = queued(&queue, brief.clone()).await;
    let llm = scripted(vec![
        loads(),
        creates(PAGE),
        fails(),
        fails(),
        says("done"),
        says(VERDICT),
    ]);
    let (status, events) = run(&pool, &queue, job.id, &llm, None).await;
    assert_eq!(status, "succeeded", "{events:?}");
    let resumed = llm.asked.lock().unwrap()[4].clone();
    assert!(resumed.contains("This job was interrupted"), "{resumed}");
    assert!(resumed.contains("create_design_file"), "{resumed}");

    // Cancelled with a screen half written: it is taken back.
    let job = queued(&queue, brief.clone()).await;
    let llm = scripted(vec![
        loads(),
        creates("<!doctype html><html><body>"),
        vec![],
    ]);
    let (status, events) = run(&pool, &queue, job.id, &llm, Some(3)).await;
    assert_eq!(status, "cancelled", "{events:?}");
    assert_eq!(file(&pool, job.design_id).await, None);

    // Broken for good after a complete screen: the last complete version is delivered.
    let job = queued(&queue, brief).await;
    let broke = calls(
        "patch_design_file",
        &json!({ "path": "index.html", "expectedText": "</html>", "replacement": "" }),
    );
    let mut answers = vec![loads(), creates(PAGE), broke];
    answers.extend((0..6).map(|_| fails()));
    answers.push(says(VERDICT));
    let (status, events) = run(&pool, &queue, job.id, &scripted(answers), None).await;
    assert_eq!(status, "succeeded", "{events:?}");
    assert!(file(&pool, job.design_id)
        .await
        .unwrap()
        .ends_with("</html>"));

    // Cut twice in a row: the job ends with the reason, and nothing is asked a third time.
    let cut = || {
        answer(
            LlmEvent::Reasoning {
                chars: 1,
                text: "…".into(),
            },
            LlmFinish::Length,
        )
    };
    let short = queued(&queue, json!({ "brief": "Too long" })).await;
    let llm = scripted(vec![cut(), cut()]);
    let (status, events) = run(&pool, &queue, short.id, &llm, None).await;
    assert_eq!(status, "failed", "{events:?}");
    let code = queue.find(short.id).await.unwrap().unwrap().error_code;
    assert_eq!(code.as_deref(), Some("output_cut_twice"));
    assert_eq!(
        *llm.efforts.lock().unwrap(),
        [Some(ReasoningEffort::Low), Some(ReasoningEffort::None)]
    );

    // A comment sent with the request is resolved when the designer says so.
    let store = DesignStore::new(pool.clone(), "o1", Arc::new(NativeScreens));
    let design = job.design_id;
    let comment: Uuid = {
        let mut tx = pool.begin().await.unwrap();
        sqlx::query("SELECT set_config('app.org_id', 'o1', true)")
            .execute(&mut *tx)
            .await
            .unwrap();
        let id = sqlx::query_scalar(
            "INSERT INTO design_comments (org_id, design_id, path, anchor, snapshot, body, created_by) \
             VALUES ('o1', $1, 'index.html', '{}', '{}', 'Bigger title', 'u') RETURNING id",
        )
        .bind(design)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
        tx.commit().await.unwrap();
        id
    };
    let revision = store.read_file(design, "index.html").await.unwrap();
    assert!(revision.is_some());
    let again = NewJob::new(
        design,
        json!({ "brief": "Comments", "change": true, "commentIds": [comment] }),
        "u",
    );
    let limit = Limit {
        since: chrono::Utc::now() - chrono::Duration::hours(1),
        max: 100,
        max_queued: Some(5),
        one_active_per_design: true,
        request_format: None,
        except_format: None,
    };
    let job = queue.create(&again, &limit).await.unwrap().unwrap();
    let llm = scripted(vec![
        loads(),
        calls(
            "patch_design_file",
            &json!({ "path": "index.html", "expectedText": "abiertos", "replacement": "en curso" }),
        ),
        calls(
            "report_resolved_comments",
            &json!({ "commentIds": [comment] }),
        ),
        says("done"),
        says(VERDICT),
    ]);
    let (status, events) = run(&pool, &queue, job.id, &llm, None).await;
    assert_eq!(status, "succeeded", "{events:?}");
    let settled = events.iter().find(|e| e["type"] == "comments").unwrap();
    assert_eq!(settled["resolved"], json!([comment]), "{events:?}");
}
