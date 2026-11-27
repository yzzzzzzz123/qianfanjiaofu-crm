#!/usr/bin/env bash
# Read-only inventory for a shared Linux host. No installation or service changes.
# Redirect stdout/stderr to a file in your own directory if a report is needed.
set -u
export LC_ALL=C

section() { printf '\n## %s\n' "$1"; }
bounded() {
  if command -v timeout >/dev/null 2>&1; then
    timeout -k 2 15 "$@"
  else
    printf 'SKIPPED: timeout command unavailable; bounded query not run.\n'
    return 1
  fi
}

if [[ "$(uname -s)" != Linux ]]; then
  printf 'This script only supports Linux. No checks performed.\n' >&2
  exit 2
fi

printf 'Delivery management: shared-server read-only report v1\n'
printf 'Time (Asia/Shanghai): '
TZ=Asia/Shanghai date '+%Y-%m-%d %H:%M:%S %Z'
printf 'No credentials, environment variables, database contents or site configuration are collected.\n'
printf 'This is a point-in-time sample, not a capacity or peak-load acceptance result.\n'

section 'OS / CPU / uptime'
uname -srmo
if [[ -r /etc/os-release ]]; then
  awk -F= '$1=="PRETTY_NAME" {print $0}' /etc/os-release
fi
if command -v getconf >/dev/null 2>&1; then getconf _NPROCESSORS_ONLN; fi
if command -v uptime >/dev/null 2>&1; then uptime; fi

section 'Host memory (MiB)'
if command -v free >/dev/null 2>&1; then free -m; fi
if [[ -r /proc/meminfo ]]; then
  awk '/^(MemTotal|MemAvailable|SwapTotal|SwapFree):/ {printf "%s %.1f MiB\n",$1,$2/1024}' /proc/meminfo
fi
section 'Short CPU / memory pressure sample'
if command -v vmstat >/dev/null 2>&1; then
  bounded vmstat 1 3 || printf 'vmstat sample incomplete.\n'
else
  printf 'vmstat unavailable; no software installed.\n'
fi

section 'Disk capacity and inode usage'
df -hP /
df -iP /
if [[ -d /www ]]; then df -hP /www; df -iP /www; fi

section 'Listening TCP ports (port numbers only)'
if command -v ss >/dev/null 2>&1; then
  if listeners=$(ss -H -lnt 2>/dev/null); then
    printf '%s\n' "$listeners" | awk 'NF>=4 {p=$4;sub(/^.*:/,"",p);if(p~/^[0-9]+$/)print p}' | sort -nu
    printf 'Candidate 18094: '
    printf '%s\n' "$listeners" | awk 'NF>=4 && $4~/:18094$/ {used=1} END {print used?"TCP listener present":"No TCP listener found; Docker mappings still need checking"}'
  else
    printf 'ss query failed; port availability is unknown.\n'
  fi
else
  printf 'ss unavailable; port availability is unknown.\n'
fi

section 'BaoTa / web-server binary presence (no configuration read)'
for item in /www/server/panel /www/server/nginx/sbin/nginx /www/server/apache/bin/httpd; do
  if [[ -e "$item" ]]; then printf 'Found: %s\n' "$item"; fi
done

section 'Docker (local /var/run/docker.sock only)'
if ! command -v docker >/dev/null 2>&1; then
  printf 'Docker CLI unavailable; no software installed.\n'
  exit 0
fi
if [[ ! -S /var/run/docker.sock ]]; then
  printf 'Default local socket unavailable. Rootless/custom Docker is not queried.\n'
  exit 0
fi
if [[ ! -r /var/run/docker.sock || ! -w /var/run/docker.sock ]]; then
  printf 'Current account lacks socket access. No sudo, chmod or group changes performed.\n'
  exit 0
fi
docker_cli=(docker --host unix:///var/run/docker.sock)
if ! bounded "${docker_cli[@]}" version --format '{{.Server.Version}}'; then
  printf 'Local Docker query failed. No daemon or context changes performed.\n'
  exit 0
fi

section 'Docker Compose plugin version (if installed)'
bounded "${docker_cli[@]}" compose version --short || printf 'Compose plugin unavailable; no software installed.\n'

section 'Running container names / status / published ports'
bounded "${docker_cli[@]}" ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}' || printf 'Container listing incomplete.\n'
section 'Single sample of running container resource use'
bounded "${docker_cli[@]}" stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.MemPerc}}\t{{.PIDs}}' || printf 'Container sample incomplete.\n'

section 'Existing container resource limits (maximum 100 running containers)'
if ids=$(bounded "${docker_cli[@]}" ps -q); then
  selected_ids=()
  while IFS= read -r id; do
    [[ "$id" =~ ^[a-f0-9]{12,64}$ ]] || continue
    if [[ ${#selected_ids[@]} -ge 100 ]]; then
      printf 'Only the first 100 running containers are inspected.\n'
      break
    fi
    selected_ids+=("$id")
  done <<< "$ids"
  if [[ ${#selected_ids[@]} -gt 0 ]]; then
    bounded "${docker_cli[@]}" inspect --type container --format '{{.Name}} memory_bytes={{.HostConfig.Memory}} nano_cpus={{.HostConfig.NanoCpus}} cpu_quota={{.HostConfig.CpuQuota}} cpu_period={{.HostConfig.CpuPeriod}} pids_limit={{.HostConfig.PidsLimit}} log_driver={{.HostConfig.LogConfig.Type}}' "${selected_ids[@]}" || printf 'Resource-limit query incomplete.\n'
  else
    printf 'No running containers found.\n'
  fi
fi

section 'Docker storage filesystem capacity'
if docker_root=$(bounded "${docker_cli[@]}" info --format '{{.DockerRootDir}}'); then
  if [[ "$docker_root" = /* && "$docker_root" != *$'\n'* && -d "$docker_root" ]]; then
    df -hP "$docker_root"
    df -iP "$docker_root"
  else
    printf 'Docker storage path unavailable; no directory scan performed.\n'
  fi
fi
printf '\nRead-only report complete. Container names and port mappings may be internal information.\n'
