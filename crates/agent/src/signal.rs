use tokio::sync::watch;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AbortReason {
    /// The person pressed stop, or their session was revoked.
    Stopped,
    /// The server is going down: the turn is saved as `interrupted`.
    Restart,
}

/// The `AbortController` of a turn.
#[derive(Clone, Debug)]
pub struct Abort(watch::Sender<Option<AbortReason>>);

/// Its `AbortSignal`.
#[derive(Clone, Debug)]
pub struct Signal(watch::Receiver<Option<AbortReason>>);

impl Abort {
    #[must_use]
    pub fn new() -> (Self, Signal) {
        let (sender, receiver) = watch::channel(None);
        (Self(sender), Signal(receiver))
    }

    /// The first reason stays.
    pub fn abort(&self, reason: AbortReason) {
        self.0.send_if_modified(|current| {
            let first = current.is_none();
            current.get_or_insert(reason);
            first
        });
    }
}

impl Signal {
    #[must_use]
    pub fn aborted(&self) -> bool {
        self.reason().is_some()
    }

    #[must_use]
    pub fn reason(&self) -> Option<AbortReason> {
        *self.0.borrow()
    }

    /// Resolves when the turn is aborted; never, if nothing is left that could abort it.
    pub async fn fired(&self) {
        if self.0.clone().wait_for(Option::is_some).await.is_err() {
            std::future::pending::<()>().await;
        }
    }
}
