#!/usr/bin/env sh
# Runs the app locally with one command. See scripts/run.mjs or: ./run.sh -help
exec node "$(dirname "$0")/scripts/run.mjs" "$@"
