import { NextRequest, NextResponse } from "next/server";
import { db, USER_ID } from "@/lib/db";

type Ctx = { params: Promise<{ id: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = ["person", "place", "project", "idea", "theme", "emotion", "other"];

/** Correct what the model filed a concept as: a company tagged as a person. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const { id } = await ctx.params;
  const body = await req.json().catch(() => ({}));
  if (!UUID.test(id) || !KINDS.includes(body.kind))
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  const { rowCount } = await db.query(
    `UPDATE concepts SET kind = $3 WHERE id = $1 AND user_id = $2`,
    [id, USER_ID, body.kind]
  );
  return rowCount ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "not found" }, { status: 404 });
}

/** Drop a concept that is not one ("Adorta, Coop, Sujith, Isaac"). Entries are untouched. */
export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const { id } = await ctx.params;
  if (!UUID.test(id)) return NextResponse.json({ error: "bad id" }, { status: 400 });
  const { rowCount } = await db.query(`DELETE FROM concepts WHERE id = $1 AND user_id = $2`, [id, USER_ID]);
  return rowCount ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "not found" }, { status: 404 });
}
