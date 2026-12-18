#!/bin/bash
# Run as the operator. Only the static daemon definition needs root installation.
set -euo pipefail
cd /Users/Shared/nano-ios-live
file=io.nano.ios-worker.plist
/usr/bin/plutil -lint "$file"
[[ $(/usr/libexec/PlistBuddy -c 'Print :UserName' "$file") == nanoci ]]
if ! /bin/launchctl print system/io.nano.ios-worker >/dev/null 2>&1; then
  /usr/bin/sudo /usr/bin/install -o root -g wheel -m 644 "$file" "/Library/LaunchDaemons/$file"
  /usr/bin/sudo /bin/launchctl bootstrap system "/Library/LaunchDaemons/$file"
fi
/bin/launchctl print system/io.nano.ios-worker | grep -E 'state =|pid =|username ='
