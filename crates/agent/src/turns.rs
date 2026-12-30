//! The turns running now: one per person (SDD-009; one server instance, ADR-006), stoppable, and drained on
//! shutdown.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use tokio::sync::watch;

use crate::signal::{Abort, AbortReason, Signal};

#[derive(Debug, PartialEq, Eq)]
pub enum Refused {
    /// This person already has a turn streaming.
    Busy,
    /// The server is restarting.
    Draining,
}

struct Active {
    conversation: String,
    turn: String,
    abort: Abort,
    /// Closes when the turn's guard is dropped.
    done: watch::Receiver<()>,
}

#[derive(Default)]
struct State {
    active: HashMap<String, Active>,
    /// A stop that got here before its turn did. One per person, so it cannot grow past them.
    early: HashMap<String, (String, String)>,
    draining: bool,
}

#[derive(Clone, Default)]
pub struct Turns(Arc<Mutex<State>>);

/// Holds a person's place while their turn runs; dropping it, once the turn is saved, frees it.
pub struct TurnGuard {
    turns: Turns,
    user: String,
    pub signal: Signal,
    _done: watch::Sender<()>,
}

impl Drop for TurnGuard {
    fn drop(&mut self) {
        self.turns.state().active.remove(&self.user);
    }
}

impl Turns {
    fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// # Errors
    /// The person already has a turn running, or the server is draining.
    pub fn begin(&self, user: &str, conversation: &str, turn: &str) -> Result<TurnGuard, Refused> {
        let mut state = self.state();
        if state.draining {
            return Err(Refused::Draining);
        }
        if state.active.contains_key(user) {
            return Err(Refused::Busy);
        }
        let (abort, signal) = Abort::new();
        let (sender, done) = watch::channel(());
        let asked = (conversation.to_owned(), turn.to_owned());
        if state.early.get(user) == Some(&asked) {
            state.early.remove(user);
            abort.abort(AbortReason::Stopped);
        }
        let active = Active {
            conversation: asked.0,
            turn: asked.1,
            abort,
            done,
        };
        state.active.insert(user.to_owned(), active);
        Ok(TurnGuard {
            turns: self.clone(),
            user: user.to_owned(),
            signal,
            _done: sender,
        })
    }

    /// Aborts that turn and resolves once it is saved. `false`: it was not running; if it arrives later it
    /// starts stopped. The caller has checked that the conversation is this person's.
    pub async fn stop(&self, user: &str, conversation: &str, turn: &str) -> bool {
        let mut done = {
            let mut state = self.state();
            match state.active.get(user) {
                Some(active) if active.conversation == conversation && active.turn == turn => {
                    active.abort.abort(AbortReason::Stopped);
                    active.done.clone()
                }
                _ => {
                    let asked = (conversation.to_owned(), turn.to_owned());
                    state.early.insert(user.to_owned(), asked);
                    return false;
                }
            }
        };
        let _ = done.changed().await;
        true
    }

    /// A revoked session: whatever that person is running is cut.
    pub fn abort_user(&self, user: &str) {
        if let Some(active) = self.state().active.get(user) {
            active.abort.abort(AbortReason::Stopped);
        }
    }

    #[must_use]
    pub fn busy(&self) -> bool {
        !self.state().active.is_empty()
    }

    async fn ended_within(&self, limit: Duration) -> bool {
        let running: Vec<_> = self
            .state()
            .active
            .values()
            .map(|a| a.done.clone())
            .collect();
        let ended = async {
            for mut done in running {
                let _ = done.changed().await;
            }
        };
        tokio::time::timeout(limit, ended).await.is_ok()
    }

    /// Takes no new turns, waits `grace` for those running, cuts what is left and waits `save` for it to
    /// be saved.
    pub async fn drain(&self, grace: Duration, save: Duration) {
        self.state().draining = true;
        if self.ended_within(grace).await {
            return;
        }
        for active in self.state().active.values() {
            active.abort.abort(AbortReason::Restart);
        }
        self.ended_within(save).await;
    }
}
