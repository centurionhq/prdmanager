//! One line of the log per turn of the chat (SDD-192): what its calls cost, how it ended and a
//! fingerprint of what stayed at the head of each call. Numbers and hashes, never words.

use prdm_agent::{Event, FinishReason, ToolDefinition, Usage};
use sha2::{Digest, Sha256};

/// Enough to tell two prefixes apart in a log.
const FINGERPRINT_BYTES: usize = 6;

pub(super) fn fingerprint(text: &str) -> String {
    use std::fmt::Write as _;
    Sha256::digest(text.as_bytes())[..FINGERPRINT_BYTES]
        .iter()
        .fold(String::new(), |mut hex, byte| {
            let _ = write!(hex, "{byte:02x}");
            hex
        })
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct TurnLog {
    pub(super) calls: u64,
    pub(super) prompt_tokens: u64,
    pub(super) cache_hit_tokens: u64,
    pub(super) completion_tokens: u64,
    pub(super) total_tokens: u64,
    pub(super) finish_reason: Option<FinishReason>,
}

impl TurnLog {
    fn add(&mut self, prompt: u64, cached: Option<u64>, completion: u64, total: u64) {
        self.calls += 1;
        self.prompt_tokens += prompt;
        self.cache_hit_tokens += cached.unwrap_or(0);
        self.completion_tokens += completion;
        self.total_tokens += total;
    }

    pub(super) fn see(&mut self, event: &Event) {
        match event {
            Event::Usage {
                prompt_tokens,
                completion_tokens,
                total_tokens,
                call,
            } => self.add(
                *prompt_tokens,
                call.cache_hit_tokens,
                *completion_tokens,
                *total_tokens,
            ),
            Event::Done { finish_reason } => self.finish_reason = Some(*finish_reason),
            _ => {}
        }
    }

    /// Writes the line, with the calls of the sub-turns, which show no event.
    pub(super) fn write(mut self, side: &[Usage], instructions: &str, tools: &[&ToolDefinition]) {
        for usage in side {
            self.add(
                usage.prompt_tokens,
                usage.cache_hit_tokens,
                usage.completion_tokens,
                usage.total_tokens,
            );
        }
        tracing::info!(
            calls = self.calls,
            prompt_tokens = self.prompt_tokens,
            cache_hit_tokens = self.cache_hit_tokens,
            completion_tokens = self.completion_tokens,
            total_tokens = self.total_tokens,
            finish_reason = ?self.finish_reason,
            instructions = instructions,
            tools = fingerprint(&serde_json::to_string(tools).unwrap_or_default()),
            "chat turn"
        );
    }
}

#[cfg(test)]
mod tests {
    use prdm_agent::CallRecord;

    use super::*;

    #[test]
    fn a_turn_adds_up_its_calls_and_keeps_how_it_ended() {
        let mut log = TurnLog::default();
        let usage = |total| Event::Usage {
            prompt_tokens: 100,
            completion_tokens: 10,
            total_tokens: total,
            call: CallRecord {
                cache_hit_tokens: Some(40),
                ..CallRecord::default()
            },
        };
        for event in [
            usage(110),
            Event::MessageStart,
            usage(111),
            Event::Done {
                finish_reason: FinishReason::Stop,
            },
        ] {
            log.see(&event);
        }
        assert_eq!(
            log,
            TurnLog {
                calls: 2,
                prompt_tokens: 200,
                cache_hit_tokens: 80,
                completion_tokens: 20,
                total_tokens: 221,
                finish_reason: Some(FinishReason::Stop),
            }
        );
    }

    #[test]
    fn a_fingerprint_is_short_and_moves_with_the_text() {
        assert_eq!(fingerprint("a").len(), 2 * FINGERPRINT_BYTES);
        assert_eq!(fingerprint("a"), fingerprint("a"));
        assert_ne!(fingerprint("a"), fingerprint("b"));
    }
}
