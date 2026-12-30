#!/bin/sh
# Puts html5ever, with html5ever.patch applied, where Cargo.toml looks for it. The crate is checked by digest.
set -eu
cd "$(dirname "$0")"
sum=6452c4751a24e1b99c3260d505eaeee76a050573e61f30ac2c924ddc7236f01e
rm -rf vendor && mkdir -p vendor
curl -fsSL -o vendor/html5ever.crate https://static.crates.io/crates/html5ever/html5ever-0.36.1.crate
echo "$sum  vendor/html5ever.crate" | sha256sum -c -
tar -xzf vendor/html5ever.crate -C vendor && rm vendor/html5ever.crate
patch -s -d vendor/html5ever-0.36.1 -p2 < html5ever.patch
