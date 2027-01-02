//! What stands for the messages that fell outside the resend window: what was asked, which documents
//! and designs were talked about, what the person decided and which tools already ran.

use serde_json::Value;

use crate::{
    message::{Message, Role},
    surrogates::parse_js,
};

const QUOTED_UNITS: usize = 200;
const DECISION_UNITS: usize = 300;
/// The most recent of each are kept.
const MAX_DOCUMENTS: usize = 40;
const MAX_DESIGNS: usize = 10;
const MAX_DECISIONS: usize = 12;
/// Of what was asked, the first (what the conversation is about) and the most recent.
const MAX_ASKED: usize = 20;
const DOCUMENT_KINDS: [&str; 9] = ["MRD", "PRD", "FR", "BC", "SDD", "ADR", "WO", "ART", "FB"];
/// How the messages the server writes for an answered card begin.
const DECIDED: [&str; 3] = ["Confirmé:", "Mis respuestas:", "No, no lo crees."];

fn first_units(text: &str, limit: usize) -> &str {
    let mut units = 0;
    let end = text.char_indices().find(|(_, c)| {
        units += c.len_utf16();
        units > limit
    });
    end.map_or(text, |(at, _)| &text[..at])
}

fn is_document_id(word: &str) -> bool {
    word.split_once('-').is_some_and(|(kind, number)| {
        DOCUMENT_KINDS.contains(&kind)
            && (3..=9).contains(&number.len())
            && number.bytes().all(|b| b.is_ascii_digit())
    })
}

fn is_uuid(word: &str) -> bool {
    word.len() == 36
        && word.bytes().enumerate().all(|(at, b)| match at {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

/// The words of `text` that pass, each once, where it was last seen.
fn gather(found: &mut Vec<String>, text: &str, wanted: fn(&str) -> bool) {
    let words = text.split(|c: char| !(c.is_ascii_alphanumeric() || c == '-'));
    for word in words.filter(|word| wanted(word)) {
        found.retain(|held| held != word);
        found.push(word.to_owned());
    }
}

fn newest(mut found: Vec<String>, most: usize) -> Vec<String> {
    found.split_off(found.len().saturating_sub(most))
}

/// A question and its options, in the order the answer numbers them.
fn questions(arguments: &str) -> Vec<String> {
    let parsed = parse_js(arguments).unwrap_or_default();
    let asked = parsed["questions"].as_array().into_iter().flatten();
    asked
        .filter_map(|question| {
            let options: Vec<&str> = question["options"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|option| option["label"].as_str())
                .collect();
            let prompt = question["prompt"].as_str()?;
            let line = format!("pregunta «{prompt}» (opciones: {})", options.join("; "));
            Some(first_units(&line, DECISION_UNITS).to_owned())
        })
        .collect()
}

#[derive(Default)]
struct Kept {
    asked: Vec<String>,
    decisions: Vec<String>,
    documents: Vec<String>,
    designs: Vec<String>,
    tools: Vec<String>,
}

impl Kept {
    fn person(&mut self, said: &str) {
        let said = said.trim();
        if said.is_empty() {
            return;
        }
        gather(&mut self.documents, said, is_document_id);
        gather(&mut self.designs, said, is_uuid);
        if DECIDED.iter().any(|start| said.starts_with(start)) {
            self.decisions
                .push(first_units(said, DECISION_UNITS).to_owned());
        } else {
            self.asked
                .push(format!("\"{}\"", first_units(said, QUOTED_UNITS)));
        }
    }

    fn model(&mut self, message: &Message) {
        gather(&mut self.documents, &message.content, is_document_id);
        for call in &message.tool_calls {
            gather(&mut self.documents, &call.arguments_json, is_document_id);
            let design = parse_js(&call.arguments_json).unwrap_or(Value::Null);
            if let Some(id) = design["designId"].as_str() {
                gather(&mut self.designs, id, is_uuid);
            }
            if call.name == "ask_user" {
                self.decisions.extend(questions(&call.arguments_json));
            }
        }
    }
}

/// One message standing for everything that fell outside the window.
#[must_use]
pub fn compacted_summary(dropped: &[Message]) -> Option<Message> {
    if dropped.is_empty() {
        return None;
    }
    let mut kept = Kept::default();
    for message in dropped {
        match message.role {
            Role::User => kept.person(&message.content),
            Role::Assistant => kept.model(message),
            Role::Tool => {
                let name = message.name.as_deref().unwrap_or("herramienta");
                if !kept.tools.iter().any(|tool| tool == name) {
                    kept.tools.push(name.to_owned());
                }
            }
            Role::System => {}
        }
    }
    let mut lines = vec![format!(
        "[Resumen de {} mensajes anteriores de esta conversación, recortados por tamaño. La conversación completa sigue visible para el usuario.]",
        dropped.len()
    )];
    if !kept.asked.is_empty() {
        let mut asked = kept.asked;
        if asked.len() > MAX_ASKED {
            asked.drain(1..=asked.len() - MAX_ASKED);
        }
        lines.push(format!("Lo que se pidió antes: {}", asked.join(" | ")));
    }
    if !kept.decisions.is_empty() {
        let decisions = newest(kept.decisions, MAX_DECISIONS);
        lines.push(format!(
            "Lo que se preguntó y decidió: {}",
            decisions.join(" | ")
        ));
    }
    if !kept.documents.is_empty() {
        let documents = newest(kept.documents, MAX_DOCUMENTS);
        lines.push(format!("Documentos nombrados: {}", documents.join(", ")));
    }
    if !kept.designs.is_empty() {
        let designs = newest(kept.designs, MAX_DESIGNS);
        lines.push(format!("Diseños nombrados: {}", designs.join(", ")));
    }
    if !kept.tools.is_empty() {
        lines.push(format!(
            "Herramientas ya usadas: {}. No hace falta repetirlas salvo que necesites datos nuevos.",
            kept.tools.join(", ")
        ));
    }
    Some(Message::user(lines.join("\n")))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::message::ToolCall;

    #[test]
    fn a_summary_keeps_the_ids_the_designs_and_what_was_decided() {
        let design = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";
        let mut asked = Message::assistant("Sale de PRD-057, no de PRD-5.");
        for (name, arguments) in [
            (
                "ask_user",
                json!({ "questions": [{ "prompt": "¿Para quién?", "options": [{ "label": "Admin" }] }] }),
            ),
            ("get_node", json!({ "id": "BC-001" })),
            ("propose_design", json!({ "designId": design })),
        ] {
            asked.tool_calls.push(ToolCall {
                id: name.into(),
                name: name.into(),
                arguments_json: arguments.to_string(),
            });
        }
        let dropped = [
            Message::user("hacé el ajuste"),
            asked,
            Message::user("Mis respuestas:\n- Pregunta 1: opción 1"),
        ];

        let said = compacted_summary(&dropped).map(|m| m.content);

        let said = said.unwrap_or_default();
        assert!(
            said.contains("Lo que se pidió antes: \"hacé el ajuste\"\n"),
            "{said}"
        );
        assert!(
            said.contains("pregunta «¿Para quién?» (opciones: Admin) | Mis respuestas:"),
            "{said}"
        );
        assert!(
            said.contains("Documentos nombrados: PRD-057, BC-001\n"),
            "{said}"
        );
        assert!(
            said.ends_with(&format!("Diseños nombrados: {design}")),
            "{said}"
        );
    }
}
