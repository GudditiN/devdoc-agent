#!/bin/zsh -l
# One command: starts the agent if it is stopped, stops it if it is running.
path+=(/opt/homebrew/bin /usr/local/bin $HOME/.local/bin)
project=${0:A:h:h}
log="$HOME/.devops-agent/agent.log"
running="$project/node_modules/.bin/tsx src/index.ts"

say() {
  print -- "$1"
  osascript -e "display notification \"$1\" with title \"DevOps Agent\"" >/dev/null 2>&1
}

if pgrep -f "$running" >/dev/null; then
  pkill -f "$running"
  for i in {1..20}; do pgrep -f "$running" >/dev/null || break; sleep 0.5; done
  if pgrep -f "$running" >/dev/null; then say "Could not stop the agent."; exit 1; fi
  say "Stopped."
  exit 0
fi

cd "$project" || exit 1
mkdir -p "${log:h}"
print -- "--- started $(date)" >> "$log"
# A new session of its own, so closing this window leaves the agent running.
perl -MPOSIX -e 'fork and exit; POSIX::setsid(); exec @ARGV' npm start >> "$log" 2>&1 < /dev/null
print "Starting..."
sleep 8
if pgrep -f "$running" >/dev/null; then
  say "Running. Run it again to stop."
else
  say "It did not start. See the log below."
  tail -n 20 "$log"
  exit 1
fi
