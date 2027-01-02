# Sendock Python SDK

The official MIT client supports Python 3.10+ with HTTPX and includes a py.typed marker. The PyPI package is not published yet. In a virtual environment at the repository root run `python -m pip install ./sdk/python`.

## Send and track

Set SENDOCK_BASE_URL to the full versioned endpoint, e.g. `http://127.0.0.1:3000/v1` locally. Use HTTPS in production. Set SENDOCK_API_KEY to a key with emails:send and emails:read. Use a verified sender.

```python
import asyncio
import os
from sendock import AsyncSendock, Sendock, SendockError
from sendock.api import SendEmail

key = os.environ["SENDOCK_API_KEY"]
base = os.environ["SENDOCK_BASE_URL"]
body: SendEmail = {
    "from": "hello@sendock.test", "to": "reader@example.test",
    "subject": "Receipt", "text": "Thanks!",
}

async def track(email_id: str) -> None:
    async with AsyncSendock(key, base_url=base) as client:
        page = await client.list_email_events(email_id, limit=10)
        if page["nextCursor"]:
            await client.list_email_events(email_id, after=page["nextCursor"])

try:
    with Sendock(key, base_url=base, timeout=30, max_retries=2) as client:
        accepted = client.send_email(body, idempotency_key="order:42:receipt")
    asyncio.run(track(accepted["id"]))
except SendockError as error:
    print(error.status, error.code, error.retry_after)
    raise
```

A returned ID means acceptance, not delivery. Both clients use snake_case public operation IDs, e.g. `get_domain`, `list_suppressions` and `usage_summary`. Typed dictionaries preserve JSON field names. HTTPX timeouts are seconds per network phase. Cancel an asyncio task or use `asyncio.wait_for` for a total deadline. Sync calls accept `cancel=threading.Event()`: setting the event stops the next attempt or interrupts backoff with a cancelled error, not an in-flight blocking read.

## Contacts and marketing

Use contacts:write for changes (marketing:manage instead for settings) and contacts:read for queries. This example writes a synthetic contact. Upserting does not subscribe or resubscribe anyone.

```python
with Sendock(key, base_url=base) as client:
    client.marketing_change({
        "action": "upsert",
        "contacts": [{"email": "reader@example.test", "tags": ["beta"], "properties": {"visits": 3}}],
    })
    page = client.marketing_query({"action": "list", "limit": 20})
    if cursor := page.get("cursor"):
        client.marketing_query({"action": "list", "limit": 20, "cursor": cursor})
```

Use `detail` for history and `overview` for topics, audiences, segments and settings. Only record consent with explicit evidence. Keep contact data and confirmation URLs private. For a permitted marketing send use marketing:send and set `classification` to `marketing` in the message, optionally with `topicId`. The default is transactional, not a fallback for blocked marketing mail.

## Retries and errors

Only GET requests and sends with an explicit idempotency key retry. Keep the same key and content for one logical submission, even after a timeout. A key is scoped to your organization. A changed payload returns 409. Never repeat an unkeyed send automatically: the original may already have been accepted.

By default, network errors, timeouts and HTTP 408, 429, 500, 502, 503 and 504 get up to two retries. Delays start at 250 ms and double to a maximum of 8 seconds. The server's Retry-After in seconds is a minimum; above 60 seconds the error is returned immediately for scheduling later. Redirects are not followed. Set the retry count to zero to disable retries.

## Verify incoming events

Use the endpoint signing secret, not the developer key or installation encryption key. Pass the original body before JSON middleware. Verification checks the timestamp within 300 seconds, supports overlapping signatures during rotation and checks the signed event ID. It does not validate every payload field. Deduplicate by event ID in durable storage before acknowledging with 2xx.

```python
from sendock import verify_webhook

def authenticate(raw: bytes, headers: dict[str, str], secret: str):
    return verify_webhook(raw, headers, secret)  # raises SendockError: invalid_webhook
```

## Run the local example

With the local Mailpit stack running, set SENDOCK_API_KEY, SENDOCK_BASE_URL and a stable SENDOCK_SEND_ID. From the repository root run `python sdk/python/examples/send.py`.
