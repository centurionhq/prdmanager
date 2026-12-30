//! The parts of the file. Those that never change are pptxgenjs's own (MIT), in `skeleton/`.

use std::fmt::Write as _;
use std::io::{Cursor, Write};

use zip::result::ZipResult;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

use super::{Align, Bullet, Slide, TextBox};

/// One slide of the file.
pub(super) struct Page {
    pub slide: Slide,
    pub picture: Vec<u8>,
    pub notes: String,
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
    let mut inner = String::new();
    for (i, (kind, target)) in list.iter().enumerate() {
        let id = i + 1;
        let _ = write!(
            inner,
            "<Relationship Id=\"rId{id}\" Type=\"{RELATION}/{kind}\" Target=\"{target}\"/>"
        );
    }
    format!("{DECLARATION}<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">{inner}</Relationships>")
}

#[allow(clippy::cast_possible_truncation)]
// As `Math.round`: halves go up, also below zero.
fn round(value: f64) -> i64 {
    (value + 0.5).floor() as i64
}

/// The properties of a paragraph: only a box's first one carries its bullet or number.
fn paragraph_properties(
    b: &TextBox,
    first: bool,
    align: &str,
    spacing: &str,
    indent: f64,
) -> String {
    if !first || b.bullet == Bullet::None {
        return format!(
            "<a:pPr algn=\"{align}\" indent=\"0\" marL=\"0\">{spacing}<a:buNone/></a:pPr>"
        );
    }
    let margin = round(indent * 0.75 * 12_700.0);
    let mark = if b.bullet == Bullet::Number {
        format!("<a:buSzPct val=\"100000\"/><a:buFont typeface=\"+mj-lt\"/><a:buAutoNum type=\"arabicPeriod\" startAt=\"{}\"/>", b.number)
    } else {
        "<a:buSzPct val=\"100000\"/><a:buChar char=\"&#x2022;\"/>".into()
    };
    format!(
        "<a:pPr algn=\"{align}\" marL=\"{margin}\" indent=\"-{margin}\">{spacing}{mark}</a:pPr>"
    )
}

// The names OOXML gives: a box `b` and its x, y, width and height.
#[allow(clippy::many_single_char_names)]
fn text_box(id: usize, b: &TextBox) -> String {
    let indent = if b.bullet == Bullet::None {
        0.0
    } else {
        b.runs[0].size * 1.5
    };
    let align = match b.align {
        Align::Center => "ctr",
        Align::Right => "r",
        Align::Justify => "just",
        Align::Left => "l",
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
            let bullet = paragraph_properties(b, first, align, &spacing, indent);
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

const SKELETON: [(&str, &[u8]); 10] = [
    (
        "ppt/notesMasters/notesMaster1.xml",
        include_bytes!("skeleton/notesMaster1.xml"),
    ),
    (
        "ppt/notesMasters/_rels/notesMaster1.xml.rels",
        include_bytes!("skeleton/notesMaster1.xml.rels"),
    ),
    (
        "ppt/slideMasters/slideMaster1.xml",
        include_bytes!("skeleton/slideMaster1.xml"),
    ),
    (
        "ppt/slideMasters/_rels/slideMaster1.xml.rels",
        include_bytes!("skeleton/slideMaster1.xml.rels"),
    ),
    (
        "ppt/slideLayouts/slideLayout1.xml",
        include_bytes!("skeleton/slideLayout1.xml"),
    ),
    (
        "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
        include_bytes!("skeleton/slideLayout1.xml.rels"),
    ),
    (
        "ppt/theme/theme1.xml",
        include_bytes!("skeleton/theme1.xml"),
    ),
    (
        "ppt/presProps.xml",
        include_bytes!("skeleton/presProps.xml"),
    ),
    (
        "ppt/viewProps.xml",
        include_bytes!("skeleton/viewProps.xml"),
    ),
    (
        "ppt/tableStyles.xml",
        include_bytes!("skeleton/tableStyles.xml"),
    ),
];

/// The content types of the parts that are always there: path and kind, after `application/vnd.openxmlformats-`.
const PARTS: [(&str, &str); 10] = [
    (
        "ppt/presentation.xml",
        "officedocument.presentationml.presentation.main",
    ),
    (
        "ppt/notesMasters/notesMaster1.xml",
        "officedocument.presentationml.notesMaster",
    ),
    (
        "ppt/slideMasters/slideMaster1.xml",
        "officedocument.presentationml.slideMaster",
    ),
    (
        "ppt/slideLayouts/slideLayout1.xml",
        "officedocument.presentationml.slideLayout",
    ),
    (
        "ppt/presProps.xml",
        "officedocument.presentationml.presProps",
    ),
    (
        "ppt/viewProps.xml",
        "officedocument.presentationml.viewProps",
    ),
    ("ppt/theme/theme1.xml", "officedocument.theme"),
    (
        "ppt/tableStyles.xml",
        "officedocument.presentationml.tableStyles",
    ),
    ("docProps/core.xml", "package.core-properties"),
    ("docProps/app.xml", "officedocument.extended-properties"),
];

struct Package {
    zip: ZipWriter<Cursor<Vec<u8>>>,
    types: String,
}

impl Package {
    fn put(&mut self, path: &str, content: &[u8]) -> ZipResult<()> {
        self.zip.start_file(path, SimpleFileOptions::default())?;
        Ok(self.zip.write_all(content)?)
    }

    fn declare(&mut self, part: &str, kind: &str) {
        let _ = write!(
            self.types,
            "<Override PartName=\"/{part}\" ContentType=\"application/vnd.openxmlformats-{kind}+xml\"/>"
        );
    }

    /// The slide, its picture, its notes if it has any, and how they point at each other.
    fn slide(&mut self, n: usize, page: &Page) -> ZipResult<()> {
        let slide = format!("ppt/slides/slide{n}.xml");
        self.put(&format!("ppt/media/image{n}.png"), &page.picture)?;
        self.put(&slide, slide_xml(n, &page.slide).as_bytes())?;
        self.declare(&slide, "officedocument.presentationml.slide");
        let mut relations = vec![
            ("image", format!("../media/image{n}.png")),
            ("slideLayout", "../slideLayouts/slideLayout1.xml".into()),
        ];
        if !page.notes.is_empty() {
            relations.push(("notesSlide", format!("../notesSlides/notesSlide{n}.xml")));
            let notes = format!("ppt/notesSlides/notesSlide{n}.xml");
            self.put(&notes, notes_xml(n, &page.notes).as_bytes())?;
            self.declare(&notes, "officedocument.presentationml.notesSlide");
            let back = relationships(&[
                ("notesMaster", "../notesMasters/notesMaster1.xml".into()),
                ("slide", format!("../slides/slide{n}.xml")),
            ]);
            self.put(
                &format!("ppt/notesSlides/_rels/notesSlide{n}.xml.rels"),
                back.as_bytes(),
            )?;
        }
        self.put(
            &format!("ppt/slides/_rels/slide{n}.xml.rels"),
            relationships(&relations).as_bytes(),
        )
    }

    /// `presentation.xml` and its relations: the master first, then the slides, then the rest.
    fn presentation(&mut self, count: usize) -> ZipResult<()> {
        let mut relations = vec![("slideMaster", "slideMasters/slideMaster1.xml".to_owned())];
        let mut ids = String::new();
        for n in 1..=count {
            relations.push(("slide", format!("slides/slide{n}.xml")));
            let _ = write!(ids, "<p:sldId id=\"{}\" r:id=\"rId{}\"/>", 255 + n, n + 1);
        }
        let master = relations.len() + 1;
        relations.extend(
            [
                ("notesMaster", "notesMasters/notesMaster1.xml"),
                ("presProps", "presProps.xml"),
                ("viewProps", "viewProps.xml"),
                ("theme", "theme/theme1.xml"),
                ("tableStyles", "tableStyles.xml"),
            ]
            .map(|(kind, target)| (kind, target.to_owned())),
        );
        self.put(
            "ppt/_rels/presentation.xml.rels",
            relationships(&relations).as_bytes(),
        )?;
        self.put("ppt/presentation.xml", format!("{DECLARATION}<p:presentation {NAMESPACES} saveSubsetFonts=\"1\" autoCompressPictures=\"0\"><p:sldMasterIdLst><p:sldMasterId id=\"2147483648\" r:id=\"rId1\"/></p:sldMasterIdLst><p:notesMasterIdLst><p:notesMasterId r:id=\"rId{master}\"/></p:notesMasterIdLst><p:sldIdLst>{ids}</p:sldIdLst><p:sldSz cx=\"12192000\" cy=\"6858000\"/><p:notesSz cx=\"6858000\" cy=\"12192000\"/></p:presentation>").as_bytes())
    }

    fn properties(&mut self, title: &str, count: usize) -> ZipResult<()> {
        let title = xml(&title.replace(['<', '>', '&', '"', '\''], " "));
        self.put("docProps/core.xml", format!("{DECLARATION}<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><dc:title>{title}</dc:title></cp:coreProperties>").as_bytes())?;
        self.put("docProps/app.xml", format!("{DECLARATION}<Properties xmlns=\"http://schemas.openxmlformats.org/officeDocument/2006/extended-properties\"><Slides>{count}</Slides></Properties>").as_bytes())?;
        self.put("_rels/.rels", format!("{DECLARATION}<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"{RELATION}/extended-properties\" Target=\"docProps/app.xml\"/><Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties\" Target=\"docProps/core.xml\"/><Relationship Id=\"rId3\" Type=\"{RELATION}/officeDocument\" Target=\"ppt/presentation.xml\"/></Relationships>").as_bytes())
    }
}

/// The whole file.
pub(super) fn write(title: &str, pages: &[Page]) -> ZipResult<Vec<u8>> {
    let mut package = Package {
        zip: ZipWriter::new(Cursor::new(Vec::new())),
        types: String::new(),
    };
    for (path, content) in SKELETON {
        package.put(path, content)?;
    }
    for (path, kind) in PARTS {
        package.declare(path, kind);
    }
    for (index, page) in pages.iter().enumerate() {
        package.slide(index + 1, page)?;
    }
    package.presentation(pages.len())?;
    package.properties(title, pages.len())?;
    let types = format!("{DECLARATION}<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"xml\" ContentType=\"application/xml\"/><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"png\" ContentType=\"image/png\"/>{}</Types>", package.types);
    package.put("[Content_Types].xml", types.as_bytes())?;
    Ok(package.zip.finish()?.into_inner())
}
