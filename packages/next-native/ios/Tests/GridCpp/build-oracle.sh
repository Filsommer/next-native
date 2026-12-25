#!/bin/bash
# Builds the Taffy oracle of the C++ grid port (oracle/main.rs) against a pinned Taffy clone:
#   git clone --depth 1 --branch v0.15.1 https://github.com/DioxusLabs/taffy ~/.cache/next-native/taffy/v0.15.1
# Prints the binary's path. NN_TAFFY_DIR overrides the clone, NN_GRID_ORACLE_DIR the build directory.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
taffy="${NN_TAFFY_DIR:-$HOME/.cache/next-native/taffy/v0.15.1}"
dir="${NN_GRID_ORACLE_DIR:-$HOME/.cache/next-native/taffy/oracle}"
[ -f "$taffy/Cargo.toml" ] || { echo "no Taffy clone at $taffy (see the header of $0)" >&2; exit 2; }
mkdir -p "$dir/src"
cat > "$dir/Cargo.toml" <<TOML
[package]
name = "nn-grid-oracle"
version = "0.1.0"
edition = "2021"
[dependencies]
taffy = { path = "$taffy", default-features = false, features = ["std", "taffy_tree", "grid", "content_size", "detailed_layout_info"] }
[profile.release]
debug = false
TOML
cp "$here/oracle/main.rs" "$dir/src/main.rs"
(cd "$dir" && cargo build --release --quiet --offline 2>&1 || cargo build --release --quiet) >&2
echo "$dir/target/release/nn-grid-oracle"
