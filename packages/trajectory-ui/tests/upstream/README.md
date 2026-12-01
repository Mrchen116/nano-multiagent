# Original trajectory test sources

The [upstream test directory at the original import](https://github.com/deepseek-ai/deepseek-harness/tree/5badb15009ae1756c3afe0ae0cef1faafc290ccc/packages/client/ui-trajectory/tests) contains the 13 reference files from `0.2.1-alpha.1`. They use the upstream monorepo's private fixtures and runner. Nano's runnable trajectory regressions live in the [parent directory](../).

To read all 13 files offline from a full Nano clone, run from the repository root:

```sh
reference_dir=$(mktemp -d)
git archive f3fc1b26a0c546c78fbe476e6047c85e94eec978 packages/trajectory-ui/tests/upstream |
  tar -x -C "$reference_dir"
ls "$reference_dir/packages/trajectory-ui/tests/upstream"
```
