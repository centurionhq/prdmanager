//! What the design's document says of what is being designed (PRD-057, WO-1422): the section the design
//! illustrates, or the start of the document. The plan, the screens, a change and the review read it, as
//! data, so that none of them has to guess what goes on a screen.

use prdm_agent::fence_untrusted;
use sqlx::PgPool;
use uuid::Uuid;

use crate::agent::document::{self, sections};

const MAX_CHARS: usize = 8_000;
const NOTE: &str = "What the document of this design says of what is being designed. Put on the screens only what it and the request say.";

/// `## Cómo sabremos` and `como-sabremos` are the same section.
fn slug(text: &str) -> String {
    let plain: String = text
        .to_lowercase()
        .chars()
        .map(|c| match c {
            'á' => 'a',
            'é' => 'e',
            'í' => 'i',
            'ó' => 'o',
            'ú' | 'ü' => 'u',
            c if c.is_alphanumeric() => c,
            _ => ' ',
        })
        .collect();
    plain.split_whitespace().collect::<Vec<_>>().join("-")
}

fn level(heading: &str) -> usize {
    heading.bytes().take_while(|b| *b == b'#').count()
}

/// The section `anchor` names, with its subsections; the whole body when it names none.
fn part(body: &str, anchor: Option<&str>) -> Option<String> {
    let lines: Vec<&str> = body.split('\n').collect();
    let all = sections(&lines);
    let wanted = anchor.map(slug).filter(|anchor| !anchor.is_empty());
    let found = wanted.and_then(|wanted| all.iter().position(|s| slug(&s.heading) == wanted));
    let text = match found {
        Some(at) => {
            let end = all[at + 1..]
                .iter()
                .find(|next| level(&next.heading) <= level(&all[at].heading))
                .map_or(lines.len(), |next| next.from - 1);
            lines[all[at].from - 1..end].join("\n")
        }
        None => body.to_owned(),
    };
    let text: String = text.trim().chars().take(MAX_CHARS).collect();
    (!text.is_empty()).then_some(text)
}

/// Fenced as the model reads it; `None` when there is nothing to read.
pub(super) async fn of(
    pool: &PgPool,
    org: &str,
    document: Uuid,
    anchor: Option<&str>,
) -> Option<String> {
    // A document that cannot be read is as none: the job goes on.
    let working = document::load(pool, org, document).await.ok()?;
    let text = part(&working.body, anchor)?;
    Some(format!(
        "{NOTE}\n{}",
        fence_untrusted("document_section", &text)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_section_the_design_illustrates_is_read_with_its_subsections() {
        let body = "# Doc\n## Cómo sabremos\nUno\n### Detalle\nDos\n## Alcance\nTres";
        assert_eq!(
            part(body, Some("como-sabremos")).unwrap(),
            "## Cómo sabremos\nUno\n### Detalle\nDos"
        );
        assert_eq!(part(body, None).unwrap(), body);
        assert_eq!(part("", Some("x")), None);
    }
}
