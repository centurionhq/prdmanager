//! Writes a PPTX (and a PDF to compare it with) of a deck, drawn on this machine:
//! `cargo run -p prdm-export --example sample -- <deck.html> <image.png> <out-directory>`

use std::path::PathBuf;

use base64::{engine::general_purpose::STANDARD, Engine};
use prdm_export::render::{Programs, Renderer};
use prdm_export::{export, Cancel, Design, Format, Request};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut arguments = std::env::args_os().skip(1).map(PathBuf::from);
    let (Some(deck), Some(image), Some(out)) =
        (arguments.next(), arguments.next(), arguments.next())
    else {
        return Err("usage: sample <deck.html> <image.png> <out-directory>".into());
    };
    let home = PathBuf::from(std::env::var_os("HOME").ok_or("no HOME")?);
    let renderer = Renderer::new(Programs::installed(
        &home.join(".cache/ms-playwright"),
        None,
    ));
    let mut design = Design::new("Muestra de PowerPoint desde Rust");
    design.deck = true;
    design
        .files
        .insert("index.html".into(), std::fs::read_to_string(deck)?);
    let data = format!(
        "data:image/png;base64,{}",
        STANDARD.encode(std::fs::read(image)?)
    );
    design.images.insert("assets/dot.png".into(), data);
    std::fs::create_dir_all(&out)?;
    for format in [Format::Pptx, Format::Pdf] {
        let file = export(&renderer, &design, &Request::new(format), &Cancel::new())?;
        std::fs::write(out.join(&file.file_name), &file.content)?;
        println!("{}", out.join(&file.file_name).display());
        for note in file.notes {
            println!("  {note}");
        }
    }
    Ok(())
}
