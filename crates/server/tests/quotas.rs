//! The token quotas against a real Postgres; see `tests/auth.rs` for the variables:
//! `cargo test --test quotas -- --ignored`.

#[path = "support/postgres.rs"]
mod postgres;

use chrono::NaiveDate;
use prdm_server::quotas::{reconcile, reserve, usage, Breakdown, Bucket, Limits, Refusal};

const SEED: &str = r#"
INSERT INTO organization (id, name, slug, "createdAt") VALUES ('o1', 'One', 'one', now()), ('o2', 'Two', 'two', now());
"#;

#[tokio::test]
#[ignore = "needs Postgres"]
async fn reservations_never_pass_either_limit() {
    let pool = postgres::database(SEED).await;
    let day = NaiveDate::from_ymd_opt(2026, 1, 2).unwrap();
    let limits = Limits {
        daily_per_org: 100,
        daily_design_per_org: 50,
        daily_global: 150,
    };
    let take = |org: &'static str, tokens, bucket| {
        let pool = pool.clone();
        async move {
            reserve(&pool, org, tokens, &limits, day, bucket)
                .await
                .unwrap()
        }
    };
    assert_eq!(take("o1", 101, Bucket::Chat).await, Err(Refusal::Org));
    // Two at once for the same room: one gets it.
    let (a, b) = tokio::join!(take("o1", 60, Bucket::Chat), take("o1", 60, Bucket::Chat));
    assert_eq!([a, b].iter().filter(|result| result.is_ok()).count(), 1);
    assert_eq!(take("o1", 51, Bucket::Design).await, Err(Refusal::Org));
    assert_eq!(take("o2", 100, Bucket::Chat).await, Err(Refusal::Global));
    // The organization is not left holding what the server refused.
    assert_eq!(usage(&pool, "o2", day).await.unwrap(), (0, 0));

    let breakdown = Breakdown {
        cache_hit: 1,
        cache_miss: 2,
        reasoning: 3,
    };
    reconcile(&pool, "o1", 60, 10, day, Bucket::Chat, breakdown)
        .await
        .unwrap();
    assert_eq!(usage(&pool, "o1", day).await.unwrap(), (10, 0));
    assert_eq!(take("o2", 100, Bucket::Chat).await, Ok(()));
}
