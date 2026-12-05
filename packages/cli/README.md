<h1 align="center">@usearazzo/cli</h1>

<p align="center">
  Command-line interface for <a href="https://spec.openapis.org/arazzo/latest.html">Arazzo</a> documents:
  validate, lint and run workflows from your terminal or CI/CD pipeline.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@usearazzo/cli"><img src="https://img.shields.io/npm/v/@usearazzo/cli.svg" alt="npm version"></a>
  <a href="https://github.com/usearazzo/arazzo-toolkit/blob/main/LICENSE"><img src="https://img.shields.io/badge/License-Apache%202.0-blue.svg" alt="License: Apache 2.0"></a>
</p>

<p align="center">
  <a href="https://usearazzo.com"><img alt="UseArazzo" width="96" src="https://usearazzo.com/assets/images/logos/usearazzo-logo.svg"></a>
</p>

---

## Get started

Validate an Arazzo document. Nothing to install:

```sh
npx @usearazzo/cli validate https://usearazzo.com/petstore-order-broken.arazzo.yaml
```

<a href="https://usearazzo.com/cli/"><img alt="usearazzo validate on the broken Petstore order document reports one error, an invalid runtime expression in a parameter value, and one warning for a stepId with a space, each with its line range and rule code" src="https://raw.githubusercontent.com/usearazzo/arazzo-toolkit/main/packages/cli/assets/validate-demo.svg"></a>

The argument is a path, a `file:` URI, or an HTTP(S) URL. Every problem comes with the line range that caused it and the code of the rule it broke.

Prefer a global install?

```sh
npm install --global @usearazzo/cli
usearazzo --help
```

Requires Node.js 20.10 or newer.

## Commands

| Command | What it does |
| :------ | :----------- |
| [`validate`](https://usearazzo.com/docs/cli/#validate) | Validate and lint an Arazzo 1.0.x or 1.1.0 document, from a file or a URL. Wraps [@usearazzo/validator](https://github.com/usearazzo/arazzo-toolkit/tree/main/packages/validator#readme). |
| `run-workflow` | Run a workflow of an Arazzo document against its APIs. Wraps [@usearazzo/runner](https://github.com/usearazzo/arazzo-toolkit/tree/main/packages/runner#readme). |

Built for CI: the exit code gates on a severity you choose (`--fail-severity`), and problems are available as JSON (`--format json`).

Colour turns off with `--no-color` (before or after the command name) or the `NO_COLOR` environment variable, on a terminal too.

## Running a workflow

```sh
usearazzo run-workflow petstore-order.arazzo.yaml --workflow-id authenticateAndOrderPet \
  --inputs inputs.yaml --server petstoreAPI=http://localhost:8080/api/v3
```

`run-workflow <document> -w, --workflow-id <id>` loads the document (a path or a URL), checks the inputs against the workflow's `inputs` schema, runs the workflow and reports what happens as it happens, then a summary:

```
Running workflow main
from adopt-pet.arazzo.yaml

▸ Step callPrepare  runs workflow prepare
  │ ✔ Step login  POST /login  (30 ms)
  │   │ success criteria  ✔ $statusCode == 200

↻ Step flaky  GET /pets/{petId}
  │ attempt 1         ✖ $response.body#/status == 'available'  got "sold"
  │ attempt 2         ✖ $response.body#/status == 'available'  got "sold"
  │ then              failure action skipToLast: go to step last, when $statusCode == 200

✔ Step last  GET /pets/{petId}  (5 ms)

Failed
  ✖ Step flaky  $response.body#/status == 'available'  got "sold"

Summary
  Workflow  main completed
  Server    http://localhost:8080
  Steps     3 passed, 1 failed, 4 total
  Criteria  1 passed, 1 failed, 2 total
  Time      157 ms
  Outputs   petName
            not set: missing
```

What happened to a step stands under it: its success criteria, for each attempt when it was retried, and the action it took. The steps of a workflow that a step runs stand under that step. The summary counts a step once, by its last attempt. `Failed` is there when the run went on after a failed step, and lists the unmet criteria of each. `Criteria` counts the success criteria; `Outputs` names the workflow's outputs, those that got no value after `not set:`.

On a terminal at least as wide as the UseArazzo wordmark, the stylish output of `run-workflow` and `usearazzo --help` open with it; it is never printed in piped or redirected output, nor with `--format json`. Without `--workflow-id`, or with an id the document does not have, it lists the ids the document has.

| Option | What it does |
| :----- | :----------- |
| `-w, --workflow-id <id>` | The `workflowId` of the workflow to run. |
| `--inputs <file\|json>` | The workflow's inputs. A value starting with `{` is a JSON object, anything else the path of a JSON or YAML file (a file whose name starts with `{` is given as `./{name}`). Given once. |
| `--server <[source=]url>` | `source=url` sets the server of the source description named `source`; a bare URL sets the server of every OpenAPI document the document names. Other OpenAPI documents, used by workflows of an Arazzo document it references, keep the servers they declare (a warning names the Arazzo source descriptions). An HTTP(S) URL. Repeatable, once per source. |
| `--no-validate-inputs` | Skip the check of the inputs against the `inputs` schema. |
| `--timeout <ms>` | Stop the run, loading included, after that many milliseconds, the request in flight too (exit code 2). |
| `--max-steps <n>` | Stop the run after that many step attempts (exit code 2). Goes over `runner.load.maxSteps` of the configuration. |
| `--verbose` | Also show the request and the response of each attempt, the actions considered but not taken, and the output values. With `--format json`, add `exchanges` to each step of the result. The runner then captures the bodies for every observer, so a `runner.load.observer` of the configuration receives them too. |
| `--no-mask-secrets` | Print credentials and other secrets as they are, in every format and on stderr. For debugging on your own machine. |
| `-f, --format <stylish\|json>`, `--json` | `json` prints nothing while the workflow runs and writes the runner's result as one JSON document at the end, with credentials in the output and criterion values masked as in the stylish output. |
| `-c, --config <file>`, `--no-js-config` | As for `validate`. |

With `--verbose`, the `exchanges` of a step in the JSON result are the requests sent for it, one per attempt (none for a step that runs a workflow, whose own steps have theirs). A JSON body is JSON, a body that is not text a placeholder such as `<multipart body>`:

```json
"exchanges": [{
  "request": { "method": "POST", "url": "http://localhost:8080/login", "headers": {}, "body": { "username": "alice", "password": "REDACTED" } },
  "response": { "status": 200, "statusText": "OK", "headers": {}, "body": { "token": "REDACTED" }, "size": 19 },
  "durationMs": 12
}]
```

Inline JSON goes in single quotes, so a POSIX shell passes it on as one argument:

```sh
usearazzo run-workflow adopt-pet.arazzo.yaml -w adoptPet --inputs '{"petId": 7}'
```

Credentials and inputs that are secrets do not go on the command line, where they end up in shell history, the process list and CI logs. They go in the configuration file's `runner` section, which holds the options of the runner's `ArazzoRunner.load` (`load`) and `execute` (`execute`), and which a JavaScript configuration can fill from the environment. The secrets of the credentials under `securities` (not a username that has a password) and those in the document's URL (userinfo, and query parameters such as `token`) are masked wherever they occur in the output, except for values shorter than 4 characters and the keys of the JSON result. In every other URL, such as a server's or a source description's, they are masked where the URL is printed. The command-line options are laid over it: `--inputs` deep-merged over `execute.inputs`, and `--server` over the `server` of each `execute.executeOptions` entry, keeping the rest of the entry.

```js
// usearazzo.config.mjs
/** @type {import('@usearazzo/cli').Config} */
export default {
  runner: {
    execute: {
      inputs: { username: 'theUser', password: process.env.PETSTORE_PASSWORD },
      executeOptions: {
        petstoreAPI: { securities: { authorized: { api_key: process.env.PETSTORE_API_KEY } } },
      },
    },
  },
};
```

A `runner.load.inputsValidator` replaces the built-in input validation, which needs Node.js 22 or newer and the CLI's optional dependencies (`@hyperjump/*`): without them the inputs are not validated, with a warning on stderr.

| Exit code | Meaning |
| :-------- | :------ |
| 0 | The workflow completed (or an `end` action ended it). |
| 1 | The workflow ran and failed. |
| 2 | It could not run: a usage error, the configuration, invalid `--inputs`, inputs that fail the schema (one line per violation on stderr), a document that cannot be loaded, an unknown workflow id, a `--timeout` or `--max-steps` reached, or any other error the runner throws. |
| 130 | Interrupted with Ctrl-C: the run is cancelled, the request in flight included. |

## Configuration

Settings can live in a configuration file in the working directory. The first of these names is used, and every other one present is reported on stderr as ignored: `usearazzo.config.js`, `usearazzo.config.mjs`, `usearazzo.config.cjs`, `.usearazzo.yaml`, `.usearazzo.yml`, `.usearazzo.json`, `usearazzo.yaml`, `usearazzo.yml`, `usearazzo.json`. `-c, --config <file>` names any other file. An unknown key is an error.

A JavaScript configuration exports the configuration object as its default export (a promise of one works too), so it can hold regular expressions, class instances and functions. A type comment gives editor checks:

```js
// usearazzo.config.mjs
/** @type {import('@usearazzo/cli').Config} */
export default {
  languageService: { validationContext: { jsonSchemaValidation: true } },
};
```

Load the toolkit's own packages (`@usearazzo/*`), and `@hyperjump/json-schema` and `@hyperjump/json-schema-errors` for an input validator, with `import`, static in an ES module or `await import()` in CommonJS: imports made by the configuration and the project's own modules resolve to the copies the CLI runs with, whether or not the project has installed its own. `require()` is not redirected.

The code in a JavaScript configuration runs when the CLI runs. In an untrusted checkout, such as CI on a pull request from a fork, turn JavaScript configuration off with `USEARAZZO_JS_CONFIG=false` (or `--no-js-config`): a discovered JavaScript configuration file is then skipped with a note on stderr and a YAML/JSON one is still used, while naming a JavaScript file with `-c/--config` is an error. The variable accepts exactly `true` and `false`; any other value, an empty one included, is an error, so a mistake cannot leave JavaScript configuration on.

## Documentation

Every option is documented on [usearazzo.com](https://usearazzo.com/) and in `usearazzo <command> --help`:

- **[UseArazzo CLI](https://usearazzo.com/cli/)** introduces the CLI: what it does in a terminal and in CI. Start here when you are deciding whether it fits.
- **[CLI Reference](https://usearazzo.com/docs/cli/)** covers every command and option, both output formats, the exit codes, the configuration file, and running in CI. Start here when you know what you want to run.

## Supported versions

- [Arazzo 1.0.0](https://spec.openapis.org/arazzo/v1.0.0)
- [Arazzo 1.0.1](https://spec.openapis.org/arazzo/v1.0.1)
- [Arazzo 1.1.0](https://spec.openapis.org/arazzo/v1.1.0)

## Part of the Arazzo Toolkit

`@usearazzo/cli` is the command-line layer of the [arazzo-toolkit](https://github.com/usearazzo/arazzo-toolkit) monorepo, beside [@usearazzo/parser](https://github.com/usearazzo/arazzo-toolkit/tree/main/packages/parser#readme), [@usearazzo/resolver](https://github.com/usearazzo/arazzo-toolkit/tree/main/packages/resolver#readme), [@usearazzo/validator](https://github.com/usearazzo/arazzo-toolkit/tree/main/packages/validator#readme), and [@usearazzo/runner](https://github.com/usearazzo/arazzo-toolkit/tree/main/packages/runner#readme). Questions and ideas go to [GitHub Discussions](https://github.com/orgs/usearazzo/discussions).
