# Wetterfrosch live wind (staging)
Receive-only CC1101 / Davis Vantage Vue station 1. The documented wiring and SPI device must already be configured. Run install.sh with the commit SHA; the installer verifies five consecutive received/decoded station packets before enabling service. It prompts for the dedicated Supabase project secret key in the Pi terminal and saves it with mode 0600, never in GitHub.

Direct REST Realtime broadcasts are ephemeral (no persist flag, no database broadcast or replay). The receiver discards stale unpublished samples, never writes raw packets to disk, and only reports counters in service logs. It tracks the latest sensor gust in memory for 120 seconds. Every 15 minutes it saves aggregate count, mean speed, speed-weighted circular direction, peak sample speed and maximum sensor gust when available. No weather forecast model is changed. Aggregate reads/writes are server-only via RLS; public web clients can subscribe to the private broadcast topic read-only. No client sends.

The production app is not changed by this staging branch. Confirm 5 real readings, then confirm accepted broadcast counters and observed live browser values before merging only app/receiver files into main without replacing the weather collector's changing data. Over time, quarter-hour summaries can calibrate wind forecasts; don't treat them as an already-trained local model.

Free-tier usage: continuous 2.5625-second broadcasts approach ~1.05 million sends/31-day month, plus each viewer delivery; keep an eye on the shared organization's quota. Web client disconnects when hidden or on a different tab. No paid plan is required or authorized. A burst of viewing can exhaust the free quota.

Reference: https://github.com/cmatteri/CC1101-Weather-Receiver (MIT; radio register parameters and US channel frequency order).
