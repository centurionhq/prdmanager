//! Port of `export/react.ts`: a static conversion of the sanitized screen's tree. Nothing of the design is
//! evaluated, and every text and attribute value is written as a string literal.

use std::sync::LazyLock;

use regex::Regex;
use unicode_normalization::UnicodeNormalization;

use crate::dom::{self, Attr, Data, Node};
use crate::page::standalone;
use crate::{Design, Error};

fn element<'a>(nodes: &'a [Node], of: usize, tag: &'a str) -> impl Iterator<Item = usize> + 'a {
    nodes[of].children.iter().copied().filter(
        move |&c| matches!(&nodes[c].data, Data::Element { name, .. } if &*name.local == tag),
    )
}

fn literal(value: &str) -> String {
    format!("{{{}}}", serde_json::Value::from(value))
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
        .flat_map(|w| {
            let (first, rest) = w.split_at(1);
            first
                .chars()
                .map(|c| c.to_ascii_uppercase())
                .chain(rest.chars())
        })
        .take(60)
        .collect();
    if name.starts_with(|c: char| c.is_ascii_uppercase()) {
        name
    } else {
        format!("Design{name}")
    }
}

/// The entry screen as a component, with the notes of the conversion. The component is made from the tree of
/// the standalone page, parsed again.
///
/// # Errors
/// Those of a screen that cannot be made.
pub fn component(design: &Design) -> Result<(String, Vec<String>), Error> {
    let entry = design.entry()?;
    let nodes = dom::parse(&standalone(design, entry, design.deck)?)?.into_nodes();
    let missing = Error::DesignTooComplex;
    let root = element(&nodes, 0, "html").next().ok_or(missing)?;
    let head = element(&nodes, root, "head").next().ok_or(missing)?;
    let body = element(&nodes, root, "body").next().ok_or(missing)?;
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

    let mut told = vec![
        "Conversión estática: sin estado ni eventos; los enlaces entre pantallas quedan inactivos."
            .to_owned(),
    ];
    if matches!(&nodes[body].data, Data::Element { attrs, .. } if !attrs.is_empty()) {
        told.push("Los atributos de <body> no forman parte del componente.".into());
    }
    let others = design.screens().len() - 1;
    if others > 0 {
        told.push(format!(
            "Se convirtió la pantalla {entry}; las otras {others} pantallas no van en este archivo."
        ));
    }
    Ok((code.join("\n"), told))
}
