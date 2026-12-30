//! The real network: the system resolver and HTTPS to the address that was checked.

use std::{
    io,
    net::{IpAddr, SocketAddr},
    sync::Arc,
};

use futures_util::{future::BoxFuture, FutureExt, StreamExt};
use reqwest::{
    dns::{Addrs, Name, Resolve, Resolving},
    redirect::Policy,
};

use super::{Network, Request, Response};

/// Whatever name is asked for, the address that was checked: a second answer cannot move it.
struct Pinned(IpAddr);

impl Resolve for Pinned {
    fn resolve(&self, _: Name) -> Resolving {
        // Port 0: the one of the url.
        let address = SocketAddr::new(self.0, 0);
        async move { Ok(Box::new(std::iter::once(address)) as Addrs) }.boxed()
    }
}

/// The network of the machine.
#[derive(Debug, Default, Clone, Copy)]
pub struct Https;

impl Network for Https {
    fn resolve<'a>(&'a self, host: &'a str) -> BoxFuture<'a, io::Result<Vec<IpAddr>>> {
        async move {
            let found = tokio::net::lookup_host((host, 443)).await?;
            Ok(found.map(|address| address.ip()).collect())
        }
        .boxed()
    }

    fn send(&self, request: Request) -> BoxFuture<'_, Result<Response, ()>> {
        async move {
            // One client per request: a kept connection would skip the check of the next one, and a
            // proxy of the environment would resolve the name itself.
            let client = reqwest::Client::builder()
                .no_proxy()
                .https_only(true)
                .redirect(Policy::none())
                .pool_max_idle_per_host(0)
                .dns_resolver(Arc::new(Pinned(request.address)))
                .build()
                .map_err(drop)?;
            let mut builder = client.get(request.url);
            for (name, value) in request.headers {
                builder = builder.header(name, value);
            }
            let reply = builder.send().await.map_err(drop)?;
            Ok(Response {
                status: reply.status().as_u16(),
                headers: reply.headers().clone(),
                body: reply
                    .bytes_stream()
                    .map(|chunk| chunk.map_err(drop))
                    .boxed(),
            })
        }
        .boxed()
    }
}
