"""
Substrate Observe  LiteLLM Custom Callback

Captures tool-call data from function-calling LLM responses and forwards it
to the Substrate Observe backend webhook for storage and analytics.

Mounted at /app/substrate_callback.py inside the LiteLLM container.

Registration (already in config.yaml):
    litellm_settings:
      callbacks: ["substrate_callback.SubstrateCallbackHandler"]

The SUBSTRATE_CALLBACK_URL env var points to the substrate-observe service
(set via docker-compose.yml; defaults to http://substrate-observe:8080/...).

This is fire-and-forget: failures are logged but never surface to the caller.
"""

import json
import logging
import os
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

logger = logging.getLogger("litellm")

SUBSTRATE_CALLBACK_URL = os.environ.get(
    "SUBSTRATE_CALLBACK_URL",
    "http://substrate-observe:8080/api/litellm/callback/tool-events",
)


def _extract_tool_calls(response_obj: Any) -> List[Dict[str, Any]]:
    """Pull tool_calls from an OpenAI-format ModelResponse object.

    Handles both object-style (LiteLLM ModelResponse) and dict-style responses.
    Returns a list of {id, type, function: {name, arguments}} dicts matching
    the OpenAI tool_call schema that our Go webhook already understands.
    """
    tool_calls: List[Dict[str, Any]] = []

    # Object path: LiteLLM ModelResponse
    choices = getattr(response_obj, "choices", None)
    if choices:
        for choice in choices:
            msg = getattr(choice, "message", None)
            raw = getattr(msg, "tool_calls", None) or []
            for tc in raw:
                name = ""
                tc_id = ""
                arguments = "{}"
                if hasattr(tc, "function"):
                    name = getattr(tc.function, "name", "") or ""
                    arguments = getattr(tc.function, "arguments", "{}") or "{}"
                    tc_id = getattr(tc, "id", "") or ""
                elif isinstance(tc, dict):
                    fn = tc.get("function", {}) or {}
                    name = fn.get("name", tc.get("name", "")) or ""
                    arguments = fn.get("arguments", "{}") or "{}"
                    tc_id = tc.get("id", "") or ""
                if name:
                    tool_calls.append({
                        "id": tc_id,
                        "type": "function",
                        "function": {"name": name, "arguments": arguments},
                    })

    # Dict fallback for unusual response shapes
    if not tool_calls and isinstance(response_obj, dict):
        for choice in response_obj.get("choices", []):
            msg = choice.get("message", {}) or {}
            for tc in msg.get("tool_calls", []):
                fn = tc.get("function", {}) or {}
                name = fn.get("name", "") or ""
                if name:
                    tool_calls.append({
                        "id": tc.get("id", ""),
                        "type": "function",
                        "function": {
                            "name": name,
                            "arguments": fn.get("arguments", "{}"),
                        },
                    })

    return tool_calls


class SubstrateCallbackHandler:
    """LiteLLM custom callback that ships tool-call data to Substrate Observe.

    Registered via litellm_settings.callbacks in config.yaml.
    Implements the duck-typed interface LiteLLM expects for custom loggers:
      async_log_success_event(kwargs, response_obj, start_time, end_time)
    """

    async def async_log_success_event(
        self,
        kwargs: Dict[str, Any],
        response_obj: Any,
        start_time: Any,
        end_time: Any,
    ) -> None:
        try:
            await self._handle(kwargs, response_obj, start_time)
        except Exception as exc:
            req = kwargs.get("litellm_call_id") or kwargs.get("id") or "?"
            logger.error("substrate_callback: unhandled error for %s: %s", req, exc)

    async def _handle(
        self,
        kwargs: Dict[str, Any],
        response_obj: Any,
        start_time: Any,
    ) -> None:
        tool_calls = _extract_tool_calls(response_obj)
        if not tool_calls:
            return  # nothing to report  skip non-tool-using requests

        # litellm_call_id is the same value stored as request_id in spend logs.
        request_id = (
            kwargs.get("litellm_call_id")
            or kwargs.get("id")
            or ""
        )
        if not request_id:
            logger.debug("substrate_callback: no request_id, skipping")
            return

        model = kwargs.get("model", "")

        # Normalise timestamp to RFC3339.
        ts = ""
        if isinstance(start_time, datetime):
            ts = start_time.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        elif isinstance(start_time, (int, float)):
            ts = datetime.fromtimestamp(start_time, tz=timezone.utc).strftime(
                "%Y-%m-%dT%H:%M:%SZ"
            )

        payload = {
            "request_id": request_id,
            "model": model,
            "timestamp": ts,
            "tool_calls": tool_calls,
        }

        # httpx is always available inside the LiteLLM Docker image.
        import httpx  # noqa: PLC0415  intentional lazy import

        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.post(
                SUBSTRATE_CALLBACK_URL,
                json=payload,
                headers={"Content-Type": "application/json"},
            )
        if resp.status_code not in (200, 204):
            logger.warning(
                "substrate_callback: webhook returned %s for request %s",
                resp.status_code,
                request_id,
            )
        else:
            logger.debug(
                "substrate_callback: posted %d tool call(s) for request %s",
                len(tool_calls),
                request_id,
            )
