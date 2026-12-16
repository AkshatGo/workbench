import { db } from "@/db";
import { documents } from "@/db/schema";
import { eq } from "drizzle-orm";

export const GET = async (_req: Request, { params }: { params: { id: string } }) => {
  const rows = await db.select().from(documents).where(eq(documents.id, Number(params.id)));
  return Response.json(rows);
};
