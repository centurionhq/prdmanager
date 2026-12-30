//! The mail of the server: the templates of `packages/server`, word for word, and their delivery
//! over SMTP with the variables of the Node server.

use lettre::{
    message::{Mailbox, MultiPart},
    transport::smtp::{
        authentication::Credentials,
        client::{Tls, TlsParameters},
    },
    Address, AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
};
use serde::Serialize;

/// One message, ready to send. It can hold a secret link: it is never logged.
#[derive(Clone, PartialEq, Eq, Serialize)]
pub struct MailMessage {
    pub to: String,
    pub subject: String,
    pub text: String,
    pub html: String,
}

/// Line breaks become a space, so that a name never adds lines or headers.
fn single_line(value: &str) -> String {
    let lines: Vec<&str> = value
        .split(['\r', '\n'])
        .filter(|l| !l.is_empty())
        .collect();
    lines
        .join(" ")
        .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
        .to_owned()
}

fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

/// The mail of `/request-password-reset`. `url` must be rooted at `PRDM_PUBLIC_URL`, never at a
/// `Host` of the request.
#[must_use]
pub fn reset_password(user_name: &str, user_email: &str, url: &str) -> MailMessage {
    let name = single_line(user_name);
    let safe_url = escape_html(url);
    MailMessage {
        to: user_email.to_owned(),
        subject: "Reset your prdm password".to_owned(),
        text: [
            &format!("Hi {name},"),
            "",
            "Reset your prdm password using the link below:",
            "",
            url,
            "",
            "If you didn't request this, you can safely ignore this email.",
        ]
        .join("\n"),
        html: [
            &format!("<p>Hi {},</p>", escape_html(&name)),
            "<p>Reset your prdm password using the link below:</p>",
            &format!("<p><a href=\"{safe_url}\">{safe_url}</a></p>"),
            "<p>If you didn't request this, you can safely ignore this email.</p>",
        ]
        .join("\n"),
    }
}

fn invite(to: &str, subject_start: &str, org_name: &str, link: &str) -> MailMessage {
    let org = single_line(org_name);
    MailMessage {
        to: to.to_owned(),
        subject: format!("{subject_start} to join \"{org}\" on prdm"),
        text: [
            &format!("You've been invited to join the organization \"{org}\" on prdm."),
            "",
            &format!("Accept your invitation: {link}"),
        ]
        .join("\n"),
        html: format!(
            "<p>You've been invited to join the organization <strong>{}</strong> on prdm.</p>\n\
             <p><a href=\"{}\">Accept your invitation</a></p>",
            escape_html(&org),
            escape_html(link)
        ),
    }
}

/// A new invitation. The secret of `link` goes only in its fragment.
#[must_use]
pub fn invitation(to: &str, org_name: &str, link: &str) -> MailMessage {
    invite(to, "You've been invited", org_name, link)
}

/// An invitation sent again.
#[must_use]
pub fn invitation_reminder(to: &str, org_name: &str, link: &str) -> MailMessage {
    invite(to, "Reminder: you've been invited", org_name, link)
}

/// Why a mail did not go out. It never carries the message.
#[derive(Debug)]
pub enum MailError {
    /// A variable is missing or does not hold; the text names it, never its value.
    Config(&'static str),
    /// The recipient is not one address.
    Recipient,
    /// The message cannot be built or the server did not take it.
    Delivery(String),
}

impl std::fmt::Display for MailError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Config(what) => f.write_str(what),
            Self::Recipient => f.write_str("the recipient is not an email address"),
            Self::Delivery(cause) => write!(f, "the mail did not go out: {cause}"),
        }
    }
}

impl std::error::Error for MailError {}

/// Sends through the SMTP server of `SMTP_*`. Cheap to clone; connects for each mail.
#[derive(Clone)]
pub struct Mailer {
    transport: AsyncSmtpTransport<Tokio1Executor>,
    from: Mailbox,
}

impl Mailer {
    /// `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM` and optionally `SMTP_SECURE=1` (TLS from the start;
    /// otherwise STARTTLS when the server offers it, as nodemailer does), `SMTP_USER`, `SMTP_PASS`.
    ///
    /// # Errors
    /// [`MailError::Config`].
    pub fn from_vars(var: impl Fn(&str) -> Option<String>) -> Result<Self, MailError> {
        let var = |name: &str| var(name).filter(|value| !value.is_empty());
        let host = var("SMTP_HOST").ok_or(MailError::Config("SMTP_HOST is required"))?;
        let port = var("SMTP_PORT")
            .and_then(|port| port.parse().ok())
            .ok_or(MailError::Config("SMTP_PORT must be a port"))?;
        let from = var("SMTP_FROM")
            .and_then(|from| from.parse().ok())
            .ok_or(MailError::Config("SMTP_FROM must be a mail address"))?;
        let parameters = TlsParameters::new(host.clone())
            .map_err(|_| MailError::Config("SMTP_HOST cannot be checked with TLS"))?;
        let tls = if var("SMTP_SECURE").as_deref() == Some("1") {
            Tls::Wrapper(parameters)
        } else {
            Tls::Opportunistic(parameters)
        };
        let mut transport = AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(host)
            .port(port)
            .tls(tls);
        if let (Some(user), Some(pass)) = (var("SMTP_USER"), var("SMTP_PASS")) {
            transport = transport.credentials(Credentials::new(user, pass));
        }
        Ok(Self {
            transport: transport.build(),
            from,
        })
    }

    fn build(&self, message: &MailMessage) -> Result<Message, MailError> {
        // One bare address: a list or a display name cannot add recipients.
        let to: Address = message.to.parse().map_err(|_| MailError::Recipient)?;
        Message::builder()
            .from(self.from.clone())
            .to(Mailbox::new(None, to))
            .subject(&message.subject)
            .multipart(MultiPart::alternative_plain_html(
                message.text.clone(),
                message.html.clone(),
            ))
            .map_err(|error| MailError::Delivery(error.to_string()))
    }

    /// # Errors
    /// [`MailError::Recipient`] or [`MailError::Delivery`].
    pub async fn send(&self, message: &MailMessage) -> Result<(), MailError> {
        self.transport
            .send(self.build(message)?)
            .await
            .map_err(|error| MailError::Delivery(error.to_string()))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LINK: &str = "http://localhost:4601/invite/i#s=secret";

    #[test]
    fn a_name_cannot_add_lines_or_markup() {
        let mail = reset_password("<b>A\r\nBcc: x</b>", "a@x.test", "http://x.test/r?a&b");
        assert!(mail.text.starts_with("Hi <b>A Bcc: x</b>,\n\n"));
        assert!(mail
            .html
            .starts_with("<p>Hi &lt;b&gt;A Bcc: x&lt;/b&gt;,</p>\n"));
        assert!(mail.html.contains("href=\"http://x.test/r?a&amp;b\""));
    }

    #[test]
    fn a_reminder_differs_only_in_its_subject() {
        let first = invitation("a@x.test", "One\n\"Two\"", LINK);
        let again = invitation_reminder("a@x.test", "One\n\"Two\"", LINK);
        assert_eq!(
            first.subject,
            "You've been invited to join \"One \"Two\"\" on prdm"
        );
        assert_eq!(
            again.subject,
            "Reminder: you've been invited to join \"One \"Two\"\" on prdm"
        );
        assert_eq!((first.text, first.html), (again.text, again.html));
    }

    #[test]
    fn the_message_goes_to_one_address_with_both_bodies() {
        let vars = |name: &str| {
            Some(
                match name {
                    "SMTP_HOST" => "127.0.0.1",
                    "SMTP_PORT" => "1025",
                    "SMTP_FROM" => "prdm <no-reply@prdm.test>",
                    _ => return None,
                }
                .to_owned(),
            )
        };
        let mailer = Mailer::from_vars(vars).unwrap();
        let built = mailer.build(&invitation("a@x.test", "One", LINK)).unwrap();
        let raw = String::from_utf8(built.formatted()).unwrap();
        assert!(raw.contains("To: a@x.test\r\n"), "{raw}");
        assert!(raw.contains("multipart/alternative"), "{raw}");
        for to in [
            "a@x.test, b@x.test",
            "A <a@x.test>",
            "a@x.test\r\nBcc: b@x.test",
        ] {
            let refused = mailer.build(&invitation(to, "One", LINK));
            assert!(matches!(refused, Err(MailError::Recipient)), "{to}");
        }
        assert!(matches!(
            Mailer::from_vars(|_| None),
            Err(MailError::Config(_))
        ));
    }

    /// Against a mailpit: `PRDM_TEST_SMTP_PORT` is its SMTP port and `PRDM_TEST_MAILPIT_URL` its API.
    #[tokio::test]
    #[ignore = "needs a throwaway mailpit"]
    async fn a_mail_arrives() {
        let env = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set"));
        let mailer = Mailer::from_vars(|name| match name {
            "SMTP_HOST" => Some("127.0.0.1".to_owned()),
            "SMTP_PORT" => Some(env("PRDM_TEST_SMTP_PORT")),
            "SMTP_FROM" => Some("prdm <no-reply@prdm.test>".to_owned()),
            _ => None,
        })
        .unwrap();
        mailer
            .send(&invitation("arrives@x.test", "Ñandú", LINK))
            .await
            .unwrap();
        let url = format!("{}/api/v1/messages", env("PRDM_TEST_MAILPIT_URL"));
        let inbox = reqwest::get(url).await.unwrap().text().await.unwrap();
        assert!(inbox.contains("arrives@x.test"), "{inbox}");
        assert!(inbox.contains("Ñandú"), "{inbox}");
    }
}
