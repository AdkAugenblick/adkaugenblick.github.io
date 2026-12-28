#!/usr/bin/env bash
set -euo pipefail
if [ "$(id -u)" = 0 ]; then
  echo "Run as james, not root." >&2; exit 1
fi
ref="${1:-}"
if [[ ! "$ref" =~ ^[a-f0-9]{40}$ ]]; then echo "Provide pinned commit SHA." >&2; exit 1; fi
base="https://raw.githubusercontent.com/AdkAugenblick/adkaugenblick.github.io/$ref/wetterfrosch/live-wind"
dest="$HOME/wetterfrosch-live"
mkdir -p "$dest"
chmod 700 "$dest"
test -c /dev/spidev0.0 || { echo "SPI device missing"; exit 1; }
python3 -c 'import spidev' || { echo "Install python3-spidev first"; exit 1; }
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
curl -fLsS "$base/receiver.py" -o "$tmp"
python3 "$tmp" --self-test
# The previous installation already verified five actual station packets.
# Provision a scoped device login; no admin key, password prompt, or repeat RF test.
install -m 600 "$tmp" "$dest/receiver.py"
echo "Pairing the receiver automatically..."
WF_PAIR_TOKEN="${2:-}" python3 "$dest/receiver.py" --pair --credential-file "$dest/station.password"
chmod 600 "$dest/station.password"
if systemctl is-active --quiet wetterfrosch-live.service; then
  sudo systemctl stop wetterfrosch-live.service
fi
service=$(mktemp)
cat > "$service" <<UNIT
[Unit]
Description=Wetterfrosch receive-only Davis live wind relay
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$(id -un)
WorkingDirectory=$dest
ExecStart=/usr/bin/python3 -u $dest/receiver.py --credential-file $dest/station.password
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=$dest
UMask=0077

[Install]
WantedBy=multi-user.target
UNIT
sudo install -m 644 "$service" /etc/systemd/system/wetterfrosch-live.service
rm -f "$service"
sudo systemctl daemon-reload
sudo systemctl enable --now wetterfrosch-live.service
echo "Receiver installed. Waiting for its first live packet (up to 90 seconds)..."
for i in $(seq 1 18); do
  if sudo journalctl -u wetterfrosch-live.service --since "2 minutes ago" --no-pager | grep -q "First verified station broadcast accepted"; then
    echo "SUCCESS: Live station broadcast accepted."; break
  fi
  sleep 5
done
sudo systemctl status wetterfrosch-live.service --no-pager
echo "Use: sudo journalctl -u wetterfrosch-live -n 15 --no-pager"
