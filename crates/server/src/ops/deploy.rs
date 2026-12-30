//! `prdm-server smoke-check`, `deploy` and `rollback <sha>`, as the scripts of `packages/server/scripts`
//! of the same names: run from the live checkout, they build it and restart its `systemd --user` units.

use std::time::Duration;

use super::{
    system::{probe, System},
    Result, Vars,
};

/// The unit that serves the app; `PRDM_SERVICE_NAME` names another.
pub(super) fn service(vars: &Vars) -> String {
    vars.get("PRDM_SERVICE_NAME")
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "prdm-server.service".into())
}

/// The collaborative documents: a binary of the same build, restarted only where it runs.
const COLLAB_SERVICE: &str = "prdm-collab.service";

/// `GET /api/health` on this machine: the process is up and serving, nothing more.
///
/// # Errors
/// If it never answers 200.
pub async fn smoke_check(system: &mut impl System, vars: &Vars) -> Result<()> {
    let port = vars
        .get("PRDM_SERVER_PORT")
        .unwrap_or_else(|| "4601".into());
    let url = format!("http://127.0.0.1:{port}/api/health");
    probe(system, &url, 5, |status| (200..300).contains(&status)).await
}

/// Refuses a checkout that is not a reproducible starting point (SDD-063): a dirty tree, another
/// branch or commits that were not pushed. `PRDM_ALLOW_DIRTY_START=1` only warns.
fn start_guard(system: &mut impl System, vars: &Vars) -> Result<()> {
    let branch = vars
        .get("PRDM_INTEGRATION_BRANCH")
        .unwrap_or_else(|| "main".into());
    let mut git = |args: &[&str]| {
        let output = system.run("git", args);
        output
            .ok
            .then(|| output.stdout.trim().to_owned())
            .ok_or_else(|| format!("git {}: {}", args.join(" "), output.stderr.trim()))
    };
    let mut problems = Vec::new();
    match git(&["status", "--porcelain"]) {
        Ok(dirty) if dirty.is_empty() => {}
        Ok(dirty) => problems.push(format!("the working tree is not clean:\n{dirty}")),
        Err(error) => problems.push(error),
    }
    match git(&["rev-parse", "--abbrev-ref", "HEAD"]) {
        Ok(current) if current == branch => {}
        Ok(current) => problems.push(format!("HEAD is on \"{current}\", not on \"{branch}\"")),
        Err(error) => problems.push(error),
    }
    match git(&["rev-list", "--count", "@{u}..HEAD"]) {
        Ok(count) if count == "0" => {}
        Ok(count) => problems.push(format!("{count} commit(s) not pushed")),
        Err(error) => problems.push(error),
    }
    if problems.is_empty() {
        return Ok(());
    }
    let problems = problems.join("\n- ");
    if vars.get("PRDM_ALLOW_DIRTY_START").as_deref() == Some("1") {
        eprintln!("PRDM_ALLOW_DIRTY_START=1 is ignoring:\n- {problems}");
        return Ok(());
    }
    Err(format!("the checkout is not a reproducible starting point:\n- {problems}").into())
}

fn step(system: &mut impl System, program: &str, args: &[&str]) -> Result<()> {
    println!("== {program} {}", args.join(" "));
    system
        .show(program, args)
        .then_some(())
        .ok_or_else(|| format!("{program} {} failed", args.join(" ")).into())
}

fn main_pid(system: &mut impl System, unit: &str) -> u32 {
    let show = ["--user", "show", unit, "--property", "MainPID", "--value"];
    system
        .run("systemctl", &show)
        .stdout
        .trim()
        .parse()
        .unwrap_or(0)
}

/// Restarts `unit` and waits for it to be active as another process.
async fn restart(system: &mut impl System, unit: &str) -> Result<()> {
    let before = main_pid(system, unit);
    step(system, "systemctl", &["--user", "restart", unit])?;
    for _ in 0..10 {
        let active = system.run("systemctl", &["--user", "is-active", unit]);
        let pid = main_pid(system, unit);
        if active.stdout.trim() == "active" && pid > 0 && pid != before {
            return Ok(());
        }
        system.sleep(Duration::from_millis(300)).await;
    }
    Err(format!("{unit} did not come back after the restart").into())
}

async fn build_and_restart(system: &mut impl System, vars: &Vars) -> Result<()> {
    step(system, "npm", &["run", "build"])?;
    step(system, "npm", &["run", "build", "--workspace=@prdm/app"])?;
    step(
        system,
        "cargo",
        &["build", "--release", "-p", "prdm-server"],
    )?;
    let collab = system.run("systemctl", &["--user", "is-active", COLLAB_SERVICE]);
    if collab.stdout.trim() == "active" {
        restart(system, COLLAB_SERVICE).await?;
    }
    restart(system, &service(vars)).await
}

/// Builds the checkout and restarts the units. Migrations are not applied: that is `migrate`.
///
/// # Errors
/// At the first step that fails; nothing after it is run.
pub async fn deploy(system: &mut impl System, vars: &Vars) -> Result<()> {
    start_guard(system, vars)?;
    build_and_restart(system, vars).await
}

/// Reverts `sha` with a commit of its own, gated by the hooks like any other, and deploys that.
///
/// # Errors
/// If `sha` is not one, or at the first step that fails.
pub async fn rollback(system: &mut impl System, vars: &Vars, sha: &str) -> Result<()> {
    let hex = |byte: u8| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte);
    if !(7..=40).contains(&sha.len()) || !sha.bytes().all(hex) {
        return Err("rollback takes a commit sha (7 to 40 lowercase hex digits)".into());
    }
    step(system, "git", &["revert", "--no-edit", sha])?;
    build_and_restart(system, vars).await
}

#[cfg(test)]
mod tests {
    use super::{super::fake::Fake, *};

    #[tokio::test]
    async fn deploy_builds_then_restarts_and_stops_at_the_first_failure() {
        let mut fake = Fake::default();
        deploy(&mut fake, &Vars::default()).await.unwrap();
        let at = |call: &str| fake.calls.iter().position(|done| done == call).unwrap();
        assert!(
            at("cargo build --release -p prdm-server")
                < at("systemctl --user restart prdm-server.service")
        );

        let mut failing = Fake {
            fails: vec!["cargo build".into()],
            ..Fake::default()
        };
        deploy(&mut failing, &Vars::default()).await.unwrap_err();
        assert!(!failing.calls.iter().any(|call| call.contains("restart")));
    }

    #[tokio::test]
    async fn a_dirty_checkout_is_neither_built_nor_restarted() {
        let mut fake = Fake::default();
        fake.says("git status --porcelain", " M file");
        let error = deploy(&mut fake, &Vars::default()).await.unwrap_err();
        assert!(error.to_string().contains("not clean"), "{error}");
        assert!(!fake.calls.iter().any(|call| !call.starts_with("git ")));
    }

    #[tokio::test]
    async fn rollback_takes_only_a_sha() {
        let mut fake = Fake::default();
        rollback(&mut fake, &Vars::default(), "HEAD~1")
            .await
            .unwrap_err();
        assert!(fake.calls.is_empty());
        rollback(&mut fake, &Vars::default(), "abc1234")
            .await
            .unwrap();
        assert_eq!(fake.calls[0], "git revert --no-edit abc1234");
    }
}
