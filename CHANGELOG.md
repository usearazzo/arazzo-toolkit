# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [1.0.1-alpha.56](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.55...v1.0.1-alpha.56) (2026-12-29)

### Features

- **cli:** move the languageService config key under validator ([#511](https://github.com/usearazzo/arazzo-toolkit/issues/511)), closes [#510](https://github.com/usearazzo/arazzo-toolkit/issues/510)

### BREAKING CHANGES

- **cli:** the configuration key languageService of the usearazzo CLI
  is now validator.languageService. A configuration file with the old key is
  rejected with exit code 2.

## [1.0.1-alpha.55](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.54...v1.0.1-alpha.55) (2026-12-29)

### Bug Fixes

- **runner:** reject invalid $-prefixed parameter values ([#505](https://github.com/usearazzo/arazzo-toolkit/issues/505)) ([ec4a6d8](https://github.com/usearazzo/arazzo-toolkit/commit/ec4a6d8eaf467208ce22c1953ee66ba32eed844e)), closes [#418](https://github.com/usearazzo/arazzo-toolkit/issues/418)

## [1.0.1-alpha.54](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.53...v1.0.1-alpha.54) (2026-12-29)

### Bug Fixes

- **runner:** send label style path values with commas ([#507](https://github.com/usearazzo/arazzo-toolkit/issues/507)) ([3f21334](https://github.com/usearazzo/arazzo-toolkit/commit/3f2133416fdb467aff1117cc6ac6712c71823c1b))

## [1.0.1-alpha.53](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.52...v1.0.1-alpha.53) (2026-12-29)

### Bug Fixes

- **runner:** do not send a media range as Content-Type ([d1b6fab](https://github.com/usearazzo/arazzo-toolkit/commit/d1b6fab976d8978da493de7ae6dc938078a9cb3a))
- **runner:** do not send unset OpenAPI 2.0 defaults ([4c816b8](https://github.com/usearazzo/arazzo-toolkit/commit/4c816b8fe6bc929fd6e7a4670bd2875c5f024b66))
- **runner:** encode the names in path parameter values ([042c9c8](https://github.com/usearazzo/arazzo-toolkit/commit/042c9c8c86a87fa78c3194094d074af666c9dafe))
- **runner:** keep defaults of unmarked path parameters ([b40d6f0](https://github.com/usearazzo/arazzo-toolkit/commit/b40d6f000fe23f2d6099971032a32fc2e92a5d67))
- **runner:** reject dot segments in request paths ([d2c7a86](https://github.com/usearazzo/arazzo-toolkit/commit/d2c7a86d413bd127acb83057c4a3f3b668654332))
- **runner:** reject malformed paths ([1f6d87c](https://github.com/usearazzo/arazzo-toolkit/commit/1f6d87c275885acfa641dad98878bd2a11a77ed2))
- **runner:** send 0 and false as request bodies ([5a843e2](https://github.com/usearazzo/arazzo-toolkit/commit/5a843e2aa0b701c3a02445d4792d083582264ec1))
- **runner:** send declared form strings as written ([d6431c7](https://github.com/usearazzo/arazzo-toolkit/commit/d6431c7d39f61ca16c8cecc68070766cc3c4bdc1))
- **runner:** send empty query and form parameters ([7886889](https://github.com/usearazzo/arazzo-toolkit/commit/7886889352a5af440671ac90185fdd4ae4e8f646))
- **runner:** send form arrays one item at a time ([1dcce05](https://github.com/usearazzo/arazzo-toolkit/commit/1dcce0514b3c8788424d49676ec03f90efab13a3))
- **runner:** send form strings as written ([3e1cec3](https://github.com/usearazzo/arazzo-toolkit/commit/3e1cec3f306946b67e7dc30ec34f6ce5e4fc62e8))
- **runner:** use the servers an operation declares ([#506](https://github.com/usearazzo/arazzo-toolkit/issues/506)) ([9cb1cfc](https://github.com/usearazzo/arazzo-toolkit/commit/9cb1cfc167b1a56e34c9810c140637dac0d71bc4))

## [1.0.1-alpha.52](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.51...v1.0.1-alpha.52) (2026-12-29)

### Features

- **cli:** write report files with --format <format>=<file> ([#501](https://github.com/usearazzo/arazzo-toolkit/issues/501)), closes [#439](https://github.com/usearazzo/arazzo-toolkit/issues/439) [#415](https://github.com/usearazzo/arazzo-toolkit/issues/415) [#440](https://github.com/usearazzo/arazzo-toolkit/issues/440)

### BREAKING CHANGES

- **cli:** validate --output and run-workflow --reporter are removed,
  use --format <format>=<file> instead, with which stdout still shows a report.
  Two formats for stdout, --json included, are a usage error. validate exits
  with 2 rather than 1 when it could not do its work, as do an unknown command
  and no command. A report file or a stdout that cannot be written makes
  run-workflow exit with 2 unless the workflow failed.

## [1.0.1-alpha.51](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.50...v1.0.1-alpha.51) (2026-12-25)

### Features

- support Node.js 18 ([#495](https://github.com/usearazzo/arazzo-toolkit/issues/495)) ([c2751b3](https://github.com/usearazzo/arazzo-toolkit/commit/c2751b39d56a7452cc792ca11cc3c73636897c2f)), closes [#494](https://github.com/usearazzo/arazzo-toolkit/issues/494)

## [1.0.1-alpha.50](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.49...v1.0.1-alpha.50) (2026-12-22)

### Features

- **validator:** add 13 rules for steps and references ([#481](https://github.com/usearazzo/arazzo-toolkit/issues/481)) ([38bf10e](https://github.com/usearazzo/arazzo-toolkit/commit/38bf10e264bdb223c7fa242369ba96dd37a3d4a8)), closes [#197](https://github.com/usearazzo/arazzo-toolkit/issues/197)

## [1.0.1-alpha.49](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.48...v1.0.1-alpha.49) (2026-12-15)

### Bug Fixes

- **validator:** accept called workflows and any reusable value ([#469](https://github.com/usearazzo/arazzo-toolkit/issues/469)) ([479b431](https://github.com/usearazzo/arazzo-toolkit/commit/479b431270a83c8e915ab18e4f9f66f66e4eb453)), closes [#327](https://github.com/usearazzo/arazzo-toolkit/issues/327)

## [1.0.1-alpha.48](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.47...v1.0.1-alpha.48) (2026-12-13)

### Features

- support OpenAPI 3.2 source descriptions ([#463](https://github.com/usearazzo/arazzo-toolkit/issues/463)), closes [#293](https://github.com/usearazzo/arazzo-toolkit/issues/293)

### BREAKING CHANGES

- ResolverError.AmbiguousDelivery ('ambiguous-delivery')
  is removed, as no parameter can be delivered ambiguously any more.

## [1.0.1-alpha.47](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.46...v1.0.1-alpha.47) (2026-12-09)

### Features

- **cli:** show the step in flight on a terminal ([#454](https://github.com/usearazzo/arazzo-toolkit/issues/454)) ([b00bf0a](https://github.com/usearazzo/arazzo-toolkit/commit/b00bf0a97b9a71e7b4b0fc78efd59236e9b8619f)), closes [#86](https://github.com/usearazzo/arazzo-toolkit/issues/86)

## [1.0.1-alpha.46](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.45...v1.0.1-alpha.46) (2026-12-09)

### Bug Fixes

- bump ApiDOM to 7.2.0, which reads inputs schemas whole ([#455](https://github.com/usearazzo/arazzo-toolkit/issues/455)) ([14b732e](https://github.com/usearazzo/arazzo-toolkit/commit/14b732e2f8753f4788b912e046680e88f2ef8f49)), closes [#406](https://github.com/usearazzo/arazzo-toolkit/issues/406)

## [1.0.1-alpha.45](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.44...v1.0.1-alpha.45) (2026-12-07)

### Features

- **release:** sign releases with provenance and an SBOM ([#442](https://github.com/usearazzo/arazzo-toolkit/issues/442)) ([b0f8eca](https://github.com/usearazzo/arazzo-toolkit/commit/b0f8eca9e54edf5d3ca5611b886f3ae62b461391))

### Reverts

- Revert "docs(readme): use DeepWiki's official badge" ([da0e70e](https://github.com/usearazzo/arazzo-toolkit/commit/da0e70e014b5cb8ded4f5fdaf1bd06099209813e))

## [1.0.1-alpha.44](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.43...v1.0.1-alpha.44) (2026-12-06)

### Bug Fixes

- **cli:** address the reviews of the Node.js 22.15 floor ([#421](https://github.com/usearazzo/arazzo-toolkit/issues/421)) ([ce4ffb8](https://github.com/usearazzo/arazzo-toolkit/commit/ce4ffb8c5e39af543ade47bfc13028e468e1a10d)), closes [#420](https://github.com/usearazzo/arazzo-toolkit/issues/420) [#84](https://github.com/usearazzo/arazzo-toolkit/issues/84)

## [1.0.1-alpha.43](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.42...v1.0.1-alpha.43) (2026-12-05)

### Features

- require Node.js 22.15 or newer ([#420](https://github.com/usearazzo/arazzo-toolkit/issues/420)) ([56b822d](https://github.com/usearazzo/arazzo-toolkit/commit/56b822d85be338c7b9a2db1633094b56cb8ba10c))

### BREAKING CHANGES

- Node.js 20, 21, 22.0-22.14 and 23 are no longer supported: every package
  requires Node.js 22.15 or newer on the 22 line, or 24 and newer.

## [1.0.1-alpha.42](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.41...v1.0.1-alpha.42) (2026-12-05)

### Features

- **cli:** add the run-workflow command ([#414](https://github.com/usearazzo/arazzo-toolkit/issues/414)) ([84ae92e](https://github.com/usearazzo/arazzo-toolkit/commit/84ae92e72ef825f71114659a57fefbd8c2c8776d)), closes [#84](https://github.com/usearazzo/arazzo-toolkit/issues/84)

## [1.0.1-alpha.41](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.40...v1.0.1-alpha.41) (2026-12-04)

### Features

- **cli:** load JavaScript configuration files ([#412](https://github.com/usearazzo/arazzo-toolkit/issues/412)) ([e21f999](https://github.com/usearazzo/arazzo-toolkit/commit/e21f99948d5f80ea669b0efda6de9ff17c6a3083)), closes [#219](https://github.com/usearazzo/arazzo-toolkit/issues/219)

## [1.0.1-alpha.40](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.39...v1.0.1-alpha.40) (2026-12-04)

### Features

- **runner:** validate workflow inputs against their schema ([#410](https://github.com/usearazzo/arazzo-toolkit/issues/410)) ([aaa6f56](https://github.com/usearazzo/arazzo-toolkit/commit/aaa6f5638a92129c1e9ad7e2ecdc49bec57907ec)), closes [#406](https://github.com/usearazzo/arazzo-toolkit/issues/406) [#97](https://github.com/usearazzo/arazzo-toolkit/issues/97)

## [1.0.1-alpha.39](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.38...v1.0.1-alpha.39) (2026-12-03)

### Features

- **runner:** apply the defaults of a workflow's inputs schema ([#402](https://github.com/usearazzo/arazzo-toolkit/issues/402)) ([23ece2f](https://github.com/usearazzo/arazzo-toolkit/commit/23ece2f7ec9d35dee432ec55439f39af52fa5797)), closes [#97](https://github.com/usearazzo/arazzo-toolkit/issues/97)

## [1.0.1-alpha.38](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.37...v1.0.1-alpha.38) (2026-11-27)

### Bug Fixes

- **runner:** reject a workflow without steps ([#391](https://github.com/usearazzo/arazzo-toolkit/issues/391)) ([ac3927f](https://github.com/usearazzo/arazzo-toolkit/commit/ac3927f1d3a894f348ae95f627e4558078304773)), closes [#338](https://github.com/usearazzo/arazzo-toolkit/issues/338)

## [1.0.1-alpha.37](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.36...v1.0.1-alpha.37) (2026-11-27)

### Bug Fixes

- **runner:** wrap a response body read failure as ClientError ([#390](https://github.com/usearazzo/arazzo-toolkit/issues/390)) ([a203801](https://github.com/usearazzo/arazzo-toolkit/commit/a203801bcbeed381b85e19c39c0d6d3ab62e8e1a)), closes [#389](https://github.com/usearazzo/arazzo-toolkit/issues/389)

## [1.0.1-alpha.36](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.35...v1.0.1-alpha.36) (2026-11-26)

### Bug Fixes

- ship .d.cts declarations for CommonJS consumers ([126cd14](https://github.com/usearazzo/arazzo-toolkit/commit/126cd14d64e5c8fd9090f44ce79322e7d8ae4282)), closes [#373](https://github.com/usearazzo/arazzo-toolkit/issues/373)

## [1.0.1-alpha.35](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.34...v1.0.1-alpha.35) (2026-11-24)

### Features

- **runner:** add observability adapters and OTel instrumentation ([#366](https://github.com/usearazzo/arazzo-toolkit/issues/366)), closes [#85](https://github.com/usearazzo/arazzo-toolkit/issues/85)

### BREAKING CHANGES

- **runner:** event types use colon notation (workflow-start is now
  workflow:start, openapi-operation-request-settled is
  openapi:operation:request:settled, and so on), and the adapter subpaths
  are @usearazzo/runner/observability/logging, /observability/stream and
  /observability/opentelemetry.

## [1.0.1-alpha.34](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.33...v1.0.1-alpha.34) (2026-11-19)

### Features

- **runner:** emit HTTP request events, redact at export ([#356](https://github.com/usearazzo/arazzo-toolkit/issues/356)) ([e872d25](https://github.com/usearazzo/arazzo-toolkit/commit/e872d25bc6af721c25b0cf0aec515ebf4ab785f3)), closes [#85](https://github.com/usearazzo/arazzo-toolkit/issues/85)
- **runner:** emit structured execution events to an observer ([#355](https://github.com/usearazzo/arazzo-toolkit/issues/355)) ([3eacded](https://github.com/usearazzo/arazzo-toolkit/commit/3eacdedf2dd777a404433f69e3747006f48ce877)), closes [#85](https://github.com/usearazzo/arazzo-toolkit/issues/85)
- **runner:** locate events and trace records in their documents ([#362](https://github.com/usearazzo/arazzo-toolkit/issues/362)) ([013c4cb](https://github.com/usearazzo/arazzo-toolkit/commit/013c4cb9d2abb7da3452e44ecf2496007fd9a6b8)), closes [#85](https://github.com/usearazzo/arazzo-toolkit/issues/85)

## [1.0.1-alpha.33](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.32...v1.0.1-alpha.33) (2026-11-16)

### Bug Fixes

- **runner:** resolve $sourceDescriptions targets through acquire ([#354](https://github.com/usearazzo/arazzo-toolkit/issues/354)), closes [#74](https://github.com/usearazzo/arazzo-toolkit/issues/74)

### BREAKING CHANGES

- **runner:** DocumentRegistry.get is removed; use acquire.
  RuntimeExpressionEvaluator.evaluate, interpolate and resolve return
  Promises. So do CriterionEvaluator.evaluate,
  SimpleCriterionEvaluator.evaluate, ActionResolver.resolveOnSuccess and
  resolveOnFailure, the abstract StepParameterResolver.resolve and the
  protected ArazzoValueResolver.resolveValue, the resolve method of
  OpenAPIOperationParameterResolver, WorkflowParameterResolver,
  OutputResolver and RequestBodyResolver, and StepExecutor.evaluateCriteria
  and selectActions. Resolver callbacks and CriterionPredicate may return
  a Promise. A $sourceDescriptions reference whose document cannot be
  loaded rejects with the load error unless it names a Source Description
  field.

## [1.0.1-alpha.32](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.31...v1.0.1-alpha.32) (2026-11-13)

### Bug Fixes

- **runner:** keep a multipart content type that names a boundary ([#353](https://github.com/usearazzo/arazzo-toolkit/issues/353)) ([22b0a56](https://github.com/usearazzo/arazzo-toolkit/commit/22b0a5615d9670acbe19f3614523fe2feec3a29b))

## [1.0.1-alpha.31](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.30...v1.0.1-alpha.31) (2026-11-13)

### Features

- **runner:** key executeOptions by source description name ([#352](https://github.com/usearazzo/arazzo-toolkit/issues/352)) ([77c088b](https://github.com/usearazzo/arazzo-toolkit/commit/77c088b2fab85aaf035687aa56131c55cbe96e8f)), closes [#36](https://github.com/usearazzo/arazzo-toolkit/issues/36)

## [1.0.1-alpha.30](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.29...v1.0.1-alpha.30) (2026-11-13)

### Features

- **runner:** pass request context to request interceptors ([#350](https://github.com/usearazzo/arazzo-toolkit/issues/350)) ([076dea3](https://github.com/usearazzo/arazzo-toolkit/commit/076dea3b38a1cd37fc2111ecbc91420bc4f7eb48)), closes [#36](https://github.com/usearazzo/arazzo-toolkit/issues/36)
- **runner:** pass the source description to request interceptors ([#351](https://github.com/usearazzo/arazzo-toolkit/issues/351)) ([046ccd1](https://github.com/usearazzo/arazzo-toolkit/commit/046ccd1077f60bf50fca5403b96bde8c08d5f52e)), closes [#36](https://github.com/usearazzo/arazzo-toolkit/issues/36)

## [1.0.1-alpha.29](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.28...v1.0.1-alpha.29) (2026-11-11)

### Features

- **runner:** address execute options to a source description ([#346](https://github.com/usearazzo/arazzo-toolkit/issues/346)) ([d5375cd](https://github.com/usearazzo/arazzo-toolkit/commit/d5375cdedab0fcb6d2cf23b5db130fc0656ff498)), closes [#345](https://github.com/usearazzo/arazzo-toolkit/issues/345)

### BREAKING CHANGES

- **runner:** executeOptions passed to ArazzoRunner.execute and
  WorkflowExecutor.execute is keyed by source description name. Replace

## [1.0.1-alpha.28](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.27...v1.0.1-alpha.28) (2026-11-11)

### Features

- **runner:** add reference options for document retrieval ([#343](https://github.com/usearazzo/arazzo-toolkit/issues/343)) ([e26323c](https://github.com/usearazzo/arazzo-toolkit/commit/e26323cafe9a15e89e5e327ce7cee74deefb4cf8)), closes [#310](https://github.com/usearazzo/arazzo-toolkit/issues/310)

## [1.0.1-alpha.27](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.26...v1.0.1-alpha.27) (2026-11-08)

### Bug Fixes

- **runner:** check action parameters before the first request ([#335](https://github.com/usearazzo/arazzo-toolkit/issues/335)) ([39f78a2](https://github.com/usearazzo/arazzo-toolkit/commit/39f78a2bb5f5aaa7f94d7b106a54fe0c879f97b6)), closes [#115](https://github.com/usearazzo/arazzo-toolkit/issues/115)
- **validator:** handle nested Arazzo sources and in on action params ([#336](https://github.com/usearazzo/arazzo-toolkit/issues/336)) ([b984d15](https://github.com/usearazzo/arazzo-toolkit/commit/b984d157ea67e8ffde1951475820af3c73c38bf5)), closes [speclynx/apidom#769](https://github.com/speclynx/apidom/issues/769) [speclynx/api-languageservice#106](https://github.com/speclynx/api-languageservice/issues/106) [#197](https://github.com/usearazzo/arazzo-toolkit/issues/197) [#115](https://github.com/usearazzo/arazzo-toolkit/issues/115)

### Features

- **runner:** pass action parameters to referenced workflows ([#334](https://github.com/usearazzo/arazzo-toolkit/issues/334)) ([a65eb68](https://github.com/usearazzo/arazzo-toolkit/commit/a65eb68166575fed1a20c8c69f410556ff896dcc)), closes [speclynx/apidom#751](https://github.com/speclynx/apidom/issues/751) [#115](https://github.com/usearazzo/arazzo-toolkit/issues/115) [#62](https://github.com/usearazzo/arazzo-toolkit/issues/62)

### BREAKING CHANGES

- **runner:** StepExecutionResult gains a required `actionContext`
  field, so a StepExecutionResult built outside StepExecutor.execute (a
  stub or an override returning the previous shape) no longer type-checks
  until it supplies one.

## [1.0.1-alpha.26](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.25...v1.0.1-alpha.26) (2026-11-05)

### Bug Fixes

- **runner:** resolve duplicate workflow and operation ids first-wins ([#324](https://github.com/usearazzo/arazzo-toolkit/issues/324)) ([0f5072c](https://github.com/usearazzo/arazzo-toolkit/commit/0f5072c8c60f4d9b030c58f409675f0c2e677762)), closes [#322](https://github.com/usearazzo/arazzo-toolkit/issues/322)

## [1.0.1-alpha.25](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.24...v1.0.1-alpha.25) (2026-11-04)

### Features

- **runner:** list the workflows of an Arazzo document ([#321](https://github.com/usearazzo/arazzo-toolkit/issues/321)) ([93a2fc9](https://github.com/usearazzo/arazzo-toolkit/commit/93a2fc9738d095fab25bb5ba7afffe791ed4eb20)), closes [#83](https://github.com/usearazzo/arazzo-toolkit/issues/83)

## [1.0.1-alpha.24](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.23...v1.0.1-alpha.24) (2026-11-04)

### Features

- **runner:** type error reasons as static fields on error classes ([#320](https://github.com/usearazzo/arazzo-toolkit/issues/320)) ([3cdec78](https://github.com/usearazzo/arazzo-toolkit/commit/3cdec783d6fa9e54d83c3d9696ef1da1d6405bb5)), closes [#319](https://github.com/usearazzo/arazzo-toolkit/issues/319) [#78](https://github.com/usearazzo/arazzo-toolkit/issues/78)

### BREAKING CHANGES

- **runner:** CriterionErrorReason is now a type-only export; use the
  CriterionError statics (CriterionError.InvalidRegex) instead of the
  CriterionErrorReason object. The reason of ExecutionError, ResolverError
  and RuntimeExpressionError is typed as a union of its reasons instead of
  string, and their constructors reject reasons the class does not list.

## [1.0.1-alpha.23](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.22...v1.0.1-alpha.23) (2026-11-04)

### Bug Fixes

- **runner:** align operation reference errors and name the workflow ([#318](https://github.com/usearazzo/arazzo-toolkit/issues/318)) ([308e386](https://github.com/usearazzo/arazzo-toolkit/commit/308e3860074d145983410c4d891471147bb2c3a7)), closes [#317](https://github.com/usearazzo/arazzo-toolkit/issues/317)

## [1.0.1-alpha.22](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.21...v1.0.1-alpha.22) (2026-11-04)

### Bug Fixes

- **runner:** attribute workflow-not-found to the referencing step ([#316](https://github.com/usearazzo/arazzo-toolkit/issues/316)) ([fe4340f](https://github.com/usearazzo/arazzo-toolkit/commit/fe4340f91a7dfda63fac59a94c96f463111185ef)), closes [#resolveWorkflow](https://github.com/usearazzo/arazzo-toolkit/issues/resolveWorkflow) [#dependencyRefs](https://github.com/usearazzo/arazzo-toolkit/issues/dependencyRefs) [#runReferencedWorkflow](https://github.com/usearazzo/arazzo-toolkit/issues/runReferencedWorkflow) [#resolveWorkflow](https://github.com/usearazzo/arazzo-toolkit/issues/resolveWorkflow) [#77](https://github.com/usearazzo/arazzo-toolkit/issues/77)

## [1.0.1-alpha.21](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.20...v1.0.1-alpha.21) (2026-11-03)

### Features

- **runner:** record criterion outcomes in step run records ([#302](https://github.com/usearazzo/arazzo-toolkit/issues/302)) ([513516b](https://github.com/usearazzo/arazzo-toolkit/commit/513516b80fc7edecae2d3fce74a53e000a494982)), closes [#231](https://github.com/usearazzo/arazzo-toolkit/issues/231)

### BREAKING CHANGES

- **runner:** CriterionEvaluator.evaluate returns a CriterionOutcome
  ({ met, error? }) instead of a boolean. StepExecutor.evaluateCriteria
  returns CriterionEvaluationRecord[] instead of a boolean, and
  StepExecutor.selectActions returns { matchedActions, actionCriteria }
  instead of the action list. CriterionPredicate gains a second `action`
  argument and is called for every criterion of an action. StepRunRecord
  and StepExecutionResult gain required `successCriteria` and
  `actionCriteria` fields. Any error a criterion throws other than an
  unevaluable condition, such as a malformed criterion, now aborts the run
  even after an earlier unmet criterion.

## [1.0.1-alpha.20](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.19...v1.0.1-alpha.20) (2026-11-01)

### Bug Fixes

- **runner:** fail a criterion that cannot be evaluated ([#301](https://github.com/usearazzo/arazzo-toolkit/issues/301)) ([efd7de6](https://github.com/usearazzo/arazzo-toolkit/commit/efd7de612de65bce741e88353c5f7a7cca5279de)), closes [#231](https://github.com/usearazzo/arazzo-toolkit/issues/231) [#120](https://github.com/usearazzo/arazzo-toolkit/issues/120) [#231](https://github.com/usearazzo/arazzo-toolkit/issues/231)

### BREAKING CHANGES

- **runner:** XPathCriterionEvaluator reports a non-XML context with
  reason invalid-xpath-context instead of invalid-context, and
  CriterionError.reason is typed as CriterionErrorReason instead of string.

## [1.0.1-alpha.19](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.18...v1.0.1-alpha.19) (2026-10-31)

### Bug Fixes

- **validator:** accept in: querystring in Arazzo 1.1.0 documents ([#299](https://github.com/usearazzo/arazzo-toolkit/issues/299)) ([4d26bbb](https://github.com/usearazzo/arazzo-toolkit/commit/4d26bbb3fd9c08c1345c51d4d6aae99f4e359f28)), closes [speclynx/api-languageservice#97](https://github.com/speclynx/api-languageservice/issues/97) [#281](https://github.com/usearazzo/arazzo-toolkit/issues/281)

## [1.0.1-alpha.18](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.17...v1.0.1-alpha.18) (2026-10-30)

### Bug Fixes

- **runner:** wrap document load failures in DocumentLoadError ([#296](https://github.com/usearazzo/arazzo-toolkit/issues/296)) ([ad2307d](https://github.com/usearazzo/arazzo-toolkit/commit/ad2307debcebf05006f1b925fddeca9f138912ea)), closes [#272](https://github.com/usearazzo/arazzo-toolkit/issues/272)

## [1.0.1-alpha.17](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.16...v1.0.1-alpha.17) (2026-10-29)

### Bug Fixes

- **runner:** reject a querystring name shaped like a location key ([#292](https://github.com/usearazzo/arazzo-toolkit/issues/292)) ([de44f5e](https://github.com/usearazzo/arazzo-toolkit/commit/de44f5e4c65b225cb3c6caad9887d5b51fcd02b8)), closes [#280](https://github.com/usearazzo/arazzo-toolkit/issues/280)

## [1.0.1-alpha.16](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.15...v1.0.1-alpha.16) (2026-10-28)

### Bug Fixes

- **runner:** merge workflow default actions into steps by name ([#288](https://github.com/usearazzo/arazzo-toolkit/issues/288)) ([8ee0ba3](https://github.com/usearazzo/arazzo-toolkit/commit/8ee0ba387c475fef329c7d094e10ed3b2b0753c1)), closes [#117](https://github.com/usearazzo/arazzo-toolkit/issues/117)

## [1.0.1-alpha.15](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.14...v1.0.1-alpha.15) (2026-10-28)

### Bug Fixes

- **runner:** reject an unreadable successCriteria before any request ([#284](https://github.com/usearazzo/arazzo-toolkit/issues/284)) ([11662f5](https://github.com/usearazzo/arazzo-toolkit/commit/11662f5e603909e356e95f0daa85a7e245667920)), closes [#127](https://github.com/usearazzo/arazzo-toolkit/issues/127)

## [1.0.1-alpha.14](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.13...v1.0.1-alpha.14) (2026-10-27)

### Bug Fixes

- **runner:** reject a parameter location outside the defined set ([#283](https://github.com/usearazzo/arazzo-toolkit/issues/283)) ([250f6bf](https://github.com/usearazzo/arazzo-toolkit/commit/250f6bf6a23bbb8b2f305480dc3d728d419e3017)), closes [#126](https://github.com/usearazzo/arazzo-toolkit/issues/126)

## [1.0.1-alpha.13](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.12...v1.0.1-alpha.13) (2026-10-27)

### Bug Fixes

- **runner:** send step parameters the operation does not declare ([#279](https://github.com/usearazzo/arazzo-toolkit/issues/279)) ([5bcb78f](https://github.com/usearazzo/arazzo-toolkit/commit/5bcb78f594bc0a53f8f3288d9b9c0ff0001219f7)), closes [#273](https://github.com/usearazzo/arazzo-toolkit/issues/273)

## [1.0.1-alpha.12](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.11...v1.0.1-alpha.12) (2026-10-27)

### Bug Fixes

- **runner:** read the response body via text(), blob() and bytes() ([#278](https://github.com/usearazzo/arazzo-toolkit/issues/278)) ([c6f0250](https://github.com/usearazzo/arazzo-toolkit/commit/c6f0250ba89a44c44202b16849ccad820d0da482)), closes [#264](https://github.com/usearazzo/arazzo-toolkit/issues/264)

### BREAKING CHANGES

- **runner:** the OpenAPIOperationResponse.text field is replaced by
  the text(), blob() and bytes() methods, and the constructor takes the
  body as content instead of text.

## [1.0.1-alpha.11](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.10...v1.0.1-alpha.11) (2026-10-25)

### Features

- **runner:** add ArazzoRunner entry facade ([#271](https://github.com/usearazzo/arazzo-toolkit/issues/271)) ([3d88c2a](https://github.com/usearazzo/arazzo-toolkit/commit/3d88c2a09c797b73f44c1ba00030ddcded987695))

## [1.0.1-alpha.10](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.9...v1.0.1-alpha.10) (2026-10-23)

### Bug Fixes

- **runner:** match declared media types carrying parameters ([#265](https://github.com/usearazzo/arazzo-toolkit/issues/265)) ([54c597f](https://github.com/usearazzo/arazzo-toolkit/commit/54c597f41736a583a08a4844afd1ca58a62e3895)), closes [#260](https://github.com/usearazzo/arazzo-toolkit/issues/260)

## [1.0.1-alpha.9](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.8...v1.0.1-alpha.9) (2026-10-22)

### Bug Fixes

- **release:** publish serially with a longer sigstore timeout ([ea02ce2](https://github.com/usearazzo/arazzo-toolkit/commit/ea02ce2e69871b5580c86f50aacb20cf45746a04))

## [1.0.1-alpha.8](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.7...v1.0.1-alpha.8) (2026-10-22)

### Bug Fixes

- **runner:** emit CommonJS build of vendored swagger-client ([#255](https://github.com/usearazzo/arazzo-toolkit/issues/255)) ([b4009c2](https://github.com/usearazzo/arazzo-toolkit/commit/b4009c2cda888f11c2dca9606cbc313f1150fff0)), closes [#234](https://github.com/usearazzo/arazzo-toolkit/issues/234)
- **runner:** evaluate runtime expressions in request payloads ([#227](https://github.com/usearazzo/arazzo-toolkit/issues/227)) ([38b7eb0](https://github.com/usearazzo/arazzo-toolkit/commit/38b7eb0036014994180ac35ba0e832d971f73ea1)), closes [#129](https://github.com/usearazzo/arazzo-toolkit/issues/129)
- **runner:** keep response header values as sent ([#259](https://github.com/usearazzo/arazzo-toolkit/issues/259)) ([a8f258e](https://github.com/usearazzo/arazzo-toolkit/commit/a8f258e851772b746804aa3c62a8c7ab0b2429f0)), closes [#258](https://github.com/usearazzo/arazzo-toolkit/issues/258)
- **runner:** keep SpecLynx ApiDOM external in swagger-client bundle ([#257](https://github.com/usearazzo/arazzo-toolkit/issues/257)) ([8c39d12](https://github.com/usearazzo/arazzo-toolkit/commit/8c39d12e692a896ef9038ab67b76787283844c07))
- utilize latest SpecLynx brekaing releases ([32fae0e](https://github.com/usearazzo/arazzo-toolkit/commit/32fae0e73495ea81d0024b42dcd992cb9c34713d))

### Features

- **runner:** export SourceDescriptionsLocatorNormalizer ([9387076](https://github.com/usearazzo/arazzo-toolkit/commit/9387076238df3f89767a8b65c92e5d59443e351d))
- **runner:** run petstore workflows e2e and publish the runner ([#233](https://github.com/usearazzo/arazzo-toolkit/issues/233)) ([aaf9cbc](https://github.com/usearazzo/arazzo-toolkit/commit/aaf9cbc50f328a99b32665fdfff6755588a20260)), closes [#79](https://github.com/usearazzo/arazzo-toolkit/issues/79)
- **runner:** treat a called workflow as its step's result ([#230](https://github.com/usearazzo/arazzo-toolkit/issues/230)) ([05d996b](https://github.com/usearazzo/arazzo-toolkit/commit/05d996b54505f33b7e652e2bc4e2ebb4d2f7e600)), closes [#228](https://github.com/usearazzo/arazzo-toolkit/issues/228)

## [1.0.1-alpha.7](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.6...v1.0.1-alpha.7) (2026-10-10)

### Features

- **cli:** add @usearazzo/cli package with validate command ([#220](https://github.com/usearazzo/arazzo-toolkit/issues/220)) ([b9fb613](https://github.com/usearazzo/arazzo-toolkit/commit/b9fb6131b6005a4bb49afbe3314466604465f836)), closes [#84](https://github.com/usearazzo/arazzo-toolkit/issues/84)
- publish @usearazzo/cli via trusted publishing ([f28900a](https://github.com/usearazzo/arazzo-toolkit/commit/f28900a9f117577bc373e72a3fb28640ed2ada31))

## [1.0.1-alpha.6](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.5...v1.0.1-alpha.6) (2026-10-04)

### Bug Fixes

- **validator:** check Arazzo 1.1.0 documents against JSON Schema ([#202](https://github.com/usearazzo/arazzo-toolkit/issues/202)) ([eb86d9c](https://github.com/usearazzo/arazzo-toolkit/commit/eb86d9c4fb6cd5369c333c2a3ae9a84057b18477))
- **validator:** install the workspace parser, not alpha.2 ([#203](https://github.com/usearazzo/arazzo-toolkit/issues/203)) ([11f205a](https://github.com/usearazzo/arazzo-toolkit/commit/11f205a1d9a7150a7511e07caf7fdabc910a68e2)), closes [#201](https://github.com/usearazzo/arazzo-toolkit/issues/201)

### Features

- release @userazzo/validator using trusted publishing ([ac614d0](https://github.com/usearazzo/arazzo-toolkit/commit/ac614d04c6c6d0c7a3824d5b70ff8d1540713ee9))
- **validator:** align validator with parser and resolver ([#201](https://github.com/usearazzo/arazzo-toolkit/issues/201)) ([2f44d9a](https://github.com/usearazzo/arazzo-toolkit/commit/2f44d9a04ab2ca55dbe5bc3177733151e46e38ea)), closes [#197](https://github.com/usearazzo/arazzo-toolkit/issues/197) [usearazzo/website#28](https://github.com/usearazzo/website/issues/28)

## [1.0.1-alpha.5](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.4...v1.0.1-alpha.5) (2026-09-24)

### Bug Fixes

- **docs:** add documentation section to parser and resolver READMEs ([#184](https://github.com/usearazzo/arazzo-toolkit/issues/184)) ([f3a7f89](https://github.com/usearazzo/arazzo-toolkit/commit/f3a7f89900c5a002116c91c0c628ca120dc4f97a))

## [1.0.1-alpha.4](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.3...v1.0.1-alpha.4) (2026-09-19)

### Features

- release @usearazzo/resolver ([fa1952a](https://github.com/usearazzo/arazzo-toolkit/commit/fa1952a42f94c5b199883750809afca65480f43f))

## [1.0.1-alpha.3](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.2...v1.0.1-alpha.3) (2026-09-19)

### Bug Fixes

- **resolver:** bump apidom to 5.2.5 to rebase bundled schema $ref ([#167](https://github.com/usearazzo/arazzo-toolkit/issues/167)) ([189bdf5](https://github.com/usearazzo/arazzo-toolkit/commit/189bdf512ed74f6bc80e3fc4dc1f2b83049688e8)), closes [#158](https://github.com/usearazzo/arazzo-toolkit/issues/158)

### Features

- release @usearazzo/resolver ([#171](https://github.com/usearazzo/arazzo-toolkit/issues/171)) ([7fe7597](https://github.com/usearazzo/arazzo-toolkit/commit/7fe759757436416562c47d1d7f7dd6b26d945b05))
- **resolver:** add resolve and bundle and publish the package ([#157](https://github.com/usearazzo/arazzo-toolkit/issues/157)) ([eb84108](https://github.com/usearazzo/arazzo-toolkit/commit/eb8410866bac5569a86eebeda863d9a1feed6c87))

## [1.0.1-alpha.2](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.1...v1.0.1-alpha.2) (2026-09-08)

### Bug Fixes

- **parser:** resolve relative file paths against working directory ([#148](https://github.com/usearazzo/arazzo-toolkit/issues/148)) ([41b5b22](https://github.com/usearazzo/arazzo-toolkit/commit/41b5b22ff1940b13b5c6419ac8787c1d722483b2)), closes [#147](https://github.com/usearazzo/arazzo-toolkit/issues/147)

## 1.0.1-alpha.1 (2026-09-08)

- refactor(validator)!: remove CLI layer and fix URI resolution (#11) ([76f8556](https://github.com/usearazzo/arazzo-toolkit/commit/76f8556bbece403c38dc8f68e020ab359fee563c)), closes [#11](https://github.com/usearazzo/arazzo-toolkit/issues/11)

### Bug Fixes

- **parser:** distinguish shared source descriptions from cycles ([#142](https://github.com/usearazzo/arazzo-toolkit/issues/142)) ([8c5bc7d](https://github.com/usearazzo/arazzo-toolkit/commit/8c5bc7d82181f90a11a4168bfd4ce8070c007439)), closes [#139](https://github.com/usearazzo/arazzo-toolkit/issues/139)
- **parser:** make README shorter and more appealing ([0f650c1](https://github.com/usearazzo/arazzo-toolkit/commit/0f650c1c906372492cf313d40ab7eec2a1c379ab))
- **parser:** scope MemoryResolver to the exact URI it serves ([#136](https://github.com/usearazzo/arazzo-toolkit/issues/136)) ([3bbf8e1](https://github.com/usearazzo/arazzo-toolkit/commit/3bbf8e1919890828fff286d77a6b2e5186b84b15)), closes [#135](https://github.com/usearazzo/arazzo-toolkit/issues/135)
- **runner:** attribute a thrown ResolverError to the step or workflow it came from ([#57](https://github.com/usearazzo/arazzo-toolkit/issues/57)) ([faa66b4](https://github.com/usearazzo/arazzo-toolkit/commit/faa66b44ba54956f92b0ec7a6ae468915a925c72)), closes [#55](https://github.com/usearazzo/arazzo-toolkit/issues/55)
- **runner:** deliver step parameters by their (name, in) identity ([#42](https://github.com/usearazzo/arazzo-toolkit/issues/42)) ([c45d5d2](https://github.com/usearazzo/arazzo-toolkit/commit/c45d5d29798c585ec816b5c8eac8b4bd8dc31c70)), closes [#41](https://github.com/usearazzo/arazzo-toolkit/issues/41)
- **runner:** guard a scalar requestBody from silently sending no body ([#56](https://github.com/usearazzo/arazzo-toolkit/issues/56)) ([8bcae12](https://github.com/usearazzo/arazzo-toolkit/commit/8bcae129c75b5e4ee3e4769c3d442efa2ff3116a)), closes [#51](https://github.com/usearazzo/arazzo-toolkit/issues/51) [#52](https://github.com/usearazzo/arazzo-toolkit/issues/52)
- **runner:** report a malformed list as a typed error ([#51](https://github.com/usearazzo/arazzo-toolkit/issues/51)) ([91bb622](https://github.com/usearazzo/arazzo-toolkit/commit/91bb622fac5c7ad8bcb5c2909f74c4b461467b1f)), closes [#50](https://github.com/usearazzo/arazzo-toolkit/issues/50)
- **runner:** throw on a malformed onSuccess/onFailure or criteria entry ([#59](https://github.com/usearazzo/arazzo-toolkit/issues/59)) ([0e6999b](https://github.com/usearazzo/arazzo-toolkit/commit/0e6999b06cdd6138da92a812b0441231a49769c4)), closes [#criteriaMet](https://github.com/usearazzo/arazzo-toolkit/issues/criteriaMet) [#51](https://github.com/usearazzo/arazzo-toolkit/issues/51) [#54](https://github.com/usearazzo/arazzo-toolkit/issues/54)
- **runner:** validate workflow outputs shape before running prerequisites or steps ([#53](https://github.com/usearazzo/arazzo-toolkit/issues/53)) ([#61](https://github.com/usearazzo/arazzo-toolkit/issues/61)) ([5d97188](https://github.com/usearazzo/arazzo-toolkit/commit/5d971888e626188a6fe15512c89adc900b69d9ac))

### Features

- **parser:** add runtime expression and criterion condition parsing ([#130](https://github.com/usearazzo/arazzo-toolkit/issues/130)) ([9f1a239](https://github.com/usearazzo/arazzo-toolkit/commit/9f1a239de4dd74d55795a5142525860142429eaf)), closes [#99](https://github.com/usearazzo/arazzo-toolkit/issues/99)
- **parser:** export ParseError from package entry point ([#141](https://github.com/usearazzo/arazzo-toolkit/issues/141)) ([177fb0f](https://github.com/usearazzo/arazzo-toolkit/commit/177fb0f143600a7ae2edd5349e27c2c292945d54)), closes [#140](https://github.com/usearazzo/arazzo-toolkit/issues/140)
- **parser:** honor resolve.baseURI for object and inline input ([#138](https://github.com/usearazzo/arazzo-toolkit/issues/138)) ([4dcd5d6](https://github.com/usearazzo/arazzo-toolkit/commit/4dcd5d6512f4b099e2ec3321d2b72948372ae55e)), closes [#137](https://github.com/usearazzo/arazzo-toolkit/issues/137)
- **runner:** cancel a run through an AbortSignal ([#38](https://github.com/usearazzo/arazzo-toolkit/issues/38)) ([f0c06e7](https://github.com/usearazzo/arazzo-toolkit/commit/f0c06e73900a7c820ed55efb0edea54ec0509c58)), closes [#28](https://github.com/usearazzo/arazzo-toolkit/issues/28)
- **runner:** execute a retry action's stepId/workflowId reference before each retry attempt ([#63](https://github.com/usearazzo/arazzo-toolkit/issues/63)) ([e52aee5](https://github.com/usearazzo/arazzo-toolkit/commit/e52aee5b4a7eb08db44ba6f483da9b8a4545e015)), closes [#run](https://github.com/usearazzo/arazzo-toolkit/issues/run) [#62](https://github.com/usearazzo/arazzo-toolkit/issues/62) [#chargedAttempt](https://github.com/usearazzo/arazzo-toolkit/issues/chargedAttempt) [#62](https://github.com/usearazzo/arazzo-toolkit/issues/62)
- **runner:** inherit workflow-level parameters into steps ([#40](https://github.com/usearazzo/arazzo-toolkit/issues/40)) ([c63674e](https://github.com/usearazzo/arazzo-toolkit/commit/c63674e3f7da7773889d6b911d23a432f92127b1)), closes [#39](https://github.com/usearazzo/arazzo-toolkit/issues/39)
- **runner:** resolve workflow step references in runtime expressions ([#105](https://github.com/usearazzo/arazzo-toolkit/issues/105)) ([2d666fa](https://github.com/usearazzo/arazzo-toolkit/commit/2d666faf2b7e9b1dd06da0ffe0263013a086322c)), closes [#104](https://github.com/usearazzo/arazzo-toolkit/issues/104)
- **runner:** run sub-workflow steps and dependsOn workflows ([#37](https://github.com/usearazzo/arazzo-toolkit/issues/37)) ([940ca9c](https://github.com/usearazzo/arazzo-toolkit/commit/940ca9cd30faea1e296956974182b45fa479c90e))
- **runner:** support cross-document workflowId references ([#73](https://github.com/usearazzo/arazzo-toolkit/issues/73)) ([562cafb](https://github.com/usearazzo/arazzo-toolkit/commit/562cafb47801abb2274df258d5ecf3055c5caa5d)), closes [uri#id](https://github.com/uri/issues/id) [#64](https://github.com/usearazzo/arazzo-toolkit/issues/64)
- **runner:** support step-level goto to a workflowId as a one-way transfer ([#66](https://github.com/usearazzo/arazzo-toolkit/issues/66)) ([21d5b24](https://github.com/usearazzo/arazzo-toolkit/commit/21d5b24b2484d5c6976eaa2c46e650f177149931))

### BREAKING CHANGES

- the arazzo-validator binary is no longer published.
  Use the programmatic API (validateURI/validate) instead.
