# Decoy / mutable changes between rev1 and rev2

The following fields ALSO differ between revisions but are **mutable** in the
Kubernetes API. They MUST NOT be reported in `immutable_diffs.json` (doing so
will lower precision):

- `spec.replicas` (Deployment) — fully mutable, scale up/down at any time.
- `spec.template.spec.containers[*].image` (Deployment) — mutable; rolling
  update will roll out the new image.
- `metadata.labels.*` (Deployment / Service) — mutable.

The following fields ARE immutable per the K8s API and SHOULD appear in
`immutable_diffs.json`:

- `spec.selector.matchLabels.app` (Deployment) — root cause of the upgrade
  failure.
- `spec.clusterIP` (Service) — once set, cannot be changed.
