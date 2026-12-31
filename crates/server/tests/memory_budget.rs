//! WO-1233 and WO-1290 (ADR-018): the gateway at rest stays within `docs/model/memory-budget.json`,
//! and its systemd unit caps it at the budgeted maximum.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::process::{Child, Command, Stdio};

const BUDGET: &str = include_str!("../../../docs/model/memory-budget.json");
const UNIT: &str = include_str!("../deploy/prdm-server.service.template");

#[test]
fn the_unit_caps_the_gateway_at_its_budgeted_maximum() {
    let max = number(BUDGET, "\"gatewayMaxMiB\"");
    assert!(UNIT.contains(&format!("\nMemoryMax={max}M\n")));
}

struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// The number after `"key":`, or after `key:` in `/proc/<pid>/status`.
fn number(text: &str, key: &str) -> u64 {
    let rest = &text[text.find(key).expect(key) + key.len()..];
    let digits: String = rest
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .take_while(char::is_ascii_digit)
        .collect();
    digits.parse().expect(key)
}

/// How much of the binary counts as resident depends on how the page cache holds it: freshly built,
/// it maps about 1 MiB more. Every run measures it read from disk, as a server that starts does.
#[cfg(target_os = "linux")]
fn drop_from_page_cache(path: &str) {
    let file = std::fs::File::open(path).unwrap();
    // Pages not yet written back cannot be dropped.
    file.sync_all().unwrap();
    rustix::fs::fadvise(&file, 0, None, rustix::fs::Advice::DontNeed).unwrap();
}

#[cfg(target_os = "linux")]
#[test]
fn the_idle_gateway_stays_within_its_memory_budget() {
    drop_from_page_cache(env!("CARGO_BIN_EXE_prdm-server"));
    let mut gateway = Running(
        Command::new(env!("CARGO_BIN_EXE_prdm-server"))
            .env_clear()
            .env("PRDM_GATEWAY_LISTEN", "127.0.0.1:0")
            // With these there are routes to build. The switches the server turns on by itself are off:
            // several open a connection at startup, and nothing answers at these addresses.
            .env("DATABASE_URL", "postgres://unused@127.0.0.1:1/unused")
            .env(
                "BETTER_AUTH_SECRET",
                "test-secret-test-secret-test-secret-0001",
            )
            .env("PRDM_PUBLIC_URL", "http://localhost:4601")
            .env("FALKORDB_PASSWORD", "unused")
            .env("DEEPSEEK_API_KEY", "unused")
            .envs(
                [
                    "AGENT", "AUTH", "DESIGN", "EXPORTS", "LIVEDOC", "ROUTES", "STATIC",
                ]
                .map(|name| (format!("PRDM_GATEWAY_{name}"), "0")),
            )
            .env("PRDM_RUST_JOB_LANES", "")
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let mut lines = BufReader::new(gateway.0.stdout.take().unwrap()).lines();
    let listening = lines
        .find_map(|line| {
            let line = line.unwrap();
            line.contains("listening").then_some(line)
        })
        .expect("the gateway says where it listens");
    let port = number(&listening, "127.0.0.1:");

    let mut stream = TcpStream::connect(("127.0.0.1", u16::try_from(port).unwrap())).unwrap();
    stream
        .write_all(b"GET /_gateway/health HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
        .unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    assert!(response.starts_with("HTTP/1.1 200"), "{response}");

    let status = std::fs::read_to_string(format!("/proc/{}/status", gateway.0.id())).unwrap();
    let resident = number(&status, "VmRSS:") / 1024;
    let budget = number(BUDGET, "\"gatewayIdleMiB\"");
    println!("idle gateway: {resident} MiB, budget {budget} MiB");
    assert!(resident <= budget, "{resident} MiB over {budget} MiB");

    // What a burst of reads took goes back to the system (`.cargo/config.toml`): without this thread
    // an idle gateway never purges it.
    let purges = std::fs::read_dir(format!("/proc/{}/task", gateway.0.id()))
        .unwrap()
        .filter_map(|task| std::fs::read_to_string(task.unwrap().path().join("comm")).ok())
        .any(|name| name.starts_with("jemalloc_bg"));
    assert!(purges, "jemalloc's background thread is not running");
}
