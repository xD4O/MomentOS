import { NextRequest, NextResponse } from "next/server";
import { db, USER_ID } from "@/lib/db";

type Ctx = { params: Promise<{ id: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Fold this concept into another: its entries move over, its names become
 * aliases of the one kept (so the worker files later mentions there too),
 * and it is deleted. Mirrors merge_concepts in worker.py.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  const into = String(body.into ?? "");
  if (!UUID.test(id) || !UUID.test(into) || id === into)
    return NextResponse.json({ error: "bad ids" }, { status: 400 });

  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT id FROM concepts WHERE user_id = $1 AND id IN ($2, $3) FOR UPDATE`,
      [USER_ID, id, into]
    );
    if (rows.length !== 2) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    await client.query(
      `INSERT INTO entry_concepts (entry_id, concept_id, salience)
       SELECT entry_id, $1, salience FROM entry_concepts WHERE concept_id = $2
       ON CONFLICT (entry_id, concept_id) DO UPDATE
         SET salience = greatest(entry_concepts.salience, EXCLUDED.salience)`,
      [into, id]
    );
    await client.query(
      `UPDATE concepts k
          SET aliases = coalesce((SELECT array_agg(DISTINCT a) FROM unnest(k.aliases || d.name || d.aliases) a
                                  WHERE lower(a) <> lower(k.name)), '{}')
         FROM concepts d WHERE k.id = $1 AND d.id = $2`,
      [into, id]
    );
    await client.query(`DELETE FROM concepts WHERE id = $1 AND user_id = $2`, [id, USER_ID]);
    await client.query("COMMIT");
    return NextResponse.json({ ok: true, into });
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    return NextResponse.json({ error: String(e) }, { status: 500 });
  } finally {
    client.release();
  }
}
