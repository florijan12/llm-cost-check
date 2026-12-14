"""Demo: a support bot with three common LLM cost leaks, used to test this Action on a real pull request."""
from datetime import datetime

import anthropic

client = anthropic.Anthropic()
history = []


def reply(user_text: str) -> str:
    history.append({"role": "user", "content": user_text})
    response = client.messages.create(
        model="claude-sonnet-5-5",
        max_tokens=1024,
        system=f"You are a helpful support agent for Acme. Current time: {datetime.now()}",
        messages=history,
    )
    answer = response.content[0].text
    history.append({"role": "assistant", "content": answer})
    return answer
