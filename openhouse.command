#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="$PWD/.local/node-v24.22.3-darwin-arm64/bin:/usr/local/bin:/opt/homebrew/bin:$PATH"
exec node .local/host.mjs desktop
