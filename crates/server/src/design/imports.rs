//! Fetching what a design is imported from (`import/`, SDD-155): a page, files of a repository or a Figma
//! file, only through the single egress, and nothing that runs or fetches survives.

// Design paths reach here with their extension in lower case.
#![allow(clippy::case_sensitive_file_extension_comparisons)]

use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};

use prdm_design_html::{
    dom::{Attr, Data, Document, ROOT},
    parse::parse_document,
    sanitize::{sanitize_css, sanitize_html, sanitize_svg, TOO_COMPLEX},
    serialize::outer,
};
use reqwest::Url;
use serde_json::Value;

use super::limits::{is_design_path, MAX_FILE_BYTES};
use crate::egress::{Egress, EgressError, Fetched, GetOptions};

/// What an importer gives: the files of a new design, and what it had to leave out.
#[derive(Debug)]
pub(super) struct Imported {
    pub title: String,
    pub files: Vec<(String, String)>,
    pub notes: Vec<String>,
}

/// Why nothing was imported: the codes of Node.
pub(super) type Failed = &'static str;

pub(super) fn failure_message(code: &str) -> &'static str {
    match code {
        "host_not_allowed" => "Ese destino no está permitido en este servidor.",
        "address_not_allowed" => "Esa dirección apunta a la red interna, que nunca se permite.",
        "not_html" => "Esa dirección no es una página web.",
        "too_large" => "Lo que hay ahí es más grande de lo que puede guardar un diseño.",
        "too_complex" => "Lo que hay ahí es demasiado complejo para limpiarlo.",
        "unsupported_file" => "Solo se importan archivos HTML, CSS, SVG, JSON, Markdown y de texto.",
        "repository_not_found" => "El repositorio o el archivo no está, o es privado y este servidor no tiene credencial para leerlo.",
        "invalid_address" => "Esa no es la dirección de un archivo de Figma.",
        _ => "No se pudo completar la importación.",
    }
}

fn failed(error: EgressError) -> Failed {
    error.code.as_str()
}

fn fits(content: String) -> Result<String, Failed> {
    if content.len() > MAX_FILE_BYTES {
        return Err("too_large");
    }
    Ok(content)
}

/// One line of at most 200 UTF-16 units.
pub(super) fn title(title: &str, fallback: &str) -> String {
    let words: Vec<&str> = title.split_whitespace().collect();
    let units: Vec<u16> = words.join(" ").encode_utf16().take(200).collect();
    let title = String::from_utf16_lossy(&units);
    if title.is_empty() {
        fallback.to_owned()
    } else {
        title
    }
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

// --- A page by its address ---

const MAX_STYLESHEETS: usize = 10;
/// After this long no further stylesheet is asked for.
const STYLESHEETS_DEADLINE: Duration = Duration::from_secs(30);

fn text_of(document: &Document, at: usize) -> String {
    let children = document.nodes[at].children.iter();
    children.filter_map(|&child| document.text(child)).collect()
}

/// The page and its stylesheets, rebuilt by the delivery sanitizer into one screen.
pub(super) async fn from_url(egress: &Egress, url: &str) -> Result<Imported, Failed> {
    let page: Fetched = egress
        .get(url, GetOptions::default())
        .await
        .map_err(failed)?;
    let kind = page.content_type.to_ascii_lowercase();
    let html = kind
        .strip_prefix("text/html")
        .is_some_and(|rest| !rest.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_'));
    if !html {
        return Err("not_html");
    }
    let base = Url::parse(&page.url).map_err(|_| "invalid_url")?;
    let mut document =
        parse_document(&String::from_utf8_lossy(&page.body)).map_err(|_| "too_complex")?;
    let all = document.descendants(ROOT);
    let attribute = |document: &Document, at: usize, name: &str| {
        let found = document.attrs(at).iter().find(|attr| attr.name == name);
        found.map(|attr| attr.value.clone())
    };
    let mut stylesheets = BTreeMap::new();
    let mut asked: BTreeMap<String, Option<String>> = BTreeMap::new();
    let mut missed = 0;
    let started = Instant::now();
    for &at in &all {
        let sheet = document.tag(at) == Some("link")
            && attribute(&document, at, "rel")
                .is_some_and(|rel| rel.trim().eq_ignore_ascii_case("stylesheet"));
        if !sheet {
            continue;
        }
        let target = attribute(&document, at, "href")
            .filter(|href| !href.is_empty())
            .and_then(|href| base.join(&href).ok());
        let mut css = None;
        if let Some(target) = target.map(String::from) {
            if let Some(known) = asked.get(&target) {
                css.clone_from(known);
            } else if asked.len() < MAX_STYLESHEETS && started.elapsed() < STYLESHEETS_DEADLINE {
                let found = egress.get(&target, GetOptions::default()).await.ok();
                css = found.map(|found| String::from_utf8_lossy(&found.body).into_owned());
                asked.insert(target, css.clone());
            }
        }
        let plain = |name: &str, value: String| Attr {
            prefix: None,
            name: name.to_owned(),
            value,
        };
        let attrs_now = if let Some(css) = css {
            let name = format!("import-{}.css", stylesheets.len() + 1);
            stylesheets.insert(name.clone(), css);
            vec![plain("rel", "stylesheet".into()), plain("href", name)]
        } else {
            missed += 1;
            Vec::new()
        };
        if let Data::Element { attrs, .. } = &mut document.nodes[at].data {
            *attrs = attrs_now;
        }
    }
    let heading = all.iter().find(|&&at| document.tag(at) == Some("title"));
    let heading = heading.map_or_else(String::new, |&at| text_of(&document, at));
    let written: String = document.nodes[ROOT]
        .children
        .iter()
        .map(|&child| outer(&document, child))
        .collect();
    let content = sanitize_html(&written, "index.html", &stylesheets, &BTreeMap::new());
    if content == TOO_COMPLEX {
        return Err("too_complex");
    }
    let mut notes = vec![
        "Se importaron el HTML y el CSS. Los scripts, las imágenes externas y los enlaces no se conservan.".to_owned(),
    ];
    let refused = "(destino no permitido o sin respuesta).";
    match missed {
        0 => {}
        1 => notes.push(format!("Quedó fuera 1 hoja de estilos {refused}")),
        n => notes.push(format!("No se pudo traer {n} hojas de estilos {refused}")),
    }
    Ok(Imported {
        title: title(&heading, base.host_str().unwrap_or_default()),
        files: vec![("index.html".into(), fits(content)?)],
        notes,
    })
}

// --- Files of a GitHub repository ---

const REPOSITORY_EXTENSIONS: [&str; 6] = ["html", "css", "svg", "json", "md", "txt"];

fn extension(path: &str) -> String {
    path.rsplit_once('.')
        .map_or_else(String::new, |(_, end)| end.to_ascii_lowercase())
}

/// The repository's path as a design path: no hidden or odd segment.
fn design_path(path: &str) -> Result<String, Failed> {
    let clean = |segment: &str| {
        let mut out = String::new();
        let mut odd = false;
        for c in segment.chars() {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                out.push(c);
                odd = false;
            } else if !odd {
                out.push('-');
                odd = true;
            }
        }
        let out = out.trim_start_matches(['.', '-']);
        if out.is_empty() {
            "x".to_owned()
        } else {
            out.to_owned()
        }
    };
    let mut segments: Vec<String> = path.split('/').map(clean).collect();
    let mut name = segments.pop().unwrap_or_default();
    if REPOSITORY_EXTENSIONS.contains(&extension(&name).as_str()) {
        if let Some((stem, end)) = name.rsplit_once('.') {
            name = format!("{stem}.{}", end.to_ascii_lowercase());
        }
    }
    let kept = segments.split_off(segments.len().saturating_sub(5));
    let candidate = kept.into_iter().chain([name]).collect::<Vec<_>>().join("/");
    is_design_path(&candidate)
        .then_some(candidate)
        .ok_or("unsupported_file")
}

/// Read through the contents API, never cloned or run.
async fn file(
    egress: &Egress,
    repository: &str,
    path: &str,
    token: Option<&str>,
) -> Result<String, Failed> {
    let mut url = Url::parse("https://api.github.com/repos/").map_err(|_| "invalid_url")?;
    url.path_segments_mut()
        .map_err(|()| "invalid_url")?
        .pop_if_empty()
        .extend(repository.split('/'))
        .push("contents")
        .extend(path.split('/'));
    let options = GetOptions {
        headers: vec![
            ("accept".into(), "application/vnd.github.raw+json".into()),
            ("x-github-api-version".into(), "2022-11-28".into()),
        ],
        secret_headers: token
            .map(|token| ("authorization".into(), format!("Bearer {token}")))
            .into_iter()
            .collect(),
        max_bytes: Some(1024 * 1024),
    };
    match egress.get(url.as_str(), options).await {
        Ok(found) => Ok(String::from_utf8_lossy(&found.body).into_owned()),
        // GitHub answers the same for a private repository and for one that is not there.
        Err(error) if matches!(error.status, Some(401 | 403 | 404)) => Err("repository_not_found"),
        Err(error) => Err(failed(error)),
    }
}

/// Only styles, tokens and markup, each cleaned as a design file.
pub(super) async fn from_repository(
    egress: &Egress,
    repository: &str,
    paths: &[&str],
    token: Option<&str>,
) -> Result<Imported, Failed> {
    if paths
        .iter()
        .any(|path| !REPOSITORY_EXTENSIONS.contains(&extension(path).as_str()))
    {
        return Err("unsupported_file");
    }
    let mut sources: Vec<(String, String)> = Vec::new();
    for path in paths {
        let name = design_path(path)?;
        let content = file(egress, repository, path, token).await?;
        match sources.iter_mut().find(|(known, _)| *known == name) {
            Some(known) => known.1 = content,
            None => sources.push((name, content)),
        }
    }
    let stylesheets: BTreeMap<String, String> = sources
        .iter()
        .filter(|(path, _)| path.ends_with(".css"))
        .map(|(path, css)| (path.clone(), sanitize_css(css)))
        .collect();
    let mut resources: BTreeMap<String, String> = sources.iter().cloned().collect();
    resources.extend(stylesheets.clone());
    let mut files = Vec::new();
    for (path, source) in sources {
        let content = if let Some(css) = stylesheets.get(&path) {
            css.clone()
        } else if path.ends_with(".html") {
            let html = sanitize_html(&source, &path, &resources, &BTreeMap::new());
            if html == TOO_COMPLEX {
                return Err("too_complex");
            }
            html
        } else if path.ends_with(".svg") {
            sanitize_svg(&source).ok_or("unsupported_file")?
        } else {
            source
        };
        files.push((path, fits(content)?));
    }
    if !files.iter().any(|(path, _)| path.ends_with(".html")) {
        let paths: Vec<&str> = stylesheets.keys().map(String::as_str).collect();
        let links: String = paths
            .iter()
            .flat_map(|path| ["<link rel=\"stylesheet\" href=\"", path, "\">"])
            .collect();
        let screen = format!(
            "<!DOCTYPE html>\n<html lang=\"es\"><head><meta charset=\"utf-8\"><title>Importado</title>{links}</head><body><p>Archivos importados del repositorio.</p></body></html>"
        );
        files.push(("index.html".into(), screen));
    }
    Ok(Imported {
        title: title(repository, "Repositorio"),
        files,
        notes: vec![
            "Se copiaron los archivos elegidos; nada del repositorio se clona ni se ejecuta."
                .into(),
        ],
    })
}

// --- A Figma file ---

const MAX_NODES: usize = 2_000;
const MAX_DEPTH: usize = 8;

fn finite(value: &Value) -> Option<f64> {
    value.as_f64().filter(|n| n.abs() <= 100_000.0)
}

/// Anything odd in one field drops that field, not the file.
#[allow(clippy::option_option)] // absent, and present but odd, are told apart
fn optional<T>(value: Option<&Value>, read: impl FnOnce(&Value) -> Option<T>) -> Option<Option<T>> {
    match value {
        None => Some(None),
        Some(value) => read(value).map(Some),
    }
}

fn color(value: &Value) -> Option<[f64; 4]> {
    let part = |name: &str| value[name].as_f64().filter(|n| (0.0..=1.0).contains(n));
    let alpha = optional(value.as_object()?.get("a"), |a| {
        a.as_f64().filter(|n| (0.0..=1.0).contains(n))
    })?;
    Some([part("r")?, part("g")?, part("b")?, alpha.unwrap_or(1.0)])
}

/// The colour of the first solid fill that is shown.
#[allow(clippy::option_option)]
fn fill(value: &Value) -> Option<Option<[f64; 4]>> {
    let mut first = None;
    for entry in value.as_array()? {
        let entry = entry.as_object()?;
        let kind = entry.get("type")?.as_str()?;
        let visible = optional(entry.get("visible"), Value::as_bool)?;
        let found = optional(entry.get("color"), color)?;
        if first.is_none() && kind == "SOLID" && visible != Some(false) {
            first = Some(found);
        }
    }
    Some(first.flatten())
}

/// `Math.round(value * 100) / 100`.
fn hundredths(value: f64) -> f64 {
    (value * 100.0 + 0.5).floor() / 100.0 + 0.0
}

#[derive(Default)]
struct Walk {
    nodes: usize,
    skipped: usize,
}

fn render(input: &Value, origin: Option<(f64, f64)>, depth: usize, walk: &mut Walk) -> String {
    let kind = input["type"].as_str().unwrap_or_default();
    let bounds = input["absoluteBoundingBox"].as_object().and_then(|b| {
        let part = |name: &str| finite(b.get(name)?);
        Some((part("x")?, part("y")?, part("width")?, part("height")?))
    });
    let known = matches!(
        kind,
        "FRAME"
            | "GROUP"
            | "RECTANGLE"
            | "COMPONENT"
            | "COMPONENT_SET"
            | "INSTANCE"
            | "SECTION"
            | "TEXT"
    );
    let Some((x, y, width, height)) =
        bounds.filter(|_| known && depth <= MAX_DEPTH && walk.nodes < MAX_NODES)
    else {
        walk.skipped += 1;
        return String::new();
    };
    walk.nodes += 1;
    let px = |value: f64| format!("{}px", hundredths(value));
    let style = input["style"].as_object();
    let size = |name: &str| {
        let style = style.filter(|style| {
            ["fontSize", "fontWeight"]
                .iter()
                .all(|key| style.get(*key).is_none_or(|v| finite(v).is_some()))
        });
        style
            .and_then(|style| finite(style.get(name)?))
            .filter(|n| *n != 0.0)
    };
    let mut rules = vec![
        match origin {
            Some((left, top)) => format!(
                "position:absolute;left:{};top:{}",
                px(x - left),
                px(y - top)
            ),
            None => "position:relative".into(),
        },
        format!("width:{};height:{}", px(width), px(height)),
    ];
    if let Some([r, g, b, a]) = fill(&input["fills"]).flatten() {
        let property = if kind == "TEXT" {
            "color"
        } else {
            "background"
        };
        let channel = |c: f64| (c * 255.0 + 0.5).floor();
        rules.push(format!(
            "{property}:rgba({},{},{},{})",
            channel(r),
            channel(g),
            channel(b),
            hundredths(a)
        ));
    }
    if let Some(radius) = finite(&input["cornerRadius"]).filter(|n| *n != 0.0) {
        rules.push(format!("border-radius:{}", px(radius)));
    }
    if let Some(font) = size("fontSize") {
        rules.push(format!("font-size:{}", px(font)));
    }
    if let Some(weight) = size("fontWeight") {
        rules.push(format!("font-weight:{}", (weight + 0.5).floor()));
    }
    let content = if kind == "TEXT" {
        let characters = input["characters"]
            .as_str()
            .filter(|text| text.encode_utf16().count() <= 20_000);
        escape(characters.unwrap_or_default())
    } else {
        let children = input["children"].as_array().map_or(&[][..], Vec::as_slice);
        children
            .iter()
            .map(|child| render(child, Some((x, y)), depth + 1, walk))
            .collect()
    };
    format!("<div style=\"{}\">{content}</div>", rules.join(";"))
}

fn file_key(file_url: &str) -> Option<String> {
    let url = Url::parse(file_url).ok()?;
    let mut segments = url.path_segments()?;
    let kind = segments.next()?;
    let key = segments.next()?;
    let plain = (1..=128).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_alphanumeric());
    (matches!(kind, "file" | "design") && plain).then(|| key.to_owned())
}

/// Frames, rectangles and text become static boxes; every value written is a checked number or escaped text.
fn from_figma_file(file: &Value) -> Result<Imported, Failed> {
    let pages = file["document"]["children"]
        .as_array()
        .ok_or("unreadable")?;
    if !pages.iter().all(Value::is_object) {
        return Err("unreadable");
    }
    let mut walk = Walk::default();
    let frames = pages.first().and_then(|page| page["children"].as_array());
    let frames = frames.map_or(&[][..], Vec::as_slice);
    let frames: Vec<String> = frames
        .iter()
        .map(|frame| render(frame, None, 0, &mut walk))
        .collect();
    let title = title(file["name"].as_str().unwrap_or("Figma"), "Figma");
    let html = format!(
        "<!DOCTYPE html>\n<html lang=\"es\">\n<head><meta charset=\"utf-8\"><title>{}</title><style>body{{margin:0;padding:24px;display:flex;flex-wrap:wrap;gap:24px;font-family:sans-serif}}div{{overflow:hidden;white-space:pre-wrap}}</style></head>\n<body>\n{}\n</body>\n</html>\n",
        escape(&title),
        frames.join("\n")
    );
    let mut notes = vec![
        "La conversión es aproximada: marcos, rectángulos y texto de la primera página, sin imágenes, vectores ni efectos.".to_owned(),
    ];
    if walk.skipped > 0 {
        notes.push(format!(
            "Quedaron fuera {} elementos que no se pueden convertir.",
            walk.skipped
        ));
    }
    Ok(Imported {
        title,
        files: vec![("index.html".into(), fits(html)?)],
        notes,
    })
}

pub(super) async fn from_figma(
    egress: &Egress,
    file_url: &str,
    token: &str,
) -> Result<Imported, Failed> {
    let key = file_key(file_url).ok_or("invalid_address")?;
    let url = format!("https://api.figma.com/v1/files/{key}?depth={MAX_DEPTH}");
    let options = GetOptions {
        secret_headers: vec![("x-figma-token".into(), token.to_owned())],
        max_bytes: Some(10 * 1024 * 1024),
        ..GetOptions::default()
    };
    let found = egress.get(&url, options).await.map_err(failed)?;
    let file: Value = serde_json::from_slice(&found.body).map_err(|_| "unreadable")?;
    from_figma_file(&file)
}

/// An attached image as a layer of reference behind a new design: nothing is read from it.
pub(super) fn from_capture(
    name: &str,
    path: &str,
    width: Option<i32>,
    height: Option<i32>,
) -> Imported {
    let shown = width.unwrap_or(1440);
    let (wide, high) = (width.unwrap_or(16), height.unwrap_or(9));
    let html = format!(
        "<!DOCTYPE html>\n<html lang=\"es\">\n<head><meta charset=\"utf-8\"><title>Sobre una captura</title><style>body{{margin:0}}.cn-reference{{display:block;width:{shown}px;max-width:100%;height:auto;aspect-ratio:{wide}/{high};opacity:.35;pointer-events:none}}</style></head>\n<body>\n<img class=\"cn-reference\" data-cn-reference src=\"{path}\" alt=\"Captura de referencia\">\n</body>\n</html>\n"
    );
    let stem = name.rsplit_once('.').map_or(name, |(stem, _)| stem);
    Imported {
        title: title(stem, "Captura"),
        files: vec![("index.html".into(), html)],
        notes: vec![
            "La captura queda de referencia para calcar. El agente no ve imágenes: no interpreta su contenido.".into(),
        ],
    }
}

#[cfg(test)]
mod tests {
    use std::{io, net::IpAddr, sync::Arc};

    use axum::http::{header, HeaderMap, HeaderValue};
    use bytes::Bytes;
    use futures_util::{future::BoxFuture, stream, FutureExt, StreamExt};
    use serde_json::json;

    use super::{design_path, from_figma_file, from_repository, from_url};
    use crate::egress::{Egress, EgressOptions, Network, Request, Response};

    /// Answers each path with its text; anything else is not there.
    struct Pages(&'static [(&'static str, &'static str, &'static str)]);

    impl Network for Pages {
        fn resolve<'a>(&'a self, _: &'a str) -> BoxFuture<'a, io::Result<Vec<IpAddr>>> {
            async { Ok(vec![IpAddr::from([93, 184, 216, 34])]) }.boxed()
        }

        fn send(&self, request: Request) -> BoxFuture<'_, Result<Response, ()>> {
            let found = self.0.iter().find(|page| page.0 == request.url.path());
            let (status, kind, body) =
                found.map_or((404, "text/plain", ""), |page| (200, page.1, page.2));
            let mut headers = HeaderMap::new();
            headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(kind));
            let body = stream::iter([Ok(Bytes::from_static(body.as_bytes()))]).boxed();
            async move {
                Ok(Response {
                    status,
                    headers,
                    body,
                })
            }
            .boxed()
        }
    }

    fn egress(pages: &'static [(&str, &str, &str)]) -> Egress {
        Egress::new(EgressOptions {
            allowed_hosts: vec!["site.test".into(), "api.github.com".into()],
            network: Arc::new(Pages(pages)),
            ..EgressOptions::default()
        })
    }

    #[tokio::test]
    async fn a_page_is_one_clean_screen() {
        let egress = egress(&[
            (
                "/",
                "text/html; charset=utf-8",
                "<title> A\n page </title><link rel=Stylesheet href=a.css><link rel=stylesheet href=no.css><script>x()</script><p>Hi</p>",
            ),
            ("/a.css", "text/css", "p{color:red}"),
        ]);
        let imported = from_url(&egress, "https://site.test/").await.unwrap();
        let screen = &imported.files[0].1;
        assert_eq!(imported.title, "A page");
        assert!(
            screen.contains("color:red") && !screen.contains("x()"),
            "{screen}"
        );
        assert!(imported.notes[1].starts_with("Quedó fuera 1"));
        let refused = from_url(&egress, "https://site.test/a.css").await;
        assert_eq!(refused.unwrap_err(), "not_html");
    }

    #[tokio::test]
    async fn files_of_a_repository_get_a_screen() {
        let egress = egress(&[(
            "/repos/o/r/contents/a/.b/S.CSS",
            "text/plain",
            "p{color:red}",
        )]);
        let imported = from_repository(&egress, "o/r", &["a/.b/S.CSS"], None)
            .await
            .unwrap();
        assert_eq!(imported.files[0].0, "a/b/S.css");
        assert!(imported.files[1].1.contains("href=\"a/b/S.css\""));
        let missing = from_repository(&egress, "o/r", &["x.css"], None).await;
        assert_eq!(missing.unwrap_err(), "repository_not_found");
        assert_eq!(design_path("x.exe").unwrap_err(), "unsupported_file");
    }

    #[test]
    fn a_figma_file_becomes_boxes() {
        let frame = json!({ "type": "FRAME", "absoluteBoundingBox": { "x": 0, "y": 0, "width": 10.5, "height": 4 },
            "fills": [{ "type": "SOLID", "color": { "r": 1, "g": 0, "b": 0 } }],
            "children": [{ "type": "TEXT", "characters": "<a>", "absoluteBoundingBox": { "x": 1, "y": 2, "width": 3, "height": 4 } },
                { "type": "VECTOR" }] });
        let file = json!({ "name": "F", "document": { "children": [{ "children": [frame] }] } });
        let imported = from_figma_file(&file).unwrap();
        assert!(imported.files[0].1.contains(
            "<div style=\"position:relative;width:10.5px;height:4px;background:rgba(255,0,0,1)\"><div style=\"position:absolute;left:1px;top:2px;width:3px;height:4px\">&lt;a&gt;</div></div>"
        ));
        assert_eq!(imported.notes.len(), 2);
    }
}
