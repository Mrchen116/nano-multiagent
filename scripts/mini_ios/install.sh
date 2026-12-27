#!/bin/bash
# Run as the operator. Only the static daemon definition needs root installation.
set -euo pipefail
task=${1:-ios}
case "$task" in
  ios) user=nanoci ;;
  desktop|archive) user="nano$task" ;;
  *) exit 2 ;;
esac
cd "/Users/Shared/nano-$task-live"
file="io.nano.$task-worker.plist"
id "$user"
[[ -x node/bin/node && -x node/bin/pnpm && -d out && -r worker.sb && -r worker.py && -r run.sh ]]
if [[ "$task" == desktop ]]; then
  [[ -x rust/bin/rustc && -x rust/bin/cargo ]]
fi
/usr/bin/plutil -lint "$file"
[[ $(/usr/libexec/PlistBuddy -c 'Print :UserName' "$file") == "$user" ]]
if ! /bin/launchctl print "system/io.nano.$task-worker" >/dev/null 2>&1; then
  /usr/bin/sudo /usr/bin/install -o root -g wheel -m 644 "$file" "/Library/LaunchDaemons/$file"
  /usr/bin/sudo /bin/launchctl bootstrap system "/Library/LaunchDaemons/$file"
fi
/bin/launchctl print "system/io.nano.$task-worker" | grep -E 'state =|pid =|username ='
