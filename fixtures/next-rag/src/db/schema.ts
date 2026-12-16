import { pgTable, serial, text, integer, vector } from "drizzle-orm/pg-core";

export const documents = pgTable("documents", { id: serial("id").primaryKey(), title: text("title") });
export const chunks = pgTable("chunks", { id: serial("id").primaryKey(), docId: integer("doc_id"), embedding: vector("embedding", { dimensions: 1024 }) });
export const users = pgTable("users", { id: serial("id").primaryKey() });
