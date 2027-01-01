# Sendock SDKs (MIT)

[Node.js and Bun](node/README.md) · [Python](python/README.md)

Only the public docs/openapi.json feeds the generator. Do not import platform packages or copy platform source. Generated methods use operation IDs and typed request, response and query shapes. Validation of format, bounds and business rules remains server-side.

## Contract gaps

The server URL is relative (/v1); there is no default host. The spec names Standard Webhooks v1 but does not describe secret encoding, overlap or the 300-second clock window. The header schema does not describe idempotency scope, retention or equivalence. Use the [webhook](../docs/webhooks.md) and [delivery](../docs/delivery.md) guides for these semantics. Retry policy and timeouts are SDK choices, not server guarantees.

## Regenerate and verify

From the root with Bun, Node.js and an active Python 3.13 virtual environment:

```sh
bun install --frozen-lockfile
python -m pip install ruff==0.17.8 build mypy
python sdk/generate.py
bun run --cwd sdk/node build
bun run --cwd sdk/node typecheck
bun run --cwd sdk/node test
bun test sdk/node/tests
(cd sdk/node && npm pack --dry-run)
cd sdk/python
python -m build
python -m pip install dist/*.whl
mypy src examples tests
python -m unittest discover -s tests
```

Tests use mock transports and the synthetic shared webhook.json vector, not live credentials. Review both generated files after contract changes. No publish step.
