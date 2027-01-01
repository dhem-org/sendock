# @sendock/backend

Native Sendock backend, not the `sendock` HTTP client. Install the generated tarball, not this build directory. Import `createSendock` from `@sendock/backend`, `postgresDatabase` and `migrateDatabase` from `@sendock/backend/database`, and `expressAdapter` from `@sendock/backend/express`. Run migrations separately before starting HTTP or workers. Only SES requires the optional AWS peers.

[Embedding and lifecycle](https://github.com/dhem-org/sendock/blob/main/docs/embedding.md) · [Source](https://github.com/dhem-org/sendock) · [Licensing](https://github.com/dhem-org/sendock/blob/main/docs/licensing.md)

AGPL-3.0-only. No proprietary rights granted by this archive. Obtain separate permission before relying on alternative terms. Distributors must provide matching Corresponding Source under the license; a link to the latest branch alone is not sufficient.
