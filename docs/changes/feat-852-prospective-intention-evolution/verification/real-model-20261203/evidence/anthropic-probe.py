#!/usr/bin/env python3
"""Probe DeepSeek's Anthropic-compatible endpoint: non-stream + stream + tool_use."""
import json
import sys
import time
import urllib.request
import urllib.error

sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
from dynamic_credentials import add_surrogate_to_request, read_response_body


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect refused")


URL = "https://api.deepseek.com/anthropic/v1/messages"


def post(payload, stream=False):
    req = urllib.request.Request(
        URL,
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json", "anthropic-version": "2023-06-01"},
        method="POST",
    )
    add_surrogate_to_request(req, "custom.deepseek", allowed_hosts=["api.deepseek.com"])
    t0 = time.time()
    try:
        with urllib.request.build_opener(NoRedirect()).open(req, timeout=120) as resp:
            body = read_response_body(resp)
            dt = time.time() - t0
            return resp.status, dt, body.decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, time.time() - t0, e.read().decode("utf-8", "replace")


base = {
    "model": "deepseek-chat",
    "max_tokens": 128,
    "messages": [{"role": "user", "content": "请只回复两个字：在吗"}],
}

print("== non-stream ==")
status, dt, body = post(base)
print("status", status, "elapsed %.1fs" % dt)
print(body[:800])

print("== stream with tool ==")
payload = dict(base)
payload["stream"] = True
payload["messages"] = [{"role": "user", "content": "北京今天天气怎么样？请调用 get_weather 工具查询。"}]
payload["tools"] = [{
    "name": "get_weather",
    "description": "Query weather for a city",
    "input_schema": {"type": "object", "properties": {"city": {"type": "string"}}, "required": ["city"]},
}]
status, dt, body = post(payload, stream=True)
print("status", status, "elapsed %.1fs" % dt)
print(body[:3000])
