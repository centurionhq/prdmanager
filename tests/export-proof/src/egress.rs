//! Port of `isPublicAddress` of `net/egress.ts`, the address rule of the server's only way out.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

fn inside(address: u128, network: u128, prefix: u32, width: u32) -> bool {
    (address ^ network) >> (width - prefix) == 0
}

fn blocked_v4(address: Ipv4Addr) -> bool {
    const BLOCKED: [([u8; 4], u32); 15] = [
        ([0, 0, 0, 0], 8),
        ([10, 0, 0, 0], 8),
        ([100, 64, 0, 0], 10),
        ([127, 0, 0, 0], 8),
        ([169, 254, 0, 0], 16),
        ([172, 16, 0, 0], 12),
        ([192, 0, 0, 0], 24),
        ([192, 0, 2, 0], 24),
        ([192, 88, 99, 0], 24),
        ([192, 168, 0, 0], 16),
        ([198, 18, 0, 0], 15),
        ([198, 51, 100, 0], 24),
        ([203, 0, 113, 0], 24),
        ([224, 0, 0, 0], 4),
        ([240, 0, 0, 0], 4),
    ];
    BLOCKED.iter().any(|&(network, prefix)| {
        inside(
            u128::from(u32::from(address)),
            u128::from(u32::from(Ipv4Addr::from(network))),
            prefix,
            32,
        )
    })
}

fn v6_in(address: Ipv6Addr, network: &str, prefix: u32) -> bool {
    inside(
        u128::from(address),
        u128::from(network.parse::<Ipv6Addr>().expect("constant")),
        prefix,
        128,
    )
}

#[must_use]
pub fn is_public(address: &str) -> bool {
    match address.parse::<IpAddr>() {
        Ok(IpAddr::V4(v4)) => !blocked_v4(v4),
        Ok(IpAddr::V6(v6)) => {
            v6_in(v6, "2000::", 3)
                && ![
                    ("2001::", 23),
                    ("2001:db8::", 32),
                    ("2002::", 16),
                    ("3fff::", 20),
                ]
                .iter()
                .any(|&(n, p)| v6_in(v6, n, p))
        }
        Err(_) => false,
    }
}
