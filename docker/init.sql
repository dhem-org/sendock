-- Executed by the official postgres image only when initializing a new volume.
-- The application can create its own schema, not roles or databases.
\getenv password SENDOCK_DB_PASSWORD
CREATE ROLE sendock LOGIN PASSWORD :'password';
GRANT CREATE ON DATABASE sendock TO sendock;
