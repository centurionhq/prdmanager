//! The runners this process keeps beside its requests, told to stop before it ends: what was running
//! goes back to the queue, as in Node, instead of waiting for its lease to expire.

use std::{
    future::Future,
    sync::{LazyLock, PoisonError},
    time::Duration,
};

use tokio::{sync::watch, task::JoinSet};

/// Under the 90 s systemd waits before it kills the process.
const DEADLINE: Duration = Duration::from_secs(60);

static STOPPING: LazyLock<watch::Sender<bool>> = LazyLock::new(|| watch::Sender::new(false));
static RUNNING: LazyLock<std::sync::Mutex<JoinSet<()>>> = LazyLock::new(Default::default);

fn running() -> std::sync::MutexGuard<'static, JoinSet<()>> {
    RUNNING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Spawns a task that ends by itself once the future it is given resolves.
pub(crate) fn spawn_background<F>(task: impl FnOnce(Stop) -> F)
where
    F: Future<Output = ()> + Send + 'static,
{
    let mut stopping = STOPPING.subscribe();
    let stop = Box::pin(async move {
        let _ = stopping.wait_for(|stop| *stop).await;
    });
    running().spawn(task(stop));
}

pub(crate) type Stop = std::pin::Pin<Box<dyn Future<Output = ()> + Send>>;

/// Tells every background runner to stop and waits for them, for a minute at most.
pub async fn stop_background() {
    STOPPING.send_replace(true);
    let mut tasks = std::mem::take(&mut *running());
    let all = async { while tasks.join_next().await.is_some() {} };
    if tokio::time::timeout(DEADLINE, all).await.is_err() {
        tracing::warn!("some jobs did not stop: their leases will expire");
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };

    use super::*;

    #[tokio::test]
    async fn stopping_waits_for_what_was_spawned() {
        let ended = Arc::new(AtomicBool::new(false));
        let seen = ended.clone();
        spawn_background(|stop| async move {
            stop.await;
            seen.store(true, Ordering::SeqCst);
        });
        stop_background().await;
        assert!(ended.load(Ordering::SeqCst));
    }
}
