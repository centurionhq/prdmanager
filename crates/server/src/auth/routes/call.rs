//! One request to a route: what it carries, the cookies it will answer with and the session it
//! acts as.

use std::net::IpAddr;

use axum::http::{header, HeaderMap};

use super::{
    records::{SessionRow, User},
    reply::{codes, Failure, Jar},
    Shared,
};
use crate::auth::{
    csrf::joined,
    sessions::{self, Client, SESSION_SECONDS},
    Cookie,
};

pub(super) struct Call<'a> {
    pub(super) shared: &'a Shared,
    pub(super) headers: &'a HeaderMap,
    pub(super) ip: IpAddr,
    pub(super) jar: Jar,
}

/// Who a request is signed in as.
pub(super) struct Current {
    pub(super) user: User,
    pub(super) session: SessionRow,
}

impl Call<'_> {
    pub(super) fn cookie(&self, cookie: Cookie) -> Option<String> {
        self.jar.cookies().read(self.headers, cookie)
    }

    /// Whether the request carries the mark of a session that ends with the browser.
    pub(super) fn dont_remember(&self) -> bool {
        self.cookie(Cookie::DontRemember).is_some()
    }

    /// `getSession`: renews the session and sends its cookie again; a session that is gone takes
    /// its cookies with it.
    pub(super) async fn current(&mut self, refresh: bool) -> Result<Option<Current>, Failure> {
        let Some(token) = self.cookie(Cookie::SessionToken) else {
            return Ok(None);
        };
        let pool = &self.shared.pool;
        let keep = !refresh || self.dont_remember();
        let found = match sessions::renew(pool, &token, keep).await? {
            None => None,
            Some(live) => match (
                SessionRow::by_token(pool, &token).await?,
                User::by_id(pool, &live.user_id).await?,
            ) {
                (Some(session), Some(user)) => Some((Current { user, session }, live.renewed)),
                _ => None,
            },
        };
        let Some((current, renewed)) = found else {
            self.clear_session(true);
            return Ok(None);
        };
        if renewed {
            self.jar
                .set(Cookie::SessionToken, &token, Some(SESSION_SECONDS));
        }
        Ok(Some(current))
    }

    /// `sessionMiddleware`.
    pub(super) async fn signed_in(&mut self) -> Result<Current, Failure> {
        self.current(true)
            .await?
            .ok_or_else(|| codes::UNAUTHORIZED.into())
    }

    fn client(&self) -> (String, String) {
        (
            self.ip.to_string(),
            joined(self.headers, header::USER_AGENT.as_str()).unwrap_or_default(),
        )
    }

    /// A new session row for a user the caller has authenticated.
    pub(super) async fn create_session(
        &self,
        db: impl sqlx::PgExecutor<'_>,
        user_id: &str,
        remember: bool,
    ) -> Result<String, Failure> {
        let (ip, user_agent) = self.client();
        let client = Client {
            ip: &ip,
            user_agent: &user_agent,
        };
        Ok(sessions::create(db, user_id, remember, client).await?)
    }

    /// `setSessionCookie`; without `dont_remember` it keeps what the request says.
    pub(super) fn set_session_cookie(&mut self, token: &str, dont_remember: Option<bool>) {
        let marked = self.dont_remember();
        let dont_remember = dont_remember.unwrap_or(marked);
        let max_age = (!dont_remember).then_some(SESSION_SECONDS);
        self.jar.set(Cookie::SessionToken, token, max_age);
        if dont_remember {
            self.jar.set(Cookie::DontRemember, "true", None);
        } else if marked {
            self.jar.expire(Cookie::DontRemember);
        }
    }

    /// `deleteSessionCookie`.
    pub(super) fn clear_session(&mut self, dont_remember_too: bool) {
        self.jar.expire(Cookie::SessionToken);
        self.jar.expire(Cookie::SessionData);
        if dont_remember_too {
            self.jar.expire(Cookie::DontRemember);
        }
    }
}
