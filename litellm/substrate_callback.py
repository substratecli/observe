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

    Registered via litellm_settings.success_callback in config.yaml.
    Implements both sync and async variants so it fires regardless of whether
    LiteLLM routes the request through its async or sync code path.
    """

    def log_success_event(
        self,
        kwargs: Dict[str, Any],
        response_obj: Any,
        start_time: Any,
        end_time: Any,
    ) -> None:
        """Sync variant — called for non-streaming / sync completions."""
        import asyncio  # noqa: PLC0415
        try:
            loop = asyncio.get_event_loop()
            if loop.is_running():
                loop.create_task(self._handle(kwargs, response_obj, start_time))
            else:
                loop.run_until_complete(self._handle(kwargs, response_obj, start_time))
        except Exception as exc:
            req = kwargs.get("litellm_call_id") or kwargs.get("id") or "?"
            logger.error("substrate_callback(sync): error for %s: %s", req, exc)

    async def async_log_success_event(
        self,
        kwargs: Dict[str, Any],
        response_obj: Any,
        start_time: Any,
        end_time: Any,
    ) -> None:
        """Async variant — called for async / streaming completions."""
        try:
            await self._handle(kwargs, response_obj, start_time)
        except Exception as exc:
            req = kwargs.get("litellm_call_id") or kwargs.get("id") or "?"
            logger.error("substrate_callback(async): error for %s: %s", req, exc)

    async def _handle(
        self,
        kwargs: Dict[str, Any],
        response_obj: Any,
        start_time: Any,
    ) -> None:
        request_id = (
            kwargs.get("litellm_call_id")
            or kwargs.get("id")
            or ""
        )
        model = kwargs.get("model", "")

        # --- Diagnostic: log every callback invocation so we know it fires ---
        logger.info(
            "substrate_callback fired: request_id=%s model=%s response_type=%s",
            request_id, model, type(response_obj).__name__,
        )

        # Inspect the response structure to diagnose tool_call extraction issues.
        try:
            choices = getattr(response_obj, "choices", None)
            if choices:
                for i, choice in enumerate(choices):
                    msg = getattr(choice, "message", None)
                    finish = getattr(choice, "finish_reason", None)
                    tc = getattr(msg, "tool_calls", None) if msg else None
                    logger.info(
                        "substrate_callback: choice[%d] finish_reason=%s tool_calls=%s",
                        i, finish, tc,
                    )
            elif isinstance(response_obj, dict):
                logger.info(
                    "substrate_callback: dict response keys=%s",
                    list(response_obj.keys()),
                )
            else:
                logger.info(
                    "substrate_callback: no choices attr, repr=%s",
                    repr(response_obj)[:200],
                )
        except Exception as diag_exc:
            logger.warning("substrate_callback: diagnostic inspection failed: %s", diag_exc)

        tool_calls = _extract_tool_calls(response_obj)
        if not tool_calls:
            logger.info(
                "substrate_callback: no tool_calls extracted for request %s — skipping",
                request_id,
            )
            return

        if not request_id:
            logger.warning("substrate_callback: no request_id, dropping %d tool call(s)", len(tool_calls))
            return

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

        logger.info(
            "substrate_callback: posting %d tool call(s) for request %s to %s",
            len(tool_calls), request_id, SUBSTRATE_CALLBACK_URL,
        )

        # httpx is always available inside the LiteLLM Docker image.
        import httpx  # noqa: PLC0415  intentional lazy import

        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                resp = await client.post(
                    SUBSTRATE_CALLBACK_URL,
                    json=payload,
                    headers={"Content-Type": "application/json"},
                )
            if resp.status_code not in (200, 204):
                logger.warning(
                    "substrate_callback: webhook returned %s for request %s",
                    resp.status_code, request_id,
                )
            else:
                logger.info(
                    "substrate_callback: OK — posted %d tool call(s) for request %s",
                    len(tool_calls), request_id,
                )
        except Exception as http_exc:
            logger.error(
                "substrate_callback: HTTP POST failed for request %s: %s",
                request_id, http_exc,
            )
