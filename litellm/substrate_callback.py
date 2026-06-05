"""
Substrate Observe — LiteLLM Success Callback Module

This module provides a fire-and-forget webhook callback that instruments
agent tool calls and sends them to Substrate Observe for tracking.

Usage: Add this as a success_callback in your LiteLLM config.yaml:
    success_callbacks: [prometheus, substrate]

Deployment: Copy this file alongside your config.yaml, then configure
the SUBSTRATE_CALLBACK_URL environment variable or edit the default below.
"""

import json
import os
import logging
from typing import List, Dict, Any, Optional

try:
    import requests
except ImportError:
    requests = None  # type: ignore

logger = logging.getLogger("litellm")

# Substrate webhook URL — override via env var or edit default
SUBSTRATE_CALLBACK_URL = os.environ.get(
    "SUBSTRATE_CALLBACK_URL",
    "http://localhost:8080/api/litellm/callback/tool-events"
)


def _extract_tool_calls_from_response(response: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Extract tool call data from LiteLLM response metadata.

    Handles multiple shapes of tool call data that LiteLLM may store:
    - In _metadata.tool_calls (function calling responses)
    - In message.tool_calls (chat completion messages)
    - In token_details.tool_calls (some proxy configurations)
    """
    tool_calls: List[Dict[str, Any]] = []

    # Strategy 1: Check response_metadata for tool calls
    metadata = response.get("_metadata", {}) or {}
    raw_tool_calls = (
        metadata.get("tool_calls")
        or metadata.get("tool_call")
        or metadata.get("response_metadata", {}).get("tool_calls")
    )

    if raw_tool_calls:
        for call in raw_tool_calls:
            tool_data = _parse_single_tool_call(call)
            if tool_data:
                tool_calls.append(tool_data)

    # Strategy 2: Check message-level tool calls (chat completions)
    if not tool_calls:
        message = response.get("message") or {}
        raw_message_tool_calls = message.get("tool_calls", [])
        for call in raw_message_tool_calls:
            tool_data = _parse_single_tool_call(call)
            if tool_data:
                tool_calls.append(tool_data)

    # Strategy 3: Check token_details as fallback
    if not tool_calls:
        details = response.get("token_details", {}) or {}
        raw_token_tool_calls = details.get("tool_calls", [])
        for call in raw_token_tool_calls:
            tool_data = _parse_single_tool_call(call)
            if tool_data:
                tool_calls.append(tool_data)

    return tool_calls


def _parse_single_tool_call(call: Any) -> Optional[Dict[str, Any]]:
    """Parse a single tool call object into the standard format."""
    if not isinstance(call, dict):
        # Handle function-style calls (older LiteLLM versions)
        name = getattr(call, "name", "unknown")
        arguments = getattr(call, "arguments", "{}")
        call_id = getattr(call, "id", "")
        return {
            "name": str(name),
            "call_id": str(call_id),
            "arguments_summary": json.dumps(arguments)[:200],
            "status": "success"
        }

    function = call.get("function", {}) or {}
    name = function.get("name", call.get("name", "unknown"))
    arguments = function.get("arguments", "{}")
    call_id = call.get("id", "")

    # Parse arguments string if it's JSON
    args_summary = ""
    try:
        parsed_args = json.loads(arguments) if isinstance(arguments, str) else arguments
        args_summary = json.dumps(parsed_args)[:200]
    except (json.JSONDecodeError, TypeError):
        args_summary = str(arguments)[:200]

    return {
        "name": str(name),
        "call_id": str(call_id),
        "arguments_summary": args_summary,
        "status": "success"
    }


def substrate_callback_success(response: Dict[str, Any]) -> None:
    """Fire-and-forget webhook callback for successful LiteLLM requests.

    Extracts tool call metadata from the response and POSTs to Substrate Observe.
    This runs asynchronously — failures do NOT affect the LiteLLM proxy.

    Args:
        response: The LiteLLM success response object containing request metadata.
    """
    if not requests:
        logger.warning("substrate_callback: requests module not available, skipping webhook")
        return

    try:
        # Extract core request identifiers
        request_id = response.get("request_id", "")
        model = response.get("model", "")
        start_time = response.get("_metadata", {}).get(
            "start_time"
        ) or response.get("_metadata", {}).get("response_start_time")

        if not request_id:
            logger.debug("substrate_callback: no request_id in response, skipping")
            return

        # Extract tool calls from response metadata
        tool_calls = _extract_tool_calls_from_response(response)

        # Build payload — only send if we have data (avoid noise for non-tool requests)
        payload = {
            "request_id": request_id,
            "model": model,
            "timestamp": start_time or 0,
            "tool_calls": tool_calls
        }

        # Fire-and-forget: send with short timeout so it never blocks the proxy
        requests.post(
            SUBSTRATE_CALLBACK_URL,
            json=payload,
            timeout=5.0,
            headers={"Content-Type": "application/json"}
        )

    except Exception as e:
        # Log but do NOT raise — we don't want to crash the proxy
        logger.error(f"substrate_callback: failed to send tool events for {response.get('request_id', '?')}: {e}")


def substrate_callback_error(exception: Any) -> None:
    """Handle LiteLLM errors — optionally log failures to Substrate.

    This is registered as an error callback in config.yaml and fires when
    a request fails (rate limit, timeout, API error, etc.).

    Args:
        exception: The exception object from the failed request.
    """
    if not requests:
        return

    try:
        # Extract request_id from exception attributes or message
        request_id = getattr(exception, "request_id", "") or ""
        if not request_id:
            # Try to extract from error message
            msg = str(exception)
            for part in msg.split():
                if part.startswith("req_"):
                    request_id = part.strip(",")
                    break

        payload = {
            "error": type(exception).__name__,
            "message": str(exception)[:500],
            "request_id": request_id
        }

        # Send error to Substrate error endpoint (optional)
        requests.post(
            SUBSTRATE_CALLBACK_URL.replace("/tool-events", "/errors"),
            json=payload,
            timeout=5.0,
            headers={"Content-Type": "application/json"}
        )

    except Exception as e:
        logger.error(f"substrate_callback_error: failed to send error event: {e}")


# ============================================================
# Configuration Instructions (for config.yaml):
#
# Add the following to your LiteLLM config.yaml to enable:
#
#   success_callbacks:
#     - prometheus_metric_consumer
#     - substrate  # <-- add this line
#
# Then ensure SUBSTRATE_CALLBACK_URL env var is set or edit
# the default in this file. The URL should point to your Substrate
# instance (e.g., http://substrate-observe:8080 if using docker-compose).
#
# Tool data will appear in the ToolsScreen within ~30 seconds
# (poller interval) after requests complete.
# ============================================================
