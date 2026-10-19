import { db, USER_ID } from "@/lib/db";
import SearchConsole from "./SearchConsole";

export const dynamic = "force-dynamic";

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { q } = await searchParams;
  const { rows } = await db.query<{ name: string }>(
    `SELECT c.name FROM concepts c
       JOIN entry_concepts ec ON ec.concept_id = c.id
       JOIN entries e ON e.id = ec.entry_id AND e.deleted_at IS NULL
      WHERE c.user_id = $1 AND c.kind <> 'emotion'
      GROUP BY c.id HAVING count(*) >= 2
      ORDER BY count(*) DESC, max(e.recorded_at) DESC
      LIMIT 8`,
    [USER_ID]
  );
  return <SearchConsole initialQ={(q ?? "").slice(0, 200)} suggestions={rows.map((r) => r.name)} />;
}
