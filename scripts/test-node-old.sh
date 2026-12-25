#!/usr/bin/env bash
# The libraries and the CLI on a Node.js older than the recommended one: run it with the
# `node` to test, after `npm run build:es` and `npm run build:cjs`.
set -euo pipefail
cd "$(dirname "$0")/.."

fixtures=packages/cli/test/fixtures/commands
tmp=$(mktemp -d)
server=
trap '[[ -z $server ]] || kill "$server"; rm -rf "$tmp"' EXIT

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
major=$(node -p 'parseInt(process.versions.node)')
if [[ $major -lt 18 ]]; then
  expect 2 'usearazzo needs Node.js 18 or newer' validate "$fixtures/validate/arazzo-full-valid.yaml"
  exit
fi

for entry in parser resolver validator runner runner/observability/logging \
  runner/observability/stream runner/observability/opentelemetry \
  runner/schema-validation/hyperjump; do
  node --input-type=module -e "await import('@usearazzo/$entry')"
  node -e "require('@usearazzo/$entry')"
done
echo 'ok: the libraries load as ES modules and as CommonJS'

expect 0 'No problems found' validate "$fixtures/validate/arazzo-full-valid.yaml"
expect 1 'error' validate "$fixtures/validate/arazzo-full-invalid.yaml"

# the API of the workflow, on a free port it writes to a file
node -e "
  const server = require('http').createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ token: 't', name: 'Rex', status: 'available' }));
  });
  server.listen(0, '127.0.0.1', () => {
    require('fs').writeFileSync(process.argv[1], String(server.address().port));
  });
" "$tmp/port" &
server=$!
for _ in $(seq 50); do [[ -s $tmp/port ]] && break; sleep 0.1; done

cat > "$tmp/usearazzo.config.mjs" <<'CONFIG'
export default {
  runner: { execute: { inputs: { username: 'u', password: 'p', petId: 7 } } },
};
CONFIG
run=(run-workflow "$fixtures/run-workflow/adopt-pet.arazzo.yaml" -w adoptPet)
expect 0 'adoptPet completed' "${run[@]}" \
  --config "$tmp/usearazzo.config.mjs" --server "http://127.0.0.1:$(cat "$tmp/port")"

# the inputs fail before any request is sent
reason='Node.js 22 or newer is needed to say why'
[[ $major -lt 22 ]] || reason='Missing required properties'
expect 2 "$reason" "${run[@]}" --inputs '{}'
