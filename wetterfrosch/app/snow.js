/* Wetterfrosch regional conditions and winter outlook. Separate from local Davis observations. */
(() => {
  "use strict";
  const URL = "https://api.open-meteo.com/v1/forecast?latitude=44.2&longitude=-73.6&current=weather_code,is_day&hourly=snowfall,snow_depth&daily=snowfall_sum&timezone=America%2FNew_York&past_days=2&forecast_days=7&timeformat=unixtime";
  const KEY = "wetterfrosch:snow:v2", FRESH = 15 * 60e3, MAX_AGE = 6 * 3600e3;
  const TZ = "America/New_York";
  const dateKey = ms => new Intl.DateTimeFormat("en-CA", {timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit"}).format(ms);
  const localTime = ms => new Intl.DateTimeFormat("en-US", {timeZone: TZ, month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short"}).format(ms);
  const valid = n => typeof n === "number" && Number.isFinite(n) && n >= 0;
  const inches = (value, unit) => !valid(value) ? null : unit === "cm" ? value / 2.54 : unit === "m" ? value / .0254 : /^(inch|in)$/.test(unit) ? value : null;
  const amount = n => !valid(n) ? "—" : n > 0 && n < .05 ? "<0.1 in" : n.toFixed(1) + " in";
  // WMO weather interpretation codes, with night-aware icons for clear skies.
  const CONDITIONS = {
    0:["Clear sky","☀️","🌙"],1:["Mostly clear","🌤️","🌙"],2:["Partly cloudy","⛅","☁️"],3:["Overcast","☁️"],
    45:["Fog","🌫️"],48:["Freezing fog","🌫️"],51:["Light drizzle","🌦️"],53:["Drizzle","🌦️"],55:["Heavy drizzle","🌧️"],
    56:["Light freezing drizzle","🧊"],57:["Freezing drizzle","🧊"],61:["Light rain","🌦️"],63:["Rain","🌧️"],65:["Heavy rain","🌧️"],
    66:["Light freezing rain","🧊"],67:["Heavy freezing rain","🧊"],71:["Light snow","🌨️"],73:["Snow","🌨️"],75:["Heavy snow","❄️"],
    77:["Snow grains","❄️"],80:["Light rain showers","🌦️"],81:["Rain showers","🌧️"],82:["Heavy rain showers","🌧️"],
    85:["Snow showers","🌨️"],86:["Heavy snow showers","❄️"],95:["Thunderstorm","⛈️"],96:["Thunderstorm with hail","⛈️"],
    97:["Heavy thunderstorm","⛈️"],99:["Severe thunderstorm with hail","⛈️"]
  };
  function conditionAt(payload, now) {
    const c = payload?.current;
    const match = Number.isInteger(c?.weather_code) ? CONDITIONS[c.weather_code] : null;
    const timestamp = Number.isFinite(c?.time) ? c.time * 1000 : NaN;
    const age = now - timestamp;
    if (!match || !Number.isFinite(age) || age < -5*60e3 || age > 60*60e3) return null;
    return {label:match[0], icon:c.is_day===0 && match[2] ? match[2] : match[1], timestamp, age};
  }
  function summarize(payload, now) {
    const h = payload?.hourly, d = payload?.daily;
    if (!Array.isArray(h?.time) || !Array.isArray(h.snowfall) || !Array.isArray(h.snow_depth) || !Array.isArray(d?.time) || !Array.isArray(d.snowfall_sum) || !Number.isFinite(payload.utc_offset_seconds)) throw Error("Incomplete snow response");
    const cutoff = Math.floor(now / 3600000) * 3600;
    const index = new Map(h.time.map((t, i) => [t, i]));
    const snowAt = t => inches(h.snowfall[index.get(t)], payload.hourly_units?.snowfall);
    const span = (first, count) => {
      const values = Array.from({length:count}, (_, i) => snowAt(first + i*3600));
      return values.every(valid) ? values.reduce((sum, v) => sum + v, 0) : null;
    };
    const depth = inches(h.snow_depth[index.get(cutoff)], payload.hourly_units?.snow_depth);
    const today = dateKey(now);
    const days = d.time.map((t, i) => ({
      date: new Date((t + payload.utc_offset_seconds) * 1000).toISOString().slice(0,10),
      snow: inches(d.snowfall_sum[i], payload.daily_units?.snowfall_sum)
    })).filter(x => x.date >= today).slice(0,7);
    return {depth, past: span(cutoff - 23*3600,24), next: span(cutoff + 3600,24), days, today};
  }
  // Export only for isolated unit tests; the live page remains browser-only.
  if (typeof module !== "undefined" && module.exports) { module.exports = {summarize, inches, amount, conditionAt}; return; }
  const current = document.getElementById("snow-current"), outlook = document.getElementById("snow-outlook"), regional = document.getElementById("regional-current");
  if (!current && !outlook && !regional) return;
  const element = (parent, tag, text, cls) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    parent.append(node);
    return node;
  };
  function attribution(parent) {
    const p = element(parent, "p", "Regional model estimates near Elizabethtown · ", "muted");
    const a = element(p, "a", "Open-Meteo");
    a.href = "https://open-meteo.com/";
    p.append(" · not measurements from our station.");
  }
  function section(root, heading) {
    if (!root) return;
    root.replaceChildren();
    element(root,"h2",heading).style.marginTop = "4px";
    attribution(root);
  }
  function renderConditions(snapshot, message, now) {
    if (!regional) return;
    const age = snapshot ? now - snapshot.fetchedAt : Infinity;
    const c = age>=0 && age<=60*60e3 ? conditionAt(snapshot?.payload, now) : null;
    const title = element(regional,"div",null,"condition-main");
    if (c) {
      const emoji = element(title,"span",c.icon,"condition-icon");
      emoji.setAttribute("aria-hidden","true");
      element(title,"span",c.label);
      element(regional,"div",(c.age>30*60e3||age>30*60e3?"Last modeled condition":"Regional conditions (model)")+" · "+localTime(c.timestamp),"condition-source");
    } else {
      element(title,"span","—");
      element(title,"span",message?.startsWith("Checking")?"Checking conditions…":"Current conditions unavailable");
      element(regional,"div","Regional weather model · Open-Meteo","condition-source");
    }
  }
  function render(snapshot, message) {
    const now = Date.now(), age = snapshot ? now - snapshot.fetchedAt : Infinity;
    if (regional) { regional.replaceChildren(); renderConditions(snapshot,message,now); }
    let s = null;
    if (snapshot && age >= 0 && age <= MAX_AGE) {
      try { s = summarize(snapshot.payload, now); } catch {}
    }
    const status = s ? (message ? message + " · " : "") + "Model data retrieved " + localTime(snapshot.fetchedAt) : message || "Waiting for snow data…";
    const statusLine = root => {
      const p = element(root,"p",status,"muted");
      p.setAttribute("role","status");
    };
    if (current) {
      section(current,"❄️ Schneefrosch · Snow");
      const grid = element(current,"div",null,"grid");
      for(const [label,n] of [["Snow depth",s?.depth],["Last 24 complete hours",s?.past],["Next 24 forecast hours",s?.next]]) {
        const tile = element(grid,"div",null,"tile");
        element(tile,"div",label,"muted");
        element(tile,"div",amount(n),"value");
      }
      statusLine(current);
      if (s && [s.depth,s.past,s.next].some(n => !valid(n))) element(current,"p","— means the model did not report a value.","muted");
    }
    if (outlook) {
      section(outlook,"❄️ 7-day snowfall outlook");
      element(outlook,"p","Daily snowfall totals · today includes elapsed hours. Amounts are snow, not liquid water equivalent.","muted");
      if (s && s.days.length) {
        const list = element(outlook,"div");
        const max = Math.max(1,...s.days.map(x=>valid(x.snow)?x.snow:0));
        for (const day of s.days) {
          const row = element(list,"div",null,"hour");
          row.style.cssText = "display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:center;padding:10px 0;border-bottom:1px solid var(--line)";
          const left = element(row,"div");
          const date = new Date(day.date+"T12:00:00Z");
          element(left,"strong",day.date === s.today?"Today":new Intl.DateTimeFormat("en-US",{timeZone:TZ,weekday:"long",month:"short",day:"numeric"}).format(date));
          const track = element(left,"div");
          track.style.cssText = "height:6px;max-width:240px;background:var(--line);border-radius:4px;margin-top:7px;overflow:hidden";
          track.setAttribute("aria-hidden","true");
          if (valid(day.snow) && day.snow>0) {
            const bar = element(track,"div");
            bar.style.cssText = "height:100%;background:#79bce2;border-radius:4px;width:"+Math.max(2,100*day.snow/max)+"%";
          } else if (!valid(day.snow)) track.style.visibility="hidden";
          element(row,"strong",amount(day.snow));
        }
        if(s.days.length<7) element(outlook,"p","Some days are not yet available.","muted");
      } else element(outlook,"p","Snowfall outlook unavailable.","muted");
      statusLine(outlook);
    }
  }
  let snapshot, busy=false, lastAttempt=0;
  try {
    const cached = JSON.parse(localStorage.getItem(KEY)||"null");
    if(cached && Number.isFinite(cached.fetchedAt) && cached.fetchedAt<=Date.now()) snapshot=cached;
  }catch{}
  async function refresh() {
    if (busy) return;
    const now=Date.now(), age=snapshot?now-snapshot.fetchedAt:Infinity;
    if (age>=0 && age<FRESH) {render(snapshot);return;}
    if (now-lastAttempt<5*60e3) return;
    busy=true;lastAttempt=now;
    render(snapshot, snapshot && age<=MAX_AGE?"Refreshing saved model data":"Checking weather and snow forecast…");
    try {
      const controller=new AbortController(), timeout=setTimeout(()=>controller.abort(),12000);
      try {
        const res=await fetch(URL,{signal:controller.signal,cache:"no-store"});
        if(!res.ok) throw Error("Snow API HTTP "+res.status);
        const payload=await res.json(), fetchedAt=Date.now();
        summarize(payload,fetchedAt); // Reject malformed replies before caching.
        snapshot={payload,fetchedAt};
        try{localStorage.setItem(KEY,JSON.stringify(snapshot));}catch{}
      } finally { clearTimeout(timeout); }
      render(snapshot);
    } catch {
      render(snapshot, snapshot&&Date.now()-snapshot.fetchedAt<=MAX_AGE?"Update unavailable; using saved model data":"Snow model unavailable; will retry automatically.");
    } finally {busy=false;}
  }
  refresh();
  setInterval(refresh, 5*60e3);
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh();});
  window.addEventListener("online",refresh);
})();
