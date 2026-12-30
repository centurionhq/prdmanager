//! What `auth::sessions` announces on Postgres, heard here too: a session that ended, or a membership
//! or role that was taken, drops the user's sockets at once, whichever server did it and with or without
//! a Node server to pass it on. A notification lost while reconnecting is caught by the sockets'
//! revalidation.

use std::time::Duration;

use sqlx::{postgres::PgListener, PgPool};

use super::{actor::Disconnect, room::DocumentRooms};
use crate::auth::sessions::REVOKED_CHANNEL;

const RETRY: Duration = Duration::from_secs(1);

/// Listens for as long as the process runs, on a connection of `pool` that it keeps.
pub fn spawn(pool: PgPool, rooms: DocumentRooms) {
    tokio::spawn(async move {
        loop {
            if let Err(error) = listen(&pool, &rooms).await {
                tracing::warn!(%error, "session revocations: reconnecting");
            }
            tokio::time::sleep(RETRY).await;
        }
    });
}

async fn listen(pool: &PgPool, rooms: &DocumentRooms) -> sqlx::Result<()> {
    let mut listener = PgListener::connect_with(pool).await?;
    listener.listen(REVOKED_CHANNEL).await?;
    loop {
        let user_id = listener.recv().await?.payload().to_owned();
        rooms.disconnect(Disconnect::User(user_id)).await;
    }
}
