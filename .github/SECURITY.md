# Security Policy

If you believe you've found an exploitable security issue in Arazzo Toolkit,
**please don't create a public issue**.

## Supported versions

This is the list of versions of Arazzo Toolkit which are
currently being supported with security updates.

| Version       | Supported          | Notes                                                    |
|---------------|--------------------|----------------------------------------------------------|
| 1.0.x-alpha.* | :white_check_mark: | Current pre-release channel; fixes land in the next alpha |

The policy covers every published package: `@usearazzo/parser`, `@usearazzo/resolver`,
`@usearazzo/validator`, `@usearazzo/runner`, and `@usearazzo/cli`.

## Reporting a vulnerability

To report a vulnerability, please send an email with the details to [info@usearazzo.com](mailto:info@usearazzo.com).

We'll acknowledge receipt of your report ASAP, and set expectations on how we plan to handle it.

## Supply chain

Every release is built, published, and signed by GitHub Actions through npm trusted
publishing, with no npm token. Each package ships with Sigstore-signed provenance at
SLSA v1 Build Level 3 and a Sigstore-signed attestation of its SPDX SBOM.

What ships with a release and how to verify it is documented in one place:
[Security and Supply Chain](https://usearazzo.com/security/).
