import os
import anthropic

client = anthropic.AsyncAnthropic(api_key=os.environ["ANTHROPIC_API_KEY"])


async def complete(q: str) -> str:
    msg = await client.messages.create(model="claude-haiku-5-5", max_tokens=400, messages=[{"role": "user", "content": q}])
    return msg.content[0].text
