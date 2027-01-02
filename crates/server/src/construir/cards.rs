//! The card, the plan and the design changes a conversation stores, read with the same schemas as
//! `packages/contracts/src/construir*.ts` and `design-target.ts`.

use std::{collections::HashSet, sync::LazyLock};

use regex::Regex;
use reqwest::Url;
use serde_json::{Map, Value};

use super::{
    schema::{
        array, boolean, int, js_trim, matching, nullable, object, one_of, opt, pattern, preprocess,
        record, refine, req, strict, text, text_that, trimmed, union, uuid, Field, Rule,
    },
    token_value::{is_token_value, TokenKind},
};

/// What an agent's message holds at most.
const FREE_TEXT: usize = 8 * 1024;
const ANY: usize = usize::MAX;
const DESIGN_KINDS: &[&str] = &[
    "web_prototype",
    "mobile_app",
    "wireframe",
    "dashboard",
    "landing",
    "document",
    "deck",
    "graphic",
    "email",
];

pub(crate) static CARD: LazyLock<Rule> = LazyLock::new(card);
pub(crate) static PLAN: LazyLock<Rule> = LazyLock::new(plan);
pub(super) static DESIGN_EDIT: LazyLock<Rule> = LazyLock::new(design_edit);

fn id() -> Rule {
    text(1, 100)
}

fn title() -> Rule {
    matching(1, 200, r"^[^\x00-\x1f\x7f]+$")
}

fn doc_id() -> Rule {
    matching(1, ANY, r"^[A-Z]{2,3}-[0-9]{3,9}$")
}

fn design_kind() -> Rule {
    one_of(DESIGN_KINDS)
}

fn positive() -> Rule {
    int(1)
}

fn count() -> Rule {
    int(0)
}

fn content_type() -> Rule {
    one_of(&["skill", "template"])
}

/// `isDesignPath`.
fn is_design_path(path: &str) -> bool {
    let segment = |segment: &str| {
        segment.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
            && segment
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
    };
    path.len() <= 200
        && path.split('/').count() <= 6
        && path.split('/').all(segment)
        && path.rsplit_once('.').is_some_and(|(_, extension)| {
            ["html", "css", "svg", "md", "json", "txt"].contains(&extension)
        })
}

fn design_path() -> Rule {
    text_that(0, ANY, is_design_path)
}

fn screen() -> Rule {
    text_that(0, ANY, |path| {
        is_design_path(path) && path.rsplit_once('.').is_some_and(|(_, e)| e == "html")
    })
}

fn element_id() -> Rule {
    matching(1, 64, r"^[A-Za-z0-9_-]+$")
}

/// Whether no two entries of the array give the same `key`.
fn unique(value: &Value, key: impl Fn(&Value) -> Option<String>) -> bool {
    let mut seen = HashSet::new();
    value
        .as_array()
        .is_some_and(|items| items.iter().all(|item| seen.insert(key(item))))
}

fn by_id(item: &Value) -> Option<String> {
    item["id"].as_str().map(str::to_owned)
}

/// `repairRecommendation`, with the `null` of `multiple` that the schema takes as absent.
fn repair_question(mut question: Value) -> Value {
    static MARKED: LazyLock<Option<Regex>> = LazyLock::new(|| {
        Regex::new(
            r"(?i)^\s*[(\[]?\s*(?:recomendad[oa]|recommended)\s*(?:[)\]:.,;!—–-]|$)|[(\[]\s*(?:recomendad[oa]|recommended)\s*[)\]]\s*\.?\s*$",
        )
        .ok()
    });
    let is_marked = |text: &str| MARKED.as_ref().is_some_and(|marked| marked.is_match(text));
    let Some(fields) = question.as_object_mut() else {
        return question;
    };
    if fields.get("multiple").is_some_and(Value::is_null) {
        fields.remove("multiple");
    }
    let named = fields.remove("recommendedOptionId");
    let mut options: Vec<&Map<String, Value>> = Vec::new();
    if let Some(list) = fields.get_mut("options").and_then(Value::as_array_mut) {
        for option in list.iter_mut().filter_map(Value::as_object_mut) {
            let blank = option.get("description").is_some_and(|description| {
                description.is_null() || description.as_str().is_some_and(|s| js_trim(s).is_empty())
            });
            if blank {
                option.remove("description");
            }
        }
        options = list.iter().filter_map(Value::as_object).collect();
    }
    let marked = |option: &&&Map<String, Value>| {
        ["label", "description"].iter().any(|key| {
            option
                .get(*key)
                .and_then(Value::as_str)
                .is_some_and(is_marked)
        })
    };
    let meant = options
        .iter()
        .find(|option| option.get("id") == named.as_ref())
        .or_else(|| {
            options
                .iter()
                .find(|option| option.get("label") == named.as_ref())
        })
        .or_else(|| {
            let mut found = options.iter().filter(marked);
            found.next().filter(|_| found.next().is_none())
        })
        .and_then(|option| option.get("id").cloned());
    if let Some(id) = meant {
        fields.insert("recommendedOptionId".into(), id);
    }
    fields
        .entry("options")
        .or_insert_with(|| Value::Array(Vec::new()));
    question
}

fn questions_card() -> Rule {
    let option = object(vec![
        req("id", id()),
        req("label", title()),
        opt("description", text(1, 500)),
    ]);
    let question = preprocess(
        repair_question,
        object(vec![
            req("id", id()),
            req("prompt", text(1, 500)),
            req(
                "options",
                refine(array(option, 0, 6), |options| unique(options, by_id)),
            ),
            opt("recommendedOptionId", id()),
            opt("multiple", boolean()),
        ]),
    );
    let questions = refine(array(question, 1, 5), |questions| {
        unique(questions, by_id)
            && unique(questions, |q| {
                q["prompt"].as_str().map(|p| js_trim(p).to_lowercase())
            })
    });
    object(vec![
        req("id", id()),
        req("kind", one_of(&["questions"])),
        req("questions", questions),
    ])
}

/// A card of `kind: "confirm"` for `action`, with its title and its own fields.
fn confirm(action: &'static [&'static str], title: Rule, more: Vec<Field>) -> Rule {
    let mut fields = vec![
        req("id", id()),
        req("kind", one_of(&["confirm"])),
        req("action", one_of(action)),
        req("title", title),
    ];
    fields.extend(more);
    object(fields)
}

/// A card whose schema names its title before its action (the contracts of delivery, exchange and own
/// content): the order the keys are written in.
fn titled(action: &'static [&'static str], title: Rule, more: Vec<Field>) -> Rule {
    let mut fields = vec![
        req("id", id()),
        req("kind", one_of(&["confirm"])),
        req("title", title),
        req("action", one_of(action)),
    ];
    fields.extend(more);
    object(fields)
}

fn draft_card() -> Rule {
    let doc_ids = || array(text(1, 20), 1, 20);
    let path = matching(1, 300, r"^[^\n\r]*$");
    object(vec![
        req("id", id()),
        req("kind", one_of(&["confirm"])),
        req("action", one_of(&["create_draft"])),
        req(
            "documentKind",
            one_of(&["BC", "PRD", "MRD", "FR", "SDD", "ADR", "ART"]),
        ),
        req("title", title()),
        opt("initiativeId", id()),
        opt("prdId", id()),
        opt("passageException", trimmed(text(1, 500))),
        opt("architects", doc_ids()),
        opt("impactsPaths", array(trimmed(path), 1, 20)),
        opt("justifiedBy", doc_ids()),
        opt("providesContextFor", doc_ids()),
    ])
}

fn design_cards() -> Vec<Rule> {
    let brief = || text(1, 4000);
    let name = || {
        refine(title(), |name| {
            name.as_str()
                .is_some_and(|n| n.encode_utf16().count() <= 40)
        })
    };
    let variant = object(vec![req("name", name()), req("brief", text(1, 1000))]);
    let chosen = object(vec![req("designId", uuid()), req("name", name())]);
    let other = object(vec![
        req("title", title()),
        req("designKind", design_kind()),
        req("brief", brief()),
        opt("sectionAnchor", text(1, 200)),
    ]);
    vec![
        confirm(
            &["generate_design"],
            title(),
            vec![
                req("designKind", design_kind()),
                req("brief", brief()),
                opt("sectionAnchor", text(1, 200)),
                opt("designId", uuid()),
                opt("alsoDesigns", array(other, 1, 4)),
            ],
        ),
        confirm(
            &["generate_variants"],
            title(),
            vec![
                req("designKind", design_kind()),
                req("brief", brief()),
                req("variants", array(variant, 2, 3)),
                opt("designId", uuid()),
                opt("sectionAnchor", text(1, 200)),
            ],
        ),
        confirm(
            &["choose_variant"],
            title(),
            vec![
                req("variants", array(chosen, 2, 3)),
                opt("baseDesignId", uuid()),
            ],
        ),
        confirm(
            &["send_comments"],
            title(),
            vec![
                req("designId", uuid()),
                req("commentIds", array(uuid(), 1, 20)),
            ],
        ),
        confirm(
            &["duplicate_design"],
            title(),
            vec![
                req("designId", uuid()),
                req("sourceTitle", title()),
                req("version", positive()),
            ],
        ),
    ]
}

/// Cards of one's own skills and templates, and of the project's preferences.
fn content_cards() -> Vec<Rule> {
    // One line, all of it visible to whoever approves it.
    let unseen = pattern(r"[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]");
    let preference = trimmed(text_that(1, 500, move |text| !unseen(text)));
    vec![
        titled(
            &["save_user_content"],
            text(1, 100),
            vec![
                req("contentType", content_type()),
                req("when", text(1, 300)),
                req("kinds", array(design_kind(), 0, ANY)),
                req("files", array(text(0, 300), 0, ANY)),
                req("attachmentIds", array(uuid(), 0, 10)),
                opt("designId", uuid()),
            ],
        ),
        titled(
            &["review_user_content"],
            text(1, 100),
            vec![
                req("contentId", uuid()),
                req("contentType", content_type()),
                req("version", positive()),
            ],
        ),
        confirm(&["save_preference"], title(), vec![req("text", preference)]),
        confirm(
            &["forget_preference"],
            title(),
            vec![req("preferenceId", uuid()), req("text", text(1, 500))],
        ),
    ]
}

fn is_dot_segment(segment: &str) -> bool {
    segment == "." || segment == ".."
}

/// An `https` address without credentials, of at most 2000 characters; `z.url` trims it.
fn https_url(host: fn(&str) -> bool) -> Rule {
    trimmed(text_that(0, 2000, move |text| {
        Url::parse(text).is_ok_and(|url| {
            url.scheme() == "https"
                && url.username().is_empty()
                && url.password().is_none_or(str::is_empty)
                && url.host_str().is_some_and(host)
        })
    }))
}

/// The sources a design system can be read from, which are the first two of an import.
fn readable_sources() -> Vec<Rule> {
    let repository = pattern(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$");
    let repository = text_that(0, 140, move |name| {
        repository(name) && !name.split('/').any(is_dot_segment)
    });
    let inside = pattern(r"[\\%?#\p{Cc}]");
    let path = text_that(0, 300, move |path| {
        !inside(path) && path.split('/').all(|s| !s.is_empty() && !is_dot_segment(s))
    });
    vec![
        strict(vec![
            req("source", one_of(&["url"])),
            req("url", https_url(|_| true)),
        ]),
        strict(vec![
            req("source", one_of(&["repository"])),
            req("repository", repository),
            req("paths", array(path, 1, 30)),
        ]),
    ]
}

fn import_request() -> Rule {
    let figma = https_url(|host| host == "figma.com" || host == "www.figma.com");
    let mut sources = readable_sources();
    sources.push(strict(vec![
        req("source", one_of(&["capture"])),
        req("attachmentId", id()),
    ]));
    sources.push(strict(vec![
        req("source", one_of(&["figma"])),
        req("fileUrl", figma),
    ]));
    union(sources)
}

fn token_group(kind: TokenKind) -> Rule {
    let value = text_that(0, ANY, move |value| is_token_value(kind, value));
    record(r"^--[a-z][a-z0-9-]{0,63}$", value, 100)
}

fn system_changes() -> Rule {
    let line = |min, max| matching(min, max, r"^[^\p{Cc}\x{2028}\x{2029}]*$");
    let colors = strict(vec![
        opt("light", token_group(TokenKind::Color)),
        opt("dark", token_group(TokenKind::Color)),
    ]);
    strict(vec![
        opt("name", line(1, 80)),
        opt("category", line(0, 60)),
        opt("rules", text(0, 20_000)),
        opt("voice", text(0, 5_000)),
        opt("imageRules", text(0, 5_000)),
        opt("color", colors),
        opt("typography", token_group(TokenKind::Typography)),
        opt("spacing", token_group(TokenKind::Spacing)),
        opt("radius", token_group(TokenKind::Radius)),
        opt("shadow", token_group(TokenKind::Shadow)),
    ])
}

fn system_card() -> Rule {
    let op = |name: &'static [&'static str], more: Vec<Field>| {
        let mut fields = vec![req("operation", one_of(name))];
        fields.extend(more);
        object(fields)
    };
    let system = || req("systemId", id());
    let from = object(vec![req("id", id()), req("name", text(0, 100))]);
    let operation = union(vec![
        op(
            &["create"],
            vec![opt("from", from), opt("changes", system_changes())],
        ),
        op(
            &["duplicate"],
            vec![system(), opt("changes", system_changes())],
        ),
        op(
            &["edit"],
            vec![
                system(),
                req("version", positive()),
                req("changes", system_changes()),
            ],
        ),
        op(&["approve"], vec![system(), req("version", positive())]),
        op(&["activate"], vec![system(), req("adminOnly", boolean())]),
        op(&["from_files"], vec![]),
        op(
            &["from_source"],
            vec![req("request", union(readable_sources()))],
        ),
        op(&["import"], vec![]),
    ]);
    confirm(
        &["design_system"],
        text(1, 200),
        vec![req("change", operation)],
    )
}

fn exchange_cards() -> Vec<Rule> {
    let formats = one_of(&[
        "html", "zip", "markdown", "png", "pdf", "pptx", "react", "handoff", "webm",
    ]);
    let file = object(vec![
        req("path", design_path()),
        req("content", text(0, 1024 * 1024)),
    ]);
    vec![
        titled(
            &["export_design"],
            title(),
            vec![
                req("designId", uuid()),
                req("format", formats),
                opt("viewport", one_of(&["desktop", "tablet", "mobile"])),
            ],
        ),
        titled(
            &["import_design"],
            title(),
            vec![
                req("request", import_request()),
                opt("failure", text(0, 500)),
            ],
        ),
        titled(
            &["create_imported_design"],
            title(),
            vec![
                req("source", one_of(&["url", "repository", "capture", "figma"])),
                req("notes", array(text(0, 500), 0, 20)),
                req("files", array(file, 1, 50)),
            ],
        ),
    ]
}

/// One design as a publication or an approval would leave it pinned.
fn candidate(more: Vec<Field>) -> Rule {
    let mut fields = vec![
        req("designId", uuid()),
        req("title", text(1, 200)),
        req("revision", positive()),
        req("generating", boolean()),
        req("screens", count()),
        req("sectionAnchor", nullable(text(0, 200))),
        req("designSystem", nullable(text(0, ANY))),
    ];
    fields.extend(more);
    object(fields)
}

fn delivery_cards() -> Vec<Rule> {
    let card = |action, more| titled(action, text(1, 200), more);
    let design = || req("designId", uuid());
    let document = || req("docId", doc_id());
    let stamp = || req("systemStamp", text(1, 100));
    let approved = object(vec![
        req("revision", positive()),
        req("approvedAt", text(0, ANY)),
    ]);
    let changes = object(vec![
        req("modified", count()),
        req("added", count()),
        req("removed", count()),
    ]);
    let replacing = candidate(vec![opt("replaces", positive()), opt("changes", changes)]);
    vec![
        card(
            &["link_design"],
            vec![design(), document(), opt("sectionAnchor", text(1, 200))],
        ),
        card(
            &["unlink_design"],
            vec![design(), document(), opt("approved", approved)],
        ),
        card(
            &["publish_document"],
            vec![
                document(),
                req("versionId", id()),
                req("contentHash", text(1, 200)),
                req("designs", array(candidate(vec![]), 1, ANY)),
                req("skipped", array(text(1, 200), 0, ANY)),
                stamp(),
            ],
        ),
        card(
            &["approve_designs"],
            vec![
                document(),
                req("designs", array(replacing, 1, ANY)),
                stamp(),
            ],
        ),
        card(
            &["approval_denied"],
            vec![req("approved", nullable(positive()))],
        ),
    ]
}

fn card() -> Rule {
    let mut cards = vec![
        questions_card(),
        draft_card(),
        confirm(
            &["create_feedback"],
            title(),
            vec![req("body", text(1, FREE_TEXT))],
        ),
    ];
    cards.extend(design_cards());
    cards.extend(content_cards());
    cards.push(system_card());
    cards.extend(exchange_cards());
    cards.extend(delivery_cards());
    union(cards)
}

fn plan() -> Rule {
    let task = object(vec![
        req("id", id()),
        req("title", title()),
        req("status", one_of(&["pending", "in_progress", "done"])),
    ]);
    let tasks = refine(array(task, 0, 20), |tasks| unique(tasks, by_id));
    object(vec![req("tasks", tasks)])
}

/// One change of a design by the agent.
fn design_edit() -> Rule {
    let variable = object(vec![
        req("name", matching(1, ANY, r"^--[A-Za-z0-9_-]{1,64}$")),
        req("value", text(0, ANY)),
        req("previous", array(text(0, ANY), 0, ANY)),
    ]);
    let literal = object(vec![req("value", text(0, ANY)), req("count", count())]);
    let patches = one_of(&[
        "set-text",
        "set-link",
        "set-image",
        "set-style",
        "set-attributes",
        "remove",
        "move",
        "replace-element",
        "set-rich-text",
        "set-block",
    ]);
    let element = strict(vec![
        req("path", screen()),
        req("elementId", element_id()),
        req("version", positive()),
        req("summary", text(0, 500)),
        req("changes", array(patches, 1, ANY)),
    ]);
    let source = strict(vec![req("path", screen()), req("summary", text(0, 500))]);
    let slides = strict(vec![
        req("action", one_of(&["move", "duplicate", "delete"])),
        req("title", text(0, 200)),
        req("number", positive()),
        req("lostComments", count()),
    ]);
    object(vec![
        req("designId", uuid()),
        req("revision", positive()),
        req("screens", array(screen(), 0, 50)),
        req("variables", array(variable, 0, 20)),
        req("literals", array(literal, 0, ANY)),
        opt("element", element),
        opt("source", source),
        opt("slides", slides),
    ])
}
