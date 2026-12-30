//! Port of `export/handoff.ts`: the delivery package for development.

use std::sync::LazyLock;

use regex::Regex;

use crate::archive::{pack, MAX_BYTES};
use crate::page::standalone;
use crate::react::{component, component_name};
use crate::{Design, Error};

/// A title is a person's text: as Markdown it stays a line of text.
fn line(text: &str) -> String {
    static BREAKS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[\r\n]+").expect("a constant pattern"));
    static SPECIAL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"[\\`*_\[\]<>#|]").expect("a constant pattern"));
    SPECIAL
        .replace_all(&BREAKS.replace_all(text, " "), r"\$0")
        .into_owned()
}

fn notes_of(design: &Design, file: &str, converted: &[String]) -> Result<String, Error> {
    let section = design
        .section
        .as_deref()
        .filter(|section| !section.is_empty())
        .map_or_else(String::new, |section| {
            format!(" Ilustra la sección «{}».", line(section))
        });
    let mut notes = vec![
        format!("# {}", line(&design.title)),
        String::new(),
        format!(
            "Entrega a desarrollo de la versión {} del diseño.{section}",
            design.revision
        ),
        String::new(),
        "## Contenido".into(),
        String::new(),
    ];
    notes.extend(
        design
            .screens()
            .iter()
            .map(|path| format!("- {path}: pantalla, sin scripts ni direcciones de afuera.")),
    );
    notes.push(format!(
        "- {file}: la pantalla {} como componente de React.",
        design.entry()?
    ));
    notes.push(
        if design.tokens.is_some() {
            "- tokens.json y tokens.css: los tokens del design system del proyecto."
        } else {
            "- El proyecto no tiene tokens de design system para incluir."
        }
        .into(),
    );
    notes.extend(["", "## Notas de la conversión", ""].map(String::from));
    notes.extend(converted.iter().map(|note| format!("- {note}")));
    notes.push(String::new());
    Ok(notes.join("\n"))
}

/// The package, and the note that lists what is in it.
///
/// # Errors
/// As [`pack`], and those of a screen that cannot be made.
pub fn package(design: &Design) -> Result<(Vec<u8>, Vec<String>), Error> {
    let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
    let mut bytes = 0;
    let mut add = |path: String, content: String| {
        bytes += content.len();
        entries.push((path, content.into_bytes()));
        if bytes > MAX_BYTES {
            Err(Error::ExportTooLarge)
        } else {
            Ok(())
        }
    };
    for path in design.screens() {
        add(path.to_owned(), standalone(design, path, design.deck)?)?;
    }
    let file = format!("{}.tsx", component_name(&design.title));
    let (code, converted) = component(design)?;
    add(file.clone(), code)?;
    if let Some(tokens) = &design.tokens {
        add("tokens.json".into(), tokens.to_json())?;
        add("tokens.css".into(), tokens.to_css())?;
    }
    add("notas.md".into(), notes_of(design, &file, &converted)?)?;
    let names: Vec<&str> = entries.iter().map(|(path, _)| path.as_str()).collect();
    let note = format!("Paquete listo: {}.", names.join(" · "));
    Ok((pack(&entries)?, vec![note.chars().take(500).collect()]))
}
