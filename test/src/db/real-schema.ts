// [fork] W31: test helper that builds the real schema from every migration.
const files = import.meta.glob("../../../migrations/*.sql", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** One statement per entry, comments removed, in migration order. */
const STATEMENTS = Object.keys(files)
  .sort()
  .flatMap((name) =>
    files[name]
      .replace(/--.*$/gm, "")
      .split(";")
      .map((s) => s.replace(/\s+/g, " ").trim())
      .filter(Boolean),
  );

/** Applies every migration to an empty database. */
export async function applyRealSchema(db: D1Database): Promise<void> {
  for (const statement of STATEMENTS) await db.exec(statement);
}
