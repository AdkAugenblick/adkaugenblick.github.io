(() => {
  "use strict";
  const $=id=>document.getElementById(id);
  const HOME={latitude:44.23,longitude:-73.59}, ZONE="America/New_York";
  const H=3600000, now=()=>Date.now();
  const date=t=>new Intl.DateTimeFormat("en-US",{timeZone:ZONE,weekday:"short",month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZoneName:"short"}).format(t);
  const hour=t=>new Intl.DateTimeFormat("en-US",{timeZone:ZONE,weekday:"short",hour:"numeric",minute:"2-digit"}).format(t);
  const amount=n=>n==null?"Not available":n===0?"0.0 in":n<0.05?"Less than 0.1 in":n.toFixed(1)+" in";
  const finite=n=>typeof n==="number"&&Number.isFinite(n)&&n>=0;
  function periodDuration(s){
    const m=/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(s||"");
    if(!m)return NaN;
    return (+m[1]||0)*86400000+(+m[2]||0)*H+(+m[3]||0)*60000+(+m[4]||0)*1000;
  }
  function snowIntervals(grid){
    const field=grid?.properties?.snowfallAmount;
    const unit=String(field?.uom||"").toLowerCase();
    const factor=unit.endsWith(":mm")?1/25.4:unit.endsWith(":cm")?1/2.54:unit.endsWith(":m")?1/.0254:unit.endsWith(":in")?1:null;
    if(factor===null||!Array.isArray(field?.values))return [];
    return field.values.map(x=>{
      const [start,duration]=String(x.validTime||"").split("/");
      const a=Date.parse(start),b=a+periodDuration(duration);
      return {start:a,end:b,inches:finite(x.value)?x.value*factor:null};
    }).filter(x=>Number.isFinite(x.start)&&Number.isFinite(x.end)&&x.end>x.start).sort((a,b)=>a.start-b.start);
  }
  // Prorate partially intersecting NWS accumulation intervals only as an approximate estimate.
  function accumulation(intervals,start,end){
    if(end<=start)return null;
    let sum=0,covered=0,cursor=start,partial=false;
    for(const p of intervals){
      const a=Math.max(start,p.start,cursor),b=Math.min(end,p.end);
      if(b<=a)continue;
      if(a>cursor+60000 || p.inches===null)return null;
      sum+=p.inches*(b-a)/(p.end-p.start);
      covered+=b-a;
      partial ||= a!==p.start||b!==p.end;
      cursor=b;
    }
    return covered>=end-start-60000?{inches:sum,partial}:null;
  }
  function hourlyPeriods(data){
    const source=data?.properties?.periods||data?.periods||[];
    return source.map(x=>({
      start:Date.parse(x.startTime||x.start),end:Date.parse(x.endTime||x.end),
      summary:String(x.shortForecast||x.summary||""),
      pop:x.probabilityOfPrecipitation?.value??x.precipitation_pct??null,
      temp:x.temperature,unit:x.temperatureUnit||x.unit||"F"
    })).filter(x=>Number.isFinite(x.start)&&Number.isFinite(x.end)&&x.end>x.start).sort((a,b)=>a.start-b.start);
  }
  const snowMention=p=>/\bsnow(?:fall|y| showers?| flurries)?\b|\bflurries\b|\bblizzard\b/i.test(p.summary);
  // A forecast end is only shown when followed by four continuous explicitly snow-free hours.
  function stormWindow(periods,time){
    const upcoming=periods.filter(p=>p.end>time&&p.start<time+48*H);
    const first=upcoming.findIndex(snowMention);
    if(first<0)return {kind:upcoming.length>=12?"none":"unknown"};
    const start=upcoming[first].start,ongoing=start<=time;
    let last=upcoming[first].end,gap=0,cursor=last;
    for(let i=first+1;i<upcoming.length;i++){
      const p=upcoming[i];
      if(p.start>cursor+60000||!p.summary.trim())return {kind:"snow",start,ongoing,end:null};
      if(snowMention(p)){gap=0;last=p.end;}
      else{gap+=p.end-Math.max(p.start,cursor);if(gap>=4*H)return {kind:"snow",start,ongoing,end:last};}
      cursor=Math.max(cursor,p.end);
    }
    return {kind:"snow",start,ongoing,end:null};
  }
  const add=(tag,text,parent,cls)=>{const e=document.createElement(tag);if(text!==null)e.textContent=text;if(cls)e.className=cls;if(parent)parent.append(e);return e;};
  async function get(url){
    const r=await fetch(url,{headers:{Accept:"application/geo+json"},cache:"no-store",signal:AbortSignal.timeout(12000)});
    if(!r.ok)throw new Error("HTTP "+r.status);
    return r.json();
  }
  let snapshot=null, busy=false;
  function render(){
    if(!snapshot)return;
    const t=now(),periods=hourlyPeriods(snapshot.hourly),grid=snowIntervals(snapshot.grid),window=stormWindow(periods,t);
    const accum24=accumulation(grid,t,t+24*H),accum48=accumulation(grid,t,t+48*H);
    $("snow24").textContent=accum24?amount(accum24.inches):"Not available";
    $("snow48").textContent=accum48?amount(accum48.inches):"Not available";
    let stormTotal=null;
    if(window.kind==="snow"&&window.end!=null)stormTotal=accumulation(grid,Math.max(t,window.start),window.end);
    $("storm-total").textContent=stormTotal?amount(stormTotal.inches):"Not available";
    $("storm-heading").textContent=window.kind==="none"?"No snow indicated in available forecast":window.kind==="unknown"?"Snow forecast unavailable":window.ongoing?"Snow is in the current forecast":"Snow is in the upcoming forecast";
    $("storm-end").textContent=window.kind==="snow"?(window.end?date(window.end):"Not yet clear"):"—";
    $("storm-start").textContent=window.kind==="snow"?(window.ongoing?"Current forecast period":date(window.start)):"—";
    $("storm-note").textContent=window.kind==="snow"&&window.end?"Estimated snow taper/end: NWS hourly forecast shows at least four snow-free hours afterward. Snow showers may still occur.":window.kind==="snow"?"NWS doesn't yet show a continuous four-hour snow-free window after this event.":"This is a forecast, not radar or a measurement.";
    $("amount-note").textContent=grid.length?"Estimated snowfall from NWS gridded forecast. Partial forecast intervals are prorated; actual accumulations may differ.":"NWS quantitative snowfall amounts are not available. No amounts are inferred from precipitation probability.";
    const list=$("snow-hours");list.replaceChildren();
    const future=periods.filter(p=>p.end>t).slice(0,24);
    if(!future.length)add("p","NWS hourly forecast is unavailable.",list,"muted");
    for(const p of future){
      const row=add("div",null,list,"hour");
      add("div",hour(p.start),row,"when");
      const desc=add("div",null,row);
      add("strong",p.summary||"Forecast unavailable",desc);
      add("div",(Number.isFinite(p.temp)?p.temp+"°"+p.unit:"—")+(finite(p.pop)?" · "+Math.round(p.pop)+"% precip. chance":""),desc,"muted");
      if(snowMention(p))row.classList.add("snow-hour");
    }
    const updated=snapshot.hourly?.properties?.updateTime||snapshot.hourly?.properties?.generatedAt||snapshot.hourly?.issued_at;
    const issued=Date.parse(updated||"");
    $("snow-source").textContent=(snapshot.fallback?"NWS hourly forecast via Wetterfrosch's collector":"National Weather Service")+(Number.isFinite(issued)?" · Issued "+date(issued):"")+" · Retrieved "+date(snapshot.fetched);
  }
  async function refresh(){
    if(busy)return;
    busy=true;$("refresh-snow").disabled=true;$("refresh-snow").textContent="Checking NWS…";
    try{
      const point=await get("https://api.weather.gov/points/"+HOME.latitude+","+HOME.longitude);
      const p=point.properties||{};
      const [hourly,grid]=await Promise.allSettled([get(p.forecastHourly),get(p.forecastGridData)]);
      if(hourly.status!=="fulfilled")throw Error("NWS hourly forecast unavailable");
      snapshot={hourly:hourly.value,grid:grid.status==="fulfilled"?grid.value:null,fetched:now(),fallback:false};
      $("snow-error").textContent=grid.status==="fulfilled"?"":"NWS snowfall grid unavailable; the tracker is showing hourly timing only.";
      render();
    }catch{
      try{
        const data=await get("https://raw.githubusercontent.com/AdkAugenblick/adkaugenblick.github.io/main/wetterfrosch/data/forecast.json?t="+now());
        if(now()-Date.parse(data.retrieved_at)>90*60000||!hourlyPeriods(data).length)throw Error("Stale forecast");
        snapshot={hourly:data,grid:null,fetched:Date.parse(data.retrieved_at),fallback:true};
        $("snow-error").textContent="Live NWS API unavailable; showing the freshest collected NWS hourly forecast. Snowfall amounts unavailable.";
        render();
      }catch{
        $("snow-error").textContent="NWS forecast unavailable. Check the official forecast directly.";
        if(snapshot){$("snow-error").textContent="Unable to refresh NWS. Displayed forecast may be stale.";render();}
      }
    }finally{busy=false;$("refresh-snow").disabled=false;$("refresh-snow").textContent="Refresh NWS forecast";}
  }
  if(typeof module!=="undefined"&&module.exports){module.exports={periodDuration,snowIntervals,accumulation,hourlyPeriods,stormWindow};return;}
  $("refresh-snow").addEventListener("click",refresh);
  refresh();
  setInterval(()=>{if(!document.hidden)refresh();},10*60000);
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh();});
})();
