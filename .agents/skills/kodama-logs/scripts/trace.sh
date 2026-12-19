#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../../../packages/agents"
cf=./node_modules/.bin/cf
bucket=kodama-archive
usage() {
  printf '%s\n' 'trace.sh events agents|ui FROM_MS TO_MS' 'trace.sh index|payload-index AGENT_ID [AFTER_FILENAME]' 'trace.sh steps AGENT_ID FILENAME [SUBMISSION]' 'trace.sh messages AGENT_ID FILENAME SUBMISSION' 'trace.sh payload AGENT_ID FILENAME SUBMISSION SEQ' >&2
  exit 2
}

if [[ ${1:-} == events ]]; then
  [[ $# == 4 && $2 =~ ^(agents|ui)$ && $3 =~ ^[1-9][0-9]{12}$ && $4 =~ ^[1-9][0-9]{12}$ && $3 -lt $4 ]] || usage
  query=$(jq -cn --arg worker "kodama-$2" --argjson from "$3" --argjson to "$4" '{
    queryId:"kodama-incident",view:"events",timeframe:{from:$from,to:$to},limit:2000,
    parameters:{filters:[{key:"$workers.scriptName",operation:"eq",type:"string",value:$worker}]}
  }')
  "$cf" o11y telemetry query --body "$query" | jq -c '
    .events.events | if length >= 2000 then error("narrow the window: result limit reached") else . end |
    sort_by(.timestamp)[] | .["$workers"] as $w | .source as $s |
    select(($s.message? // "" | tostring | startswith("chat.")) or ($w.outcome != null and $w.outcome != "ok") or $s.level? == "error") |
    {at:.timestamp,workerVersion:$w.scriptVersion.id,workerOutcome:$w.outcome} +
    (if ($s.message? // "" | tostring | startswith("chat.")) then
      ($s | {message,agentId,submissionId,submissionIds,taskId,tool,outcome,stage,reason,admitted,status,stopReason,durationMs})
     else {message:"worker incident"} end) | with_entries(select(.value != null))'
  exit
fi

[[ $# -ge 2 && $2 =~ ^[A-Za-z0-9_-]{1,64}$ ]] || usage
prefix="archive/$2/diagnostics/v1/"
filename='^[0-9]{16}-[0-9]+(-payload)?\.jsonl\.gz$'
if [[ $1 == index || $1 == payload-index ]]; then
  if [[ $1 == payload-index ]]; then prefix="archive/$2/messages/v1/"; fi
  args=()
  if [[ $# == 3 && $3 =~ $filename ]]; then
    args=(--start-after "$prefix$3")
  elif [[ $# != 2 ]]; then
    usage
  fi
  "$cf" r2 objects list --bucket-name "$bucket" --prefix "$prefix" --per-page 1000 "${args[@]}" |
    jq -r '.[] | [.last_modified, (.key | split("/") | last)] | @tsv'
  exit
fi

[[ $# -ge 3 && $# -le 5 && $3 =~ $filename && ${4:-0} =~ ^(0|[1-9][0-9]*)$ ]] || usage
case $1 in
  steps) [[ $# -le 4 ]] || usage ;;
  payload) [[ $# == 5 && $5 =~ ^[1-9][0-9]*$ ]] || usage; prefix="archive/$2/messages/v1/" ;;
  messages) [[ $# == 4 ]] || usage; prefix="archive/$2/messages/v1/" ;;
  *) usage ;;
esac
"$cf" r2 objects get "$prefix$3" --bucket-name "$bucket" | gzip -dc |
  jq -c --arg mode "$1" --arg agent "$2" --argjson submission "${4-null}" --argjson seq "${5-null}" '
    select(.agentId == $agent and ($submission == null or ($submission == 0 and .submissionIds == []) or (.submissionIds | index($submission) != null))) |
    if $mode == "payload" then select(.seq == $seq)
    elif $mode == "messages" then select(.text != null and .text != "") | del(.toolCalls)
    else . end'
