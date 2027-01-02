"""Run a frozen batch against a built Nano checkout, with a fresh local IM."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import secrets
import signal
import subprocess
import sys
import time

import httpx
import yaml

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
from tests.e2e.critical_paths._im_client import IMClient

MODEL = "gpt-6.2-sol"
PROVIDER = "openai-codex"
ROUTE = f"{PROVIDER}/{MODEL}"
CASES = json.loads((HERE / "cases.json").read_text("utf8"))
FILES = json.loads((HERE / "materials.json").read_text("utf8"))


def save(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding="utf8")


def batch(spec):
    for item in spec.split(","):
        engine, mode, number = item.split("-")
        if engine not in ("codex", "dsh") or mode not in ("native", "super"):
            raise ValueError(item)
        case = next(c for c in CASES if c["id"] == int(number))
        yield f"lin{len(item)}{engine[0]}{mode[0]}{number}", engine, mode, case


def configure(repo, root, tasks, url, password):
    cfg = yaml.safe_load((repo / "config/e2e/gateway.yaml").read_text("utf8"))
    node = "local-" + secrets.token_hex(5)
    cfg["node"] = dict(node_id=node, user_id="", workspace_base=str(root / "work"))
    cfg["im_service"] = dict(url=url, username="nano", password=password, token="")
    cfg["gateway"] = dict(
        autostart=False,
        worker_runtimes=["dsh", "codex"],
        environment=dict(NANO_OWNER_CONFIG_ROOT=str(root / "owner")),
    )
    cfg["display"]["runtime_footer"]["enabled"] = False
    model = dict(
        name=ROUTE,
        id=MODEL,
        context_window=475000,
        input=["text", "image"],
        reasoning=dict(
            default="high", levels=["low", "medium", "high", "xhigh", "max"]
        ),
    )
    cfg["llm"] = dict(
        default_model=ROUTE,
        providers=[
            dict(name=PROVIDER, native=True, display_name="ChatGPT", models=[model])
        ],
    )
    template = cfg["agents"][0]
    cfg["agents"] = []
    for aid, engine, mode, case in tasks:
        folder = root / "work" / aid
        folder.mkdir(parents=True)
        for name in case.get("files", []):
            (folder / name).write_text(FILES[name], encoding="utf8")
        cfg["agents"].append(
            dict(
                template,
                agent_id=aid,
                workspace_root=str(folder),
                title="小林",
                initial_role="你是小林，协助我打理日常运营。团队平时把业务资料和聊天摘录放在当前工作目录。",
                work_mode="global",
                execution_mode=mode,
                main_runtime=engine,
                reasoning_effort="high",
                default_model=MODEL if engine == "codex" else ROUTE,
            )
        )
        if engine == "codex" and mode == "super":
            cfg["agents"][-1]["worker_policy"] = dict(
                allowed_runtimes=["codex"],
                default_runtime="codex",
                runtime_models={
                    "codex": dict(
                        default_model=MODEL,
                        reasoning_effort="high",
                        allowed_models=[MODEL],
                    )
                },
            )
        if engine == "dsh":
            cfg["agents"][-1]["tool_allowlist"] = [
                *template["tool_allowlist"],
                "subagent",
                "list_agents",
                "interrupt_agent",
                "terminal",
                "shell",
                "glob",
                "grep",
                "ls",
            ]
    path = root / "gateway.yaml"
    path.write_text(yaml.safe_dump(cfg, allow_unicode=True), encoding="utf8")
    return path, node


def run(args):
    repo, root = args.repo.resolve(), args.root.resolve()
    tasks = list(batch(args.tasks))
    if repo == root or repo in root.parents or HERE.parents[1] in root.parents:
        raise ValueError("Use a private run directory outside both checkouts")
    if len({a for a, _, _, _ in tasks}) != len(tasks):
        raise ValueError("Duplicate agent ID")
    if any(e == "dsh" for _, e, _, _ in tasks) and not args.credentials:
        raise ValueError("Supply a dedicated DSH subscription profile")
    root.mkdir(parents=True, exist_ok=False, mode=0o700)
    url = f"http://127.0.0.1:{args.port}"
    password = secrets.token_hex(12)
    cfg, node = configure(repo, root, tasks, url, password)
    db = root / "data/im_service.sqlite3"
    db.parent.mkdir()
    env = dict(
        os.environ,
        IM_PUBLIC_URL=url,
        IM_JWT_SECRET=secrets.token_hex(36),
        IM_DB_PATH=str(db),
        IM_UPLOAD_DIR=str(root / "data/uploads"),
        NANO_OWNER_CONFIG_ROOT=str(root / "owner"),
    )
    im = ["node", str(repo / "apps/im-server/lib/main.js")]
    cli = ["node", str(repo / "apps/node/lib/cli.js")]
    procs = []

    def call(argv, name, wait=False):
        with (root / (name + ".log")).open("wb") as log:
            p = subprocess.Popen(
                argv,
                env=env,
                cwd=root,
                stdout=log,
                stderr=log,
                start_new_session=os.name != "nt",
            )
        procs.append(p)
        if wait and p.wait(timeout=100):
            raise RuntimeError(name)

    head = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=repo, text=True
    ).strip()
    seal = hashlib.sha256(
        b"".join(
            (HERE / name).read_bytes()
            for name in ("cases.json", "materials.json", "protocol.md")
        )
    ).hexdigest()
    save(
        root / "run.json",
        dict(head=head, seal=seal, tasks=args.tasks, model=MODEL, effort="high"),
    )
    auth = root / ".dsh-runtime" / node / ".credentials.yaml"
    local_home = root / "cli-home"
    try:
        local_home.mkdir(mode=0o700)
        if any(e == "codex" for _, e, _, _ in tasks):
            home = Path(os.environ.get("CODEX_HOME", Path.home() / ".codex"))
            os.link(home / "auth.json", local_home / "auth.json")
        env["CODEX_HOME"] = str(local_home)
        (local_home / "config.toml").write_text(
            'model = "gpt-6.2-sol"\nmodel_reasoning_effort = "high"\nweb_search = "disabled"\n[features]\nplugins=false\napps=false\nhooks=false\nmemories=false\nskip_host_skill_discovery=true\n',
            encoding="utf8",
        )
        call(
            im
            + [
                "init_admin",
                "--username",
                "nano",
                "--password",
                password,
                "--display-name",
                "陈宇",
                "--db-path",
                str(db),
            ],
            "init",
            True,
        )
        call(im + ["serve", "--host", "127.0.0.1", "--port", str(args.port)], "im")
        client = IMClient(url)
        client._http.close()
        client._http = httpx.Client(base_url=url, trust_env=False, timeout=10)
        for i in range(13):
            try:
                client.register_or_login("nano", password)
                break
            except Exception as exc:
                if i % 5 == 0:
                    print(type(exc).__name__, str(exc)[:100], flush=True)
                if i == 12:
                    raise
                time.sleep(0.5)
        call(cli + ["bind", "--config", str(cfg), "--auto-bind"], "bind", True)
        if any(e == "dsh" for _, e, _, _ in tasks):
            auth.parent.mkdir(parents=True, exist_ok=True)
            with auth.open("xb") as stream:
                stream.write(args.credentials.read_bytes())
        call(cli + ["start", "--foreground", "--config", str(cfg)], "node")
        client.wait_for_online_node(timeout=70)
        play(client, root, db, tasks, args.timeout)
    finally:
        auth.unlink(missing_ok=True)
        (local_home / "auth.json").unlink(missing_ok=True)
        for p in reversed(procs):
            if p.poll() is None:
                if os.name == "nt":
                    subprocess.run(
                        ["taskkill", "/F", "/T", "/PID", str(p.pid)],
                        capture_output=True,
                    )
                else:
                    os.killpg(p.pid, signal.SIGTERM)
                p.wait(timeout=15)


if __name__ == "__main__":
    from play import play

    parser = argparse.ArgumentParser()
    parser.add_argument("repo", type=Path)
    parser.add_argument("root", type=Path)
    parser.add_argument("port", type=int)
    parser.add_argument("tasks")
    parser.add_argument("--credentials", type=Path)
    parser.add_argument("--timeout", type=int, default=360)
    run(parser.parse_args())
