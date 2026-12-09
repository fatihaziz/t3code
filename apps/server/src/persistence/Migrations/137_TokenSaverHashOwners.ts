import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS token_saver_hash_owners (
    session_id TEXT NOT NULL,
    hash TEXT NOT NULL CHECK(length(hash) = 24 AND hash NOT GLOB '*[^0-9a-f]*'),
    occurrence_id TEXT NOT NULL,
    original_tokens INTEGER NOT NULL CHECK(original_tokens >= 0),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (session_id, hash)
  ) STRICT`;
  yield* sql`CREATE INDEX IF NOT EXISTS idx_token_saver_hash_owners_hash
    ON token_saver_hash_owners(hash)`;
});
