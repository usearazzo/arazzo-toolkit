#!/usr/bin/env bash
# What the CLI does on a Node.js older than the recommended one: run it with the `node`
# to test, after `npm run build:es`.
set -euo pipefail
cd "$(dirname "$0")/.."

fixtures=packages/cli/test/fixtures/commands
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# expect <exit code> <text of the output> <arguments of the CLI...>
expect() {
  local code=$1 text=$2 actual=0 output
  shift 2
  output=$(node packages/cli/bin/usearazzo.mjs "$@" 2>&1) || actual=$?
  if [[ $actual -ne $code || $output != *"$text"* ]]; then
    printf 'usearazzo %s\nexpected exit code %s and "%s", got %s:\n%s\n' "$*" "$code" "$text" "$actual" "$output" >&2
    exit 1
  fi
  echo "ok: usearazzo $*"
}

node --version
for package in parser resolver validator; do
  node --input-type=module -e "await import('@usearazzo/$package')"
done

expect 0 'No problems found' validate "$fixtures/validate/arazzo-full-valid.yaml"
expect 1 'error' validate "$fixtures/validate/arazzo-full-invalid.yaml"

echo 'export default {};' > "$tmp/usearazzo.config.mjs"
expect 1 'a JavaScript configuration needs Node.js 22.15 or newer' \
  validate --config "$tmp/usearazzo.config.mjs" "$fixtures/validate/arazzo-full-valid.yaml"

run=(run-workflow "$fixtures/run-workflow/adopt-pet.arazzo.yaml" -w adoptPet --inputs '{}')
if [[ $(node -p 'parseInt(process.versions.node)') -lt 20 ]]; then
  expect 2 'run-workflow needs Node.js 20.10 or newer' "${run[@]}"
else
  # the inputs fail before any request is sent
  expect 2 'Node.js 22 or newer is needed to say why' "${run[@]}"
fi
