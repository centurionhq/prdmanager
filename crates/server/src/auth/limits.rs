//! The attempt limits of `packages/server/src/rate-limit`: fifteen-minute windows, counted per
//! address and, when the address is still within its limit, per account. In memory, as in Node.
//!
//! The account is never something the client can vary at will: whoever is signed in is counted by
//! user id, not by the `Cookie` header.

use std::{
    collections::HashMap,
    net::IpAddr,
    sync::{Mutex, PoisonError},
    time::{Duration, Instant},
};

use sha2::{Digest, Sha256};

use super::Windows;

const WINDOW: Duration = Duration::from_secs(15 * 60);

/// One attempt at a limited action, with what identifies its account.
#[derive(Debug, Clone, Copy)]
pub enum Attempt<'a> {
    SignIn {
        email: &'a str,
    },
    PasswordReset {
        email: &'a str,
    },
    ChangePassword {
        user_id: Option<&'a str>,
    },
    /// `two-factor/enable`, `get-totp-uri` and `disable` share one budget.
    TwoFactorPassword {
        user_id: Option<&'a str>,
    },
    /// The email of the invitation its secret opens; `None` for a secret that opens nothing.
    InvitationAccept {
        email: Option<&'a str>,
    },
    /// Creating and resending invitations.
    InvitationSend {
        org_id: &'a str,
    },
    AccessRequest,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Action {
    SignIn,
    PasswordReset,
    ChangePassword,
    TwoFactorPassword,
    InvitationAccept,
    InvitationSend,
    AccessRequest,
}

impl Attempt<'_> {
    fn parts(self) -> (Action, u32, Option<String>) {
        let email = |email: &str| Some(email.trim().to_lowercase());
        let id = |id: Option<&str>| id.map(str::to_owned);
        let (action, max, account) = match self {
            Self::SignIn { email: e } => (Action::SignIn, 5, email(e)),
            Self::PasswordReset { email: e } => (Action::PasswordReset, 5, email(e)),
            Self::ChangePassword { user_id } => (Action::ChangePassword, 5, id(user_id)),
            Self::TwoFactorPassword { user_id } => (Action::TwoFactorPassword, 5, id(user_id)),
            Self::InvitationAccept { email: e } => {
                (Action::InvitationAccept, 10, e.and_then(email))
            }
            Self::InvitationSend { org_id } => (Action::InvitationSend, 10, id(Some(org_id))),
            Self::AccessRequest => (Action::AccessRequest, 5, None),
        };
        (action, max, account.filter(|account| !account.is_empty()))
    }
}

/// Each action has its own counters, so that flooding one does not push keys out of another.
#[derive(Default)]
struct Counters {
    by_ip: Windows<IpAddr>,
    /// By the hash of the account: an email can be as long as a body.
    by_account: Windows<[u8; 32]>,
}

/// The counters of the process. Share one.
#[derive(Default)]
pub struct RateLimits(Mutex<HashMap<Action, Counters>>);

impl RateLimits {
    /// Counts one attempt.
    ///
    /// # Errors
    /// The seconds for `retry-after`, once over the limit.
    pub fn check(&self, attempt: Attempt<'_>, ip: IpAddr) -> Result<(), u64> {
        self.check_at(attempt, ip, Instant::now())
    }

    fn check_at(&self, attempt: Attempt<'_>, ip: IpAddr, now: Instant) -> Result<(), u64> {
        let (action, max, account) = attempt.parts();
        let mut all = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let counters = all.entry(action).or_default();
        if !counters.by_ip.count(ip, now, max, WINDOW) {
            return Err(counters.by_ip.seconds_left(&ip, now, WINDOW));
        }
        if let Some(account) = account {
            let key: [u8; 32] = Sha256::digest(account).into();
            if !counters.by_account.count(key, now, max, WINDOW) {
                return Err(counters.by_account.seconds_left(&key, now, WINDOW));
            }
        }
        Ok(())
    }
}

impl std::fmt::Debug for RateLimits {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("RateLimits")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(last: u8) -> IpAddr {
        IpAddr::from([10, 0, 0, last])
    }

    #[test]
    fn five_sign_ins_per_address_and_per_email_in_fifteen_minutes() {
        let (limits, start) = (RateLimits::default(), Instant::now());
        let attempt = Attempt::SignIn { email: "a@x.test" };
        for _ in 0..5 {
            assert_eq!(limits.check_at(attempt, ip(1), start), Ok(()));
        }
        assert_eq!(limits.check_at(attempt, ip(1), start), Err(900));
        // The same email, however it is written, from another address.
        let shouted = Attempt::SignIn {
            email: " A@X.test ",
        };
        assert!(limits.check_at(shouted, ip(2), start).is_err());
        let other = Attempt::SignIn { email: "b@x.test" };
        assert_eq!(limits.check_at(other, ip(2), start), Ok(()));
        // Another action has its own budget, and a window ends.
        let reset = Attempt::PasswordReset { email: "a@x.test" };
        assert_eq!(limits.check_at(reset, ip(1), start), Ok(()));
        assert_eq!(limits.check_at(attempt, ip(1), start + WINDOW), Ok(()));
    }

    #[test]
    fn a_signed_in_account_is_counted_whatever_address_it_comes_from() {
        let (limits, start) = (RateLimits::default(), Instant::now());
        for attempt in [
            Attempt::ChangePassword { user_id: Some("u") },
            Attempt::TwoFactorPassword { user_id: Some("u") },
        ] {
            for n in 0..5 {
                assert_eq!(limits.check_at(attempt, ip(n), start), Ok(()));
            }
            assert!(limits.check_at(attempt, ip(9), start).is_err());
        }
    }

    #[test]
    fn invitations_and_access_requests_have_their_own_sizes() {
        let (limits, start) = (RateLimits::default(), Instant::now());
        for (attempt, max) in [
            (Attempt::InvitationAccept { email: None }, 10),
            (Attempt::InvitationSend { org_id: "o" }, 10),
            (Attempt::AccessRequest, 5),
        ] {
            for _ in 0..max {
                assert_eq!(limits.check_at(attempt, ip(1), start), Ok(()));
            }
            assert!(
                limits.check_at(attempt, ip(1), start).is_err(),
                "{attempt:?}"
            );
        }
    }
}
