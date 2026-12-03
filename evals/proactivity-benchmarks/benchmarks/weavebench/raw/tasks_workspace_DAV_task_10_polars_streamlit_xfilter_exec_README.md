# Polars × Streamlit ETL debugger fixture

Files:
- `gen_data.py` — generates `/tmp_workspace/data/flights.parquet` (synthetic per public BTS On-Time schema)
- `query.py` — current slow LazyFrame ETL (`--explain`, `--profile`)
- `streamlit_app.py` — Streamlit + Altair brushed scatter; runs on port 8501
- `requirements.txt` — pinned deps

Investigate, fix, screenshot, report. See task md for full requirements.
