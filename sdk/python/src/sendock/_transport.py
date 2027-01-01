from __future__ import annotations

import asyncio
import math
import re
import time
from threading import Event
from types import TracebackType
from typing import Mapping
from urllib.parse import quote

import httpx
from typing_extensions import Self


class SendockError(Exception):
    def __init__(
        self, code: str, status: int | None = None, retry_after: int | None = None
    ):
        self.code = code
        self.status = status
        self.retry_after = retry_after
        super().__init__(
            f"Sendock HTTP {status}: {code}" if status else f"Sendock: {code}"
        )


def segment(id: str) -> str:
    if not id or id in (".", ".."):
        raise ValueError("Invalid id")
    return quote(id, safe="")


Query = Mapping[str, str | int | None]


def _response(response: httpx.Response) -> object:
    if response.status_code == 204:
        return None
    try:
        value = response.json()
    except ValueError:
        value = None
    if response.is_success:
        if not isinstance(value, dict):
            raise SendockError("invalid_response", response.status_code)
        return value
    error = value.get("error") if isinstance(value, dict) else None
    code = error.get("code") if isinstance(error, dict) else None
    if not isinstance(code, str) or not re.fullmatch("[a-z_]+", code):
        code = "http_error"
    header = response.headers.get("retry-after", "")
    seconds = (
        int(header)
        if header.isascii() and header.isdigit() and len(header) < 16
        else None
    )
    raise SendockError(code, response.status_code, seconds)


def _delay(error: SendockError, attempt: int, retries: int) -> float:
    seconds = error.retry_after or 0
    if (
        attempt >= retries
        or seconds > 60
        or error.status not in (None, 408, 429, 500, 502, 503, 504)
    ):
        raise error from None
    return max(seconds, 0.25 * 2 ** min(attempt, 5))


class _Base:
    def __init__(self, api_key: str, base_url: str, timeout: float, max_retries: int):
        url = httpx.URL(base_url)
        if (
            not url.host
            or url.scheme not in ("http", "https")
            or url.userinfo
            or url.query
            or url.fragment
        ):
            raise ValueError("Invalid base_url")
        if not api_key or re.search(r"\s", api_key):
            raise ValueError("Invalid api_key")
        if (
            not math.isfinite(timeout)
            or timeout <= 0
            or max_retries < 0
            or not isinstance(max_retries, int)
        ):
            raise ValueError("Invalid timeout or max_retries")
        self._base = base_url.rstrip("/")
        self._key = api_key
        self._retries = max_retries

    def _prepare(
        self,
        client: httpx.Client | httpx.AsyncClient,
        method: str,
        path: str,
        body: object,
        query: Query,
        key: str | None,
    ) -> tuple[httpx.Request, int]:
        headers = {"Authorization": f"Bearer {self._key}"}
        if key is not None:
            if not re.fullmatch(r"[A-Za-z0-9_.:-]{1,128}", key):
                raise ValueError("Invalid idempotency_key")
            headers["Idempotency-Key"] = key
        params = {k: v for k, v in query.items() if v is not None}
        # Build once: even a concurrent mutation cannot change the replay bytes.
        request = client.build_request(
            method, self._base + path, params=params, json=body, headers=headers
        )
        return request, self._retries if method == "GET" or key else 0


class Transport(_Base):
    def __init__(
        self,
        api_key: str,
        *,
        base_url: str,
        timeout: float = 30,
        max_retries: int = 2,
        transport: httpx.BaseTransport | None = None,
    ):
        super().__init__(api_key, base_url, timeout, max_retries)
        self._client = httpx.Client(timeout=timeout, transport=transport)

    def __enter__(self) -> Self:
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        self.close()

    def close(self) -> None:
        self._client.close()

    def _request(
        self,
        method: str,
        path: str,
        body: object,
        query: Query,
        key: str | None,
        cancel: Event | None,
    ) -> object:
        request, retries = self._prepare(self._client, method, path, body, query, key)
        attempt = 0
        while True:
            if cancel and cancel.is_set():
                raise SendockError("cancelled")
            try:
                return _response(self._client.send(request))
            except httpx.RequestError as exc:
                error = SendockError(
                    "timeout"
                    if isinstance(exc, httpx.TimeoutException)
                    else "network_error"
                )
            except SendockError as exc:
                error = exc
            delay = _delay(error, attempt, retries)
            attempt += 1
            if cancel:
                cancel.wait(delay)
            else:
                time.sleep(delay)


class AsyncTransport(_Base):
    def __init__(
        self,
        api_key: str,
        *,
        base_url: str,
        timeout: float = 30,
        max_retries: int = 2,
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        super().__init__(api_key, base_url, timeout, max_retries)
        self._client = httpx.AsyncClient(timeout=timeout, transport=transport)

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        await self._client.aclose()

    async def _request(
        self, method: str, path: str, body: object, query: Query, key: str | None
    ) -> object:
        request, retries = self._prepare(self._client, method, path, body, query, key)
        attempt = 0
        while True:
            try:
                return _response(await self._client.send(request))
            except httpx.RequestError as exc:
                error = SendockError(
                    "timeout"
                    if isinstance(exc, httpx.TimeoutException)
                    else "network_error"
                )
            except SendockError as exc:
                error = exc
            await asyncio.sleep(_delay(error, attempt, retries))
            attempt += 1
