//! `nextId`, `slugify`, `todayIso` and `kindOfId` of `packages/core`.

use chrono::{DateTime, Utc};

const MAX_SLUG: usize = 50;

/// The letters that NFD splits into an ASCII letter and accents. There is no normalization crate.
const ACCENTED: [(char, &str); 25] = [
    (
        'a',
        "ÀÁÂÃÄÅàáâãäåĀāĂăĄąǍǎǞǟǠǡǺǻȀȁȂȃȦȧḀḁẠạẢảẤấẦầẨẩẪẫẬậẮắẰằẲẳẴẵẶặ\u{212b}",
    ),
    ('b', "ḂḃḄḅḆḇ"),
    ('c', "ÇçĆćĈĉĊċČčḈḉ"),
    ('d', "ĎďḊḋḌḍḎḏḐḑḒḓ"),
    ('e', "ÈÉÊËèéêëĒēĔĕĖėĘęĚěȄȅȆȇȨȩḔḕḖḗḘḙḚḛḜḝẸẹẺẻẼẽẾếỀềỂểỄễỆệ"),
    ('f', "Ḟḟ"),
    ('g', "ĜĝĞğĠġĢģǦǧǴǵḠḡ"),
    ('h', "ĤĥȞȟḢḣḤḥḦḧḨḩḪḫẖ"),
    ('i', "ÌÍÎÏìíîïĨĩĪīĬĭĮįİǏǐȈȉȊȋḬḭḮḯỈỉỊị"),
    ('j', "Ĵĵǰ"),
    ('k', "ĶķǨǩḰḱḲḳḴḵ\u{212a}"),
    ('l', "ĹĺĻļĽľḶḷḸḹḺḻḼḽ"),
    ('m', "ḾḿṀṁṂṃ"),
    ('n', "ÑñŃńŅņŇňǸǹṄṅṆṇṈṉṊṋ"),
    (
        'o',
        "ÒÓÔÕÖòóôõöŌōŎŏŐőƠơǑǒǪǫǬǭȌȍȎȏȪȫȬȭȮȯȰȱṌṍṎṏṐṑṒṓỌọỎỏỐốỒồỔổỖỗỘộỚớỜờỞởỠỡỢợ",
    ),
    ('p', "ṔṕṖṗ"),
    ('r', "ŔŕŖŗŘřȐȑȒȓṘṙṚṛṜṝṞṟ"),
    ('s', "ŚśŜŝŞşŠšȘșṠṡṢṣṤṥṦṧṨṩ"),
    ('t', "ŢţŤťȚțṪṫṬṭṮṯṰṱẗ"),
    (
        'u',
        "ÙÚÛÜùúûüŨũŪūŬŭŮůŰűŲųƯưǓǔǕǖǗǘǙǚǛǜȔȕȖȗṲṳṴṵṶṷṸṹṺṻỤụỦủỨứỪừỬửỮữỰự",
    ),
    ('v', "ṼṽṾṿ"),
    ('w', "ŴŵẀẁẂẃẄẅẆẇẈẉẘ"),
    ('x', "ẊẋẌẍ"),
    ('y', "ÝýÿŶŷŸȲȳẎẏẙỲỳỴỵỶỷỸỹ"),
    ('z', "ŹźŻżŽžẐẑẒẓẔẕ"),
];

/// The next free id of a kind, after the highest of `existing`.
#[must_use]
pub fn next_id<'a>(kind: &str, existing: impl IntoIterator<Item = &'a str>) -> String {
    let highest = existing
        .into_iter()
        .filter_map(|id| id.strip_prefix(kind)?.strip_prefix('-'))
        .filter(|digits| digits.bytes().all(|b| b.is_ascii_digit()))
        .filter_map(|digits| digits.parse::<u64>().ok())
        .max()
        .unwrap_or(0);
    format!("{kind}-{:03}", highest.saturating_add(1))
}

/// The ASCII letter or digit a character stands for in a file name.
fn plain(c: char) -> Option<char> {
    if c.is_ascii_alphanumeric() {
        return Some(c.to_ascii_lowercase());
    }
    ACCENTED
        .iter()
        .find_map(|(letter, accented)| accented.contains(c).then_some(*letter))
}

#[must_use]
pub fn slugify(text: &str) -> String {
    let mut slug = String::new();
    let mut separated = false;
    // Combining marks are dropped, so a decomposed "é" reads like a composed one.
    for c in text
        .chars()
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
    {
        let Some(letter) = plain(c) else {
            separated = true;
            continue;
        };
        if separated && !slug.is_empty() {
            slug.push('-');
        }
        separated = false;
        slug.push(letter);
        if slug.len() >= MAX_SLUG {
            break;
        }
    }
    slug.truncate(MAX_SLUG);
    let slug = slug.trim_end_matches('-');
    if slug.is_empty() { "doc" } else { slug }.to_string()
}

#[must_use]
pub fn today_iso(now: DateTime<Utc>) -> String {
    now.format("%Y-%m-%d").to_string()
}

/// The kind an id names by its prefix.
#[must_use]
pub fn kind_of_id(id: &str) -> Option<&'static str> {
    let prefix = id.split('-').next()?;
    ["MRD", "PRD", "FR", "BC", "SDD", "ADR", "WO", "ART", "FB"]
        .into_iter()
        .find(|kind| *kind == prefix)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_after_the_highest_id_of_the_kind() {
        let ids = ["PRD-002", "PRD-010", "PRD-x", "FR-099", "PRD-000000000"];
        assert_eq!(next_id("PRD", ids), "PRD-011");
        assert_eq!(next_id("WO", ids), "WO-001");
        assert_eq!(kind_of_id("ADR-001"), Some("ADR"));
        assert_eq!(kind_of_id("XX-1"), None);
    }

    #[test]
    fn slugs_as_node_does() {
        assert_eq!(slugify("  Ñandú: Áé/í  (v2) "), "nandu-ae-i-v2");
        assert_eq!(slugify("e\u{301}xito ß 日本"), "exito");
        assert_eq!(slugify("¿?"), "doc");
        assert_eq!(
            slugify(&"ab ".repeat(30)),
            format!("{}ab", "ab-".repeat(16))
        );
    }
}
