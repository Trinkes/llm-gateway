// [fork] Test helper: (re)create the box sample tables from their migrations.
import boxSamples from "../../../migrations/0006_box_samples.sql?raw";
import hostMemInUse from "../../../migrations/0007_host_mem_in_use.sql?raw";
import hostWallPower from "../../../migrations/0008_host_wall_power.sql?raw";
import modelActivity from "../../../migrations/0010_model_activity_rollups.sql?raw";
import evictions from "../../../migrations/0013_inference_evictions.sql?raw";

export type BoxTable =
  | "inference_samples"
  | "host_samples"
  | "throughput_rollups"
  | "model_activity_rollups";

/** One statement per entry, comments and newlines removed (exec needs one per line). */
const STATEMENTS = [
  boxSamples,
  hostMemInUse,
  hostWallPower,
  modelActivity,
  evictions,
]
  .join(";")
  .split(";")
  .map((s) => s.replace(/--.*$/gm, "").replace(/\s+/g, " ").trim())
  .filter((s) => s.length > 0);

/** Drop `tables` and recreate them with every later column migration applied. */
export async function createBoxTables(
  db: D1Database,
  tables: BoxTable[],
): Promise<void> {
  for (const table of tables) {
    await db.exec(`DROP TABLE IF EXISTS ${table}`);
    for (const statement of STATEMENTS) {
      if (
        statement.startsWith(`CREATE TABLE ${table} `) ||
        statement.startsWith(`ALTER TABLE ${table} `)
      ) {
        await db.exec(statement);
      }
    }
  }
}
