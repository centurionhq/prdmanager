use std::future::{ready, Future};

use serde_json::Value;

use crate::{event::FinishReason, llm::CallOptions, message::Message, signal::Signal};

/// Told what a turn has produced so far, before a tool runs and after each one.
pub trait Checkpoint: Send + Sync {
    fn save(&self, new_messages: &[Message]) -> impl Future<Output = ()> + Send;
}

impl Checkpoint for () {
    fn save(&self, _: &[Message]) -> impl Future<Output = ()> + Send {
        ready(())
    }
}

/// What a route adds to a turn. Every method does nothing by default; `()` is a turn with none.
pub trait Hooks: Send + Sync {
    /// Asked before each call of the loop, counted from zero: its phase, effort and output cap.
    fn call_options(&self, _call: u32) -> CallOptions {
        CallOptions::default()
    }

    /// The tool that does the same check as [`Hooks::verify`], when the model calls it itself.
    fn check_tool(&self) -> Option<&str> {
        None
    }

    /// Run after a write the model did not check: what it found, or `None` if nothing or it could not run.
    fn verify(&self) -> impl Future<Output = Option<Value>> + Send {
        ready(None)
    }

    /// A second reader of what was written, once per turn: a note for the model.
    fn review(&self, _signal: &Signal) -> impl Future<Output = Option<Message>> + Send {
        ready(None)
    }

    /// Runs with the stream open; its message goes right before the person's and is not saved.
    fn preamble(&self, _signal: &Signal) -> impl Future<Output = Option<Message>> + Send {
        ready(None)
    }

    /// Events the tools queued since the last call; they follow the event that produced them.
    fn drain_events(&self) -> Vec<Value> {
        vec![]
    }

    /// Events sent right before `done`.
    fn closing_events(&self, _finish: FinishReason) -> Vec<Value> {
        vec![]
    }
}

impl Hooks for () {}
