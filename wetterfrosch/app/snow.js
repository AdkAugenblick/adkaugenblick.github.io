/* Regional weather estimates + local Wetterfrosch forecast presentation. Station observations remain separate. */
(() => {
  "use strict";
  const URL = "https://api.open-meteo.com/v1/forecast?latitude=44.2&longitude=-73.6&current=weather_code,is_day,wind_speed_10m,wind_direction_10m,wind_gusts_10m&hourly=temperature_2m,weather_code,is_day,precipitation_probability,rain,showers,snowfall,snow_depth,cloud_cover&daily=snowfall_sum&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=America%2FNew_York&past_days=2&forecast_days=8&timeformat=unixtime";
  const KEY = "wetterfrosch:snow:v4", FRESH = 15 * 60e3, MAX_AGE = 6 * 3600e3;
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
  // Hourly precipitation and weather codes refer to the preceding hour.
  // Match the regional value at the END of a local forecast interval; temperatures
  // and cloud cover are instantaneous and use the START instead.
  const HOUR = 3600e3;
  const finite = n => typeof n === "number" && Number.isFinite(n);
  const pct = n => finite(n) && n>=0 && n<=100 ? n : null;
  const rainIn = (value, unit) => !valid(value) ? null : unit === "mm" ? value/25.4 : /^(inch|in)$/.test(unit) ? value : null;
  const sum = vals => vals.length && vals.every(valid) ? vals.reduce((a,b)=>a+b,0) : null;
  const maximum = vals => {const v=vals.filter(finite);return v.length?Math.max(...v):null;};
  const phase = code => [56,57,66,67].includes(code)?"ice":[95,96,97,99].includes(code)?"thunder":[71,73,75,77,85,86].includes(code)?"snow":[51,53,55,61,63,65,80,81,82].includes(code)?"rain":null;
  const severity = c => ({ice:5,thunder:4,snow:3,rain:2}[phase(c)] || (c===45||c===48?1:0));
  function description(code, snow, rain, isDay=1) {
    const info=CONDITIONS[code];
    if (phase(code)==="ice"||phase(code)==="thunder") return {label:info[0],icon:info[1]};
    if (snow>0 && rain>0) return {label:"Rain and snow possible",icon:"🌨️"};
    if (phase(code)==="snow"||phase(code)==="rain") return {label:info[0],icon:info[1]};
    if (snow>0) return {label:"Snow possible",icon:"🌨️"};
    if (rain>0) return {label:"Rain possible",icon:"🌧️"};
    return info?{label:info[0],icon:isDay===0&&info[2]?info[2]:info[1]}:{label:"Conditions unavailable",icon:"—"};
  }
  function assemble(payload, local, now) {
    const h=payload?.hourly, u=payload?.hourly_units||{};
    const regionalIndex=new Map(Array.isArray(h?.time)?h.time.map((t,i)=>[t,i]):[]);
    const validLocal=local && Array.isArray(local.periods) && finite(Date.parse(local.retrieved_at)) && now-Date.parse(local.retrieved_at)>=-300000 && now-Date.parse(local.retrieved_at)<=3*HOUR;
    const localIndex=new Map(validLocal?local.periods.map(p=>[Date.parse(p.start),p]):[]);
    const first=Math.floor(now/HOUR)*HOUR, today=dateKey(now);
    // Include seven local calendar dates (DST-safe); fetch an eighth regional day
    // so the final displayed hour also has an end-of-hour precipitation value.
    const days=[], byDate=new Map(), hours=[];
    for(let t=first;t<first+8*24*HOUR;t+=HOUR){
      const key=dateKey(t);
      if(!byDate.has(key)){
        if(days.length===7)break;
        const d={key,time:t,hours:[]};days.push(d);byDate.set(key,d);
      }
      const i=regionalIndex.get(t/1000), j=regionalIndex.get(t/1000+3600), l=localIndex.get(t);
      const code=Number.isInteger(h?.weather_code?.[j])?h.weather_code[j]:null;
      const snow=inches(h?.snowfall?.[j],u.snowfall), rain=sum([rainIn(h?.rain?.[j],u.rain),rainIn(h?.showers?.[j],u.showers)]);
      const regionalTemp=u.temperature_2m==="°F"&&finite(h?.temperature_2m?.[i])?h.temperature_2m[i]:null;
      const localTemp=l?.unit==="F"&&finite(l.temperature)?l.temperature:null;
      const probability=pct(h?.precipitation_probability?.[j]), localProbability=pct(l?.precipitation_pct);
      const condition=description(code,snow,rain,h?.is_day?.[i]);
      const x={time:t,key,code,snow,rain,temperature:localTemp??regionalTemp,temperatureSource:localTemp!=null?"local":regionalTemp!=null?"regional":null,probability,localProbability,cloud:pct(h?.cloud_cover?.[i]),...condition};
      if(code==null&&!(snow>0)&&!(rain>0)&&l?.summary){x.label=l.summary;x.icon="—";}
      hours.push(x);byDate.get(key).hours.push(x);
    }
    for(const d of days){
      const xs=d.hours, temps=xs.map(x=>x.temperature).filter(finite), sources=new Set(xs.map(x=>x.temperatureSource).filter(Boolean));
      d.low=temps.length?Math.min(...temps):null;d.high=temps.length?Math.max(...temps):null;
      d.tempCoverage=temps.length===xs.length;d.temperatureSource=sources.size===2?"local + regional":sources.has("local")?"local":sources.has("regional")?"regional":null;
      d.probability=maximum(xs.map(x=>x.probability));d.localProbability=maximum(xs.map(x=>x.localProbability));
      d.snow=sum(xs.map(x=>x.snow));d.rain=sum(xs.map(x=>x.rain));
      const known=xs.filter(x=>x.code!=null||x.snow>0||x.rain>0);
      const ranked=known.slice().sort((a,b)=>severity(b.code)-severity(a.code));
      let representative=ranked[0];
      if(representative&&severity(representative.code)===0){
        const counts=new Map();for(const x of known)counts.set(x.code,(counts.get(x.code)||0)+1);
        representative=known.slice().sort((a,b)=>(counts.get(b.code)||0)-(counts.get(a.code)||0))[0];
      }
      const hasSnow=known.some(x=>phase(x.code)==="snow"||x.snow>0), hasRain=known.some(x=>phase(x.code)==="rain"||x.rain>0);
      const risks=[];
      if(known.some(x=>phase(x.code)==="ice")) risks.push("Freezing precipitation possible");
      if(known.some(x=>phase(x.code)==="thunder")) risks.push("Thunderstorms possible");
      if(hasSnow&&hasRain) risks.push("Rain and snow possible");
      if(representative&&severity(representative.code)>=4) Object.assign(d,description(representative.code,d.snow,d.rain));
      else if(hasSnow&&hasRain) Object.assign(d,{label:"Rain and snow possible",icon:"🌨️"});
      else if(hasSnow) Object.assign(d,{label:"Snow possible",icon:"🌨️"});
      else if(hasRain) Object.assign(d,{label:"Rain possible",icon:"🌧️"});
      else if(representative) Object.assign(d,description(representative.code,d.snow,d.rain));
      else Object.assign(d,{label:"Conditions unavailable",icon:"—"});
      d.risks=risks.filter(x=>x!==d.label);
      d.regionalCoverage=xs.every(x=>x.code!=null&&x.probability!=null);
      d.localCoverage=xs.every(x=>x.localProbability!=null);
    }
    return {today,days,hours,validLocal:!!validLocal};
  }
  // Export for isolated tests.
  if (typeof module !== "undefined" && module.exports) { module.exports = {summarize, inches, amount, conditionAt, assemble, rainIn, description}; return; }
  const current = document.getElementById("snow-current"), regional = document.getElementById("regional-current");
  if (!current && !regional && !document.getElementById("days") && !document.getElementById("hours")) return;
  const element = (parent, tag, text, cls) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    parent.append(node);
    return node;
  };
  function attribution(parent) {
    const p = element(parent, "p", "Regional estimates near Elizabethtown · ", "muted");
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
      element(regional,"div",(c.age>30*60e3||age>30*60e3?"Last reported regional condition":"Regional conditions")+" · "+localTime(c.timestamp),"condition-source");
    } else {
      element(title,"span","—");
      element(title,"span",message?.startsWith("Checking")?"Checking conditions…":"Current conditions unavailable");
      element(regional,"div","Regional weather · Open-Meteo","condition-source");
    }
  }
  const dayRoot=document.getElementById("days"), hourRoot=document.getElementById("hours");
  const sourceRoot=document.getElementById("outlook-source");
  let localForecast=window.wetterfroschLocalForecast||null, activeSnapshot=null;
  const fmtTemp=n=>finite(n)?Math.round(n)+"°":"—";
  const fmtPct=n=>finite(n)?Math.round(n)+"%":"—";
  const fmtRain=n=>!valid(n)?"—":n>0&&n<.005?"<0.01 in":n.toFixed(2)+" in";
  function amounts(parent,x) {
    const hasSnow=x.snow>0||phase(x.code)==="snow"||/snow/i.test(x.label);
    const hasRain=x.rain>0||phase(x.code)==="rain"||/rain/i.test(x.label);
    if (hasSnow) element(parent,"div","❄️ Snow: "+amount(x.snow),"muted");
    if (hasRain) element(parent,"div","💧 Rain/showers: "+fmtRain(x.rain),"muted");
  }
  function forecastRow(root, label, x, daily) {
    const row=element(root,"div",null,"outlook-row"), left=element(row,"div"), right=element(row,"div",null,"outlook-temp");
    element(left,"strong",label,"outlook-date");
    element(left,"div",x.icon+" "+x.label,"outlook-condition");
    if(finite(x.probability)) element(left,"div",fmtPct(x.probability)+(daily?" peak hourly precip. chance":" precipitation chance"),"muted");
    else element(left,"div","Regional precipitation chance unavailable","muted");
    if(finite(x.localProbability)) element(left,"div","🐸 "+fmtPct(x.localProbability)+(daily?" peak local chance":" local chance")+(daily&&!x.localCoverage?" (partial)":"")+" · experimental","outlook-detail");
    if(!daily&&finite(x.cloud)) element(left,"div","Cloud cover "+fmtPct(x.cloud),"outlook-detail");
    amounts(left,x);
    for(const risk of x.risks||[]) element(left,"div",risk,"outlook-risk");
    if(daily&&(!x.regionalCoverage)&&(finite(x.probability)||x.label!=="Conditions unavailable")) element(left,"div","Partial regional data","outlook-detail");
    element(right,"strong",daily?fmtTemp(x.high)+" / "+fmtTemp(x.low):fmtTemp(x.temperature));
    element(right,"div",daily?"High / low · "+(x.tempCoverage?"":"partial · ")+(x.temperatureSource||"unavailable"):x.temperatureSource==="local"?"🐸 Local":x.temperatureSource==="regional"?"Regional":"Unavailable","outlook-detail");
  }
  function renderForecast() {
    if(!dayRoot&&!hourRoot)return;
    const now=Date.now(), age=activeSnapshot?now-activeSnapshot.fetchedAt:Infinity;
    const payload=age>=0&&age<=MAX_AGE?activeSnapshot.payload:null;
    const result=assemble(payload,localForecast,now);
    const nextRoot=document.getElementById("outlook-next");
    if(nextRoot){
      const next=result.hours.slice(0,48).find(x=>phase(x.code)||x.snow>0||x.rain>0);
      nextRoot.textContent=next?next.icon+" "+next.label+" forecast "+(next.time<=now?"this hour":new Intl.DateTimeFormat("en-US",{timeZone:TZ,weekday:"short",hour:"numeric"}).format(next.time))+(finite(next.probability)?" · "+fmtPct(next.probability)+" precip. chance":"")+" · regional estimate":"";
    }

    if(sourceRoot){
      sourceRoot.replaceChildren();
      const p=element(sourceRoot,"p",null,"muted");
      p.append("🐸 Local temperatures and experimental precipitation chance when available. Regional conditions, chance, cloud cover and amounts: ");
      const a=element(p,"a","Open-Meteo");a.href="https://open-meteo.com/";
      p.append(". Chance refers to any precipitation, not the specific type. Amounts are forecast estimates, not station measurements.");
      const status=element(sourceRoot,"p",payload?"Regional forecast retrieved "+localTime(activeSnapshot.fetchedAt)+(age>FRESH?" · saved data":""):"Regional forecast unavailable; local forecasts remain available if recent.","muted");
      if(!result.validLocal) status.append(" · Local forecast not fresh; regional temperatures used where available.");
    }
    if(dayRoot){
      dayRoot.replaceChildren();
      for(const d of result.days) forecastRow(dayRoot,d.key===result.today?"Today · remaining hours":new Intl.DateTimeFormat("en-US",{timeZone:TZ,weekday:"long",month:"short",day:"numeric"}).format(d.time),d,true);
    }
    if(hourRoot){
      hourRoot.replaceChildren();
      for(const x of result.hours.slice(0,hourRoot.dataset.limit?Number(hourRoot.dataset.limit):48)){
        const start=new Intl.DateTimeFormat("en-US",{timeZone:TZ,weekday:"short",hour:"numeric",minute:"2-digit"}).format(x.time);
        forecastRow(hourRoot,start+(x.time<=now&&now<x.time+HOUR?" · current hour":""),x,false);
      }
    }
  }
  window.WetterfroschForecast={setLocal(value){localForecast=value;renderForecast();}};
  function render(snapshot, message) {
    const now = Date.now(), age = snapshot ? now - snapshot.fetchedAt : Infinity;
    activeSnapshot=snapshot;window.wetterfroschHomeWind=snapshot;window.WetterfroschWind?.refresh();renderForecast();
    if (regional) { regional.replaceChildren(); renderConditions(snapshot,message,now); }
    let s = null;
    if (snapshot && age >= 0 && age <= MAX_AGE) {
      try { s = summarize(snapshot.payload, now); } catch {}
    }
    const status = s ? (message ? message + " · " : "") + "Regional data retrieved " + localTime(snapshot.fetchedAt) : message || "Waiting for snow data…";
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
      if (s && [s.depth,s.past,s.next].some(n => !valid(n))) element(current,"p","— means no value was reported.","muted");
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
    render(snapshot, snapshot && age<=MAX_AGE?"Refreshing saved regional data":"Checking weather and snow forecast…");
    try {
      const controller=new AbortController(), timeout=setTimeout(()=>controller.abort(),12000);
      try {
        const res=await fetch(URL,{signal:controller.signal,cache:"no-store"});
        if(!res.ok) throw Error("Snow API HTTP "+res.status);
        const payload=await res.json(), fetchedAt=Date.now();
        summarize(payload,fetchedAt);
        const h=payload.hourly;
        for(const k of ["temperature_2m","weather_code","is_day","precipitation_probability","rain","showers","cloud_cover"]) if(!Array.isArray(h[k])||h[k].length!==h.time.length) throw Error("Incomplete regional outlook: "+k);
        snapshot={payload,fetchedAt};
        try{localStorage.setItem(KEY,JSON.stringify(snapshot));}catch{}
      } finally { clearTimeout(timeout); }
      render(snapshot);
    } catch {
      render(snapshot, snapshot&&Date.now()-snapshot.fetchedAt<=MAX_AGE?"Update unavailable; using saved regional data":"Snow data unavailable; will retry automatically.");
    } finally {busy=false;}
  }
  refresh();
  setInterval(refresh, 5*60e3);
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh();});
  window.addEventListener("online",refresh);
})();

