//! What the Playwright journeys (`packages/e2e`) need from the server's own code, one JSON request per
//! process on stdin, one JSON answer on stdout: writing a design file as the server writes it, and the page
//! the preview origin serves for a screen, so that the browser tests of the sanitizer and the bridge run
//! over what is really served.

use std::{collections::BTreeMap, io::Read, sync::Arc};

use prdm_design_html::{deck::without_notes, ids::assign_ids, sanitize::sanitize_html};
use prdm_server::{
    design::{Author, DesignStore, NativeScreens, Origin},
    preview::page,
};
use serde_json::{json, Value};

fn text<'a>(request: &'a Value, name: &str) -> Result<&'a str, String> {
    request[name]
        .as_str()
        .ok_or_else(|| format!("{name} is not a string"))
}

fn headers(nonce: &str, app_origin: &str) -> BTreeMap<&'static str, String> {
    page::headers(nonce, app_origin).into_iter().collect()
}

async fn write_file(request: &Value) -> Result<Value, String> {
    let pool = sqlx::PgPool::connect(text(request, "database")?)
        .await
        .map_err(|error| error.to_string())?;
    let store = DesignStore::new(pool, text(request, "org")?, Arc::new(NativeScreens));
    let origin = match text(request, "origin")? {
        "agent" => Origin::Agent,
        "manual" => Origin::Manual,
        other => return Err(format!("unknown origin {other}")),
    };
    let author = Author::new(
        text(request, "createdBy")?,
        origin,
        text(request, "summary")?,
    );
    let design = text(request, "design")?
        .parse()
        .map_err(|_| "design is not a uuid")?;
    let expected = request["expectedVersion"]
        .as_i64()
        .map(i32::try_from)
        .transpose()
        .map_err(|error| error.to_string())?;
    store
        .write_file(
            design,
            text(request, "path")?,
            text(request, "content")?,
            expected,
            &author,
        )
        .await
        .map_err(|error| error.to_string())?;
    Ok(json!({}))
}

/// `source` as a stored screen is served: with ids, sanitized, with the bridge in it.
fn preview(request: &Value) -> Result<Value, String> {
    let app_origin = text(request, "appOrigin")?;
    let mut source = assign_ids(text(request, "source")?, None)
        .map_err(|_| "too complex")?
        .html;
    let files: BTreeMap<String, String> =
        serde_json::from_value(request["files"].clone()).map_err(|error| error.to_string())?;
    source = sanitize_html(&source, "index.html", &files, &BTreeMap::new());
    if request["withoutNotes"] == true {
        source = without_notes(&source).map_err(|_| "too complex")?;
    }
    let nonce = page::nonce().map_err(|error| error.to_string())?;
    let body = page::screen(&source, None, &nonce, app_origin).ok_or("no head")?;
    let mut headers = headers(&nonce, app_origin);
    headers.insert("content-type", "text/html; charset=utf-8".into());
    Ok(json!({ "headers": headers, "body": body }))
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), String> {
    let mut input = String::new();
    std::io::stdin()
        .read_to_string(&mut input)
        .map_err(|error| error.to_string())?;
    let request: Value = serde_json::from_str(&input).map_err(|error| error.to_string())?;
    let answer = match text(&request, "op")? {
        "writeFile" => write_file(&request).await?,
        "preview" => preview(&request)?,
        // Only the sanitizer: no ids and no bridge.
        "sanitize" => {
            json!({ "html": sanitize_html(text(&request, "source")?, "index.html", &BTreeMap::new(), &BTreeMap::new()) })
        }
        "headers" => json!(headers(
            text(&request, "nonce")?,
            text(&request, "appOrigin")?
        )),
        other => return Err(format!("unknown op {other}")),
    };
    println!("{answer}");
    Ok(())
}
