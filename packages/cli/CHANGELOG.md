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

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.54](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.53...v1.0.1-alpha.54) (2026-12-29)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.53](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.52...v1.0.1-alpha.53) (2026-12-29)

**Note:** Version bump only for package @usearazzo/cli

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

**Note:** Version bump only for package @usearazzo/cli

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

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.45](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.44...v1.0.1-alpha.45) (2026-12-07)

**Note:** Version bump only for package @usearazzo/cli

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

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.39](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.38...v1.0.1-alpha.39) (2026-12-03)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.38](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.37...v1.0.1-alpha.38) (2026-11-27)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.37](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.36...v1.0.1-alpha.37) (2026-11-27)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.36](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.35...v1.0.1-alpha.36) (2026-11-26)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.35](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.34...v1.0.1-alpha.35) (2026-11-24)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.34](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.33...v1.0.1-alpha.34) (2026-11-19)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.33](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.32...v1.0.1-alpha.33) (2026-11-16)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.32](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.31...v1.0.1-alpha.32) (2026-11-13)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.31](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.30...v1.0.1-alpha.31) (2026-11-13)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.30](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.29...v1.0.1-alpha.30) (2026-11-13)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.29](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.28...v1.0.1-alpha.29) (2026-11-11)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.28](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.27...v1.0.1-alpha.28) (2026-11-11)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.27](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.26...v1.0.1-alpha.27) (2026-11-08)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.26](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.25...v1.0.1-alpha.26) (2026-11-05)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.25](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.24...v1.0.1-alpha.25) (2026-11-04)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.24](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.23...v1.0.1-alpha.24) (2026-11-04)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.23](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.22...v1.0.1-alpha.23) (2026-11-04)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.22](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.21...v1.0.1-alpha.22) (2026-11-04)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.21](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.20...v1.0.1-alpha.21) (2026-11-03)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.20](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.19...v1.0.1-alpha.20) (2026-11-01)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.19](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.18...v1.0.1-alpha.19) (2026-10-31)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.18](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.17...v1.0.1-alpha.18) (2026-10-30)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.17](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.16...v1.0.1-alpha.17) (2026-10-29)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.16](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.15...v1.0.1-alpha.16) (2026-10-28)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.15](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.14...v1.0.1-alpha.15) (2026-10-28)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.14](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.13...v1.0.1-alpha.14) (2026-10-27)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.13](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.12...v1.0.1-alpha.13) (2026-10-27)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.12](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.11...v1.0.1-alpha.12) (2026-10-27)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.11](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.10...v1.0.1-alpha.11) (2026-10-25)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.10](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.9...v1.0.1-alpha.10) (2026-10-23)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.9](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.8...v1.0.1-alpha.9) (2026-10-22)

### Bug Fixes

- **release:** publish serially with a longer sigstore timeout ([ea02ce2](https://github.com/usearazzo/arazzo-toolkit/commit/ea02ce2e69871b5580c86f50aacb20cf45746a04))

## [1.0.1-alpha.8](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.7...v1.0.1-alpha.8) (2026-10-22)

**Note:** Version bump only for package @usearazzo/cli

## [1.0.1-alpha.7](https://github.com/usearazzo/arazzo-toolkit/compare/v1.0.1-alpha.6...v1.0.1-alpha.7) (2026-10-10)

### Features

- **cli:** add @usearazzo/cli package with validate command ([#220](https://github.com/usearazzo/arazzo-toolkit/issues/220)) ([b9fb613](https://github.com/usearazzo/arazzo-toolkit/commit/b9fb6131b6005a4bb49afbe3314466604465f836)), closes [#84](https://github.com/usearazzo/arazzo-toolkit/issues/84)
