//! A small run of the differential against the product's TypeScript. It needs Node and the repo's
//! `node_modules` (`npm ci`): the sanitizer is a security barrier, so its parity is not skipped.

use std::path::Path;
use std::process::Command;

#[test]
fn gives_what_node_gives() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    // `cargo test` builds the examples next to the tests: `target/<profile>/{deps,examples}`.
    let test = std::env::current_exe().expect("the path of this test");
    let harness = test
        .parent()
        .and_then(Path::parent)
        .expect("the target directory")
        .join("examples/differential");
    let run = Command::new("node")
        .args(["--import", "tsx", "--conditions=@prdm/source"])
        .arg("crates/design-html/differential/diff.ts")
        .arg(harness)
        .args(["100", "40", "1", "8"])
        .current_dir(root)
        .output()
        .expect("node runs");
    assert!(
        run.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&run.stdout),
        String::from_utf8_lossy(&run.stderr)
    );
}
