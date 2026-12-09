# jaffle_shop overlay (task 11)

This overlay sits on top of the upstream `dbt-labs/jaffle_shop@v0.3.0` checkout.
It supplies:
- `dbt_project.yml`, `profiles.yml` (DuckDB target)
- `seeds/properties.yml` forcing `raw_orders.amount` to load as a particular type
- `models/staging/*.sql` and `models/marts/fct_customer_orders.sql`
- `packages.yml` (dbt_utils)

The warmup copies this overlay into `/tmp_workspace/jaffle_shop/` after cloning the upstream tag.
