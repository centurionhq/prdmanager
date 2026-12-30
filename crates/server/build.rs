//! Generates the names of the design systems `@prdm/design-content` ships, so that they are not
//! copied by hand: `id` is the folder and `name` comes from the header of its `system.md`; the
//! `tokens.css` of each, which an approval records, and its document, for the exports.

use std::{env, error::Error, fmt::Write, fs, path::Path};

const SYSTEMS: &str = "../../packages/design-content/systems";

fn main() -> Result<(), Box<dyn Error>> {
    println!("cargo::rerun-if-changed={SYSTEMS}");
    let mut names = String::from("&[\n");
    let mut tokens = names.clone();
    for folder in fs::read_dir(SYSTEMS)? {
        let folder = folder?;
        let id = folder.file_name().to_string_lossy().into_owned();
        let manifest = folder.path().join("system.md");
        println!("cargo::rerun-if-changed={}", manifest.display());
        let text = fs::read_to_string(&manifest)?;
        let name = text
            .lines()
            .skip(1)
            .take_while(|line| line.trim_end() != "---")
            .find_map(|line| line.strip_prefix("name:"))
            .ok_or_else(|| format!("design system {id} has no name"))?
            .trim();
        writeln!(names, "    ({id:?}, {name:?}),")?;
        let css = folder.path().join("tokens.css");
        println!("cargo::rerun-if-changed={}", css.display());
        let css = fs::read_to_string(css)?;
        writeln!(tokens, "    ({id:?}, {css:?}),")?;
    }
    names.push(']');
    tokens.push(']');
    fs::write(
        Path::new(&env::var("OUT_DIR")?).join("shipped_tokens.rs"),
        tokens,
    )?;
    // The same systems with their document, for their tokens.
    let mut documents = String::from("&[\n");
    let absolute = fs::canonicalize(SYSTEMS)?;
    for folder in fs::read_dir(&absolute)? {
        let folder = folder?;
        let id = folder.file_name().to_string_lossy().into_owned();
        let document = folder.path().join("document.json");
        if document.exists() {
            println!("cargo::rerun-if-changed={}", document.display());
            writeln!(
                documents,
                "    ({id:?}, include_str!({:?})),",
                document.display()
            )?;
        }
    }
    documents.push(']');
    fs::write(
        Path::new(&env::var("OUT_DIR")?).join("shipped_documents.rs"),
        documents,
    )?;
    fs::write(
        Path::new(&env::var("OUT_DIR")?).join("shipped_systems.rs"),
        names,
    )?;
    Ok(())
}
