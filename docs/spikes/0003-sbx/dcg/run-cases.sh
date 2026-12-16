#!/bin/bash
# Usage (inside a sandbox with dcg at /usr/local/bin/dcg and /etc/dcg configured): run-cases.sh cases.tsv
# Feeds each command to dcg as a Claude PreToolUse(Bash) payload under bypassPermissions and compares deny/allow.
cases="$1"; pass=0; fail=0
while IFS=$'\t' read -r expect group cmd; do
  [ -z "$expect" ] && continue; case "$expect" in \#*) continue;; esac
  payload=$(jq -cn --arg c "$cmd" '{hook_event_name:"PreToolUse",tool_name:"Bash",tool_input:{command:$c},cwd:"/home/agent/workspace/proj",permission_mode:"bypassPermissions",session_id:"spike"}')
  out=$(cd /home/agent/workspace/proj && printf '%s' "$payload" | /usr/local/bin/dcg 2>/tmp/dcg-err); code=$?
  decision=$(printf '%s' "$out" | jq -r '.hookSpecificOutput.permissionDecision // empty' 2>/dev/null)
  if [ "$decision" = "deny" ] || [ "$code" = "2" ]; then got=deny; else got=allow; fi
  rule=$(printf '%s' "$out" | jq -r '.hookSpecificOutput.permissionDecisionReason // empty' 2>/dev/null | grep -oE '[a-z_]+(\.[a-z_]+)*:[a-z0-9_-]+' | head -1)
  if [ "$got" = "$expect" ]; then pass=$((pass+1)); mark=ok; else fail=$((fail+1)); mark=MISMATCH; fi
  printf '%-8s %-9s %-6s exit=%s %-40s %s\n' "$mark" "$group" "$got" "$code" "${rule:--}" "$cmd"
done < "$cases"
echo "pass=$pass fail=$fail"
