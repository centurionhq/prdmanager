//! The closed grammar of a new value: colors, numbers with a unit, words, quoted family names and commas. It
//! has no escape, bracket, brace, semicolon nor `<`, and the only functions are colors, so nothing in it can
//! fetch, run, or end the declaration or the `<style>` it is in.

use crate::js::{self, regex};
use crate::sanitize::has;

pub(super) const MAX_LENGTH: usize = 200;

const NAMED_COLORS: &str = "transparent currentcolor aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen";
const COLOR_FUNCTIONS: &str = "rgb rgba hsl hsla hwb lab lch oklab oklch";
const LENGTH_UNITS: &str = "px rem em vh vw vmin vmax ch ex pt";
const ANGLE_UNITS: [&str; 5] = ["", "%", "deg", "rad", "turn"];

/// No alternative repeats a group that repeats.
const TOKEN: &str = r#"\A(?:( +)|#([0-9a-fA-F]+)|([+-]?(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+))([A-Za-z]+|%)?|"([A-Za-z0-9 _.-]*)"|'([A-Za-z0-9 _.-]*)'|(-?[A-Za-z_][A-Za-z0-9_-]*)(\()?|([,/)]))"#;
regex!(VALUE_TOKEN, TOKEN);

#[derive(Clone, PartialEq)]
enum Item {
    Color,
    Length,
    Zero,
    Number,
    Percent,
    Time,
    Quoted,
    Comma,
    Word(String),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Kind {
    Color,
    Size,
    Number,
    Duration,
    Font,
    Shadow,
}

impl Kind {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Kind::Color => "color",
            Kind::Size => "size",
            Kind::Number => "number",
            Kind::Duration => "duration",
            Kind::Font => "font",
            Kind::Shadow => "shadow",
        }
    }
}

fn number_item(digits: &str, unit: &str) -> Option<Item> {
    match unit {
        "" if digits.parse::<f64>() == Ok(0.0) => Some(Item::Zero),
        "" => Some(Item::Number),
        "%" => Some(Item::Percent),
        "s" | "ms" => Some(Item::Time),
        _ => has(LENGTH_UNITS, unit).then_some(Item::Length),
    }
}

fn items(value: &str) -> Option<Vec<Item>> {
    let mut items = Vec::new();
    // The numbers read so far of the color function being read.
    let mut args: Option<usize> = None;
    let mut at = 0;
    while at < value.len() {
        let found = VALUE_TOKEN.captures(&value[at..])?;
        at += found.get(0)?.end();
        let group = |n| found.get(n).map(|m| m.as_str());
        let (space, hex, digits, unit) = (group(1), group(2), group(3), group(4).unwrap_or(""));
        let (quoted, word, call, mark) = (group(5).or(group(6)), group(7), group(8), group(9));
        if space.is_some() {
            continue;
        }
        if let Some(read) = args {
            if (digits.is_some() && ANGLE_UNITS.contains(&unit))
                || (word.is_some_and(|w| w.eq_ignore_ascii_case("none")) && call.is_none())
            {
                args = Some(read + 1);
            } else if mark == Some(")") {
                if read < 3 {
                    return None;
                }
                items.push(Item::Color);
                args = None;
            } else if !matches!(mark, Some("," | "/")) {
                return None;
            }
        } else if let Some(hex) = hex {
            if ![3, 4, 6, 8].contains(&hex.len()) {
                return None;
            }
            items.push(Item::Color);
        } else if let Some(digits) = digits {
            items.push(number_item(digits, unit)?);
        } else if quoted.is_some() {
            items.push(Item::Quoted);
        } else if let Some(word) = word {
            let word = word.to_ascii_lowercase();
            if call.is_some() {
                if !has(COLOR_FUNCTIONS, &word) {
                    return None;
                }
                args = Some(0);
            } else if has(NAMED_COLORS, &word) {
                items.push(Item::Color);
            } else {
                items.push(Item::Word(word));
            }
        } else if mark == Some(",") {
            items.push(Item::Comma);
        } else {
            return None;
        }
    }
    (args.is_none() && !items.is_empty()).then_some(items)
}

fn is_length(item: &Item) -> bool {
    matches!(item, Item::Length | Item::Zero)
}

fn is_word(item: &Item, word: &str) -> bool {
    matches!(item, Item::Word(w) if w == word)
}

fn is_shadow(group: &[Item]) -> bool {
    let lengths = group.iter().filter(|i| is_length(i)).count();
    let colors = group.iter().filter(|i| **i == Item::Color).count();
    let insets = group.iter().filter(|i| is_word(i, "inset")).count();
    (2..=4).contains(&lengths)
        && colors <= 1
        && insets <= 1
        && colors + insets > 0
        && lengths + colors + insets == group.len()
}

fn is_family(group: &[Item]) -> bool {
    if group == [Item::Quoted] {
        return true;
    }
    !group.is_empty()
        && group
            .iter()
            .all(|i| matches!(i, Item::Word(w) if w != "none" && w != "inset"))
}

/// What a value can be; empty when it is not of the grammar.
pub(super) fn kinds_of(value: &str) -> Vec<Kind> {
    if js::units(value) > MAX_LENGTH || value != js::trim(value) {
        return Vec::new();
    }
    let Some(items) = items(value) else {
        return Vec::new();
    };
    let only = (items.len() == 1).then(|| &items[0]);
    let groups = || items.split(|i| *i == Item::Comma);
    [
        (Kind::Color, only == Some(&Item::Color)),
        (
            Kind::Size,
            items.len() <= 4 && items.iter().all(|i| is_length(i) || *i == Item::Percent),
        ),
        (
            Kind::Number,
            matches!(only, Some(Item::Number | Item::Zero)),
        ),
        (Kind::Duration, only == Some(&Item::Time)),
        (Kind::Font, groups().all(is_family)),
        (
            Kind::Shadow,
            only.is_some_and(|i| is_word(i, "none")) || groups().all(is_shadow),
        ),
    ]
    .into_iter()
    .filter_map(|(kind, is)| is.then_some(kind))
    .collect()
}
