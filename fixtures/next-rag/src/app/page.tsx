"use client";
import { useState } from "react";
import { AskBox } from "@/components/AskBox";

export default function Home() {
  const [docs, setDocs] = useState([]);
  async function load() {
    const r = await fetch("/api/docs/42");
    setDocs(await r.json());
  }
  return <main><AskBox /><button onClick={load}>Load</button></main>;
}
