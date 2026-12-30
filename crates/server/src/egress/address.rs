//! Which addresses are of the public network.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

const BLOCKED_V4: &[([u8; 4], u32)] = &[
    ([0, 0, 0, 0], 8),
    ([10, 0, 0, 0], 8),
    ([100, 64, 0, 0], 10), // carrier NAT, and the tailnet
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

/// Inside global unicast, what is not reachable or carries something else.
const BLOCKED_V6: &[([u16; 2], u32)] = &[
    ([0x2001, 0], 23), // IETF assignments, Teredo among them
    ([0x2001, 0x0db8], 32),
    ([0x2002, 0], 16), // 6to4 carries an IPv4 address inside
    ([0x3fff, 0], 20),
];

fn public_v4(address: Ipv4Addr) -> bool {
    let value = u32::from(address);
    !BLOCKED_V4
        .iter()
        .any(|(net, prefix)| (value ^ u32::from(Ipv4Addr::from(*net))) >> (32 - prefix) == 0)
}

/// Of IPv6 only global unicast is reachable, which already leaves out loopback, mapped, link and
/// local ones.
fn public_v6(address: Ipv6Addr) -> bool {
    let value = u128::from(address);
    let within = |net: [u16; 2], prefix: u32| {
        let net = (u128::from(net[0]) << 112) | (u128::from(net[1]) << 96);
        (value ^ net) >> (128 - prefix) == 0
    };
    within([0x2000, 0], 3) && !BLOCKED_V6.iter().any(|(net, prefix)| within(*net, *prefix))
}

/// Whether a connection to `address` leaves for the public network.
#[must_use]
pub fn is_public_address(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(address) => public_v4(address),
        IpAddr::V6(address) => public_v6(address),
    }
}
