# Performance measurement

`benchmark.py` measures the app on a generated 100,000-row × 20-column CSV
(PRD section 7) over HTTP, the way the browser uses it. It needs only the
Python standard library and a running stack; use the disposable test stack,
never the one on port 3000:

```powershell
$env:WEB_PORT = '3100'; docker compose -p datacraft-e2e up --build -d
python tests/perf/benchmark.py --base-url http://127.0.0.1:3100 --out docs/benchmarks
docker compose -p datacraft-e2e down -v
```

The data comes from a fixed seed, so every run measures the same file. Read
operations are timed three times (first and median are reported);
operations whose result the server stores (quality report, exports) are
timed on the call that computes them. API container memory is sampled from
`docker stats` while the benchmark runs. Results are written to
`docs/benchmarks/benchmark-100k-x-20.json`; the measured numbers and the
machine they were measured on are written up in `docs/benchmarks/`.
These are measurements of one PC, not guarantees.
