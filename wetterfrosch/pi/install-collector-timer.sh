#!/usr/bin/env bash
# Install the independent Wetterfrosch observation recovery timer on Raspberry Pi OS.
# Run with sudo. The token is requested locally and never printed or committed.
set -euo pipefail
if [[ $EUID != 0 ]]; then
  echo "Run this installer with sudo." >&2
  exit 1
fi
for cmd in python3 systemctl install mktemp; do
  command -v "$cmd" >/dev/null || { echo "Missing required command: $cmd" >&2; exit 1; }
done
umask 077
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT

cat > "$stage/collector-trigger.py" <<'PYTHON'
#!/usr/bin/env python3
"""Check published Wetterfrosch observation freshness; request a collector run when needed."""
import argparse
import datetime as dt
import json
import os
from pathlib import Path
import sys
import urllib.error
import urllib.request

REPO = "AdkAugenblick/adkaugenblick.github.io"
API = "https://api.github.com"
LATEST = f"{API}/repos/{REPO}/contents/wetterfrosch/data/latest.json?ref=main"
DISPATCH = f"{API}/repos/{REPO}/actions/workflows/wetterfrosch.yml/dispatches"
MAX_FRESH_AGE_MINUTES = 12
HEADERS = {
    "User-Agent": "Wetterfrosch-Pi-Collector-Trigger/1",
    "X-GitHub-Api-Version": "2026-03-10",
}

def freshness_minutes():
    # Public data: no credential sent to the observation endpoint.
    req = urllib.request.Request(
        LATEST,
        headers={**HEADERS, "Accept": "application/vnd.github.raw+json", "Cache-Control": "no-cache"},
    )
    with urllib.request.urlopen(req, timeout=15) as response:
        row = json.load(response)
    stamp = dt.datetime.fromisoformat(row["observed_at"].replace("Z", "+00:00"))
    if stamp.tzinfo is None:
        raise ValueError("Observation timestamp is not timezone-aware")
    return (dt.datetime.now(dt.timezone.utc) - stamp).total_seconds() / 60

def dispatch(token: str):
    req = urllib.request.Request(
        DISPATCH,
        data=json.dumps({"ref": "main"}).encode("utf-8"),
        headers={
            **HEADERS,
            "Accept": "application/vnd.github+json",
            "Content-Type": "application/json",
            "Authorization": "Bearer " + token,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as response:
        print(f"Collector dispatch accepted (HTTP {response.status}).", flush=True)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--token-file", type=Path)
    args = parser.parse_args()
    if not args.force:
        try:
            age = freshness_minutes()
            print(f"Published observation age: {age:.1f} minutes.", flush=True)
            # A fresh reading means the normal GitHub schedule already succeeded.
            if -2 <= age <= MAX_FRESH_AGE_MINUTES:
                print("Reading is fresh; no extra collector run needed.", flush=True)
                return 0
        except (OSError, ValueError, TypeError, KeyError):
            print("Freshness check unavailable; requesting a collector run.", flush=True)
    token_file = args.token_file or Path(os.environ["CREDENTIALS_DIRECTORY"]) / "github-token"
    try:
        token = token_file.read_text(encoding="utf-8").strip()
        if not token:
            raise ValueError("Empty GitHub token")
        dispatch(token)
    except urllib.error.HTTPError as exc:
        print(f"GitHub rejected dispatch (HTTP {exc.code}). Check token permissions and organization approval.", file=sys.stderr)
        return 1
    except (OSError, ValueError):
        print("Collector dispatch failed; check network and token configuration.", file=sys.stderr)
        return 1
    return 0

if __name__ == "__main__":
    sys.exit(main())
PYTHON

cat > "$stage/wetterfrosch-collector-trigger.service" <<'SERVICE'
[Unit]
Description=Wetterfrosch independent weather collector trigger
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
DynamicUser=yes
LoadCredential=github-token:/etc/wetterfrosch-collector/github-token
ExecStart=/usr/bin/python3 /usr/local/lib/wetterfrosch-collector/collector-trigger.py
TimeoutStartSec=60
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
SERVICE

cat > "$stage/wetterfrosch-collector-trigger.timer" <<'TIMER'
[Unit]
Description=Check Wetterfrosch after each quarter-hour observation

[Timer]
OnCalendar=*-*-* *:06,21,36,51:00
AccuracySec=15s
Persistent=yes
Unit=wetterfrosch-collector-trigger.service

[Install]
WantedBy=timers.target
TIMER

echo "Create a fine-grained GitHub token for AdkAugenblick/adkaugenblick.github.io with Actions: Read and write."
echo "Do not paste the token into chat. The following prompt does not echo it."
read -r -s -p "GitHub token: " token </dev/tty
echo
if [[ -z "$token" ]]; then
  echo "No token entered; nothing installed." >&2
  exit 1
fi
printf '%s\n' "$token" > "$stage/github-token"
unset token

# An actual dispatch verifies token authorization before changing the installed timer.
echo "Testing GitHub collector dispatch..."
/usr/bin/python3 "$stage/collector-trigger.py" --force --token-file "$stage/github-token"

install -d -m 0755 /usr/local/lib/wetterfrosch-collector
install -d -m 0700 /etc/wetterfrosch-collector
install -m 0644 "$stage/collector-trigger.py" /usr/local/lib/wetterfrosch-collector/collector-trigger.py
install -m 0600 "$stage/github-token" /etc/wetterfrosch-collector/github-token
install -m 0644 "$stage/wetterfrosch-collector-trigger.service" /etc/systemd/system/
install -m 0644 "$stage/wetterfrosch-collector-trigger.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now wetterfrosch-collector-trigger.timer
systemctl list-timers --all wetterfrosch-collector-trigger.timer
echo "Installed. The existing Davis wind receiver and GitHub schedule are unchanged."
echo "Logs: journalctl -u wetterfrosch-collector-trigger.service -n 30 --no-pager"
