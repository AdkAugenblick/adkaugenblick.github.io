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
if systemctl is-active --quiet wetterfrosch-live.service; then
  sudo systemctl stop wetterfrosch-live.service
fi
echo "Verifying five actual station packets (up to three minutes, no upload)..."
python3 "$tmp" --verify
install -m 600 "$tmp" "$dest/receiver.py"
if [ ! -s "$dest/relay.key" ]; then
  echo
  echo "Open https://supabase.com/dashboard/project/alrhbqwxvawmlvsetgch/settings/api-keys"
  echo "Use ONLY the new wetterfrosch-live project's Secret key (sb_secret_...)."
  echo "Paste it here (input hidden); never put it in GitHub or chat."
  read -rsp "Secret key: " key
  echo
  if [[ "$key" != sb_secret_* ]]; then
    echo "Expected a modern Supabase secret key starting sb_secret_." >&2; exit 1
  fi
  (umask 077; printf '%s\n' "$key" > "$dest/relay.key")
  unset key
fi
chmod 600 "$dest/relay.key"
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
ExecStart=/usr/bin/python3 -u $dest/receiver.py --key-file $dest/relay.key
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
echo "Receiver installed. Checking the service (only counts/status in logs):"
sleep 3
sudo systemctl status wetterfrosch-live.service --no-pager
echo "Use: sudo journalctl -u wetterfrosch-live -n 15 --no-pager"
