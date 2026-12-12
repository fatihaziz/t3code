import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS usage_imports (
    source TEXT NOT NULL,
    source_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    upstream TEXT NOT NULL,
    timestamp_ms INTEGER NOT NULL,
    tokens INTEGER NOT NULL,
    record TEXT NOT NULL,
    PRIMARY KEY (source, source_id)
  ) WITHOUT ROWID`;
  yield* sql`CREATE INDEX IF NOT EXISTS usage_imports_time ON usage_imports(timestamp_ms)`;
  yield* sql`CREATE TABLE IF NOT EXISTS usage_import_scan (
    source TEXT NOT NULL,
    file_key TEXT NOT NULL,
    signature TEXT NOT NULL,
    position TEXT NOT NULL,
    PRIMARY KEY (source, file_key)
  ) WITHOUT ROWID`;
});
