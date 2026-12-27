"""Replay first-attempt demand under explicit assumptions, not production timings."""

import argparse
import csv
from datetime import datetime
import json
import math
from pathlib import Path

from scripts.mini_ios.admission import desktop_window


def arrivals(folder):
    """Read request creation times, excluding retries, skips and reused jobs."""
    events = []
    for name, field, lane in (
        ("mini.csv", "time", "ios"),
        ("jobs.csv", "created", "desktop"),
    ):
        with (folder / name).open() as stream:
            for row in csv.DictReader(stream):
                if row["attempt"] != "1":
                    continue
                if lane == "desktop" and row["name"] not in {
                    "Desktop wire contracts (macos-15)",
                    "Desktop wire contracts (macos-26)",
                }:
                    continue
                events.append(
                    (
                        datetime.fromisoformat(
                            row[field].replace("Z", "+00:00")
                        ).timestamp(),
                        lane,
                    )
                )
    return sorted(events, key=lambda e: (e[0], e[1] != "ios"))


def replay(events, prediction, limit, slowdown=1.0):
    """Model one reservation per lane and a five-second receipt poll."""
    # A missed forecast still occupies the reservation until its expiry.
    slots = {}
    result = dict(
        desktop=0,
        ios=0,
        overflow=0,
        expired=0,
        local_queue_seconds=0,
        handoff_seconds=0,
    )
    for now, lane in events:
        start, end, reserved = slots.get(lane, (now, now, now))
        delay = max(0, end - now)
        if now < reserved:
            result["overflow"] += 1
            result["handoff_seconds"] += 50
            continue
        window = 220 if lane == "ios" else limit
        if window is None:
            window = desktop_window(now - start, prediction)
        if delay and delay >= window:
            result["overflow"] += 1
            result["expired"] += 1
            # Explicit cloud:busy-timeout at expiry, next GitHub poll.
            result["handoff_seconds"] += math.ceil(window / 5) * 5
            slots[lane] = (start, end, now + window)
            continue
        result[lane] += 1
        result["local_queue_seconds"] += delay
        begin = now + delay
        slots[lane] = (begin, begin + prediction[lane + "_seconds"] * slowdown, begin)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    args = parser.parse_args()
    requests = arrivals(args.folder)
    for ios, desktop in ((302, 279), (407, 375)):
        for slowdown in (1.0, 1.25):
            for limit in (60, 180, 220, None):
                estimates = dict(
                    ios_seconds=ios, desktop_seconds=desktop, cloud_wait_seconds=319
                )
                print(
                    json.dumps(
                        dict(
                            service=[ios, desktop],
                            slowdown=slowdown,
                            limit=limit or "adaptive",
                            **replay(requests, estimates, limit, slowdown),
                        )
                    )
                )
