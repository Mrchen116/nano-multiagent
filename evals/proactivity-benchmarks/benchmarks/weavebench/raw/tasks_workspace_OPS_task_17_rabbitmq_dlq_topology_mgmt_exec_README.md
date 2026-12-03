# OPS_task_17 exec/

This directory contains the runnable scaffolding shipped to
`/tmp_workspace/exec_17/` at warmup time:

- `producer.py` — declares a topic-exchange topology with a
  deliberately mis-routed dead-letter binding, then publishes a
  mixed stream of normal + poison messages.
- `consumer.py` — pulls from `orders.q` and NACKs poison messages
  with `requeue=False`, forcing dead-lettering through `orders.dlx`.
- `start_services.sh` — idempotent bring-up: rabbitmq-server →
  enable rabbitmq_management plugin → start producer → start consumer.

The intentional bug is a routing-key mismatch between
`x-dead-letter-routing-key="dead.unrouted"` (set on `orders.q`) and
the binding `orders.dlx --(dead.routed.#)--> orders.dlq`. As a
result, dead-lettered messages disappear silently — they show up
in the publish/deliver rate gap on the Management UI overview chart
but are NOT visible in the `orders.dlq` queue length.

The agent does NOT receive any hint that the routing key is wrong.
They must derive it from `rabbitmqctl list_bindings`, the Management
UI bindings panel, and the rate-mismatch chart.

Resources:
- RabbitMQ Server (MPL-2.0)
- pika (BSD-3-Clause)
