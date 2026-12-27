# Checking the documentation with Vale

The `Lint` GitHub Actions workflow (`.github/workflows/lint.yml`) checks the
spelling and style of the documentation with [Vale](https://vale.sh). The
settings are in `.vale.ini`.

To run the same check locally, [install Vale](https://vale.sh/docs/install) and
run these commands in the root directory of the repository:

```sh
vale sync
vale docs README.md developer_docs
```

`vale sync` downloads the styles to `.github/styles`. Run it the first time, and
again when CI reports a problem that you don't see locally.

CI also fails on warnings and suggestions, but the local command only fails on
errors. So check that the output has no warnings or suggestions either.

Use the same version of Vale as in `lint.yml`; `vale --version` shows your
version.

## Unknown words

If Vale reports a correct word as a spelling error, add it to
`.github/styles/config/vocabularies/Base/accept.txt`.
