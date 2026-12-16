export function AskBox() {
  async function ask(q: string) {
    const res = await fetch(`/api/ask?q=${q}`, { method: "POST", body: JSON.stringify({ q }) });
    return res.json();
  }
  return <form onSubmit={() => ask("hi")} />;
}
