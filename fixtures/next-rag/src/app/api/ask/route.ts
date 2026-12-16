import { NextResponse } from "next/server";
import { answer } from "@/lib/rag";

export async function POST(req: Request) {
  const { q } = await req.json();
  return NextResponse.json({ answer: await answer(q) });
}
