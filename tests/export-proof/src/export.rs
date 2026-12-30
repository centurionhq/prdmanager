//! Port of `export/{html,zip,react,handoff,pdf}.ts`.

use std::io::{Cursor, Write};
use std::sync::LazyLock;

use html5ever::ns;
use regex::Regex;
use serde::Deserialize;
use unicode_normalization::UnicodeNormalization;

use crate::dom::{serialize, Attr, Data, Node};
use crate::sanitize::{embedded_references, sanitize_css, sanitize_svg, sanitized_tree, Files};

pub const POLICY: &str = r#"<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">"#;
const ZIP_MAX_BYTES: usize = 20 * 1024 * 1024;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Design {
    pub name: String,
    pub title: String,
    pub kind: String,
    pub files: Files,
    #[serde(default)]
    pub images: Files,
    pub tokens_css: Option<String>,
}

impl Design {
    #[must_use]
    pub fn is_deck(&self) -> bool {
        self.kind == "deck"
    }

    #[must_use]
    pub fn screens(&self) -> Vec<&str> {
        self.files
            .keys()
            .filter(|p| p.ends_with(".html"))
            .map(String::as_str)
            .collect()
    }

    /// # Errors
    /// `no_screen`.
    pub fn entry(&self) -> Result<&str, &'static str> {
        if self.files.contains_key("index.html") {
            Ok("index.html")
        } else {
            self.screens().first().copied().ok_or("no_screen")
        }
    }
}

fn element<'a>(nodes: &'a [Node], of: usize, tag: &'a str) -> impl Iterator<Item = usize> + 'a {
    nodes[of].children.iter().copied().filter(
        move |&c| matches!(&nodes[c].data, Data::Element { name, .. } if &*name.local == tag),
    )
}

fn without_notes(nodes: &mut [Node], node: usize) {
    let mut kept = std::mem::take(&mut nodes[node].children);
    kept.retain(|&c| {
        !matches!(&nodes[c].data, Data::Element { name, attrs }
            if &*name.local == "aside" && attrs.iter().any(|a| a.name == "class" && a.value.split_whitespace().any(|w| w == "notes")))
    });
    for &child in &kept {
        without_notes(nodes, child);
    }
    nodes[node].children = kept;
}

/// The sanitized tree of one screen.
///
/// # Errors
/// `no_screen` or `design_too_complex`.
pub fn tree(design: &Design, path: &str) -> Result<Vec<Node>, &'static str> {
    let html = design.files.get(path).ok_or("no_screen")?;
    let referenced = embedded_references(html, path);
    let resources: Files = design
        .files
        .iter()
        .filter(|(n, _)| *n != path && (n.ends_with(".html") || referenced.contains(*n)))
        .map(|(n, c)| (n.clone(), c.clone()))
        .collect();
    sanitized_tree(html, path, &resources, &design.images).map_err(|_| "design_too_complex")
}

/// # Errors
/// `no_screen` or `design_too_complex`.
pub fn standalone(
    design: &Design,
    path: &str,
    tokens: Option<&str>,
    deck: bool,
) -> Result<String, &'static str> {
    static HEAD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"^(<!DOCTYPE html>)?<html(?:"[^"]*"|[^">])*><head(?:"[^"]*"|[^">])*>"#)
            .expect("constant")
    });
    let mut nodes = tree(design, path)?;
    if deck {
        without_notes(&mut nodes, 0);
    }
    let mut page = String::new();
    serialize(&nodes, 0, false, &mut page);
    if let Some(css) = tokens {
        // The head closes at its end tag, which no attribute can spell: `<` is escaped in them.
        if let Some(at) = page.find("</head>") {
            page.insert_str(at, &format!("<style data-cn-tokens=\"\">{css}</style>"));
        }
    }
    let end = HEAD.find(&page).map(|m| m.end());
    if let Some(end) = end {
        page.insert_str(end, POLICY);
    }
    Ok(page)
}

/// # Errors
/// See [`standalone`].
pub fn html(design: &Design) -> Result<String, &'static str> {
    standalone(
        design,
        design.entry()?,
        design.tokens_css.as_deref(),
        design.is_deck(),
    )
}

/// The one place a ZIP is made.
///
/// # Errors
/// `unsafe_name` or `export_too_large`.
pub fn pack(entries: &[(String, Vec<u8>)]) -> Result<Vec<u8>, &'static str> {
    static SEGMENT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^[A-Za-z0-9_]([A-Za-z0-9._-]*[A-Za-z0-9_-])?$").expect("constant")
    });
    static DEVICE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^(con|prn|aux|nul|com\d|lpt\d)(\.|$)").expect("constant")
    });
    static EXTENSION: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\.(html|css|svg|md|json|txt|png|jpg|gif|webp|tsx)$").expect("constant")
    });
    let mut writer = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let (mut seen, mut bytes) = (std::collections::HashSet::new(), 0);
    for (path, content) in entries {
        let segments: Vec<&str> = path.split('/').collect();
        let safe = path.len() <= 200
            && segments.len() <= 6
            && EXTENSION.is_match(path)
            && segments
                .iter()
                .all(|s| SEGMENT.is_match(s) && !DEVICE.is_match(s));
        if !safe || !seen.insert(path.to_lowercase()) {
            return Err("unsafe_name");
        }
        bytes += content.len();
        if bytes > ZIP_MAX_BYTES {
            return Err("export_too_large");
        }
        writer
            .start_file(path.as_str(), zip::write::SimpleFileOptions::default())
            .map_err(|_| "zip")?;
        writer.write_all(content).map_err(|_| "zip")?;
    }
    Ok(writer.finish().map_err(|_| "zip")?.into_inner())
}

/// # Errors
/// As `exportDesignZip`.
pub fn zip(design: &Design) -> Result<Vec<u8>, &'static str> {
    let mut entries = Vec::new();
    for (path, source) in &design.files {
        let content = if path.ends_with(".html") {
            Some(standalone(
                design,
                path,
                design.tokens_css.as_deref(),
                design.is_deck(),
            )?)
        } else if path.ends_with(".css") {
            Some(sanitize_css(source))
        } else if path.ends_with(".svg") {
            sanitize_svg(source)
        } else {
            Some(source.clone())
        };
        if let Some(content) = content {
            entries.push((path.clone(), content.into_bytes()));
        }
    }
    for (path, url) in &design.images {
        let encoded = url.split_once(',').map_or("", |(_, data)| data);
        let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, encoded)
            .map_err(|_| "bad_image")?;
        entries.push((path.clone(), bytes));
    }
    pack(&entries)
}

fn literal(value: &str) -> String {
    format!("{{{}}}", serde_json::to_string(value).expect("a string"))
}

fn camel(name: &str) -> String {
    let mut out = String::new();
    let mut chars = name.chars().peekable();
    while let Some(c) = chars.next() {
        match chars.peek() {
            Some(next) if c == '-' && next.is_ascii_lowercase() => {
                out.push(chars.next().unwrap_or_default().to_ascii_uppercase());
            }
            _ => out.push(c),
        }
    }
    out
}

fn property_name(name: &str) -> String {
    if name.starts_with("data-") || name.starts_with("aria-") {
        return name.to_owned();
    }
    let react = [
        ("accept", "accept"),
        ("autocomplete", "autoComplete"),
        ("class", "className"),
        ("colspan", "colSpan"),
        ("datetime", "dateTime"),
        ("for", "htmlFor"),
        ("inputmode", "inputMode"),
        ("maxlength", "maxLength"),
        ("minlength", "minLength"),
        ("readonly", "readOnly"),
        ("rowspan", "rowSpan"),
        ("spellcheck", "spellCheck"),
        ("tabindex", "tabIndex"),
        ("viewbox", "viewBox"),
        ("xlink:href", "xlinkHref"),
        ("xmlns:xlink", "xmlnsXlink"),
    ];
    react
        .iter()
        .find(|(from, _)| *from == name)
        .map_or_else(|| camel(name), |(_, to)| (*to).to_owned())
}

fn style_object(style: &str) -> String {
    let (mut parts, mut current, mut quote, mut depth) = (Vec::new(), String::new(), None, 0_i32);
    for c in style.chars() {
        match (quote, c) {
            (Some(q), _) => {
                if c == q {
                    quote = None;
                }
            }
            (None, '"' | '\'') => quote = Some(c),
            (None, '(') => depth += 1,
            (None, ')') => depth -= 1,
            (None, ';') if depth <= 0 => {
                parts.push(std::mem::take(&mut current));
                continue;
            }
            _ => {}
        }
        current.push(c);
    }
    parts.push(current);
    let mut object = serde_json::Map::new();
    for declaration in parts {
        let Some((property, value)) = declaration.split_once(':') else {
            continue;
        };
        let (property, value) = (property.trim(), value.trim());
        if property.is_empty() || value.is_empty() {
            continue;
        }
        let name = if property.starts_with("--") {
            property.to_owned()
        } else {
            let lower = property.to_lowercase();
            camel(
                &lower
                    .strip_prefix("-ms-")
                    .map_or_else(|| lower.clone(), |rest| format!("ms-{rest}")),
            )
        };
        object.insert(name, value.into());
    }
    format!(
        "{{{} as React.CSSProperties}}",
        serde_json::Value::Object(object)
    )
}

static NAME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z_][A-Za-z0-9_.-]*(:[A-Za-z]+)?$").expect("constant"));

fn react_attributes(tag: &str, attrs: &[Attr]) -> String {
    let booleans = [
        "disabled", "hidden", "multiple", "open", "readonly", "required", "reversed",
    ];
    attrs
        .iter()
        .map(|a| {
            let name = if a.prefix.is_empty() {
                a.name.clone()
            } else {
                format!("{}:{}", a.prefix, a.name)
            };
            let lower = name.to_lowercase();
            if !NAME.is_match(&name) || lower.starts_with("on") || name == "selected" {
                String::new()
            } else if name == "style" {
                format!(" style={}", style_object(&a.value))
            } else if name == "value" && tag != "option" && tag != "button" {
                format!(" defaultValue={}", literal(&a.value))
            } else if name == "checked" {
                " defaultChecked={true}".to_owned()
            } else if booleans.contains(&name.as_str()) {
                format!(" {}={{true}}", property_name(&name))
            } else {
                format!(" {}={}", property_name(&name), literal(&a.value))
            }
        })
        .collect()
}

fn convert(nodes: &[Node], node: usize, indent: &str, out: &mut Vec<String>) {
    static SPACES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").expect("constant"));
    match &nodes[node].data {
        Data::Text(value) if value.trim().is_empty() => {
            if !value.is_empty() {
                out.push(format!("{indent}{{\" \"}}"));
            }
        }
        Data::Text(value) => out.push(format!(
            "{indent}{}",
            literal(&SPACES.replace_all(value, " "))
        )),
        Data::Element { name, attrs } if NAME.is_match(&name.local) => {
            let tag: &str = &name.local;
            let attributes = react_attributes(tag, attrs);
            let text = || {
                nodes[node]
                    .children
                    .iter()
                    .filter_map(|&c| {
                        if let Data::Text(t) = &nodes[c].data {
                            Some(t.as_str())
                        } else {
                            None
                        }
                    })
                    .collect::<String>()
            };
            if tag == "style" {
                out.push(format!(
                    "{indent}<style{attributes}>{}</style>",
                    literal(&text())
                ));
                return;
            }
            if tag == "textarea" {
                out.push(format!(
                    "{indent}<textarea{attributes} defaultValue={} />",
                    literal(&text())
                ));
                return;
            }
            let void = ["br", "hr", "img", "input", "wbr", "col"].contains(&tag);
            let mut children = Vec::new();
            if !void {
                for &child in &nodes[node].children {
                    convert(nodes, child, &format!("{indent}  "), &mut children);
                }
            }
            if children.is_empty() {
                out.push(format!("{indent}<{tag}{attributes} />"));
            } else {
                out.push(format!("{indent}<{tag}{attributes}>"));
                out.append(&mut children);
                out.push(format!("{indent}</{tag}>"));
            }
        }
        _ => {}
    }
}

#[must_use]
pub fn component_name(title: &str) -> String {
    let plain: String = title
        .nfd()
        .filter(|c| !unicode_normalization::char::is_combining_mark(*c))
        .collect();
    let name: String = plain
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(|w| format!("{}{}", w[..1].to_uppercase(), &w[1..]))
        .collect::<String>()
        .chars()
        .take(60)
        .collect();
    if name.starts_with(|c: char| c.is_ascii_uppercase()) {
        name
    } else {
        format!("Design{name}")
    }
}

/// The component is made from the tree of the standalone page, as `react.ts` parses it again.
///
/// # Errors
/// See [`standalone`].
pub fn react(design: &Design) -> Result<String, &'static str> {
    let page = standalone(
        design,
        design.entry()?,
        design.tokens_css.as_deref(),
        design.is_deck(),
    )?;
    let nodes = crate::dom::parse(&page)
        .map_err(|_| "design_too_complex")?
        .into_nodes();
    let root = element(&nodes, 0, "html")
        .next()
        .ok_or("design_too_complex")?;
    let head = element(&nodes, root, "head")
        .next()
        .ok_or("design_too_complex")?;
    let body = element(&nodes, root, "body")
        .next()
        .ok_or("design_too_complex")?;
    let mut content = Vec::new();
    for node in element(&nodes, head, "style").chain(nodes[body].children.iter().copied()) {
        convert(&nodes, node, "      ", &mut content);
    }
    let mut code = vec![
        format!(
            "export default function {}() {{",
            component_name(&design.title)
        ),
        "  return (".into(),
        "    <>".into(),
    ];
    code.extend(content);
    code.extend(["    </>", "  );", "}", ""].map(String::from));
    Ok(code.join("\n"))
}

/// The delivery package, without the design system's tokens (not ported: see the report).
///
/// # Errors
/// As `exportDesignHandoff`.
pub fn handoff(design: &Design) -> Result<Vec<u8>, &'static str> {
    let mut entries = Vec::new();
    for path in design.screens() {
        entries.push((
            path.to_owned(),
            standalone(design, path, design.tokens_css.as_deref(), design.is_deck())?.into_bytes(),
        ));
    }
    let component = format!("{}.tsx", component_name(&design.title));
    let code = react(design)?;
    let has_body_attributes = {
        let nodes = crate::dom::parse(&standalone(
            design,
            design.entry()?,
            design.tokens_css.as_deref(),
            design.is_deck(),
        )?)
        .map_err(|_| "design_too_complex")?
        .into_nodes();
        let root = element(&nodes, 0, "html")
            .next()
            .ok_or("design_too_complex")?;
        let found = element(&nodes, root, "body").any(|b| matches!(&nodes[b].data, Data::Element { attrs, name } if name.ns == ns!(html) && !attrs.is_empty()));
        found
    };
    let line = |text: &str| {
        let one = Regex::new(r"[\r\n]+")
            .expect("constant")
            .replace_all(text, " ")
            .into_owned();
        Regex::new(r"[\\`*_\[\]<>#|]")
            .expect("constant")
            .replace_all(&one, r"\$0")
            .into_owned()
    };
    let mut notes = vec![
        format!("# {}", line(&design.title)),
        String::new(),
        "Entrega a desarrollo de la versión 3 del diseño.".into(),
        String::new(),
        "## Contenido".into(),
        String::new(),
    ];
    notes.extend(
        design
            .screens()
            .iter()
            .map(|p| format!("- {p}: pantalla, sin scripts ni direcciones de afuera.")),
    );
    notes.push(format!(
        "- {component}: la pantalla {} como componente de React.",
        design.entry()?
    ));
    notes.push("- El proyecto no tiene tokens de design system para incluir.".into());
    notes.extend([String::new(), "## Notas de la conversión".into(), String::new(), "- Conversión estática: sin estado ni eventos; los enlaces entre pantallas quedan inactivos.".into()]);
    if has_body_attributes {
        notes.push("- Los atributos de <body> no forman parte del componente.".into());
    }
    let others = design.screens().len() - 1;
    if others > 0 {
        notes.push(format!(
            "- Se convirtió la pantalla {}; las otras {others} pantallas no van en este archivo.",
            design.entry()?
        ));
    }
    notes.push(String::new());
    entries.push((component, code.into_bytes()));
    entries.push(("notas.md".into(), notes.join("\n").into_bytes()));
    pack(&entries)
}

pub const DECK_CSS: &str = "@page { size: 1280px 720px; margin: 0 }
html, body { display:block!important; margin:0!important; padding:0!important; border:0!important; width:1280px!important; height:auto!important; min-height:0!important; max-height:none!important; overflow:visible!important; transform:none!important; zoom:1!important; columns:auto!important }
body > :not(section.slide), body::before, body::after { display:none!important }
body > section.slide { width:1280px!important;height:720px!important; min-width:0!important; min-height:0!important; max-width:none!important; max-height:none!important; box-sizing:border-box!important; margin:0!important; border-radius:0!important; position:relative!important; inset:auto!important; float:none!important; transform:none!important; translate:none!important; scale:none!important; rotate:none!important; zoom:1!important; opacity:1!important; visibility:visible!important; overflow:hidden!important; contain:paint; break-before:auto!important; break-inside:avoid!important; break-after:page!important }
body > section.slide:last-of-type { break-after:auto!important }
aside.notes { display:none!important }
* { -webkit-print-color-adjust:exact!important; print-color-adjust:exact!important }";
const PAPER_CSS: &str = "@page { size: A4; margin: 0 }\n* { -webkit-print-color-adjust:exact; print-color-adjust:exact }";

/// # Errors
/// `design_too_complex` without a `</body>`.
pub fn at_end_of_body(html: &str, markup: &str) -> Result<String, &'static str> {
    let at = html.rfind("</body>").ok_or("design_too_complex")?;
    Ok(format!("{}{markup}{}", &html[..at], &html[at..]))
}

/// The page that is printed.
///
/// # Errors
/// See [`standalone`].
pub fn printable(design: &Design) -> Result<String, &'static str> {
    if design.is_deck() {
        let page = standalone(design, design.entry()?, design.tokens_css.as_deref(), true)?;
        return at_end_of_body(&page, &format!("<style>{DECK_CSS}</style>"));
    }
    Ok(
        standalone(design, design.entry()?, design.tokens_css.as_deref(), false)?.replacen(
            "<head>",
            &format!("<head><style>{PAPER_CSS}</style>"),
            1,
        ),
    )
}
