import asyncio
import os

from sendock import AsyncSendock, Sendock
from sendock.api import SendEmail

body: SendEmail = {
    "from": "hello@sendock.test",
    "to": "reader@example.test",
    "subject": "Receipt",
    "text": "Captured locally.",
}
key = os.environ["SENDOCK_API_KEY"]
base = os.environ["SENDOCK_BASE_URL"]


async def main() -> None:
    with Sendock(key, base_url=base) as client:
        email = client.send_email(body, idempotency_key=os.environ["SENDOCK_SEND_ID"])
    async with AsyncSendock(key, base_url=base) as reader:
        print((await reader.get_email(email["id"]))["id"])


if __name__ == "__main__":
    asyncio.run(main())
