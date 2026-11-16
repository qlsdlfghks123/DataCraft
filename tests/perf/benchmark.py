"""Measure DataCraft Studio on a 100,000-row x 20-column CSV (PRD section 7).

Runs against a running stack over HTTP, the way the browser does, and uses
only the Python standard library:

    python tests/perf/benchmark.py --base-url http://127.0.0.1:3100 --out docs/benchmarks

The data is generated from a fixed seed, so every run measures the same
file. Each read operation is timed three times (first run and two repeats);
operations whose result the server stores (quality report, exports) are
measured on the first, computing call. Memory is sampled from `docker stats`
for the API container while the benchmark runs, and the container's
peak since it started is read from its cgroup (start a fresh stack first).
"""

from __future__ import annotations

import argparse
import datetime as dt
import io
import json
import platform
import random
import statistics
import subprocess
import threading
import time
import urllib.request
import uuid
from pathlib import Path
from typing import Any

ROWS = 100_000
REGIONS = ["서울", "부산", "대구", "인천", "광주"]
CHANNELS = ["web", "store", "app"]
CATEGORIES = ["food", "tools", "books", "toys"]


def generate_csv(rows: int = ROWS, seed: int = 20261115) -> bytes:
    """100,000 rows, 20 columns of mixed types, with some empty values and duplicates."""
    rng = random.Random(seed)
    header = [
        "order_id", "customer_id", "region", "channel", "category", "product_id",
        "qty", "unit_price", "discount", "amount", "sold_on", "sold_at",
        "is_member", "rating", "coupon", "note", "weight_kg", "shipping_days",
        "return_flag", "score",
    ]
    out = io.StringIO()
    out.write(",".join(header) + "\n")
    start = dt.date(2025, 1, 1)
    previous = ""
    for index in range(rows):
        if index % 997 == 0 and previous:
            out.write(previous)  # an exact duplicate row now and then
            continue
        qty = rng.randint(1, 9)
        price = round(rng.uniform(1, 500), 2)
        discount = round(rng.choice([0, 0, 0, 0.05, 0.1, 0.2]), 2)
        day = start + dt.timedelta(days=rng.randint(0, 364))
        at = dt.datetime.combine(day, dt.time(rng.randint(0, 23), rng.randint(0, 59), rng.randint(0, 59)))
        line = [
            str(index + 1),
            str(rng.randint(1, 20_000)),
            rng.choice(REGIONS),
            rng.choice(CHANNELS),
            rng.choice(CATEGORIES),
            str(rng.randint(1, 500)),
            str(qty),
            f"{price}",
            f"{discount}",
            "" if rng.random() < 0.01 else f"{round(qty * price * (1 - discount), 2)}",
            day.isoformat(),
            at.isoformat(sep=" "),
            rng.choice(["true", "false"]),
            "" if rng.random() < 0.05 else f"{round(rng.uniform(1, 5), 1)}",
            rng.choice(["", "", "", "WELCOME", "VIP10"]),
            rng.choice(["", "gift", "fragile", "leave at door"]),
            f"{round(rng.uniform(0.1, 30), 3)}",
            str(rng.randint(0, 14)),
            rng.choice(["true", "false", "false", "false"]),
            f"{rng.gauss(50, 15):.4f}" if rng.random() > 0.001 else "1e6",
        ]
        previous = ",".join(line) + "\n"
        out.write(previous)
    return out.getvalue().encode("utf-8")


class Client:
    def __init__(self, base_url: str) -> None:
        self.base = base_url.rstrip("/") + "/backend"
        self.headers = {"Origin": base_url.rstrip("/"), "X-Requested-With": "datacraft-web"}

    def request(self, method: str, path: str, body: Any = None, raw: bytes | None = None,
                content_type: str | None = None) -> tuple[int, bytes]:
        data = raw
        headers = dict(self.headers)
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        elif content_type:
            headers["Content-Type"] = content_type
        request = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=600) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            return error.code, error.read()

    def json(self, method: str, path: str, body: Any = None) -> Any:
        status, content = self.request(method, path, body)
        if status >= 400:
            raise RuntimeError(f"{method} {path} -> {status}: {content[:300]!r}")
        return json.loads(content) if content else None

    def upload(self, name: str, content: bytes) -> Any:
        boundary = uuid.uuid4().hex
        parts = [
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"duplicate\"\r\n\r\nallow\r\n".encode(),
            (
                f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n"
                "Content-Type: text/csv\r\n\r\n"
            ).encode(),
            content,
            f"\r\n--{boundary}--\r\n".encode(),
        ]
        status, body = self.request(
            "POST", "/datasets/import", raw=b"".join(parts),
            content_type=f"multipart/form-data; boundary={boundary}",
        )
        if status != 201:
            raise RuntimeError(f"import -> {status}: {body[:300]!r}")
        return json.loads(body)


class MemorySampler(threading.Thread):
    """Samples the API container's memory use from `docker stats` until stopped."""

    def __init__(self, container: str) -> None:
        super().__init__(daemon=True)
        self.container = container
        self.samples: list[float] = []
        self.stopped = threading.Event()

    def run(self) -> None:
        while not self.stopped.is_set():
            try:
                text = subprocess.run(
                    ["docker", "stats", "--no-stream", "--format", "{{.MemUsage}}", self.container],
                    capture_output=True, text=True, timeout=30, check=False,
                ).stdout.strip()
                used = text.split("/")[0].strip()
                number = float("".join(ch for ch in used if ch.isdigit() or ch == "."))
                unit = used.lstrip("0123456789.").strip().lower()
                factor = {"kib": 1 / 1024, "mib": 1, "gib": 1024, "b": 1 / 1024 / 1024}.get(unit, 1)
                self.samples.append(number * factor)
            except (OSError, ValueError, subprocess.SubprocessError):
                pass
            self.stopped.wait(0.5)


def cgroup_peak_mib(container: str) -> float | None:
    """Highest memory use of the container since it started (cgroup v2 memory.peak)."""
    try:
        text = subprocess.run(
            ["docker", "exec", container, "cat", "/sys/fs/cgroup/memory.peak"],
            capture_output=True, text=True, timeout=30, check=True,
        ).stdout.strip()
        return round(int(text) / 1024 / 1024, 1)
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def timed(action: Any) -> tuple[float, Any]:
    started = time.perf_counter()
    result = action()
    return (time.perf_counter() - started) * 1000, result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:3100")
    parser.add_argument("--container", default="datacraft-e2e-api-1")
    parser.add_argument("--out", type=Path, default=None)
    args = parser.parse_args()
    client = Client(args.base_url)

    content = generate_csv()
    sampler = MemorySampler(args.container)
    sampler.start()
    results: list[dict[str, Any]] = []

    def record(name: str, timings: list[float], note: str = "") -> None:
        results.append({
            "operation": name,
            "runs": len(timings),
            "first_ms": round(timings[0]),
            "median_ms": round(statistics.median(timings)),
            "note": note,
        })
        print(f"{name:<40} first {timings[0]:>9.0f} ms   median {statistics.median(timings):>9.0f} ms")

    upload_ms, imported = timed(lambda: client.upload("bench_100k.csv", content))
    dataset_id = imported["dataset"]["id"]
    version_id = imported["version"]["id"]
    record("upload + import (CSV)", [upload_ms], f"{len(content):,} bytes, {imported['version']['row_count']:,} rows")
    path = f"/datasets/{dataset_id}/versions/{version_id}"

    def repeat(name: str, action: Any, times: int = 3, note: str = "") -> Any:
        timings = []
        result = None
        for _ in range(times):
            elapsed, result = timed(action)
            timings.append(elapsed)
        record(name, timings, note)
        return result

    repeat("preview (first 50 rows)", lambda: client.json("GET", f"{path}/preview?limit=50"))
    repeat("preview (page at row 90,000)", lambda: client.json("GET", f"{path}/preview?offset=90000&limit=50"))
    elapsed, report = timed(lambda: client.json("POST", "/quality-reports", {"dataset_version_id": version_id}))
    record("quality report (computed)", [elapsed], f"server {report['duration_ms']} ms")
    repeat("quality report (stored)", lambda: client.json("POST", "/quality-reports", {"dataset_version_id": version_id}))
    repeat(
        "chart: sum(amount) by region",
        lambda: client.json("POST", "/charts/preview", {
            "dataset_version_id": version_id,
            "config": {"chart_type": "bar", "x": "region", "y": {"function": "sum", "column": "amount"}},
        }),
    )
    repeat(
        "chart: monthly sum(amount)",
        lambda: client.json("POST", "/charts/preview", {
            "dataset_version_id": version_id,
            "config": {"chart_type": "line", "x": "sold_on", "time_bucket": "month",
                       "y": {"function": "sum", "column": "amount"}},
        }),
    )
    repeat(
        "chart: histogram of score",
        lambda: client.json("POST", "/charts/preview", {
            "dataset_version_id": version_id,
            "config": {"chart_type": "histogram", "column": "score", "bins": 20},
        }),
    )
    table = imported["dataset"]["name"]
    repeat(
        "SQL: group by region, channel",
        lambda: client.json("POST", "/sql/query", {
            "query_id": str(uuid.uuid4()),
            "sql": f'SELECT region, channel, count(*) AS n, sum(amount) AS total FROM "{table}" '
                   "GROUP BY region, channel ORDER BY total DESC",
        }),
    )
    graph = {
        "schema_version": 1,
        "nodes": [
            {"id": "src", "type": "source", "params": {"dataset_version_id": version_id}},
            {"id": "dedupe", "type": "drop_duplicates", "params": {}},
            {"id": "paid", "type": "filter", "params": {"column": "amount", "operator": "not_null"}},
            {"id": "group", "type": "group_by", "params": {
                "keys": ["region", "category"],
                "aggregations": [{"function": "sum", "column": "amount", "alias": "total"},
                                 {"function": "count", "alias": "orders"}],
            }},
            {"id": "out", "type": "output", "params": {"dataset_name": f"bench result {uuid.uuid4().hex[:6]}"}},
        ],
        "edges": [
            {"source": a, "target": b, "target_handle": "input"}
            for a, b in [("src", "dedupe"), ("dedupe", "paid"), ("paid", "group"), ("group", "out")]
        ],
        "settings": {},
    }
    pipeline = client.json("POST", "/pipelines", {"name": f"bench {uuid.uuid4().hex[:6]}", "graph": graph})

    def run_pipeline() -> Any:
        run = client.json("POST", f"/pipelines/{pipeline['id']}/run")
        while run["status"] in ("queued", "running"):
            time.sleep(0.05)
            run = client.json("GET", f"/pipeline-runs/{run['id']}")
        if run["status"] != "succeeded":
            raise RuntimeError(f"pipeline run {run['status']}: {run.get('error_message')}")
        return run

    elapsed, run = timed(run_pipeline)
    record("pipeline: dedupe -> filter -> group_by", [elapsed], f"{run['row_count']} result rows")
    for file_format in ("csv", "parquet"):
        elapsed, exported = timed(lambda f=file_format: client.json("POST", f"{path}/export", {"format": f}))
        record(f"export {file_format} (written)", [elapsed], f"{exported['size_bytes']:,} bytes")
        repeat(f"download {file_format}", lambda e=exported: client.request("GET", f"/exports/{e['id']}"))

    sampler.stopped.set()
    sampler.join(timeout=35)
    memory = {
        "cgroup_peak_mib": cgroup_peak_mib(args.container),
        "sampled_peak_mib": round(max(sampler.samples), 1) if sampler.samples else None,
        "samples": len(sampler.samples),
    }
    print(
        f"API container memory: cgroup peak since start {memory['cgroup_peak_mib']} MiB, "
        f"highest docker stats sample {memory['sampled_peak_mib']} MiB ({memory['samples']} samples)"
    )

    environment = {
        "date": dt.datetime.now().astimezone().isoformat(timespec="seconds"),
        "platform": platform.platform(),
        "processor": platform.processor(),
        "python": platform.python_version(),
        "rows": ROWS,
        "columns": 20,
        "csv_bytes": len(content),
    }
    if args.out is not None:
        args.out.mkdir(parents=True, exist_ok=True)
        target = args.out / "benchmark-100k-x-20.json"
        target.write_text(
            json.dumps({"environment": environment, "memory": memory, "results": results},
                       ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        print(f"wrote {target}")


if __name__ == "__main__":
    main()
