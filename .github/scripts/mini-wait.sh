#!/usr/bin/env bash
# The collector owns deferred checks. A routing receipt alone is never a passing test.
set -euo pipefail
lane=${1:?}
case "$lane" in desktop|archive|candidate) ;; *) exit 1 ;; esac
context="Mini dispatch $GITHUB_RUN_ID/$GITHUB_RUN_ATTEMPT/$GITHUB_SHA/$lane"
base="repos/$GITHUB_REPOSITORY"
# Checkout and runner preparation also consume the claim window.
started=$(timeout 10 gh api "$base/actions/runs/$GITHUB_RUN_ID/attempts/$GITHUB_RUN_ATTEMPT/jobs?per_page=100" |
  jq -er --arg prefix "Mini $lane #" '[.jobs[] | select((.name|startswith($prefix)) and .status=="in_progress")] | if length==1 then .[0].started_at else empty end')
start=$(jq -nr --arg ts "$started" '$ts|fromdateiso8601')
deadline=$((start+50))
claimed=false
reserved=false
reason=no-claim
while true; do
  now=$(date +%s)
  if result=$(timeout 10 gh api "$base/commits/$HEAD_SHA/statuses?per_page=100" |
      jq -r --arg key "$context" 'first(.[]|select(.creator.id==45305047 and .context==$key)| if env.MINI_ASYNC=="true" and ((.target_url // "") | startswith("https://github.com/"+env.GITHUB_REPOSITORY+"/actions/runs/"+env.GITHUB_RUN_ID+"/job/")) and (.description=="claimed" or .description=="standby" or .description=="offer") then "deferred"
      elif .description=="standby" then "standby:"+(.created_at|fromdateiso8601|tostring) else .description end) // empty'); then
    if [[ $result == deferred ]]; then
      echo route=deferred >> "$GITHUB_OUTPUT"
      exit 0
    fi
    case "$result" in
      standby:*)
        stamp=${result#standby:}
        [[ $stamp =~ ^[0-9]+$ ]] || exit 1
        if (( now - stamp > 210 )); then reason=standby-expired; break; fi
        deadline=$((now+230)) ;;
      offer) echo route=standby >> "$GITHUB_OUTPUT"; exit 0 ;;
      pass) [[ $lane != candidate ]] || exit 1; echo route=mini >> "$GITHUB_OUTPUT"; exit 0 ;;
      fail) echo "::error::Mini $lane failed"; exit 1 ;;
      claimed)
        if ! $claimed; then deadline=$((now+1290)); claimed=true; fi ;;
      busy:*)
        if ! $claimed && ! $reserved; then
          n=${result#busy:}
          [[ $lane == desktop && $n =~ ^[1-9][0-9]{1,2}$ && $n -ge 60 && $n -le 220 ]] || exit 1
          deadline=$((start+n+20))
          reason=busy-timeout
          reserved=true
        fi ;;
      cloud:*)
        reason=${result#cloud:}
        case "$reason" in
          disk|memory|cpu|sample|idle|setup|download|sync|install|resolve|boot|busy-timeout|unavailable|policy|volume) break ;;
          *) echo "::error::Unknown Mini interruption"; exit 1 ;;
        esac ;;
      '') ;;
      *) exit 1 ;;
    esac
    if ! $claimed && (( now >= deadline )); then break; fi
  fi
  if (( now >= deadline )); then echo "::error::Mini dispatch lost contact"; exit 1; fi
  sleep 5
done
echo "Mini $lane → hosted ($reason, $((now-start))s)" >> "$GITHUB_STEP_SUMMARY"
echo route=hosted >> "$GITHUB_OUTPUT"
