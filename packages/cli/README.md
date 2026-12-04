<h1 align="center">@usearazzo/cli</h1>

<p align="center">
  Command-line interface for <a href="https://spec.openapis.org/arazzo/latest.html">Arazzo</a> documents:
  validate and lint from your terminal or CI/CD pipeline.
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
npx @usearazzo/cli validate adopt-a-pet.arazzo.yaml
```

<a href="https://usearazzo.com/cli/"><img alt="usearazzo validate reporting two duplicate stepId errors in one Arazzo document and a missing step description warning in another, each with its line range and rule code" src="https://raw.githubusercontent.com/usearazzo/arazzo-toolkit/main/packages/cli/assets/validate-demo.svg"></a>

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

Built for CI: the exit code gates on a severity you choose (`--fail-severity`), and problems are available as JSON (`--format json`).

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

Load the toolkit's own packages (`@usearazzo/*`) with `import`, static in an ES module or `await import()` in CommonJS: imports made by the configuration and the project's own modules resolve to the copies the CLI runs with, whether or not the project has installed its own. `require()` is not redirected.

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
