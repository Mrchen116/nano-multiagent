"""Time default creations in an isolated Mac E2E stack and verify both kinds can reply."""

from __future__ import annotations

import argparse
import json
import re
import sqlite3
import time
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

# Both marks come from the page. Automation waits for an already recorded result.
OBSERVE = """() => {
  const marks = window.creationMarks = {};
  const mark = key => { if (!(key in marks)) marks[key] = Date.now(); };
  document.addEventListener('click', event => {
    if (event.target.closest('a[href="/settings/agents/new"]')) mark('open');
    if (event.target.closest('[data-testid=agent-create] button[type=submit], .onboarding-primary')) mark('submit');
  }, true);
  new MutationObserver(() => {
    if (document.querySelector('[data-testid=agent-create] button[type=submit]:enabled')) mark('ready');
    const input = document.querySelector('textarea.chat-pane-composer-input');
    if (marks.submit && location.pathname.startsWith('/chat/') && input?.getClientRects().length && !input.disabled)
      mark('composer');
  }).observe(document.body, {subtree: true, childList: true, attributes: true});
}"""


def create(page: Page, base: str, index: int) -> dict:
    """Create one assistant and measure its first editable direct chat."""
    if index == 0:
        page.goto(base + "/onboarding")
        name = page.locator("#onboarding-name")
        name.wait_for()
        page.evaluate(OBSERVE)
        name.fill("Mac Bench PA")
        page.get_by_role("button", name="Create personal assistant", exact=True).click()
    else:
        page.goto(base + "/settings/agents")
        new = page.get_by_role("link", name="Create agent", exact=True).first
        new.wait_for()
        page.evaluate(OBSERVE)
        new.click()
        form = page.locator("[data-testid=agent-create]")
        form.locator("button[type=submit]:enabled").wait_for()
        form.locator("#agent-id").fill(f"bench-{index}")
        form.locator("#display-name").fill(f"Mac Bench {index}")
        form.locator("button[type=submit]").click()
    page.locator("textarea.chat-pane-composer-input:visible").first.wait_for(
        timeout=120_000
    )
    marks = page.evaluate("window.creationMarks")
    return {
        "kind": "ordinary" if index else "pa",
        "chat": page.url,
        "marks": marks,
        "click_ms": marks["composer"] - marks["submit"],
    }


def chat(page: Page, url: str, a: int, b: int) -> None:
    """Send one message and require its computed answer in the selected chat."""
    page.goto(url)
    box = page.locator("textarea.chat-pane-composer-input:visible").first
    box.fill(f"请计算 {a} 加 {b}，只回复数字。")
    box.press("Enter")
    page.get_by_text(str(a + b), exact=True).first.wait_for(timeout=120_000)


def measure(runtime: Path, count: int, output: Path) -> None:
    """Measure from a fresh, bound E2E instance with the local test model configured."""
    ports = (runtime / ".e2e-ports.env").read_text()
    port = re.search(r"^export IM_PORT=(\d+)$", ports, re.MULTILINE)
    if port is None:
        raise ValueError("Expected an isolated E2E port map")
    base = "http://127.0.0.1:" + port.group(1)
    with sync_playwright() as driver:
        browser = driver.chromium.launch(
            channel="chrome", args=["--disable-background-timer-throttling"]
        )
        try:
            page = browser.new_page(viewport={"width": 1360, "height": 900})
            page.set_default_timeout(45_000)
            page.goto(base + "/login")
            page.get_by_role("textbox", name="Username").fill("nano")
            page.get_by_role("textbox", name="Password").fill("nano1234")
            page.get_by_role("button", name="Sign in", exact=True).click()
            page.wait_for_url(lambda url: "/login" not in url)
            samples = []
            for index in range(count + 1):
                samples.append(create(page, base, index))
                print(json.dumps(samples[-1]), flush=True)
                time.sleep(4)
            for sample, a, b in [(samples[0], 181, 27), (samples[-1], 171, 53)]:
                chat(page, sample["chat"], a, b)
                with sqlite3.connect(runtime / "data/im_service.sqlite3") as db:
                    replies = db.execute(
                        "SELECT count(*) FROM messages WHERE conversation_id=? AND sender_type='agent' AND trim(content)=?",
                        (sample["chat"].rsplit("/", 1)[1], str(a + b)),
                    ).fetchone()[0]
                    assert replies == 1
            with sqlite3.connect(runtime / "data/im_service.sqlite3") as db:
                statuses = db.execute(
                    "SELECT status FROM agent_config_operations WHERE operation_kind='create'"
                ).fetchall()
            assert statuses == [("committed",)] * (count + 1)
            output.write_text(json.dumps(samples, indent=2) + "\n")
        finally:
            browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runtime", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--ordinary", type=int, default=4)
    args = parser.parse_args()
    measure(args.runtime, args.ordinary, args.output)
