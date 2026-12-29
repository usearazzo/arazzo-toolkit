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

Requires Node.js 18 or newer; 22.15 or newer is recommended. On an older version, `validate` and `run-workflow` work with these limits:

| Below Node.js | What is missing |
| --- | --- |
| 20.10 | The live line that shows the current step while a workflow runs, such as `Step login  POST /login  3 s`. |
| 22.15, and on 23.0 to 23.4 | `@usearazzo/*`, `@hyperjump/json-schema` and `@hyperjump/json-schema-errors` for a JavaScript configuration file that imports them. Install them in your project instead. |

Nothing to install: `npx` runs the CLI.

```sh
npx @usearazzo/cli --help
```

Or install it globally and run it as `usearazzo`:

```sh
npm install --global @usearazzo/cli
```

## Validate a document

`validate` checks an Arazzo 1.0.x or 1.1.0 document, from a path or a URL, and reports every problem with the line range that caused it and the code of the rule it broke. It wraps [@usearazzo/validator](https://github.com/usearazzo/arazzo-toolkit/tree/main/packages/validator#readme).

```sh
npx @usearazzo/cli validate https://usearazzo.com/petstore-order-broken.arazzo.yaml
```

<a href="https://usearazzo.com/cli/"><img alt="usearazzo validate on the broken Petstore order document reports one error, an invalid runtime expression in a parameter value, and one warning for a stepId with a space, each with its line range and rule code" src="https://raw.githubusercontent.com/usearazzo/arazzo-toolkit/main/packages/cli/assets/validate-demo.svg"></a>

It exits with `1` when it finds an error, or a problem of the severity you choose with `--fail-severity`, so it works as a CI step; `2` means it could not do its work, such as a document it cannot read, a wrong option or a report it cannot write.

`--format` chooses what is printed, `stylish` or `json`. With a file, it writes the report there as well, as many as you need:

```sh
npx @usearazzo/cli validate petstore-order.arazzo.yaml                            # stylish on stdout
npx @usearazzo/cli validate petstore-order.arazzo.yaml --format json              # JSON on stdout
npx @usearazzo/cli validate petstore-order.arazzo.yaml --format json=report.json  # stylish on stdout, JSON in the file
```

See [validate](https://usearazzo.com/docs/cli/#validate) for every option.

## Run a workflow

`run-workflow` runs one workflow of a document against its APIs and reports each step as it settles, then a summary. It wraps [@usearazzo/runner](https://github.com/usearazzo/arazzo-toolkit/tree/main/packages/runner#readme).

```sh
npx @usearazzo/cli run-workflow https://usearazzo.com/petstore-order.arazzo.yaml \
  -w authenticateAndOrderPet --inputs '{"username":"theUser","password":"12345"}'
```

<a href="https://usearazzo.com/cli/"><img alt="usearazzo run-workflow runs authenticateAndOrderPet from the Petstore order document against the public Petstore: all five steps pass their success criteria and the workflow completes" src="https://raw.githubusercontent.com/usearazzo/arazzo-toolkit/main/packages/cli/assets/run-workflow-demo.svg"></a>

- The inputs, inline JSON or a JSON or YAML file, are checked against the workflow's `inputs` schema before the first request.
- `--server` points a source description at another server, such as a local or staging one.
- `--verbose` adds the request and the response of each step; `--json` prints the runner's result as one JSON document instead, for scripts and agents.
- `--format json=result.json` also writes a report to a file while the progress shows, as many as you need.
- Secrets are masked in every output: by value, the configured credentials, the secrets in the document's URL and the inputs the workflow marks `writeOnly` or `format: password`; by name, fields that look secret, such as `password` or `Authorization`.
- The exit code tells a CI job what happened: `0` the workflow completed, `1` it failed, `2` it could not run. A report file that cannot be written is found before the first request; if writing it or the terminal output fails later, such as on a full disk, a completed workflow exits with `2` too.

See [run-workflow](https://usearazzo.com/docs/cli/#run-workflow) for every option, both output formats and the exit codes.

## Configuration

Settings for both commands can live in a configuration file in the working directory: `usearazzo.config.{js,mjs,cjs}`, `.usearazzo.{yaml,yml,json}` or `usearazzo.{yaml,yml,json}`, or any file named with `-c, --config`. `validator` holds the options of the validator, and `runner` those of a run, where a JavaScript configuration can read secrets from the environment instead of the command line:

```js
// usearazzo.config.mjs
/** @type {import('@usearazzo/cli').Config} */
export default {
  validator: {
    languageService: { validationContext: { jsonSchemaValidation: true } },
  },
  runner: {
    execute: {
      inputs: { username: 'theUser', password: process.env.PETSTORE_PASSWORD },
    },
  },
};
```

A JavaScript configuration is code that runs with the CLI. In an untrusted checkout, such as CI on a pull request from a fork, turn it off with `USEARAZZO_JS_CONFIG=false` or `--no-js-config`. See [Configuration file](https://usearazzo.com/docs/cli/#config) for where it is found and everything it holds.

## In CI

A failing document or workflow fails the step through its exit code, so the command is all a CI job needs:

```yaml
- name: Validate Arazzo workflows
  run: npx @usearazzo/cli validate workflows/petstore-order.arazzo.yaml
```

See [Running in CI](https://usearazzo.com/docs/cli/#ci) for a complete GitHub Actions workflow and keeping the report as an artifact.

## Documentation

Every option is documented on [usearazzo.com](https://usearazzo.com/) and in `usearazzo <command> --help`:

- **[UseArazzo CLI](https://usearazzo.com/cli/)** introduces the CLI: what it does in a terminal and in CI. Start here when you are deciding whether it fits.
- **[CLI Reference](https://usearazzo.com/docs/cli/)** covers every command and option, both output formats, the exit codes, the configuration file, and running in CI. Start here when you know what you want to run.

## Supported versions

- [Arazzo 1.1.0](https://spec.openapis.org/arazzo/v1.1.0)
- [Arazzo 1.0.1](https://spec.openapis.org/arazzo/v1.0.1)
- [Arazzo 1.0.0](https://spec.openapis.org/arazzo/v1.0.0)

## Part of the Arazzo Toolkit

`@usearazzo/cli` is the command-line layer of the [arazzo-toolkit](https://github.com/usearazzo/arazzo-toolkit) monorepo, beside [@usearazzo/parser](https://github.com/usearazzo/arazzo-toolkit/tree/main/packages/parser#readme), [@usearazzo/resolver](https://github.com/usearazzo/arazzo-toolkit/tree/main/packages/resolver#readme), [@usearazzo/validator](https://github.com/usearazzo/arazzo-toolkit/tree/main/packages/validator#readme), and [@usearazzo/runner](https://github.com/usearazzo/arazzo-toolkit/tree/main/packages/runner#readme). Questions and ideas go to [GitHub Discussions](https://github.com/orgs/usearazzo/discussions).
