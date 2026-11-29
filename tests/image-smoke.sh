#!/usr/bin/env bash
# Smoke test for a freshly started, not yet set up Fundus (the CI runs it against the built image):
# setup and sign-in (Argon2, a native module), a rendered page, search, and a PDF (worker thread
# and the PDF fonts). Usage: tests/image-smoke.sh <base-url> <setup-token>
set -euo pipefail
BASE=${1:?base url}
TOKEN=${2:?setup token}
USER_NAME="ci-check"
PW="harbour-lantern-passphrase-7"
JAR=$(mktemp)
trap 'rm -f "$JAR" "$JAR.pdf"' EXIT
fail() { echo "FAIL $1" >&2; exit 1; }
get() { curl -sS --fail-with-body -b "$JAR" -c "$JAR" "$BASE$1"; }
post() { curl -sS --fail-with-body -b "$JAR" -c "$JAR" -H "Origin: $BASE" -H "Content-Type: application/json" -d "$2" "$BASE$1"; }

out=$(post /api/setup "{\"token\":\"$TOKEN\",\"username\":\"$USER_NAME\",\"email\":\"ci@example.org\",\"password\":\"$PW\"}") || fail "setup: $out"
[[ $out == *'"ok":true'* ]] || fail "setup: $out"
echo "ok   setup (password hashed with Argon2)"

: >"$JAR"
out=$(post /api/auth/login "{\"username\":\"$USER_NAME\",\"password\":\"$PW\"}") || fail "sign-in: $out"
[[ $out == *'"ok":true'* ]] || fail "sign-in: $out"
echo "ok   sign-in (password verified)"

out=$(get /w/welcome) || fail "page: HTTP error"
[[ $out == *'<h1'* ]] || fail "page: no heading"
echo "ok   page rendered"

out=$(get "/api/search?q=welcome") || fail "search: $out"
[[ ${out,,} == *welcome* ]] || fail "search: $out"
echo "ok   search"

curl -sS --fail -b "$JAR" -o "$JAR.pdf" "$BASE/api/pages/welcome/pdf" || fail "PDF: HTTP error"
[[ $(head -c 5 "$JAR.pdf") == "%PDF-" ]] || fail "PDF: not a PDF"
echo "ok   PDF ($(wc -c <"$JAR.pdf") bytes)"
