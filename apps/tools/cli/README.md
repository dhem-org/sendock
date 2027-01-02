# @sendock/cli

Sendock email CLI with Compose diagnostics and webhook verification. Local preview, **not published**. Install a trusted archive with Node.js 24 and npm in a separate directory:

```sh
npm install --ignore-scripts /absolute/path/sendock-cli-0.1.0.tgz
./node_modules/.bin/sendock --help
```

Run `sendock config` to check settings without contacting the API. Inject SENDOCK_API_KEY via the environment only. Send, webhook test and `marketing change` are real operations. Pipe JSON into `marketing query` or `marketing change` via stdin; protect full `--json` output as sensitive data. The bundled Node SDK's MIT notice is in SDK-LICENSE.

See [setup and troubleshooting](https://sendock.dhem.io/docs/cli/). MIT (see LICENSE). Not published.
