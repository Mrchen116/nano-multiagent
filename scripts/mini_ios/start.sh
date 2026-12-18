#!/bin/bash
set -eu
[[ $(id -un) = nanoci ]]
cd /Users/nanoci
exec /usr/bin/env -i HOME=/Users/nanoci USER=nanoci LOGNAME=nanoci LANG=en_US.UTF-8 PATH=/usr/bin:/bin:/usr/sbin:/sbin SHELL=/bin/bash /opt/homebrew/bin/tmux -L nano-ios-live -f /dev/null new-session -d -s ios-test /usr/bin/nice -n 12 /usr/bin/python3 -IB /Users/Shared/nano-ios-live/worker.py
