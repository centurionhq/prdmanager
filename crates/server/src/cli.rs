//! `prdm-server bootstrap-superadmin [--additional]`, with the terminal of the operator.

use std::io::{BufRead, IsTerminal, Write};

use sqlx::postgres::PgPoolOptions;

use crate::auth::bootstrap::{bootstrap_superadmin, Operator};

struct Terminal;

fn line() -> std::io::Result<String> {
    let mut answer = String::new();
    if std::io::stdin().lock().read_line(&mut answer)? == 0 {
        return Err(std::io::Error::from(std::io::ErrorKind::UnexpectedEof));
    }
    answer.truncate(answer.trim_end_matches(['\r', '\n']).len());
    Ok(answer)
}

fn prompt(question: &str) -> std::io::Result<()> {
    let mut out = std::io::stdout();
    out.write_all(question.as_bytes())?;
    out.flush()
}

impl Operator for Terminal {
    fn ask(&mut self, question: &str) -> std::io::Result<String> {
        prompt(question)?;
        line()
    }

    fn ask_hidden(&mut self, question: &str) -> std::io::Result<String> {
        prompt(question)?;
        // A pipe echoes nothing; a terminal must be told not to.
        if std::io::stdin().is_terminal() {
            rpassword::read_password()
        } else {
            line()
        }
    }

    fn tell(&mut self, text: &str) {
        println!("{text}");
    }
}

/// The command, with `DATABASE_MIGRATION_URL` and `BETTER_AUTH_SECRET` from `var`. The password is
/// never taken from the arguments or the environment.
///
/// # Errors
/// What `bootstrap_superadmin` refuses, or a variable that is not set.
pub async fn bootstrap_superadmin_command(
    additional: bool,
    var: impl Fn(&str) -> Option<String>,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let required = |name: &str| {
        var(name)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| format!("{name} must be set"))
    };
    let url = required("DATABASE_MIGRATION_URL")?;
    let secret = required("BETTER_AUTH_SECRET")?;
    let pool = PgPoolOptions::new()
        .max_connections(2)
        .connect(&url)
        .await
        .map_err(|_| "cannot connect with DATABASE_MIGRATION_URL")?;
    bootstrap_superadmin(&pool, &secret, additional, &mut Terminal).await
}
