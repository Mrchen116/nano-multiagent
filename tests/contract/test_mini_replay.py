def test_replay_accounts_for_hosted_handoff():
    from scripts.mini_ios.replay import replay

    arrivals = [(0, "desktop"), (120, "desktop"), (121, "desktop"), (121, "ios")]
    times = dict(ios_seconds=302, desktop_seconds=279, cloud_wait_seconds=319)
    basic = replay(arrivals, times, 60)
    assert basic["desktop"] == 1 and basic["ios"] == 1
    assert basic["overflow"] == 2 and basic["expired"] == 1
    assert basic["handoff_seconds"] == 60 + 50
    auto = replay(arrivals, times, None)
    assert auto["desktop"] == 2 and auto["ios"] == 1
    assert auto["local_queue_seconds"] == 159 and auto["handoff_seconds"] == 50
    assert replay(arrivals, times, None, slowdown=1.25)["expired"] == 1
