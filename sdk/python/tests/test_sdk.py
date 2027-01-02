import asyncio
import json
import re
import unittest
from pathlib import Path
from threading import Event
from unittest.mock import patch, call

import httpx
from sendock import Sendock, AsyncSendock, SendockError, verify_webhook
from sendock.api import SendEmail

SDK = Path(__file__).resolve().parents[2]
BASE = "https://mock.test/prefix/v1/"
BODY: SendEmail = {
    "from": "a@example.test",
    "to": "b@example.test",
    "subject": "Test",
    "text": "Test",
}


class Tests(unittest.IsolatedAsyncioTestCase):
    async def test_paths(self) -> None:
        paths = json.loads((SDK.parent / "docs/openapi.json").read_text())["paths"]
        seen: list[httpx.Request] = []

        def handle(request: httpx.Request) -> httpx.Response:
            seen.append(request)
            return (
                httpx.Response(204)
                if request.method == "DELETE"
                else httpx.Response(200, json={})
            )

        with Sendock(
            "test", base_url=BASE, transport=httpx.MockTransport(handle)
        ) as sync:
            async with AsyncSendock(
                "test", base_url=BASE, transport=httpx.MockTransport(handle)
            ) as client:
                for path, methods in paths.items():
                    for method, op in methods.items():
                        name = re.sub(
                            "[A-Z]", lambda m: "_" + m[0].lower(), op["operationId"]
                        )
                        args: list[object] = ["a/b"] if "{id}" in path else []
                        if "requestBody" in op:
                            args.append(BODY)
                        query = {
                            p["name"]: 5 if p["schema"]["type"] == "integer" else "a+b"
                            for p in op["parameters"]
                            if p["in"] == "query"
                        }
                        expected: object = None if method == "delete" else {}
                        self.assertEqual(getattr(sync, name)(*args, **query), expected)
                        self.assertEqual(
                            await getattr(client, name)(*args, **query), expected
                        )
                        self.assertEqual(len(seen), 2)
                        for req in seen:
                            self.assertEqual(req.method, method.upper())
                            self.assertEqual(
                                req.headers["Authorization"], "Bearer test"
                            )
                            self.assertEqual(
                                req.url,
                                httpx.URL(
                                    BASE.rstrip("/") + path.replace("{id}", "a%2Fb"),
                                    params=query,
                                ),
                            )
                            self.assertEqual(
                                json.loads(req.content) if req.content else None,
                                BODY if "requestBody" in op else None,
                            )
                        seen.clear()

    def test_marketing(self) -> None:
        requests: list[httpx.Request] = []

        def handle(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(200, json={"count": 1})

        with Sendock(
            "test", base_url=BASE, transport=httpx.MockTransport(handle)
        ) as client:
            client.marketing_change(
                {
                    "action": "upsert",
                    "contacts": [
                        {
                            "email": "reader@example.test",
                            "properties": {"score": 1, "active": False},
                        }
                    ],
                }
            )
            result = client.marketing_query(
                {
                    "action": "list",
                    "filter": {
                        "join": "and",
                        "groups": [
                            {
                                "join": "or",
                                "conditions": [
                                    {
                                        "field": "property",
                                        "key": "score",
                                        "op": "gt",
                                        "value": 0,
                                    }
                                ],
                            }
                        ],
                    },
                }
            )
        self.assertEqual(result["count"], 1)
        self.assertEqual(
            json.loads(requests[0].content)["contacts"][0]["properties"],
            {"score": 1, "active": False},
        )
        self.assertEqual(
            json.loads(requests[1].content)["filter"]["groups"][0]["join"], "or"
        )

    def test_retries(self) -> None:
        seen: list[bytes] = []

        def handle(req: httpx.Request) -> httpx.Response:
            if not req.headers.get("Idempotency-Key") == "stable":
                raise AssertionError
            seen.append(req.content)
            if len(seen) == 1:
                return httpx.Response(429, headers={"Retry-After": "3"})
            if len(seen) == 2:
                raise httpx.ReadTimeout("lost")
            return httpx.Response(202, json={"id": "ok"})

        with (
            patch("time.sleep") as sleep,
            Sendock(
                "test", base_url=BASE, transport=httpx.MockTransport(handle)
            ) as client,
        ):
            self.assertEqual(
                client.send_email(BODY, idempotency_key="stable")["id"], "ok"
            )
            self.assertEqual(sleep.call_args_list, [call(3), call(0.5)])
            self.assertEqual(seen, [seen[0]] * 3)
            with self.assertRaises(ValueError):
                client.send_email(BODY, idempotency_key=" ")

    def test_sync_cancellation_and_errors(self) -> None:
        stop = Event()
        seen = []

        def handle(req: httpx.Request) -> httpx.Response:
            seen.append(req.method)
            stop.set()
            return httpx.Response(
                429,
                headers={"Retry-After": "3"},
                json={"error": {"code": "rate_limited"}},
            )

        with Sendock(
            "test", base_url=BASE, transport=httpx.MockTransport(handle)
        ) as client:
            with self.assertRaisesRegex(SendockError, "cancelled"):
                client.list_domains(cancel=stop)
            with self.assertRaises(SendockError) as ctx:
                client.send_email(BODY)
            e = ctx.exception
            self.assertEqual(
                (e.status, e.code, e.retry_after), (429, "rate_limited", 3)
            )
            self.assertEqual(seen, ["GET", "POST"])

    async def test_async_timeout_and_cancellation(self) -> None:
        seen = []

        async def handle(req: httpx.Request) -> httpx.Response:
            seen.append(req.method)
            raise httpx.ReadTimeout("lost")

        async with AsyncSendock(
            "test", base_url=BASE, transport=httpx.MockTransport(handle)
        ) as client:
            with self.assertRaisesRegex(SendockError, "timeout"):
                await client.send_email(BODY)
            task = asyncio.create_task(client.get_email("id"))
            await asyncio.sleep(0.01)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertEqual(seen, ["POST", "GET"])

    def test_webhook(self) -> None:
        f = json.loads((SDK / "webhook.json").read_text())
        body, headers, secret = f["body"].encode(), f["headers"], f["secret"]
        event_id = headers["webhook-id"]
        now = int(headers["webhook-timestamp"])
        with patch("time.time", return_value=now - 300):
            self.assertEqual(verify_webhook(body, headers, secret)["id"], event_id)
            for raw, h, s in [
                (body.strip(), headers, secret),
                (body, {}, secret),
                (body, headers, "whsec_"),
                (
                    body,
                    {
                        **headers,
                        "webhook-signature": headers["webhook-signature"].replace(
                            "v1", "v2"
                        ),
                    },
                    secret,
                ),
                (
                    body.replace(event_id.encode(), b"different"),
                    {**headers, "webhook-signature": f["mismatched"]},
                    secret,
                ),
            ]:
                with self.assertRaisesRegex(SendockError, "invalid_webhook"):
                    verify_webhook(raw, h, s)
        for delta in [-301, 301]:
            with (
                patch("time.time", return_value=now + delta),
                self.assertRaises(SendockError),
            ):
                verify_webhook(body, headers, secret)
