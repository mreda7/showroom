#!/usr/bin/env bash
# Starts the local Supabase stack in CI. Its output holds the keys of the stack, and the CI log is
# public: only errors are shown.
# The database port is sometimes already taken on the runner ("address already in use"): on a failure,
# show what holds the ports of the stack, then try once more.
set -uo pipefail

start() { pnpm db:start --exclude studio,postgres-meta,imgproxy,realtime > /dev/null; }

start && exit 0
echo "::warning::The local stack did not start. What holds its ports:"
sudo ss -tuanp '( sport >= :54320 and sport <= :54329 )' || true
pnpm exec supabase stop --no-backup > /dev/null || true
sleep 5
start
