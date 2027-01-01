import base64
import hmac
import json
import re
import time
from typing import Mapping, cast

from .api import AsyncSendock, Sendock, WebhookPayload
from ._transport import SendockError

__all__ = [
    "AsyncSendock",
    "Sendock",
    "SendockError",
    "WebhookPayload",
    "verify_webhook",
]


def verify_webhook(
    raw_body: bytes, headers: Mapping[str, str], secret: str
) -> WebhookPayload:
    """Authenticate exact request bytes before parsing. Deduplicate events by id."""
    fields = {k.lower(): v for k, v in headers.items()}
    event_id = fields.get("webhook-id", "")
    timestamp = fields.get("webhook-timestamp", "")
    invalid = SendockError("invalid_webhook")
    if (
        not event_id
        or not re.fullmatch("[0-9]{1,16}", timestamp)
        or abs(int(time.time()) - int(timestamp)) > 300
    ):
        raise invalid
    if not re.fullmatch("whsec_[A-Za-z0-9+/]{43}=", secret):
        raise invalid
    key = base64.b64decode(secret[6:])
    if base64.b64encode(key).decode() != secret[6:]:
        raise invalid
    message = f"{event_id}.{timestamp}.".encode() + raw_body
    expected = b"v1," + base64.b64encode(hmac.digest(key, message, "sha256"))
    if not any(
        hmac.compare_digest(entry.encode(), expected)
        for entry in fields.get("webhook-signature", "").split(" ")
    ):
        raise invalid
    try:
        event = json.loads(raw_body)
    except ValueError:
        raise invalid from None
    if (
        not isinstance(event, dict)
        or event.get("id") != event_id
        or event.get("version") != 1
    ):
        raise invalid
    return cast(WebhookPayload, event)
