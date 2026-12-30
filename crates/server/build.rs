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
    content()?;
    migrations()?;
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

/// The SQL of every migration, by tag; `ops::migrate` takes their order from the journal of drizzle-kit.
fn migrations() -> Result<(), Box<dyn Error>> {
    let root = fs::canonicalize("../../packages/db/migrations")?;
    println!("cargo::rerun-if-changed={}", root.display());
    println!(
        "cargo::rerun-if-changed={}",
        root.join("meta/_journal.json").display()
    );
    let mut out = String::from("&[\n");
    for entry in fs::read_dir(&root)? {
        let file = entry?.path();
        if let (Some(tag), true) = (file.file_stem(), file.extension() == Some("sql".as_ref())) {
            println!("cargo::rerun-if-changed={}", file.display());
            let tag = tag.to_string_lossy();
            writeln!(out, "    ({tag:?}, include_str!({:?})),", file.display())?;
        }
    }
    out.push(']');
    let target = Path::new(&env::var("OUT_DIR")?).join("migrations.rs");
    fs::write(target, out)?;
    Ok(())
}

/// The skills, craft references, templates and cards of `@prdm/design-content`, by path inside it.
fn content() -> Result<(), Box<dyn Error>> {
    let root = fs::canonicalize("../../packages/design-content")?;
    let mut files = Vec::new();
    for folder in ["skills", "craft", "templates", "prompts", "systems"] {
        println!("cargo::rerun-if-changed={}", root.join(folder).display());
        walk(&root.join(folder), folder, &mut files)?;
    }
    // Folder by folder, as the catalog of Node reads them.
    files.sort_by(|a, b| a.0.split('/').cmp(b.0.split('/')));
    let mut out = String::from("&[\n");
    for (path, file) in files {
        writeln!(out, "    ({path:?}, include_str!({:?})),", file.display())?;
    }
    out.push(']');
    fs::write(
        Path::new(&env::var("OUT_DIR")?).join("design_content.rs"),
        out,
    )?;
    Ok(())
}

/// Every file under `dir`; links are not followed.
fn walk(
    dir: &Path,
    name: &str,
    into: &mut Vec<(String, std::path::PathBuf)>,
) -> Result<(), Box<dyn Error>> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = format!("{name}/{}", entry.file_name().to_string_lossy());
        if entry.file_type()?.is_dir() {
            walk(&entry.path(), &path, into)?;
        } else if entry.file_type()?.is_file() {
            into.push((path, entry.path()));
        }
    }
    Ok(())
}
