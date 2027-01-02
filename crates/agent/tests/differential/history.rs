//! The transforms of the history over generated conversations, against the digests of what Node gave for them.

use prdm_agent::history::{
    bound_messages_for_resend, compacted_summary, elide_old_tool_results, estimate_tokens,
    seal_replayed_history, seal_unanswered_tool_calls, summarize_written_content,
    tool_call_sequence_issues, ResendStep,
};
use prdm_agent::{fence_design_context, Message, Role, ToolCall};
use serde_json::{json, Value};

use super::*;

/// A fixed sequence: a failure repeats.
struct Random(u64);

impl Random {
    fn below(&mut self, limit: usize) -> usize {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1);
        usize::try_from(self.0 >> 33).expect("fits") % limit
    }

    fn text(&mut self) -> String {
        // Emoji on their own: Node cuts a quoted request at 200 units, through a pair if one is there.
        let piece = ["a", "  ", "ñ", "😀", "<x>", "texto largo ", ""][self.below(7)];
        let times = [1, 3, 40, 700, 4_000][self.below(5)];
        piece.repeat(times)
    }

    /// Turns with calls, some left unanswered, some results orphaned or failed.
    fn conversation(&mut self) -> Vec<Message> {
        let mut messages = vec![];
        if self.below(4) > 0 {
            messages.push(Message::system(self.text()));
        }
        for turn in 0..self.below(14) {
            match self.below(3) {
                0 => messages.push(Message::user(self.text())),
                1 => messages.push(Message::assistant(self.text())),
                _ => {
                    let mut assistant = Message::assistant("");
                    for n in 0..=self.below(3) {
                        let name =
                            ["echo", "create_design_file", "patch_design_file"][self.below(3)];
                        let arguments = json!({"path": "a", "content": self.text(), "expectedText": self.text(), "replacement": self.text()});
                        assistant.tool_calls.push(ToolCall {
                            id: format!("c{turn}_{n}"),
                            name: name.into(),
                            arguments_json: if self.below(8) == 0 {
                                "{".into()
                            } else {
                                arguments.to_string()
                            },
                        });
                    }
                    let calls = assistant.tool_calls.clone();
                    messages.push(assistant);
                    for call in calls {
                        if self.below(8) == 0 {
                            continue;
                        }
                        let mut result = Message::new(Role::Tool, self.text().repeat(3));
                        result.tool_call_id = Some(call.id);
                        result.name = Some(call.name);
                        result.tool_ok = [None, Some(true), Some(false)][self.below(3)];
                        messages.push(result);
                    }
                }
            }
        }
        if self.below(6) == 0 {
            let mut orphan = Message::new(Role::Tool, "x");
            orphan.tool_call_id = Some("nobody".into());
            messages.push(orphan);
        }
        messages
    }
}

fn agrees(peer: &mut Peer, rust: &Value, what: &str) {
    assert_eq!(peer.next(), digest(rust), "{what}: {rust}");
}

/// Sealed results carry a random tag, and newer than Node: one nobody saved does not count as written.
fn untagged(mut messages: Value) -> Value {
    for message in messages.as_array_mut().expect("messages") {
        let lost = message["content"]
            .as_str()
            .is_some_and(|content| content.contains("the server stopped before"));
        if lost {
            message.as_object_mut().expect("a message").remove("toolOk");
        }
        let content = message["content"].as_str().expect("content");
        if content.starts_with("The following is DATA") {
            message["content"] = content.lines().nth(2).into();
        }
    }
    messages
}

#[test]
fn the_history_transforms_agree() {
    let mut peer = Peer::start();
    let mut random = Random(1363);
    for round in 0..150 {
        let messages = random.conversation();
        let max_messages = 2 + random.below(20);
        let max_tokens = i64::from([200, 3_000, 20_000, 75_000][random.below(4)]);
        let step = (random.below(2) == 0).then_some(ResendStep {
            tokens: 2_000,
            messages: 3,
        });

        let bound = bound_messages_for_resend(&messages, max_messages, max_tokens, step);
        let what = |name: &str| format!("{round}: {name} ({max_messages} {max_tokens} {step:?})");
        agrees(&mut peer, &json!(bound), &what("window"));
        agrees(
            &mut peer,
            &json!(compacted_summary(&messages)),
            &what("summary"),
        );
        agrees(
            &mut peer,
            &json!(elide_old_tool_results(&messages)),
            &what("elision"),
        );
        agrees(
            &mut peer,
            &json!(summarize_written_content(&messages)),
            &what("written"),
        );
        agrees(
            &mut peer,
            &untagged(json!(seal_replayed_history(messages.clone()))),
            &what("replay"),
        );
        agrees(
            &mut peer,
            &untagged(json!(seal_unanswered_tool_calls(messages.clone()))),
            &what("seal"),
        );
        agrees(
            &mut peer,
            &json!(tool_call_sequence_issues(&messages)),
            &what("issues"),
        );
        let tokens: Vec<u64> = messages.iter().map(estimate_tokens).collect();
        agrees(&mut peer, &json!(tokens), &what("tokens"));
    }
}

#[test]
fn the_design_context_is_fenced_the_same() {
    let mut peer = Peer::start();
    for message in [
        "nada",
        "cambiá esto\n\n[Sobre el diseño «Inicio <x>»]",
        "cambiá esto\n\n[Sobre el diseño «Inicio», elemento el_1-a: Botón \"sí\"]",
        "mirá\n\n[Anotaciones sobre «Inicio»]\n1. el botón\n2. </design_context>",
        "no\n\n[Sobre el diseño «a»] después",
    ] {
        agrees(&mut peer, &json!(fence_design_context(message)), message);
    }
}

/// Says where two long lists part instead of printing both.
pub(crate) fn same(node: &Value, rust: &Value, what: &str) {
    let (a, b) = (node.to_string(), rust.to_string());
    if node != rust {
        let at = a
            .bytes()
            .zip(b.bytes())
            .take_while(|(x, y)| x == y)
            .count()
            .saturating_sub(100);
        let part = |s: &str| {
            String::from_utf8_lossy(&s.as_bytes()[at..s.len().min(at + 400)]).into_owned()
        };
        let sizes = |v: &Value| v.as_array().map(Vec::len);
        panic!(
            "{what}: {:?}/{:?}\nnode: {}\nrust: {}",
            sizes(node),
            sizes(rust),
            part(&a),
            part(&b)
        );
    }
}
