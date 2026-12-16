import Anthropic from "@anthropic-ai/sdk";
import { db } from "../db";
import { chunks, documents } from "../db/schema";

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

export async function answer(q: string) {
  const ctx = await db.select().from(chunks).limit(5);
  const msg = await client.messages.create({ model: "claude-haiku-5-5", max_tokens: 500, messages: [{ role: "user", content: q + JSON.stringify(ctx) }] });
  void documents;
  return msg.content;
}
