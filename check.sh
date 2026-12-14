#!/bin/sh
set -eu

cd "$(dirname "$0")"

echo "[check] typecheck"
pnpm run typecheck

echo "[check] lint"
pnpm run lint

echo "[check] import boundaries"
pnpm run boundaries

echo "[check] dead code"
pnpm run dead-code

echo "[check] build"
pnpm run build

echo "[check] tests"
pnpm run test

echo "[check] ALL GREEN"
