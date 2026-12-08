import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE INDEX orchestration_v2_pending_guest_connections_idx
    ON orchestration_v2_projection_threads(thread_id)
    WHERE CASE WHEN json_valid(payload_json) THEN
      json_type(payload_json, '$.guestShare.guestName') = 'text'
      AND json_type(payload_json, '$.guestShare.approvedAt') IS NULL END`;
});
