//! The design lane against a real Postgres with a model that answers from a script; see `tests/auth.rs`
//! for the variables: `cargo test --test design_jobs -- --ignored`.

#[path = "support/postgres.rs"]
mod postgres;

use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::Duration,
};

use prdm_agent::{ChatRequest, Llm, LlmEvent, LlmFinish, Signal, ToolCall, Usage};
use prdm_server::{
    design::NewDesign,
    designgen::{handler, Critique, Options},
    jobs::{Lane, LaneOwner, Limit, Queue, Runner, RunnerOptions},
    quotas,
};
use serde_json::{json, Value};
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
}

impl Llm for Scripted {
    async fn stream_chat(
        &self,
        request: ChatRequest<'_>,
        _: &Signal,
        emit: &mut (dyn FnMut(LlmEvent) + Send),
    ) {
        self.asked
            .lock()
            .unwrap()
            .push(serde_json::to_string(request.messages).unwrap());
        let answer = self.answers.lock().unwrap().pop_front();
        for event in answer.expect("a call that was not scripted") {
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

#[tokio::test]
#[ignore = "needs Postgres"]
async fn a_job_is_corrected_reviewed_and_charged() {
    let pool = postgres::database(SEED).await;
    let queue = Queue::new(pool.clone(), "o1");
    let design = NewDesign::new(Uuid::from_u128(1), "Orders", "web_prototype", "u");
    let limit = Limit {
        since: chrono::Utc::now() - chrono::Duration::hours(1),
        max: 20,
        max_queued: Some(5),
        one_active_per_design: true,
        request_format: None,
        except_format: None,
    };
    let job = queue
        .create_with_new_design(
            &design,
            &json!({ "brief": "A list of orders" }),
            "u",
            &limit,
        )
        .await
        .unwrap()
        .unwrap();
    let page = "<!doctype html><html lang=\"es\"><head><meta charset=\"utf-8\"><title>Ordenes</title></head><body><main><h1>Ordenes</h1><p>Pedidos abiertos: [dato pendiente]</p></main></body></html>";
    let verdict = r#"{"scores":{"hierarchy":8,"accessibility":8,"brand":8,"copy":8,"craft":8},"findings":[]}"#;
    let llm = Arc::new(Scripted::default());
    llm.answers.lock().unwrap().extend([
        says("done"),
        calls("load_skill", &json!({ "skill": "dashboard" })),
        calls(
            "create_design_file",
            &json!({ "path": "index.html", "content": page }),
        ),
        says("done"),
        says(verdict),
    ]);
    let options = Options {
        model: "fake".into(),
        vision: false,
        quotas: quotas::Limits::default(),
        reservation: 250_000,
        critique: Some(Critique {
            max_rounds: 2,
            max_tokens: 200_000,
        }),
        retry_delay: Duration::from_millis(1),
    };
    let owner = LaneOwner::acquire(&pool, Lane::Design)
        .await
        .unwrap()
        .unwrap();
    let runner = Runner::new(
        pool.clone(),
        owner,
        handler(pool.clone(), llm.clone(), options),
        RunnerOptions {
            poll: Duration::from_millis(50),
            ..RunnerOptions::default()
        },
    );
    let running = tokio::spawn(runner.run(std::future::pending()));
    let mut done = None;
    for _ in 0..200 {
        let found = queue.find(job.id).await.unwrap().unwrap();
        if !matches!(found.status.as_str(), "queued" | "running") {
            done = Some(found);
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    running.abort();
    let events: Vec<Value> = queue
        .events_after(job.id, 0, 100)
        .await
        .unwrap()
        .into_iter()
        .map(|(_, data)| data)
        .collect();
    assert_eq!(done.unwrap().status, "succeeded", "{events:?}");
    let of = |kind: &str| events.iter().filter(|e| e["type"] == kind).count();
    assert_eq!(of("usage"), 5, "{events:?}");
    assert!(of("checkpoint") > 0 && of("progress") > 0, "{events:?}");
    let critique = events.iter().find(|e| e["type"] == "critique").unwrap();
    assert_eq!(critique["passed"], true);
    let asked = llm.asked.lock().unwrap();
    assert!(asked[1].contains("no_screen"), "{}", asked[1]);
}
