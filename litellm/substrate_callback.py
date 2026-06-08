"""
Substrate Observe - LiteLLM Custom Callback

Inherits from CustomLogger so LiteLLM's isinstance() gate passes and
async_log_success_event is actually invoked.

config.yaml registers the pre-created module-level instance:
  success_callback: ["prometheus", "substrate_callback.substrate_logger"]

LiteLLM resolves "substrate_callback.substrate_logger" by importing the
module and calling getattr(module, "substrate_logger") -- no () call --
so the attribute must be an already-created instance, not the class.
"""

import os
import sys
from datetime import datetime, timezone

from litellm.integrations.custom_logger import CustomLogger

SUBSTRATE_CALLBACK_URL = os.environ.get(
    "SUBSTRATE_CALLBACK_URL",
    "http://substrate-observe:8080/api/litellm/callback/tool-events",
)


def _log(msg):
    print("[substrate_callback] " + str(msg), flush=True, file=sys.stdout)


def _extract_tool_calls(response_obj):
    tool_calls = []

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


class SubstrateCallbackHandler(CustomLogger):
    """Subclasses CustomLogger so isinstance(cb, CustomLogger) == True."""

    def log_pre_api_call(self, model, messages, kwargs):
        _log("pre_api_call: model=" + str(model))

    async def async_log_pre_api_call(self, model, messages, kwargs):
        _log("async_pre_api_call: model=" + str(model))

    async def async_log_success_event(self, kwargs, response_obj, start_time, end_time):
        # IMPORTANT: key on the response object's id (e.g. "chatcmpl-...") so this
        # row MERGES (ON CONFLICT id) with the row the spend-logs poller writes for
        # the same request. The poller stores the spend-log request_id, which equals
        # the response id -- NOT the internal litellm_call_id UUID. Using
        # litellm_call_id here created a second, token-less row per request.
        request_id = ""
        resp_id = getattr(response_obj, "id", None)
        if resp_id:
            request_id = str(resp_id)
        elif isinstance(response_obj, dict):
            request_id = str(response_obj.get("id", "") or "")
        if not request_id:
            request_id = kwargs.get("litellm_call_id") or kwargs.get("id") or ""
        model = kwargs.get("model", "")

        _log("fired: request_id=" + request_id + " model=" + model)

        try:
            choices = getattr(response_obj, "choices", None)
            if choices:
                for i, choice in enumerate(choices):
                    msg = getattr(choice, "message", None)
                    finish = getattr(choice, "finish_reason", None)
                    tc = getattr(msg, "tool_calls", None) if msg else None
                    _log("  choice[" + str(i) + "] finish_reason=" + str(finish) + " tool_calls=" + str(tc))
            else:
                _log("  no choices attr on response")
        except Exception as e:
            _log("  inspect error: " + str(e))

        tool_calls = _extract_tool_calls(response_obj)
        if not tool_calls:
            _log("  no tool_calls - skipping")
            return

        if not request_id:
            _log("  no request_id - dropping")
            return

        ts = ""
        if isinstance(start_time, datetime):
            ts = start_time.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        elif isinstance(start_time, (int, float)):
            ts = datetime.fromtimestamp(start_time, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

        payload = {
            "request_id": request_id,
            "model": model,
            "timestamp": ts,
            "tool_calls": tool_calls,
        }

        _log("  posting " + str(len(tool_calls)) + " tool call(s)")

        import httpx
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                resp = await client.post(
                    SUBSTRATE_CALLBACK_URL,
                    json=payload,
                    headers={"Content-Type": "application/json"},
                )
            if resp.status_code not in (200, 204):
                _log("  webhook returned " + str(resp.status_code))
            else:
                _log("  OK - stored " + str(len(tool_calls)) + " tool call(s) for " + request_id)
        except Exception as e:
            _log("  HTTP POST failed: " + str(e))

    def log_success_event(self, kwargs, response_obj, start_time, end_time):
        """Sync fallback for direct litellm.completion() calls."""
        import asyncio
        try:
            loop = asyncio.get_event_loop()
            if loop.is_running():
                loop.create_task(
                    self.async_log_success_event(kwargs, response_obj, start_time, end_time)
                )
            else:
                loop.run_until_complete(
                    self.async_log_success_event(kwargs, response_obj, start_time, end_time)
                )
        except Exception as e:
            _log("sync fallback error: " + str(e))


# Pre-created instance -- config.yaml points here, not at the class above.
# getattr(module, "substrate_logger") returns this instance directly.
substrate_logger = SubstrateCallbackHandler()
_log("instance created - webhook=" + SUBSTRATE_CALLBACK_URL)
