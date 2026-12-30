//! A machine for the tests: a healthy checkout on which every program succeeds, unless told otherwise.

use std::{collections::HashMap, time::Duration};

use super::{
    system::{Output, System},
    Result,
};

#[derive(Default)]
pub(super) struct Fake {
    pub calls: Vec<String>,
    /// Calls that start with one of these fail.
    pub fails: Vec<String>,
    /// URLs that contain one of these answer 503.
    pub down: Vec<String>,
    pub answers: HashMap<String, String>,
    pub pid: u32,
}

impl Fake {
    pub fn says(&mut self, call: &str, stdout: &str) {
        self.answers.insert(call.to_owned(), stdout.to_owned());
    }
}

impl System for Fake {
    fn run(&mut self, program: &str, args: &[&str]) -> Output {
        let call = format!("{program} {}", args.join(" "));
        self.calls.push(call.clone());
        let ok = !self.fails.iter().any(|fails| call.starts_with(fails));
        let stdout = self.answers.get(&call).cloned().unwrap_or_else(|| {
            if call.contains("MainPID") {
                self.pid += 1;
                return self.pid.to_string();
            }
            match call.as_str() {
                "git rev-parse --abbrev-ref HEAD" => "main",
                "git rev-list --count @{u}..HEAD" => "0",
                _ if call.contains("is-active") => "active",
                _ => "",
            }
            .to_owned()
        });
        Output {
            ok,
            stdout,
            stderr: String::new(),
        }
    }

    fn show(&mut self, program: &str, args: &[&str]) -> bool {
        self.run(program, args).ok
    }

    async fn get(&mut self, url: &str) -> Result<u16> {
        if self.down.iter().any(|down| url.contains(down)) {
            return Ok(503);
        }
        Ok(if url.contains("/d/") { 404 } else { 200 })
    }

    async fn sleep(&mut self, _: Duration) {}
}
