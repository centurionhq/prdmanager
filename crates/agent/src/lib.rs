//! The agent of the platform (SDD-009; `packages/server/src/agent` in Node): the `DeepSeek` client, the
//! loop that runs tools until the model is done, what of the history is resent and one whole turn, with
//! quota and transcript behind traits. It serves no HTTP and reads no database.
//!
//! A turn goes through [`Turns::begin`] (one per person), [`begin_turn`] (quota and history: what fails
//! here is an ordinary HTTP error) and [`ReadyTurn::run`], which emits the [`Event`]s of the stream.
//! Spawn it: a reader that goes away must not stop a turn.
//!
//! ```
//! use prdm_agent::{sse_frame, Event};
//!
//! assert_eq!(
//!     sse_frame(&Event::Token { text: "hola".into() }),
//!     "event: token\ndata: {\"type\":\"token\",\"text\":\"hola\"}\n\n"
//! );
//! ```

mod agent_loop;
pub mod deepseek;
mod event;
mod fence;
pub mod history;
mod hooks;
mod llm;
mod message;
mod signal;
mod sse;
mod surrogates;
mod tools;
mod turn;
mod turns;

pub use agent_loop::{run_agent_loop, Limits, LoopInput, LoopResult, WrapUp};
pub use event::{sse_frame, Event, FinishReason};
pub use fence::{fence_design_context, fence_untrusted};
pub use hooks::{Checkpoint, Hooks};
pub use llm::{ChatRequest, Llm, LlmEvent, LlmFinish, Meter, Metered, ReasoningEffort};
pub use message::{Image, Message, Role, ToolCall, ToolDefinition, Usage};
pub use signal::{Abort, AbortReason, Signal};
pub use tools::{dispatch, Dispatched, ToolError, ToolSpec, Tools, DEFAULT_MAX_OUTPUT_BYTES};
pub use turn::{
    begin_turn, BeginError, Prepared, Quota, QuotaError, ReadyTurn, StoreError, TokenBreakdown,
    Transcript, TurnDeps, TurnOutcome,
};
pub use turns::{Refused, TurnGuard, Turns};
