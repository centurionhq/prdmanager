//! Port of `export/pptx.ts`: the layout is read by the very same in-page script, and the file is written here
//! instead of by pptxgenjs. The parts that never change are pptxgenjs's own (MIT), in `fixtures/pptx-skeleton`.

use std::fmt::Write as _;
use std::io::{Cursor, Read, Write};
use std::time::{Duration, Instant};

use serde::Deserialize;

use crate::dom::{Data, Node};
use crate::export::{at_end_of_body, standalone, Design, DECK_CSS, POLICY};
use crate::render::Renderer;

const MAX_PICTURE_BYTES: usize = 40 * 1024 * 1024;
const DECK_DEADLINE: Duration = Duration::from_secs(300);

#[derive(Deserialize)]
pub struct Run {
    text: String,
    font: String,
    size: f64,
    color: String,
    bold: bool,
    italic: bool,
    underline: bool,
    #[serde(rename = "breakLine")]
    break_line: bool,
}

#[derive(Deserialize)]
pub struct Box_ {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    align: String,
    #[serde(rename = "lineHeight")]
    line_height: f64,
    bullet: String,
    number: u32,
    runs: Vec<Run>,
}

#[derive(Deserialize)]
pub struct Slide {
    boxes: Vec<Box_>,
}

#[derive(Deserialize)]
struct Layout {
    slides: Vec<Slide>,
}

/// What zod checks in `pptx.ts`: the answer of the sandbox is bounded before anything is made of it.
fn bounded(layout: &Layout) -> bool {
    let measure = |v: f64| v.is_finite() && (-10_000.0..=20_000.0).contains(&v);
    layout.slides.len() <= 100
        && layout.slides.iter().all(|s| {
            s.boxes.len() <= 300
                && s.boxes.iter().all(|b| {
                    [b.x, b.y, b.w, b.h].into_iter().all(measure)
                        && (0.0..=2_000.0).contains(&b.line_height)
                        && (1..=10_000).contains(&b.number)
                        && (1..=500).contains(&b.runs.len())
                        && b.runs.iter().all(|r| {
                            r.text.len() <= 20_000
                                && r.font.len() <= 800
                                && (1.0..=1_000.0).contains(&r.size)
                                && r.color.len() == 6
                                && r.color.bytes().all(|c| c.is_ascii_hexdigit())
                        })
                })
        })
}

fn nonce() -> Result<String, String> {
    let mut bytes = [0_u8; 18];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut bytes))
        .map_err(|e| e.to_string())?;
    Ok(bytes.iter().fold(String::new(), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    }))
}

fn scripted(html: &str, script: &str, show: i64) -> Result<(String, String), String> {
    let nonce = nonce()?;
    let policy = POLICY.replacen(
        "default-src 'none';",
        &format!("default-src 'none'; script-src 'nonce-{nonce}';"),
        1,
    );
    let tag = format!("<script nonce=\"{nonce}\">({script})(\"{nonce}\", {show});</script>");
    Ok((
        at_end_of_body(
            &html.replacen(POLICY, &policy, 1),
            &format!("<style>{DECK_CSS}</style>{tag}"),
        )?,
        nonce,
    ))
}

fn has_class(node: &Node, tag: &str, class: &str) -> bool {
    matches!(&node.data, Data::Element { name, attrs } if &*name.local == tag && attrs.iter().any(|a| a.name == "class" && a.value.split_whitespace().any(|w| w == class)))
}

fn text_of(nodes: &[Node], node: usize) -> String {
    match &nodes[node].data {
        Data::Text(text) => text.clone(),
        _ => nodes[node]
            .children
            .iter()
            .map(|&c| text_of(nodes, c))
            .collect(),
    }
}

/// Each slide's speaker notes, in the order the slides are written.
fn notes_of(nodes: &[Node]) -> Vec<String> {
    fn inside(nodes: &[Node], node: usize, found: &mut Vec<String>) {
        for &child in &nodes[node].children {
            if has_class(&nodes[child], "aside", "notes") {
                found.push(
                    text_of(nodes, child)
                        .split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" "),
                );
            } else {
                inside(nodes, child, found);
            }
        }
    }
    let mut slides = Vec::new();
    let mut stack = vec![0];
    while let Some(node) = stack.pop() {
        if has_class(&nodes[node], "section", "slide") {
            let mut found = Vec::new();
            inside(nodes, node, &mut found);
            slides.push(found.join("\n"));
        } else {
            stack.extend(nodes[node].children.iter().rev());
        }
    }
    slides
}

fn xml(text: &str) -> String {
    let mut out = String::new();
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            '\u{0}'..='\u{8}'
            | '\u{b}'
            | '\u{c}'
            | '\u{e}'..='\u{1f}'
            | '\u{fffe}'
            | '\u{ffff}' => {}
            _ => out.push(c),
        }
    }
    out
}

fn font_name(font: &str) -> String {
    let name: String = font
        .chars()
        .filter(|&c| c.is_alphanumeric() || " _-".contains(c))
        .collect::<String>()
        .trim()
        .chars()
        .take(60)
        .collect();
    if name.is_empty() {
        "Arial".into()
    } else {
        name
    }
}

const DECLARATION: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n";
const NAMESPACES: &str = "xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" xmlns:p=\"http://schemas.openxmlformats.org/presentationml/2006/main\"";
const EMPTY_GROUP: &str = "<p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"0\" cy=\"0\"/><a:chOff x=\"0\" y=\"0\"/><a:chExt cx=\"0\" cy=\"0\"/></a:xfrm></p:grpSpPr>";
const RELATION: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

fn relationships(list: &[(&str, String)]) -> String {
    let inner: String = list
        .iter()
        .enumerate()
        .map(|(i, (kind, target))| {
            format!(
                "<Relationship Id=\"rId{}\" Type=\"{RELATION}/{kind}\" Target=\"{target}\"/>",
                i + 1
            )
        })
        .collect();
    format!("{DECLARATION}<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">{inner}</Relationships>")
}

#[allow(clippy::cast_possible_truncation)]
fn round(value: f64) -> i64 {
    value.round() as i64
}

fn text_box(id: usize, b: &Box_) -> String {
    let indent = if b.bullet == "none" {
        0.0
    } else {
        b.runs[0].size * 1.5
    };
    let align = match b.align.as_str() {
        "center" => "ctr",
        "right" => "r",
        "justify" => "just",
        _ => "l",
    };
    let spacing = if b.line_height > 0.0 {
        format!(
            "<a:lnSpc><a:spcPts val=\"{}\"/></a:lnSpc>",
            round((b.line_height * 7.5).round() * 10.0)
        )
    } else {
        String::new()
    };
    let mut paragraphs = String::new();
    let mut runs = String::new();
    let mut first = true;
    for (index, run) in b.runs.iter().enumerate() {
        let size = round((run.size * 7.5).round() * 10.0);
        let font = xml(&font_name(&run.font));
        let flags = format!(
            "{}{}{}",
            if run.bold { " b=\"1\"" } else { "" },
            if run.italic { " i=\"1\"" } else { "" },
            if run.underline { " u=\"sng\"" } else { "" }
        );
        let _ = write!(runs, "<a:r><a:rPr lang=\"en-US\" sz=\"{size}\"{flags} dirty=\"0\"><a:solidFill><a:srgbClr val=\"{}\"/></a:solidFill><a:latin typeface=\"{font}\"/><a:ea typeface=\"{font}\"/><a:cs typeface=\"{font}\"/></a:rPr><a:t>{}</a:t></a:r>", run.color, xml(&run.text));
        if run.break_line || index + 1 == b.runs.len() {
            let bullet = match (first, b.bullet.as_str()) {
                (true, "bullet" | "number") => {
                    let margin = round(indent * 0.75 * 12_700.0);
                    let mark = if b.bullet == "number" {
                        format!("<a:buSzPct val=\"100000\"/><a:buFont typeface=\"+mj-lt\"/><a:buAutoNum type=\"arabicPeriod\" startAt=\"{}\"/>", b.number)
                    } else {
                        "<a:buSzPct val=\"100000\"/><a:buChar char=\"&#x2022;\"/>".into()
                    };
                    format!("<a:pPr algn=\"{align}\" marL=\"{margin}\" indent=\"-{margin}\">{spacing}{mark}</a:pPr>")
                }
                _ => format!(
                    "<a:pPr algn=\"{align}\" indent=\"0\" marL=\"0\">{spacing}<a:buNone/></a:pPr>"
                ),
            };
            let _ = write!(
                paragraphs,
                "<a:p>{bullet}{runs}<a:endParaRPr lang=\"en-US\" sz=\"{size}\" dirty=\"0\"/></a:p>"
            );
            runs.clear();
            first = false;
        }
    }
    // In pptxgenjs's order (pixels to inches, then to EMU), so that halves round the same way.
    let emu = |pixels: f64| round(pixels / 96.0 * 914_400.0);
    let (x, y, w, h) = (emu(b.x - indent), emu(b.y), emu(b.w + indent), emu(b.h));
    format!("<p:sp><p:nvSpPr><p:cNvPr id=\"{}\" name=\"Text {id}\"/><p:cNvSpPr txBox=\"1\"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x=\"{x}\" y=\"{y}\"/><a:ext cx=\"{w}\" cy=\"{h}\"/></a:xfrm><a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap=\"square\" lIns=\"0\" tIns=\"0\" rIns=\"0\" bIns=\"0\" rtlCol=\"0\" anchor=\"t\"/><a:lstStyle/>{paragraphs}</p:txBody></p:sp>", id + 2)
}

fn slide_xml(number: usize, slide: &Slide) -> String {
    let boxes: String = slide
        .boxes
        .iter()
        .enumerate()
        .map(|(i, b)| text_box(i, b))
        .collect();
    format!("{DECLARATION}<p:sld {NAMESPACES}><p:cSld name=\"Slide {number}\"><p:bg><p:bgPr><a:blipFill dpi=\"0\" rotWithShape=\"1\"><a:blip r:embed=\"rId1\"><a:lum/></a:blip><a:srcRect/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg><p:spTree>{EMPTY_GROUP}{boxes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>")
}

fn notes_xml(number: usize, notes: &str) -> String {
    let placeholder = |id: u32, name: &str, ph: &str, body: &str| {
        format!("<p:sp><p:nvSpPr><p:cNvPr id=\"{id}\" name=\"{name}\"/><p:cNvSpPr/><p:nvPr><p:ph {ph}/></p:nvPr></p:nvSpPr><p:spPr/>{body}</p:sp>")
    };
    let text = format!("<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang=\"en-US\" dirty=\"0\"/><a:t>{}</a:t></a:r></a:p></p:txBody>", xml(notes));
    let count = format!("<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:fld id=\"{{F7021451-1387-4CA6-816F-3879F97B5CBC}}\" type=\"slidenum\"><a:rPr lang=\"en-US\"/><a:t>{number}</a:t></a:fld></a:p></p:txBody>");
    format!("{DECLARATION}<p:notes {NAMESPACES}><p:cSld><p:spTree>{EMPTY_GROUP}{}{}{}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>", placeholder(2, "Slide Image", "type=\"sldImg\"", ""), placeholder(3, "Notes", "type=\"body\" idx=\"1\"", &text), placeholder(4, "Slide Number", "type=\"sldNum\" sz=\"quarter\" idx=\"10\"", &count))
}

fn package(title: &str, slides: &[(Slide, Vec<u8>, String)]) -> zip::result::ZipResult<Vec<u8>> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let mut put = |path: &str, content: &[u8]| -> zip::result::ZipResult<()> {
        zip.start_file(path, zip::write::SimpleFileOptions::default())?;
        Ok(zip.write_all(content)?)
    };
    macro_rules! skeleton {
        ($($path:literal => $file:literal),*) => { $(put($path, include_bytes!(concat!("../fixtures/pptx-skeleton/", $file)))?;)* };
    }
    skeleton!(
        "ppt/notesMasters/notesMaster1.xml" => "notesMaster1.xml",
        "ppt/notesMasters/_rels/notesMaster1.xml.rels" => "notesMaster1.xml.rels",
        "ppt/slideMasters/slideMaster1.xml" => "slideMaster1.xml",
        "ppt/slideMasters/_rels/slideMaster1.xml.rels" => "slideMaster1.xml.rels",
        "ppt/slideLayouts/slideLayout1.xml" => "slideLayout1.xml",
        "ppt/slideLayouts/_rels/slideLayout1.xml.rels" => "slideLayout1.xml.rels",
        "ppt/theme/theme1.xml" => "theme1.xml",
        "ppt/presProps.xml" => "presProps.xml",
        "ppt/viewProps.xml" => "viewProps.xml",
        "ppt/tableStyles.xml" => "tableStyles.xml"
    );

    let package_type = |part: &str, kind: &str| {
        format!("<Override PartName=\"/{part}\" ContentType=\"application/vnd.openxmlformats-{kind}+xml\"/>")
    };
    let office = |part: &str, kind: &str| package_type(part, &format!("officedocument.{kind}"));
    let mut types = [
        office("ppt/presentation.xml", "presentationml.presentation.main"),
        office(
            "ppt/notesMasters/notesMaster1.xml",
            "presentationml.notesMaster",
        ),
        office(
            "ppt/slideMasters/slideMaster1.xml",
            "presentationml.slideMaster",
        ),
        office(
            "ppt/slideLayouts/slideLayout1.xml",
            "presentationml.slideLayout",
        ),
        office("ppt/presProps.xml", "presentationml.presProps"),
        office("ppt/viewProps.xml", "presentationml.viewProps"),
        office("ppt/theme/theme1.xml", "theme"),
        office("ppt/tableStyles.xml", "presentationml.tableStyles"),
        package_type("docProps/core.xml", "package.core-properties"),
        office("docProps/app.xml", "extended-properties"),
    ]
    .concat();
    let mut relations = vec![("slideMaster", "slideMasters/slideMaster1.xml".to_owned())];
    let mut ids = String::new();
    for (index, (slide, picture, notes)) in slides.iter().enumerate() {
        let n = index + 1;
        put(&format!("ppt/media/image{n}.png"), picture)?;
        put(
            &format!("ppt/slides/slide{n}.xml"),
            slide_xml(n, slide).as_bytes(),
        )?;
        let mut of_slide = vec![
            ("image", format!("../media/image{n}.png")),
            ("slideLayout", "../slideLayouts/slideLayout1.xml".into()),
        ];
        types.push_str(&office(
            &format!("ppt/slides/slide{n}.xml"),
            "presentationml.slide",
        ));
        if !notes.is_empty() {
            of_slide.push(("notesSlide", format!("../notesSlides/notesSlide{n}.xml")));
            put(
                &format!("ppt/notesSlides/notesSlide{n}.xml"),
                notes_xml(n, notes).as_bytes(),
            )?;
            put(
                &format!("ppt/notesSlides/_rels/notesSlide{n}.xml.rels"),
                relationships(&[
                    ("notesMaster", "../notesMasters/notesMaster1.xml".into()),
                    ("slide", format!("../slides/slide{n}.xml")),
                ])
                .as_bytes(),
            )?;
            types.push_str(&office(
                &format!("ppt/notesSlides/notesSlide{n}.xml"),
                "presentationml.notesSlide",
            ));
        }
        put(
            &format!("ppt/slides/_rels/slide{n}.xml.rels"),
            relationships(&of_slide).as_bytes(),
        )?;
        relations.push(("slide", format!("slides/slide{n}.xml")));
        let _ = write!(
            ids,
            "<p:sldId id=\"{}\" r:id=\"rId{}\"/>",
            256 + index,
            n + 1
        );
    }
    let master = relations.len() + 1;
    for (kind, target) in [
        ("notesMaster", "notesMasters/notesMaster1.xml"),
        ("presProps", "presProps.xml"),
        ("viewProps", "viewProps.xml"),
        ("theme", "theme/theme1.xml"),
        ("tableStyles", "tableStyles.xml"),
    ] {
        relations.push((kind, target.to_owned()));
    }
    put(
        "ppt/_rels/presentation.xml.rels",
        relationships(&relations).as_bytes(),
    )?;
    put("ppt/presentation.xml", format!("{DECLARATION}<p:presentation {NAMESPACES} saveSubsetFonts=\"1\" autoCompressPictures=\"0\"><p:sldMasterIdLst><p:sldMasterId id=\"2147483648\" r:id=\"rId1\"/></p:sldMasterIdLst><p:notesMasterIdLst><p:notesMasterId r:id=\"rId{master}\"/></p:notesMasterIdLst><p:sldIdLst>{ids}</p:sldIdLst><p:sldSz cx=\"12192000\" cy=\"6858000\"/><p:notesSz cx=\"6858000\" cy=\"12192000\"/></p:presentation>").as_bytes())?;
    put("docProps/core.xml", format!("{DECLARATION}<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><dc:title>{}</dc:title></cp:coreProperties>", xml(&title.replace(['<', '>', '&', '"', '\''], " "))).as_bytes())?;
    put("docProps/app.xml", format!("{DECLARATION}<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/extended-properties\"><Slides>{}</Slides></Properties>", slides.len()).as_bytes())?;
    put("_rels/.rels", format!("{DECLARATION}<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"{RELATION}/extended-properties\" Target=\"docProps/app.xml\"/><Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties\" Target=\"docProps/core.xml\"/><Relationship Id=\"rId3\" Type=\"{RELATION}/officeDocument\" Target=\"ppt/presentation.xml\"/></Relationships>").as_bytes())?;
    put("[Content_Types].xml", format!("{DECLARATION}<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"xml\" ContentType=\"application/xml\"/><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"png\" ContentType=\"image/png\"/>{types}</Types>").as_bytes())?;
    Ok(zip.finish()?.into_inner())
}

/// # Errors
/// As `exportDesignPptx`.
pub fn export(renderer: &Renderer, design: &Design, script: &str) -> Result<Vec<u8>, String> {
    let started = Instant::now();
    let page = standalone(design, design.entry()?, design.tokens_css.as_deref(), false)?;
    let nodes = crate::dom::parse(&page)
        .map_err(|_| "design_too_complex")?
        .into_nodes();
    let notes = notes_of(&nodes);
    if notes.is_empty() {
        return Err("no_slides".into());
    }
    if notes.len() > 100 {
        return Err("too_many_slides".into());
    }
    let html = standalone(design, design.entry()?, design.tokens_css.as_deref(), true)?;
    let (reading, mark) = scripted(&html, script, -1)?;
    let tree = renderer.dom(&reading, 1280, 720)?;
    let opening = format!("<script id=\"{mark}\" type=\"application/json\">");
    let answer = tree
        .split_once(&opening)
        .and_then(|(_, rest)| rest.split_once("</script>"))
        .ok_or("design_too_complex")?
        .0;
    let layout: Layout = serde_json::from_str(answer).map_err(|_| "design_too_complex")?;
    if !bounded(&layout) || layout.slides.len() != notes.len() {
        return Err("design_too_complex".into());
    }
    let mut slides = Vec::new();
    let mut weight = 0;
    for (index, (slide, said)) in layout.slides.into_iter().zip(notes).enumerate() {
        if started.elapsed() > DECK_DEADLINE {
            return Err("export_too_slow".into());
        }
        let picture = renderer.png(
            &scripted(
                &html,
                script,
                i64::try_from(index).map_err(|e| e.to_string())?,
            )?
            .0,
            1280,
            720,
        )?;
        weight += picture.len();
        if weight > MAX_PICTURE_BYTES {
            return Err("export_too_large".into());
        }
        slides.push((slide, picture, said));
    }
    package(&design.title, &slides).map_err(|e| e.to_string())
}
