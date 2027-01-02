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

fn plans() -> Vec<LlmEvent> {
    calls(
        "save_design_plan",
        &json!({
            "screens": [{ "path": "index.html", "title": "Ordenes", "content": "La lista" }],
            "states": ["Abierta"], "css": "h1{margin:0}",
        }),
    )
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

fn limit() -> Limit<'static> {
    Limit {
        since: chrono::Utc::now() - chrono::Duration::hours(1),
        max: 100,
        max_queued: Some(5),
        one_active_per_design: true,
        request_format: None,
        except_format: None,
    }
}

async fn queued(queue: &Queue, request: Value) -> Job {
    let design = NewDesign::new(Uuid::from_u128(1), "Orders", "web_prototype", "u");
    queue
        .create_with_new_design(&design, &request, "u", &limit())
        .await
        .unwrap()
        .unwrap()
}

fn options() -> Options {
    Options {
        model: "fake".into(),
        vision: false,
        quotas: quotas::Limits::default(),
        screen_budget: 400_000,
        change_budget: 150_000,
        critique: Some(Critique {
            max_rounds: 2,
            max_tokens: 200_000,
        }),
        phases: Phases::default(),
        retry_delay: Duration::from_millis(1),
    }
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
    run_with(options(), pool, queue, job, llm, cancel_after).await
}

async fn run_with(
    options: Options,
    pool: &PgPool,
    queue: &Queue,
    job: Uuid,
    llm: &Arc<Scripted>,
    cancel_after: Option<usize>,
) -> (String, Vec<Value>) {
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
    // A guard against a job that hangs, far above what a loaded machine takes with a browser.
    for _ in 0..2400 {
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
    assert!(
        !matches!(status.as_str(), "queued" | "running"),
        "the job did not end in time: {status}"
    );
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

async fn contract(pool: &PgPool, design: Uuid) -> Value {
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("SELECT set_config('app.org_id', 'o1', true)")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query_scalar("SELECT contract FROM design_projects WHERE id = $1")
        .bind(design)
        .fetch_one(&mut *tx)
        .await
        .unwrap()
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
        plans(),
        says("done"),
        loads(),
        creates(PAGE),
        says("done"),
        says(VERDICT),
    ]);
    let (status, events) = run(&pool, &queue, job.id, &llm, None).await;
    assert_eq!(status, "succeeded", "{events:?}");
    let of = |kind: &str| events.iter().filter(|e| e["type"] == kind).count();
    assert_eq!(of("usage"), 6, "{events:?}");
    assert!(of("checkpoint") > 0 && of("progress") > 0, "{events:?}");
    let said: Vec<&Value> = events.iter().filter(|e| e["type"] == "progress").collect();
    let writing = said.iter().find(|e| e["phase"] == "screen").unwrap();
    assert_eq!(
        (&writing["screen"], &writing["screens"]),
        (&json!(1), &json!(1))
    );
    assert_eq!(writing["file"], "index.html");
    let budget = events.iter().find(|e| e["type"] == "job_budget").unwrap();
    assert_eq!(budget["budget"], 400_000);
    let critique = events.iter().find(|e| e["type"] == "critique").unwrap();
    assert_eq!(critique["passed"], true);
    assert!(llm.asked.lock().unwrap()[1].contains("design_contract"));
    assert!(llm.asked.lock().unwrap()[2].contains("no_screen"));

    // A model that fails: the next attempt goes on from what was stored.
    let job = queued(&queue, brief.clone()).await;
    let llm = scripted(vec![
        plans(),
        loads(),
        creates(PAGE),
        fails(),
        fails(),
        says("done"),
        says(VERDICT),
    ]);
    let (status, events) = run(&pool, &queue, job.id, &llm, None).await;
    assert_eq!(status, "succeeded", "{events:?}");
    let resumed = llm.asked.lock().unwrap()[5].clone();
    assert!(resumed.contains("This job was interrupted"), "{resumed}");
    assert!(resumed.contains("create_design_file"), "{resumed}");

    // Cancelled with a screen half written: it is taken back.
    let job = queued(&queue, brief.clone()).await;
    let llm = scripted(vec![
        plans(),
        loads(),
        creates("<!doctype html><html><body>"),
        vec![],
    ]);
    let (status, events) = run(&pool, &queue, job.id, &llm, Some(4)).await;
    assert_eq!(status, "cancelled", "{events:?}");
    assert_eq!(file(&pool, job.design_id).await, None);

    // Broken for good after a complete screen: the last complete version is delivered.
    let job = queued(&queue, brief).await;
    let broke = calls(
        "patch_design_file",
        &json!({ "path": "index.html", "expectedText": "</html>", "replacement": "" }),
    );
    let mut answers = vec![plans(), loads(), creates(PAGE), broke];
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
    // Planned at high effort; the plan is asked again without reasoning.
    assert_eq!(code.as_deref(), Some("output_cut_twice"));
    let told = events.iter().find(|e| e["cut"] == true).unwrap();
    assert_eq!(told["label"], "Planificando las pantallas");
    assert_eq!(
        *llm.efforts.lock().unwrap(),
        [Some(ReasoningEffort::High), Some(ReasoningEffort::None)]
    );

    // A correction cut twice ends the job too: it is not corrected again.
    let half = queued(&queue, json!({ "brief": "Half" })).await;
    let llm = scripted(vec![
        plans(),
        loads(),
        creates("<!doctype html><html><body>"),
        says("done"),
        cut(),
        cut(),
    ]);
    let (status, events) = run(&pool, &queue, half.id, &llm, None).await;
    assert_eq!(status, "failed", "{events:?}");
    let code = queue.find(half.id).await.unwrap().unwrap().error_code;
    assert_eq!(code.as_deref(), Some("output_cut_twice"));

    // Two screens: each from a fresh context, and a resumed job does not redo the finished one.
    let two = queued(&queue, json!({ "brief": "Two screens" })).await;
    let both = calls(
        "save_design_plan",
        &json!({
            "skill": "dashboard",
            "menu": [
                { "label": "Lista", "path": "index.html" },
                { "label": "Detalle", "path": "detail.html" },
            ],
            "screens": [
                { "path": "index.html", "title": "Lista", "content": "La lista" },
                { "path": "detail.html", "title": "Detalle", "content": "El detalle" },
            ],
        }),
    );
    let detail = calls(
        "create_design_file",
        &json!({ "path": "detail.html", "content": PAGE }),
    );
    let framed = PAGE.replace("<main>", "<!-- cn:menu --><main>");
    let llm = scripted(vec![
        both,
        creates(&framed),
        says("done"),
        fails(),
        fails(),
        detail,
        says("done"),
        says(VERDICT),
    ]);
    let (status, events) = run(&pool, &queue, two.id, &llm, None).await;
    assert_eq!(status, "succeeded", "{events:?}");
    let done = events.iter().filter(|e| e["type"] == "screen_done").count();
    assert_eq!(done, 2, "{events:?}");
    let asked = llm.asked.lock().unwrap().clone();
    assert!(asked[1].contains("already loaded"), "{}", asked[1]);
    // The second screen starts without the first one's calls.
    let call = "\"id\":\"create_design_file\"";
    assert!(
        asked[2].contains(call) && !asked[3].contains(call),
        "{}",
        asked[3]
    );
    assert!(asked[5].contains("detail.html"), "{}", asked[5]);
    let saved = file(&pool, two.design_id).await.unwrap();
    assert!(saved.contains("aria-current=\"page\""), "{saved}");
    assert!(!saved.contains("cn:menu"), "{saved}");

    // Two screens in a day that only has room for one: it says so and makes that one.
    let short_day = queued(&queue, json!({ "brief": "Two screens" })).await;
    let mut tight = options();
    tight.quotas.daily_design_per_org = 600_000;
    let two_screens = calls(
        "save_design_plan",
        &json!({ "screens": [
            { "path": "index.html", "title": "Lista", "content": "La lista" },
            { "path": "detail.html", "title": "Detalle", "content": "El detalle" },
        ] }),
    );
    let llm = scripted(vec![two_screens, loads(), creates(PAGE), says("done")]);
    let (status, events) = run_with(tight, &pool, &queue, short_day.id, &llm, None).await;
    assert_eq!(status, "failed", "{events:?}");
    let code = queue.find(short_day.id).await.unwrap().unwrap().error_code;
    assert_eq!(code.as_deref(), Some("screens_left_out"));
    let fit = events.iter().find(|e| e["type"] == "plan_fit").unwrap();
    assert_eq!((&fit["screens"], &fit["fit"]), (&json!(2), &json!(1)));
    assert!(file(&pool, short_day.design_id).await.is_some());

    // A later request on a design reads its contract and only adds to it.
    let more = queued(&queue, json!({ "brief": "Orders" })).await;
    let llm = scripted(vec![
        plans(),
        loads(),
        creates(PAGE),
        says("done"),
        says(VERDICT),
    ]);
    let (status, _) = run(&pool, &queue, more.id, &llm, None).await;
    assert_eq!(status, "succeeded");
    let add = NewJob::new(more.design_id, json!({ "brief": "Add the detail" }), "u");
    let added = queue.create(&add, &limit()).await.unwrap().unwrap();
    let second = calls(
        "save_design_plan",
        &json!({
            "screens": [{ "path": "detail.html", "title": "Detalle", "content": "Una" }],
            "states": ["abierta", "Cerrada"], "css": "h1{margin:1px}",
        }),
    );
    let detail = calls(
        "create_design_file",
        &json!({ "path": "detail.html", "content": PAGE }),
    );
    let llm = scripted(vec![second, loads(), detail, says("done"), says(VERDICT)]);
    let (status, events) = run(&pool, &queue, added.id, &llm, None).await;
    assert_eq!(status, "succeeded", "{events:?}");
    assert!(llm.asked.lock().unwrap()[0].contains("h1{margin:0}"));
    let contract = contract(&pool, more.design_id).await;
    assert_eq!(contract["states"], json!(["Abierta", "Cerrada"]));
    assert_eq!(contract["css"], "h1{margin:0}");
    assert_eq!(contract["screens"].as_array().map(Vec::len), Some(2));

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
    let job = queue.create(&again, &limit()).await.unwrap().unwrap();
    let llm = scripted(vec![
        calls(
            "patch_design_file",
            &json!({ "path": "index.html", "expectedText": "abiertos", "replacement": "en curso" }),
        ),
        calls(
            "report_resolved_comments",
            &json!({ "commentIds": [comment] }),
        ),
        says("done"),
    ]);
    let (status, events) = run(&pool, &queue, job.id, &llm, None).await;
    // A change needs no skill, is given the screen and is not reviewed.
    assert_eq!(status, "succeeded", "{events:?}");
    assert!(llm.asked.lock().unwrap()[0].contains("Pedidos abiertos"));
    assert!(events.iter().all(|e| e["type"] != "critique"), "{events:?}");
    let settled = events.iter().find(|e| e["type"] == "comments").unwrap();
    assert_eq!(settled["resolved"], json!([comment]), "{events:?}");
}

fn plans_screens(paths: &[&str]) -> Vec<LlmEvent> {
    let screens: Vec<Value> = paths
        .iter()
        .map(|path| json!({ "path": path, "title": path, "content": "La lista" }))
        .collect();
    calls(
        "save_design_plan",
        &json!({ "skill": "dashboard", "screens": screens }),
    )
}

fn writes(path: &str) -> Vec<LlmEvent> {
    calls(
        "create_design_file",
        &json!({ "path": path, "content": PAGE }),
    )
}

/// A new design with these screens.
async fn made(pool: &PgPool, queue: &Queue, paths: &[&str]) -> Job {
    let job = queued(queue, json!({ "brief": "Screens" })).await;
    let mut answers = vec![plans_screens(paths)];
    for path in paths {
        answers.extend([writes(path), says("done")]);
    }
    answers.push(says(VERDICT));
    let (status, events) = run(pool, queue, job.id, &scripted(answers), None).await;
    assert_eq!(status, "succeeded", "{events:?}");
    job
}

async fn again(queue: &Queue, design: Uuid) -> Job {
    let add = NewJob::new(design, json!({ "brief": "Make the screens again" }), "u");
    queue.create(&add, &limit()).await.unwrap().unwrap()
}

#[tokio::test]
#[ignore = "needs Postgres"]
async fn screens_remade_have_to_be_written() {
    let pool = postgres::database(SEED).await;
    let queue = Queue::new(pool.clone(), "o1");
    let first = made(&pool, &queue, &["index.html", "detail.html"]).await;

    // A screen that was there is not done because the model says so.
    let job = again(&queue, first.design_id).await;
    let llm = scripted(vec![
        plans_screens(&["index.html"]),
        says("done"),
        says("done"),
        says("done"),
    ]);
    let (status, events) = run(&pool, &queue, job.id, &llm, None).await;
    assert_eq!(status, "failed", "{events:?}");
    let code = queue.find(job.id).await.unwrap().unwrap().error_code;
    assert_eq!(code.as_deref(), Some("no_changes"));
    assert!(events.iter().all(|e| e["type"] != "screen_done"));

    // Remaking two screens, the second fails for good: the old one is no reason to deliver.
    let job = again(&queue, first.design_id).await;
    let patched = calls(
        "patch_design_file",
        &json!({ "path": "index.html", "expectedText": "abiertos", "replacement": "nuevos" }),
    );
    let mut answers = vec![
        plans_screens(&["index.html", "detail.html"]),
        patched,
        says("done"),
    ];
    answers.extend((0..6).map(|_| fails()));
    answers.push(says(VERDICT));
    let (status, events) = run(&pool, &queue, job.id, &scripted(answers), None).await;
    assert_eq!(status, "failed", "{events:?}");
    let code = queue.find(job.id).await.unwrap().unwrap().error_code;
    assert_eq!(code.as_deref(), Some("llm_error"));
}

/// What the claim does to a job whose last attempt died.
async fn interrupted(pool: &sqlx::PgPool, job: Uuid, at: chrono::DateTime<chrono::Utc>) {
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("SELECT set_config('app.org_id', 'o1', true)")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE agent_jobs SET status = 'failed', error_code = 'interrupted', finished_at = $2 \
         WHERE id = $1",
    )
    .bind(job)
    .bind(at)
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
}

/// A process that died holding its reservation: the attempt that takes over gives it back.
#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_dead_attempt_does_not_keep_the_quota() {
    let pool = postgres::database(SEED).await;
    let queue = Queue::new(pool.clone(), "o1");
    let job = queued(&queue, json!({ "brief": "A list of orders" })).await;
    let limits = quotas::Limits::default();
    let today = quotas::today();
    quotas::reserve(&pool, "o1", 400_000, &limits, today, quotas::Bucket::Design)
        .await
        .unwrap()
        .unwrap();
    let dead = Uuid::from_u128(7);
    let held = quotas::reservation_event(dead, today, 400_000);
    queue.append_event(job.id, &held).await.unwrap();
    let spent = json!({ "type": "usage", "holder": dead, "totalTokens": 500 });
    queue.append_event(job.id, &spent).await.unwrap();
    let llm = scripted(vec![
        plans(),
        loads(),
        creates(PAGE),
        says("done"),
        says(VERDICT),
    ]);
    let (status, events) = run(&pool, &queue, job.id, &llm, None).await;
    assert_eq!(status, "succeeded", "{events:?}");
    let (_, design) = quotas::usage(&pool, "o1", today).await.unwrap();
    assert_eq!(design, 500 + 5 * 110);

    // The dead one comes back to settle: it was settled for it, and nothing moves.
    let none = quotas::Breakdown::default();
    quotas::settle_job(&pool, "o1", job.id, Some(dead), Some(500), none)
        .await
        .unwrap();
    assert_eq!(quotas::usage(&pool, "o1", today).await.unwrap().1, design);

    // Cancelled while its owner was gone: nothing runs it, and it is given back all the same.
    let gone = queued(&queue, json!({ "brief": "Gone" })).await;
    quotas::reserve(&pool, "o1", 400_000, &limits, today, quotas::Bucket::Design)
        .await
        .unwrap()
        .unwrap();
    let held = quotas::reservation_event(dead, today, 400_000);
    queue.append_event(gone.id, &held).await.unwrap();
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("SELECT set_config('app.org_id', 'o1', true)")
        .execute(&mut *tx)
        .await
        .unwrap();
    sqlx::query(
        "UPDATE agent_jobs SET status = 'running', attempt = 1, cancel_requested = true, \
         started_at = now(), lease_owner = 'dead', lease_expires_at = now() - interval '1 minute' \
         WHERE id = $1",
    )
    .bind(gone.id)
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let (status, _) = run(&pool, &queue, gone.id, &scripted(Vec::new()), None).await;
    assert_eq!(status, "cancelled");
    assert_eq!(quotas::usage(&pool, "o1", today).await.unwrap().1, design);

    // Failed by the claim on its last attempt: no handler, and still given back, once.
    let dead_end = queued(&queue, json!({ "brief": "Dead end" })).await;
    quotas::reserve(&pool, "o1", 400_000, &limits, today, quotas::Bucket::Design)
        .await
        .unwrap()
        .unwrap();
    let held = quotas::reservation_event(dead, today, 400_000);
    queue.append_event(dead_end.id, &held).await.unwrap();
    // Ended before the day it cannot hold it, and is not looked at.
    interrupted(
        &pool,
        dead_end.id,
        chrono::Utc::now() - chrono::Duration::days(1),
    )
    .await;
    quotas::settle_ended(&pool, "o1", today).await.unwrap();
    assert!(quotas::usage(&pool, "o1", today).await.unwrap().1 > design);
    interrupted(&pool, dead_end.id, chrono::Utc::now()).await;
    for _ in 0..2 {
        quotas::settle_ended(&pool, "o1", today).await.unwrap();
        assert_eq!(quotas::usage(&pool, "o1", today).await.unwrap().1, design);
    }

    // Taken over, and failing before its handler gets to what is held.
    let broken = queued(&queue, json!({})).await;
    quotas::reserve(&pool, "o1", 400_000, &limits, today, quotas::Bucket::Design)
        .await
        .unwrap()
        .unwrap();
    let held = quotas::reservation_event(dead, today, 400_000);
    queue.append_event(broken.id, &held).await.unwrap();
    let (status, _) = run(&pool, &queue, broken.id, &scripted(Vec::new()), None).await;
    assert_eq!(status, "failed");
    assert_eq!(quotas::usage(&pool, "o1", today).await.unwrap().1, design);
}

/// A request to rename a menu entry stays renamed, here and on the screens it did not write.
#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_change_renames_what_the_screens_share() {
    let pool = postgres::database(SEED).await;
    let queue = Queue::new(pool.clone(), "o1");
    let job = queued(&queue, json!({ "brief": "Two screens" })).await;
    let plan = calls(
        "save_design_plan",
        &json!({
            "skill": "dashboard",
            "menu": [
                { "label": "Lista", "path": "index.html" },
                { "label": "Detalle", "path": "detail.html" },
            ],
            "screens": [
                { "path": "index.html", "title": "Lista", "content": "La lista" },
                { "path": "detail.html", "title": "Detalle", "content": "El detalle" },
            ],
        }),
    );
    let framed = PAGE.replace("<main>", "<!-- cn:menu --><main>");
    let screen = |path: &str| {
        calls(
            "create_design_file",
            &json!({ "path": path, "content": framed }),
        )
    };
    let llm = scripted(vec![
        plan,
        screen("index.html"),
        says("done"),
        screen("detail.html"),
        says("done"),
        says(VERDICT),
    ]);
    let (status, events) = run(&pool, &queue, job.id, &llm, None).await;
    assert_eq!(status, "succeeded", "{events:?}");

    let ask = json!({ "brief": "Renombrá Detalle a Ficha en el menú", "change": true });
    let add = NewJob::new(job.design_id, ask, "u");
    let change = queue.create(&add, &limit()).await.unwrap().unwrap();
    let patch = calls(
        "patch_design_file",
        &json!({ "path": "index.html", "expectedText": ">Detalle</a>", "replacement": ">Ficha</a>" }),
    );
    let llm = scripted(vec![patch, says("done")]);
    let (status, events) = run(&pool, &queue, change.id, &llm, None).await;
    assert_eq!(status, "succeeded", "{events:?}");
    let contract = contract(&pool, job.design_id).await;
    assert_eq!(contract["menu"][1]["label"], "Ficha");
    let store = DesignStore::new(pool.clone(), "o1", Arc::new(NativeScreens));
    for path in ["index.html", "detail.html"] {
        let saved = store.read_file(job.design_id, path).await.unwrap().unwrap();
        assert!(saved.content.contains(">Ficha</a>"), "{}", saved.content);
    }
}

/// A screen wider than a phone goes back to the designer, or is said to be unchecked without a browser.
#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_screen_wider_than_a_phone_is_not_passed_over() {
    let pool = postgres::database(SEED).await;
    let queue = Queue::new(pool.clone(), "o1");
    let brief = json!({ "brief": "A list of orders" });
    let job = queued(&queue, brief).await;
    let wide = PAGE.replace("<main>", "<main style=\"width:900px\">");
    let mut answers = vec![plans(), loads(), creates(&wide)];
    // With a browser it is asked again as a screen and again as a design; without, never.
    answers.extend((0..6).map(|_| says("done")));
    answers.push(says(VERDICT));
    let llm = scripted(answers);
    let (status, events) = run(&pool, &queue, job.id, &llm, None).await;
    let asked = llm.asked.lock().unwrap().join("");
    let warnings = events.iter().find(|e| e["type"] == "warnings");
    let warnings = warnings.map_or_else(String::new, ToString::to_string);
    if warnings.contains("narrow_unchecked") {
        assert!(!asked.contains("design_narrow"));
    } else {
        assert!(asked.contains("design_narrow"), "{status} {events:?}");
        assert!(warnings.contains("narrow_overflow"), "{events:?}");
    }
}

/// The plan, the screen and the review read the section of the document the design illustrates.
#[tokio::test]
#[ignore = "needs Postgres"]
async fn the_document_section_reaches_the_plan_and_the_review() {
    let pool = postgres::database(SEED).await;
    let queue = Queue::new(pool.clone(), "o1");
    let job = queued(&queue, json!({ "brief": "A list of orders" })).await;
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("SELECT set_config('app.org_id', 'o1', true)")
        .execute(&mut *tx)
        .await
        .unwrap();
    let doc = yrs::Doc::new();
    let text = doc.get_or_insert_text("body");
    yrs::Text::insert(
        &text,
        &mut yrs::Transact::transact_mut(&doc),
        0,
        "## Pantallas\nSolo dos idiomas\n## Otra\nNada",
    );
    let state = yrs::ReadTxn::encode_state_as_update_v1(
        &yrs::Transact::transact(&doc),
        &yrs::StateVector::default(),
    );
    let document: Uuid = sqlx::query_scalar(
        "INSERT INTO documents (org_id, project_id, doc_id, kind, title, source_path, origin, working_state) \
         VALUES ('o1', '00000000-0000-0000-0000-000000000001', 'PRD-001', 'PRD', 'T', 'docs/PRD-001.md', 'collab', $1) \
         RETURNING id",
    )
    .bind(state)
    .fetch_one(&mut *tx)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE design_projects SET document_id = $2, section_anchor = 'pantallas' WHERE id = $1",
    )
    .bind(job.design_id)
    .bind(document)
    .execute(&mut *tx)
    .await
    .unwrap();
    tx.commit().await.unwrap();
    let llm = scripted(vec![
        plans(),
        loads(),
        creates(PAGE),
        says("done"),
        says(VERDICT),
    ]);
    let (status, events) = run(&pool, &queue, job.id, &llm, None).await;
    assert_eq!(status, "succeeded", "{events:?}");
    let asked = llm.asked.lock().unwrap().clone();
    for call in [0, 1, 4] {
        assert!(asked[call].contains("Solo dos idiomas"), "{}", asked[call]);
        assert!(!asked[call].contains("## Otra"), "{}", asked[call]);
    }
}

/// A new screen is not polished with the budget its review needs, and a file that fits an answer is read
/// whole, however little of it is asked for.
#[tokio::test]
#[ignore = "needs Postgres"]
async fn writing_leaves_the_review_its_budget() {
    let pool = postgres::database(SEED).await;
    let queue = Queue::new(pool.clone(), "o1");
    let job = queued(&queue, json!({ "brief": "A list of orders" })).await;
    let read = calls(
        "read_design_file",
        &json!({ "path": "index.html", "offset": 0, "limit": 40 }),
    );
    let mut answers = vec![plans(), loads(), creates(PAGE)];
    answers.extend((0..4).map(|_| read.clone()));
    answers.extend([says("done"), says(VERDICT)]);
    let llm = scripted(answers);
    let (status, events) = run(&pool, &queue, job.id, &llm, None).await;
    assert_eq!(status, "succeeded", "{events:?}");
    {
        let asked = llm.asked.lock().unwrap();
        // The whole file, and no fourth time.
        assert!(asked[4].contains("</body></html>"), "{}", asked[4]);
        assert!(!asked[5].contains("read_limit"), "{}", asked[5]);
        assert!(asked[7].contains("read_limit"), "{}", asked[7]);
    }

    // The pieces of a long file are not repeats of one another.
    let job = queued(&queue, json!({ "brief": "A long list" })).await;
    let long = PAGE.replace("</main>", &format!("<p>{}</p></main>", "x ".repeat(30_000)));
    let (start, rest) = long.split_at(35_000);
    let appends = calls(
        "append_design_file",
        &json!({ "path": "index.html", "content": rest }),
    );
    let mut answers = vec![plans(), loads(), creates(start), appends];
    answers.extend((0..4).map(|piece| {
        calls(
            "read_design_file",
            &json!({ "path": "index.html", "offset": piece * 16_000, "limit": 16_000 }),
        )
    }));
    answers.extend([says("done"), says(VERDICT)]);
    let llm = scripted(answers);
    let (status, events) = run(&pool, &queue, job.id, &llm, None).await;
    assert_eq!(status, "succeeded", "{events:?}");
    let asked = llm.asked.lock().unwrap();
    let last = asked.last().unwrap();
    assert!(
        !last.contains("read_limit") && !asked[8].contains("invalid_arguments"),
        "{events:?}"
    );
}

/// A row that a style takes out of its table goes back to the designer.
#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_broken_table_is_not_passed_over() {
    let pool = postgres::database(SEED).await;
    let queue = Queue::new(pool.clone(), "o1");
    let job = queued(&queue, json!({ "brief": "A list of orders" })).await;
    let broken = PAGE.replace(
        "<h1>",
        "<style>.link{display:block}</style><table><tr class=\"link\"><td>x</td></tr></table><h1>",
    );
    let fixed = calls(
        "patch_design_file",
        &json!({ "path": "index.html", "expectedText": "class=\"link\"", "replacement": "class=\"late\"" }),
    );
    let llm = scripted(vec![
        plans(),
        loads(),
        creates(&broken),
        says("done"),
        fixed,
        says("done"),
        says(VERDICT),
    ]);
    let (status, events) = run(&pool, &queue, job.id, &llm, None).await;
    assert_eq!(status, "succeeded", "{events:?}");
    let told = llm.asked.lock().unwrap()[4].clone();
    assert!(told.contains("design_tables"), "{told}");
    assert!(
        !format!("{events:?}").contains("broken_table"),
        "{events:?}"
    );
}

/// In the correction after a review a screen the job wrote may be written anew, and a pass that ends on a
/// refused write is asked once more.
#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_correction_is_not_lost_to_a_refused_write() {
    let pool = postgres::database(SEED).await;
    let queue = Queue::new(pool.clone(), "o1");
    let low_craft = r#"{"scores":{"hierarchy":8,"accessibility":8,"brand":8,"copy":8,"craft":3},"findings":[]}"#;

    let job = queued(&queue, json!({ "brief": "A list of orders" })).await;
    let anew = PAGE.replace("abiertos", "atrasados");
    let llm = scripted(vec![
        plans(),
        loads(),
        creates(PAGE),
        says("done"),
        says(low_craft),
        creates(&anew),
        says("done"),
        says(VERDICT),
    ]);
    let (status, events) = run(&pool, &queue, job.id, &llm, None).await;
    assert_eq!(status, "succeeded", "{events:?}");
    let saved = file(&pool, job.design_id).await.unwrap();
    assert!(saved.contains("atrasados"), "{saved}");

    let job = queued(&queue, json!({ "brief": "Another list" })).await;
    let patches = |from: &str| {
        calls(
            "patch_design_file",
            &json!({ "path": "index.html", "expectedText": from, "replacement": "atrasados" }),
        )
    };
    let llm = scripted(vec![
        plans(),
        loads(),
        creates(PAGE),
        says("done"),
        says(low_craft),
        patches("not there"),
        says("done"),
        patches("abiertos"),
        says("done"),
        says(VERDICT),
    ]);
    let (status, events) = run(&pool, &queue, job.id, &llm, None).await;
    assert_eq!(status, "succeeded", "{events:?}");
    let asked = llm.asked.lock().unwrap().clone();
    assert!(asked[7].contains("design_unapplied"), "{}", asked[7]);
    let saved = file(&pool, job.design_id).await.unwrap();
    assert!(saved.contains("atrasados"), "{saved}");
}

/// A screen that was there before the job is not the job's for having got its new menu entry: a
/// correction does not write it anew.
#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_patched_menu_does_not_make_a_screen_the_jobs() {
    let pool = postgres::database(SEED).await;
    let queue = Queue::new(pool.clone(), "o1");
    let plans_menu = |entries: &[&str], screen: &str| {
        let menu: Vec<Value> = entries
            .iter()
            .map(|path| json!({ "label": path, "path": path }))
            .collect();
        calls(
            "save_design_plan",
            &json!({
                "skill": "dashboard", "menu": menu,
                "screens": [{ "path": screen, "title": screen, "content": "La lista" }],
            }),
        )
    };
    let framed = PAGE.replace("<main>", "<!-- cn:menu --><main>");
    let first = queued(&queue, json!({ "brief": "A list of orders" })).await;
    let llm = scripted(vec![
        plans_menu(&["index.html"], "index.html"),
        creates(&framed),
        says("done"),
        says(VERDICT),
    ]);
    let (status, events) = run(&pool, &queue, first.id, &llm, None).await;
    assert_eq!(status, "succeeded", "{events:?}");

    let job = again(&queue, first.design_id).await;
    let low_craft = r#"{"scores":{"hierarchy":8,"accessibility":8,"brand":8,"copy":8,"craft":3},"findings":[]}"#;
    let llm = scripted(vec![
        plans_menu(&["index.html", "detail.html"], "detail.html"),
        calls(
            "create_design_file",
            &json!({ "path": "detail.html", "content": framed }),
        ),
        says("done"),
        says(low_craft),
        creates(&PAGE.replace("abiertos", "atrasados")),
        says("done"),
        says("done"),
    ]);
    let (status, events) = run(&pool, &queue, job.id, &llm, None).await;
    assert_eq!(status, "succeeded", "{events:?}");
    let asked = llm.asked.lock().unwrap().clone();
    assert!(asked[5].contains("file_exists"), "{}", asked[5]);
    let saved = file(&pool, first.design_id).await.unwrap();
    // The menu got its entry, and the rest is as it was.
    assert!(saved.contains("detail.html"), "{saved}");
    assert!(!saved.contains("atrasados"), "{saved}");
}
