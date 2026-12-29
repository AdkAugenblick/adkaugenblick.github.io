/* Official NWS alerts for the public Elizabethtown area, independent of station readings. */
(() => {
  "use strict";
  const root = document.getElementById("nws-alerts");
  if (!root) return;
  const URL = "https://api.weather.gov/alerts/active?point=44.2289,-73.6236";
  const SOURCE = "https://forecast.weather.gov/MapClick.php?lat=44.2289&lon=-73.6236";
  const KEY = "wetterfrosch:nws-alerts:elizabethtown:v2";
  const POLL = 60_000, FRESH = 3 * POLL;
  const TZ = "America/New_York";
  const date = s => Number.isFinite(typeof s === "number" ? s : Date.parse(s)) ? new Date(s).toLocaleString("en-US", {
    timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric",
    minute: "2-digit", timeZoneName: "short"
  }) : "";
  const now = () => Date.now();
  const el = (tag, value = "", cls = "") => {
    const node = document.createElement(tag);
    node.textContent = value;
    if (cls) node.className = cls;
    return node;
  };
  const style = el("style", `
    #nws-alerts{margin:14px 0;color:var(--ink);line-height:1.4}
    #nws-alerts .nws-top{display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap}
    #nws-alerts .nws-heading{font:700 18px/1.25 system-ui,sans-serif;margin:0}
    #nws-alerts .nws-meta{font-size:13px;color:var(--muted);margin:4px 0;line-height:1.4}
    #nws-alerts .nws-list{display:grid;gap:8px;margin-top:8px}
    #nws-alerts .nws-card{color:#30210d;background:#fff6de;border:1px solid #c98627;border-left:6px solid #c07c14;border-radius:12px;padding:12px 14px;overflow-wrap:anywhere}
    #nws-alerts .nws-card.warning{background:#fff0ef;color:#5d1818;border-color:#c53b35}
    #nws-alerts .nws-card.advisory{background:#edf5ff;color:#183b5c;border-color:#5281a9}
    #nws-alerts .nws-event{font:750 clamp(19px,5vw,24px)/1.2 system-ui,sans-serif;margin:0 0 5px}
    #nws-alerts .nws-time{font-size:15px;line-height:1.4;margin:3px 0}
    #nws-alerts .nws-details{font-size:15px;margin-top:6px}
    #nws-alerts .nws-details p{white-space:pre-line;margin:7px 0}
    #nws-alerts .nws-details summary{font-weight:650;cursor:pointer}
    #nws-alerts .nws-status-offline{color:var(--ink);border:1px solid #c98627;border-radius:8px;padding:8px}
    #nws-alerts.no-reports .nws-list{display:none}
    @media(prefers-color-scheme:dark){
      #nws-alerts .nws-card{background:#3b2d16;color:#fff2d1;border-color:#ecad4b}
      #nws-alerts .nws-card.warning{background:#442725;color:#ffe5e3;border-color:#ff8b86}
      #nws-alerts .nws-card.advisory{background:#23374b;color:#e2efff;border-color:#86b9e6}
    }
  `);
  document.head.append(style);
  const header = el("div", "", "nws-top");
  const heading = el("h2", "Official NWS alerts", "nws-heading");
  const link = el("a", "Elizabethtown forecast", "nws-meta");
  link.href = SOURCE;
  header.append(heading, link);
  const status = el("p", "Checking Elizabethtown alerts…", "nws-meta");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const list = el("div", "", "nws-list");
  root.replaceChildren(header, status, list);

  function normalize(payload) {
    if (!Array.isArray(payload?.features)) throw Error("Incomplete NWS alerts response");
    const seen = new Set();
    const items = [];
    for (const feature of payload.features) {
      const p = feature?.properties;
      if (!p || typeof p.event !== "string" || typeof p.status !== "string") throw Error("Invalid NWS alert");
      if (p.status !== "Actual" || p.messageType === "Cancel") continue;
      const id = feature.id || p.id;
      if (typeof id !== "string" || !id || !Number.isFinite(Date.parse(p.expires))) throw Error("Invalid NWS alert identifiers/times");
      if (seen.has(id)) continue;
      seen.add(id);
      items.push({
        id, event:p.event, severity:p.severity, onset:p.onset, effective:p.effective,
        ends:p.ends, expires:p.expires, headline:p.headline, description:p.description,
        instruction:p.instruction, senderName:p.senderName
      });
    }
    return items;
  }
  const tone = event => /warning|emergency/i.test(event) ? "warning" :
    /watch/i.test(event) ? "watch" : "advisory";
  const rank = a => ({warning:0,watch:1,advisory:2}[tone(a.event)]);
  const sev = a => ({Extreme:0,Severe:1,Moderate:2,Minor:3}[a.severity] ?? 4);
  const active = (items, t) => items.filter(a => {
    const end = Date.parse(a.ends || a.expires);
    return Number.isFinite(end) && end > t;
  }).sort((a,b) => rank(a)-rank(b) || sev(a)-sev(b) || a.event.localeCompare(b.event));

  let snapshot = null, busy = false, lastError = false, rendered = "";
  try {
    const cached = JSON.parse(localStorage.getItem(KEY) || "null");
    if (cached && Number.isFinite(cached.checkedAt) && cached.checkedAt <= now() &&
        Array.isArray(cached.items) && cached.items.every(a => typeof a?.event === "string" &&
          typeof a.id === "string" && Number.isFinite(Date.parse(a.expires)))) snapshot = cached;
  } catch {}

  function render() {
    const t = now();
    const recent = snapshot && t - snapshot.checkedAt < FRESH;
    const stale = !recent || lastError;
    // Keep last known notices visible when the feed is unavailable, but never imply a cached empty response is current.
    const items = snapshot ? active(snapshot.items,t) : [];
    root.classList.toggle("no-reports", items.length === 0);
    heading.textContent = items.length ? "⚠️ " + items.length + " official NWS alert" + (items.length === 1 ? "" : "s") : "Official NWS alerts";
    const message = !snapshot
      ? (lastError ? "Alert feed unavailable · Current alert status unknown. Check NWS directly." : "Checking Elizabethtown alerts…")
      : stale
        ? "Alert status not current · Last successful check " + date(snapshot.checkedAt) + ". Check NWS directly."
        : (items.length ? "Elizabethtown area · Updated " : "No alerts issued for the Elizabethtown area · Checked ") + date(snapshot.checkedAt);
    if (status.textContent !== message) status.textContent = message;
    status.classList.toggle("nws-status-offline", stale && (lastError || !!snapshot));
    const signature = JSON.stringify(items.map(a => [a, Date.parse(a.onset || a.effective) > t]));
    if (rendered === signature) return;
    rendered = signature;
    const opened = new Set([...list.querySelectorAll("details[open]")].map(d => d.dataset.alertId));
    list.replaceChildren();
    for (const a of items) {
      const card = el("article", "", "nws-card " + tone(a.event));
      card.append(el("h3", a.event, "nws-event"));
      const start = a.onset || a.effective;
      const startText = date(start);
      if (startText) card.append(el("p", (Date.parse(start) > t ? "Begins " : "Since ") + startText, "nws-time"));
      const endText = date(a.ends || a.expires);
      if (endText) card.append(el("p", (a.ends ? "Through " : "Alert expires ") + endText, "nws-time"));
      const details = el("details", "", "nws-details");
      details.dataset.alertId = a.id;
      details.open = opened.has(a.id);
      details.append(el("summary","Official details and precautions"));
      if (a.headline) details.append(el("p",a.headline));
      if (a.description) details.append(el("p",a.description));
      if (a.instruction) details.append(el("p",a.instruction));
      if (a.senderName) details.append(el("p","Issuing forecast office: "+a.senderName+". Alert location: Elizabethtown, NY."));
      card.append(details);
      list.append(card);
    }
  }
  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      const response = await fetch(URL, {
        cache:"no-cache", headers:{Accept:"application/geo+json"},
        signal:AbortSignal.timeout(12_000)
      });
      if (!response.ok) throw Error("NWS HTTP " + response.status);
      const items = normalize(await response.json());
      snapshot = {checkedAt:now(),items};
      lastError = false;
      try { localStorage.setItem(KEY,JSON.stringify(snapshot)); } catch {}
    } catch {
      lastError = true;
    } finally {
      busy = false;
      render();
    }
  }
  // A cached snapshot is only confirmed after a successful live fetch on this page.
  if (snapshot) lastError = true;
  render();
  refresh();
  setInterval(refresh,POLL);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { render(); refresh(); } });
  window.addEventListener("online",refresh);
  window.addEventListener("offline",() => {lastError=true;render();});
  document.getElementById("refresh")?.addEventListener("click",refresh);
})();
