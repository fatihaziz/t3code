import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS usage_account_epochs (
      scope_target_key TEXT PRIMARY KEY,
      epoch_id TEXT NOT NULL,
      identity_fingerprint TEXT,
      last_auth_status TEXT,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS usage_quota_cycles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_kind TEXT NOT NULL,
      scope_target_key TEXT NOT NULL,
      account_scope_key TEXT NOT NULL,
      driver TEXT NOT NULL,
      window_id TEXT NOT NULL,
      window_kind TEXT NOT NULL,
      window_label TEXT NOT NULL,
      resets_at TEXT,
      window_duration_mins INTEGER,
      started_at TEXT NOT NULL,
      closed_at TEXT,
      peak_used_percent REAL NOT NULL,
      last_used_percent REAL NOT NULL,
      last_observed_at TEXT NOT NULL,
      sample_count INTEGER NOT NULL,
      completeness TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS usage_quota_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      environment_id TEXT,
      source_kind TEXT NOT NULL,
      scope_target_key TEXT NOT NULL,
      account_scope_key TEXT NOT NULL,
      driver TEXT NOT NULL,
      window_id TEXT NOT NULL,
      window_kind TEXT NOT NULL,
      window_label TEXT NOT NULL,
      used_percent REAL NOT NULL,
      resets_at TEXT,
      window_duration_mins INTEGER,
      observed_at TEXT NOT NULL,
      cycle_id INTEGER NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS usage_quota_cycles_open_idx
    ON usage_quota_cycles (scope_target_key, account_scope_key, window_id)
    WHERE closed_at IS NULL
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS usage_quota_cycles_lookup_idx
    ON usage_quota_cycles (scope_target_key, started_at, closed_at)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS usage_quota_cycles_observed_idx
    ON usage_quota_cycles (last_observed_at)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS usage_quota_snapshots_cycle_idx
    ON usage_quota_snapshots (cycle_id, observed_at)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS usage_quota_snapshots_scope_time_idx
    ON usage_quota_snapshots (scope_target_key, observed_at)
  `;
});
