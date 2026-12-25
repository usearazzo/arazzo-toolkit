# Arazzo Toolkit

JavaScript/TypeScript libraries and a command-line tool for **parsing**, **resolving**, **validating**, and **running** [Arazzo Specification](https://spec.openapis.org/arazzo/latest.html) documents.

**[Website](https://usearazzo.com/)** · **[Docs](https://usearazzo.com/docs/)** · **[Discussions](https://github.com/orgs/usearazzo/discussions)** · **[Issues](https://github.com/usearazzo/arazzo-toolkit/issues)**

[![Build Status](https://github.com/usearazzo/arazzo-toolkit/actions/workflows/build.yml/badge.svg)](https://github.com/usearazzo/arazzo-toolkit/actions)
[![Dependabot enabled](https://badgen.net/badge/icon/dependabot?icon=dependabot&label)](https://docs.github.com/en/code-security/supply-chain-security/keeping-your-dependencies-updated-automatically)
[![Contributor Covenant](https://img.shields.io/badge/Contributor%20Covenant-3.0-40c463.svg)](https://github.com/usearazzo/arazzo-toolkit/blob/HEAD/CODE_OF_CONDUCT.md)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](https://github.com/usearazzo/arazzo-toolkit/blob/HEAD/LICENSE)
[![Ask DeepWiki](https://img.shields.io/badge/Ask-DeepWiki-blue)](https://deepwiki.com/usearazzo/arazzo-toolkit)

## Packages

This monorepo contains the following packages:

| Package | Description |
|---------|-------------|
| [@usearazzo/cli](./packages/cli) | Command-line interface for the toolkit: validate Arazzo documents and run their workflows from the terminal and CI |
| [@usearazzo/validator](./packages/validator) | Validator and linter for Arazzo documents, reporting LSP diagnostics |
| [@usearazzo/runner](./packages/runner) | Runs Arazzo workflows step by step against live APIs, with a trace of every step |
| [@usearazzo/parser](./packages/parser) | Parser for Arazzo documents, producing the [SpecLynx ApiDOM](https://github.com/speclynx/apidom) data model. [API reference](https://usearazzo.com/docs/parser/) |
| [@usearazzo/resolver](./packages/resolver) | Dereferences, bundles, and resolves the references in Arazzo and OpenAPI documents. [API reference](https://usearazzo.com/docs/resolver/) |

Every package requires Node.js 22.15.0 or newer, except 23. On an unsupported version, npm stops with `No matching version found for @usearazzo/<package>@*`. Check `node -v`, upgrade Node.js, and run the command again.

---

## [CLI](./packages/cli)

`@usearazzo/cli` puts the toolkit behind a single `usearazzo` binary for your terminal or CI/CD pipeline. Nothing to install: `npx` runs it.

### Validate a document

`validate` reports every problem with its line range and rule code, and exits non-zero when the document has errors. This document has a typo in a runtime expression:

```sh
npx @usearazzo/cli validate https://usearazzo.com/petstore-order-broken.arazzo.yaml
```

<a href="https://usearazzo.com/cli/"><img alt="usearazzo validate on the broken Petstore order document reports one error, an invalid runtime expression in a parameter value, and one warning for a stepId with a space, each with its line range and rule code" src="https://raw.githubusercontent.com/usearazzo/arazzo-toolkit/main/packages/cli/assets/validate-demo.svg"></a>

### Run a workflow

`run-workflow` runs a workflow against the live API and reports each step as it settles. Here the fixed document orders a pet from the public Petstore:

```sh
npx @usearazzo/cli run-workflow https://usearazzo.com/petstore-order.arazzo.yaml \
  -w authenticateAndOrderPet --inputs '{"username":"theUser","password":"12345"}'
```

<a href="https://usearazzo.com/cli/"><img alt="usearazzo run-workflow runs authenticateAndOrderPet from the Petstore order document against the public Petstore: all five steps pass their success criteria and the workflow completes" src="https://raw.githubusercontent.com/usearazzo/arazzo-toolkit/main/packages/cli/assets/run-workflow-demo.svg"></a>

Settings for the validator and the runner can live in a JavaScript, YAML or JSON configuration file (`usearazzo.config.{js,mjs,cjs}`, `.usearazzo.yaml`, `.usearazzo.json`, and a few variants) in the working directory. See the [product page](https://usearazzo.com/cli/) for what it does and the [CLI reference](https://usearazzo.com/docs/cli/) for every option, output format, exit code, and the configuration file.

---

## [Validator](./packages/validator)

`@usearazzo/validator` checks an Arazzo document and reports every problem it finds as a [Language Server Protocol](https://microsoft.github.io/language-server-protocol/) diagnostic, with its location, severity, and rule code. The [CLI](#cli)'s `validate` command is built on it.

```sh
npm install @usearazzo/validator
```

```js
import { validateURI, DiagnosticSeverity } from '@usearazzo/validator';

const diagnostics = await validateURI('https://usearazzo.com/petstore-order-broken.arazzo.yaml');
const errors = diagnostics.filter((d) => d.severity === DiagnosticSeverity.Error);

errors.map((d) => `${d.range.start.line + 1}:${d.range.start.character + 1} ${d.code} ${d.message}`);
// [ '132:20 9060301 Parameter value starting with "$" must be a valid Arazzo Runtime Expression.' ]
```

See the [product page](https://usearazzo.com/validator/) for what it checks and the [API reference](https://usearazzo.com/docs/validator/) for every option, diagnostic code, and rule.

---

## [Runner](./packages/runner)

`@usearazzo/runner` runs an Arazzo workflow. For each step it sends a real HTTP request to the API its OpenAPI source description points at, checks the step's success criteria against the response, and follows the control flow the document declares: `goto`, `retry`, `end`, sub-workflows, and `dependsOn`. A run hands back the workflow's outputs and a trace of every step. The [CLI](#cli)'s `run-workflow` command is built on it.

```sh
npm install @usearazzo/runner
```

Here it runs the fixed document, which logs in, finds a pet, orders it, and checks the order:

```js
import { ArazzoRunner } from '@usearazzo/runner';

const runner = await ArazzoRunner.load(
  'https://usearazzo.com/petstore-order.arazzo.yaml',
);
const result = await runner.execute('authenticateAndOrderPet', {
  inputs: { username: 'theUser', password: '12345' },
});

result.status; // 'completed'
result.steps.map((s) => `${s.successful ? '✓' : '✗'} ${s.stepId}`);
// [ '✓ loginUser', '✓ findAvailablePets', '✓ placeOrder', '✓ retrieveOrderedPetDetails', '✓ verifyOrderConfirmation' ]
result.outputs; // { petName: 'Lion 1', petCategory: 'Lions', petId: 7, orderStatus: 'placed', … }
```

`ArazzoRunner.load` and `execute` run a workflow in two calls, and its four building blocks stay public for composing your own. See the [product page](https://usearazzo.com/runner/) for what it handles and the [API reference](https://usearazzo.com/docs/runner/) for every option, result field, and error.

---

## Supported versions

Arazzo documents:

- [Arazzo 1.1.0](https://spec.openapis.org/arazzo/v1.1.0)
- [Arazzo 1.0.1](https://spec.openapis.org/arazzo/v1.0.1)
- [Arazzo 1.0.0](https://spec.openapis.org/arazzo/v1.0.0)

OpenAPI documents, as source descriptions:

- [OpenAPI 3.2.x](https://spec.openapis.org/oas/v3.2.0)
- [OpenAPI 3.1.x](https://spec.openapis.org/oas/v3.1.2)
- [OpenAPI 3.0.x](https://spec.openapis.org/oas/v3.0.4)
- [OpenAPI 2.0](https://spec.openapis.org/oas/v2.0)

## Contributing

Please read our [Contributing Guide](./CONTRIBUTING.md) and [Code of Conduct](./CODE_OF_CONDUCT.md) before submitting a pull request.

## Origins

Arazzo Toolkit was founded on [Jentic Arazzo Tools](https://github.com/jentic/jentic-arazzo-tools), Apache 2.0, from commit `c696c9`. The parser, resolver, and runner originate there and are developed further here. See [NOTICE](./NOTICE) for full attribution.

## License

This project is licensed under the [Apache 2.0 License](./LICENSE) and comes with an explicit [NOTICE](./NOTICE) file containing additional legal notices and information.
