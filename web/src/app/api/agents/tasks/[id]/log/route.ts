import { NextRequest, NextResponse } from "next/server";
import { db, USER_ID } from "@/lib/db";

export const runtime = "nodejs";

/**
 * Everything written past `offset`.
 *
 * The log is one growing column, so a live view is an offset read rather than
 * a subscription — the client asks repeatedly for what it hasn't seen. Cheap,
 * survives a dropped connection, and resumes exactly where it left off.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id))
    return NextResponse.json({ error: "bad id" }, { status: 400 });

  const offset = Math.max(0, Number(req.nextUrl.searchParams.get("offset") ?? 0));
  const { rows } = await db.query(
    // substring is 1-indexed; length() before slicing so the client can tell
    // how far it has actually read.
    //
    // The ::int cast is load-bearing. Parameters arrive as text, and
    // SUBSTRING(x FROM 'text') is the SQL-standard *regex* form — without the
    // cast this quietly returns whatever matches the pattern "1" rather than
    // the tail of the log.
    `SELECT status, length(log) AS total, substring(log from $1::int) AS chunk
       FROM agent_tasks WHERE id = $2 AND user_id = $3`,
    [offset + 1, id, USER_ID]
  );
  if (!rows[0])
    return NextResponse.json({ error: "not found" }, { status: 404 });

  return NextResponse.json({
    status: rows[0].status,
    offset: rows[0].total,
    chunk: rows[0].chunk ?? "",
    done: ["done", "error", "cancelled"].includes(rows[0].status),
  });
}
