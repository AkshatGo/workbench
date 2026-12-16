import type { Lane } from "./types.ts";

/** Well-known SDKs and what they mean on the map. Matched by module prefix. */
export interface SdkInfo {
  lane: Lane;
  label: string;
}

const JS: Array<[string, SdkInfo]> = [
  ["@anthropic-ai/sdk", { lane: "ai", label: "Anthropic" }],
  ["@anthropic-ai/claude-agent-sdk", { lane: "ai", label: "Claude Agent SDK" }],
  ["openai", { lane: "ai", label: "OpenAI" }],
  ["@google/generative-ai", { lane: "ai", label: "Gemini" }],
  ["@google/genai", { lane: "ai", label: "Gemini" }],
  ["@ai-sdk/", { lane: "ai", label: "AI SDK" }],
  ["ai", { lane: "ai", label: "AI SDK" }],
  ["langchain", { lane: "ai", label: "LangChain" }],
  ["@langchain/", { lane: "ai", label: "LangChain" }],
  ["groq-sdk", { lane: "ai", label: "Groq" }],
  ["@mistralai/mistralai", { lane: "ai", label: "Mistral" }],
  ["cohere-ai", { lane: "ai", label: "Cohere" }],
  ["ollama", { lane: "ai", label: "Ollama" }],
  ["pg", { lane: "data", label: "Postgres" }],
  ["postgres", { lane: "data", label: "Postgres" }],
  ["@neondatabase/serverless", { lane: "data", label: "Postgres (Neon)" }],
  ["@vercel/postgres", { lane: "data", label: "Postgres (Vercel)" }],
  ["mysql2", { lane: "data", label: "MySQL" }],
  ["better-sqlite3", { lane: "data", label: "SQLite" }],
  ["mongoose", { lane: "data", label: "MongoDB" }],
  ["mongodb", { lane: "data", label: "MongoDB" }],
  ["@prisma/client", { lane: "data", label: "Prisma" }],
  ["@supabase/supabase-js", { lane: "services", label: "Supabase" }],
  ["@supabase/ssr", { lane: "services", label: "Supabase" }],
  ["stripe", { lane: "services", label: "Stripe" }],
  ["razorpay", { lane: "services", label: "Razorpay" }],
  ["firebase", { lane: "services", label: "Firebase" }],
  ["firebase-admin", { lane: "services", label: "Firebase" }],
  ["@clerk/", { lane: "services", label: "Clerk auth" }],
  ["next-auth", { lane: "services", label: "Auth.js" }],
  ["@auth/", { lane: "services", label: "Auth.js" }],
  ["better-auth", { lane: "services", label: "Better Auth" }],
  ["resend", { lane: "services", label: "Resend email" }],
  ["nodemailer", { lane: "services", label: "Email (SMTP)" }],
  ["@sendgrid/mail", { lane: "services", label: "SendGrid email" }],
  ["twilio", { lane: "services", label: "Twilio" }],
  ["redis", { lane: "services", label: "Redis" }],
  ["ioredis", { lane: "services", label: "Redis" }],
  ["@upstash/", { lane: "services", label: "Upstash" }],
  ["@vercel/blob", { lane: "services", label: "Vercel Blob" }],
  ["@aws-sdk/", { lane: "services", label: "AWS" }],
];

const PY: Array<[string, SdkInfo]> = [
  ["anthropic", { lane: "ai", label: "Anthropic" }],
  ["claude_agent_sdk", { lane: "ai", label: "Claude Agent SDK" }],
  ["openai", { lane: "ai", label: "OpenAI" }],
  ["google.generativeai", { lane: "ai", label: "Gemini" }],
  ["google.genai", { lane: "ai", label: "Gemini" }],
  ["langchain", { lane: "ai", label: "LangChain" }],
  ["langchain_", { lane: "ai", label: "LangChain" }],
  ["llama_index", { lane: "ai", label: "LlamaIndex" }],
  ["litellm", { lane: "ai", label: "LiteLLM" }],
  ["groq", { lane: "ai", label: "Groq" }],
  ["mistralai", { lane: "ai", label: "Mistral" }],
  ["cohere", { lane: "ai", label: "Cohere" }],
  ["ollama", { lane: "ai", label: "Ollama" }],
  ["psycopg", { lane: "data", label: "Postgres" }],
  ["psycopg2", { lane: "data", label: "Postgres" }],
  ["asyncpg", { lane: "data", label: "Postgres" }],
  ["pgvector", { lane: "data", label: "pgvector" }],
  ["sqlite3", { lane: "data", label: "SQLite" }],
  ["pymongo", { lane: "data", label: "MongoDB" }],
  ["motor", { lane: "data", label: "MongoDB" }],
  ["supabase", { lane: "services", label: "Supabase" }],
  ["stripe", { lane: "services", label: "Stripe" }],
  ["razorpay", { lane: "services", label: "Razorpay" }],
  ["firebase_admin", { lane: "services", label: "Firebase" }],
  ["redis", { lane: "services", label: "Redis" }],
  ["boto3", { lane: "services", label: "AWS" }],
  ["sendgrid", { lane: "services", label: "SendGrid email" }],
  ["resend", { lane: "services", label: "Resend email" }],
  ["twilio", { lane: "services", label: "Twilio" }],
];

export function sdkFor(module: string, lang: "javascript" | "python"): SdkInfo | null {
  const table = lang === "python" ? PY : JS;
  for (const [prefix, info] of table) {
    if (prefix.endsWith("/") || prefix.endsWith("_")) {
      if (module.startsWith(prefix)) return info;
    } else if (lang === "python" ? module === prefix || module.startsWith(prefix + ".") : module === prefix || module.startsWith(prefix + "/")) {
      return info;
    }
  }
  return null;
}
