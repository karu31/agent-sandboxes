#!/bin/sh
# node-web kit: mise runs this after every `mise install` (the postinstall hook
# in /etc/mise/config.toml). It enables corepack in every installed Node
# version, so pnpm and yarn follow the repo's `packageManager` field. Node 25+
# no longer bundles corepack, so it's installed from npm there first.
set -eu
installs="${MISE_DATA_DIR:-$HOME/.local/share/mise}/installs/node"
[ -d "$installs" ] || exit 0
changed=
for dir in "$installs"/*/; do
  dir="${dir%/}"
  # mise links partial versions (24, 24.1) to the full one: skip the links.
  [ -L "$dir" ] && continue
  bin="$dir/bin"
  [ -x "$bin/node" ] || continue
  if [ ! -x "$bin/corepack" ]; then
    PATH="$bin:$PATH" npm install --global --silent corepack
    changed=1
  fi
  if [ ! -e "$bin/pnpm" ] || [ ! -e "$bin/yarn" ]; then
    PATH="$bin:$PATH" corepack enable
    changed=1
  fi
done
if [ -n "$changed" ]; then mise reshim; fi
