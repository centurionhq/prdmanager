//! What the operational commands ask of the machine: programs and an HTTP GET. A trait, so that their
//! tests never touch systemd, git or tailscale.

use std::{future::Future, path::PathBuf, process::Command, time::Duration};

use super::Result;

/// What a program gave back.
#[derive(Debug, Default)]
pub struct Output {
    pub ok: bool,
    pub stdout: String,
    pub stderr: String,
}

pub trait System {
    /// Runs a program in the checkout and keeps what it prints.
    fn run(&mut self, program: &str, args: &[&str]) -> Output;

    /// Runs a program that talks to whoever runs the command, and says whether it succeeded.
    fn show(&mut self, program: &str, args: &[&str]) -> bool;

    /// The status of `GET url`.
    fn get(&mut self, url: &str) -> impl Future<Output = Result<u16>>;

    fn sleep(&mut self, duration: Duration) -> impl Future<Output = ()>;
}

/// The real machine, on the checkout at `root`.
pub struct Machine {
    pub root: PathBuf,
}

impl System for Machine {
    fn run(&mut self, program: &str, args: &[&str]) -> Output {
        match Command::new(program)
            .args(args)
            .current_dir(&self.root)
            .output()
        {
            Ok(output) => Output {
                ok: output.status.success(),
                stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
                stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
            },
            Err(error) => Output {
                stderr: format!("{program}: {error}"),
                ..Output::default()
            },
        }
    }

    fn show(&mut self, program: &str, args: &[&str]) -> bool {
        Command::new(program)
            .args(args)
            .current_dir(&self.root)
            .status()
            .is_ok_and(|status| status.success())
    }

    async fn get(&mut self, url: &str) -> Result<u16> {
        // The first https request of a tailnet may wait for its certificate.
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(client.get(url).send().await?.status().as_u16())
    }

    async fn sleep(&mut self, duration: Duration) {
        tokio::time::sleep(duration).await;
    }
}

/// Asks for `url` until `accepts` its status, waiting a bit longer each time.
pub(super) async fn probe(
    system: &mut impl System,
    url: &str,
    attempts: u32,
    accepts: impl Fn(u16) -> bool,
) -> Result<()> {
    let mut last = String::new();
    for attempt in 1..=attempts {
        match system.get(url).await {
            Ok(status) if accepts(status) => return Ok(()),
            Ok(status) => last = format!("HTTP {status}"),
            Err(error) => last = error.to_string(),
        }
        if attempt < attempts {
            system.sleep(Duration::from_secs(attempt.into())).await;
        }
    }
    Err(format!("no answer from {url} after {attempts} attempt(s): {last}").into())
}
