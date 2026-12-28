(() => {
  "use strict";
  const $=id=>document.getElementById(id);
  const HOME={lat:44.23,lon:-73.59}, RADIUS=20;
  const H=3600000;
  function miles(a,b){
    const rad=x=>x*Math.PI/180,lat=rad(b.lat-a.lat),lon=rad(b.lon-a.lon);
    const q=Math.sin(lat/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(lon/2)**2;
    return 3958.7613*2*Math.asin(Math.min(1,Math.sqrt(q)));
  }
  const code=n=>n===0?"Clear":n===1?"Mostly clear":n===2?"Partly cloudy":n===3?"Overcast":[45,48].includes(n)?"Fog":[51,53,55].includes(n)?"Drizzle":[56,57,66,67].includes(n)?"Freezing precipitation":[61,63,65,80,81,82].includes(n)?"Rain":[71,73,75,77,85,86].includes(n)?"Snow":[95,96,99].includes(n)?"Thunderstorms":"Conditions unavailable";
  const fmt=(v,d,u)=>Number.isFinite(v)?v.toFixed(d)+u:"—";
  const compass=v=>Number.isFinite(v)?["N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSW","SW","WSW","W","WNW","NW","NNW"][Math.round(v/22.5)%16]+" "+Math.round(v)%360+"°":"—";
  const add=(tag,text,parent,cls)=>{const e=document.createElement(tag);if(text!==null)e.textContent=text;if(cls)e.className=cls;if(parent)parent.append(e);return e;};
  let mode="home",watch=null,position=null,locationTime=0,lastPoint=null,lastFetch=0,lastData=null,requestId=0,activeRequest=false,locating=false,locationGeneration=0;
  const label=$("area-label"), button=$("area-location");
  if(!label||!button)return;
  function select(next){
    if(next!==mode){mode=next;requestId++;activeRequest=false;lastPoint=null;lastFetch=0;lastData=null;window.WetterfroschWind?.setRegional(null);}
    const outside=mode==="regional";
    $("home-now-body").hidden=outside;$("region-now").hidden=!outside;
    $("home-forecast-body").hidden=outside;$("region-forecast").hidden=!outside;
    $("nws-alerts").hidden=outside;
    if(outside){
      label.textContent="Your area · regional weather";
      $("area-note").textContent="Outside Elizabethtown's 20-mile station area. Using regional forecasts.";
      $("region-status").textContent="Checking regional forecast…";
    }else{
      label.textContent="Elizabethtown · station weather";
      $("area-note").textContent=watch===null?"Use location to switch automatically when traveling.":"Within the 20-mile station area.";
    }
  }
  function loseLocation(message){
    position=null;locationTime=0;requestId++;activeRequest=false;
    if(mode==="regional"){
      // Do not present E-town as the user's current location after losing permission/GPS.
      lastData=null;window.WetterfroschWind?.setRegional(null);$("region-temp").textContent="—";$("region-condition").textContent="Location unavailable";
      $("region-tiles").replaceChildren();$("region-days").replaceChildren();
      $("region-status").textContent=message;
    }else $("area-note").textContent=message+" Showing Elizabethtown.";
  }
  async function refresh(force=false){
    if(mode!=="regional"||!position||Date.now()-locationTime>120000||activeRequest)return;
    const at=Date.now(),p=position;
    const moved=lastPoint&&miles(p,lastPoint)>5;if(moved){lastData=null;window.WetterfroschWind?.setRegional(null);}
    if(!force&&lastFetch&&at-lastFetch<5*60000&&!(moved&&at-lastFetch>30000))return;
    lastPoint=p;lastFetch=at;activeRequest=true;const gen=++requestId;
    if(!lastData)$("region-status").textContent="Checking regional forecast…";
    try{
      // Only rounded coordinates are sent to the forecast provider; never save a location.
      const u=new URL("https://api.open-meteo.com/v1/forecast");
      Object.entries({latitude:p.lat.toFixed(2),longitude:p.lon.toFixed(2),current:"temperature_2m,relative_humidity_2m,weather_code,pressure_msl,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m",daily:"weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,snowfall_sum",hourly:"temperature_2m,precipitation_probability,weather_code",temperature_unit:"fahrenheit",wind_speed_unit:"mph",precipitation_unit:"inch",timezone:"auto",timeformat:"unixtime",forecast_days:"7"}).forEach(([k,v])=>u.searchParams.set(k,v));
      const response=await fetch(u,{cache:"no-store",signal:AbortSignal.timeout(12000)});
      if(!response.ok)throw Error("HTTP "+response.status);
      const d=await response.json();
      if(mode!=="regional"||gen!==requestId)return;
      if(!d.current||!d.daily)throw Error("Incomplete regional forecast");
      lastData={d,fetched:Date.now()};window.WetterfroschWind?.setRegional(lastData);render();
    }catch{
      if(gen===requestId){$("region-status").textContent=lastData?"Regional refresh failed — last forecast shown":"Regional forecast unavailable";if(!lastData)$("region-temp").textContent="—";}
    }finally{if(gen===requestId)activeRequest=false;}
  }
  function render(){
    if(!lastData||mode!=="regional")return;
    const {d,fetched}=lastData,c=d.current,x=d.daily;
    let tz=d.timezone||"UTC";
    const t=(n,opts)=>{try{return new Intl.DateTimeFormat("en-US",{timeZone:tz,...opts}).format(n*1000)}catch{return new Date(n*1000).toLocaleString("en-US",opts)}};
    $("region-temp").textContent=fmt(c.temperature_2m,1,"°F");
    $("region-condition").textContent=code(c.weather_code);
    $("region-status").textContent="Open-Meteo regional estimate · "+t(c.time,{weekday:"short",hour:"numeric",minute:"2-digit",timeZoneName:"short"})+" · "+(Date.now()-fetched>15*60000?"Refresh overdue":"Current forecast");
    const tiles=$("region-tiles");tiles.replaceChildren();
    for(const [name,value] of [["Humidity",fmt(c.relative_humidity_2m,0,"%")],["Precipitation",fmt(c.precipitation,2," in")]]){
      const tile=add("div",null,tiles,"tile");add("div",name,tile,"muted");add("div",value,tile,"value");
    }
    const list=$("region-days");list.replaceChildren();
    for(let i=0;i<(x.time||[]).length;i++){
      const row=add("div",null,list,"outlook-row");
      const left=add("div",null,row);add("strong",t(x.time[i],{weekday:"short",month:"short",day:"numeric"}),left);
      add("div",code(x.weather_code?.[i]),left,"outlook-condition");
      add("div",fmt(x.precipitation_probability_max?.[i],0,"%")+" precip. chance",left,"outlook-detail");
      const temp=add("div",null,row,"outlook-temp");add("strong",fmt(x.temperature_2m_max?.[i],0,"°")+" / "+fmt(x.temperature_2m_min?.[i],0,"°"),temp);
    }
    $("region-forecast-note").textContent="Regional forecast · Open-Meteo · "+tz.replaceAll("_"," ");
  }
  const options={enableHighAccuracy:false,maximumAge:30000,timeout:15000};
  function accept(pos){
    position={lat:pos.coords.latitude,lon:pos.coords.longitude};locationTime=pos.timestamp||Date.now();
    const next=miles(position,HOME)>RADIUS?"regional":"home";
    if(next!==mode)select(next);
    if(next==="home")$("area-note").textContent="Within Elizabethtown's 20-mile station area.";
    else refresh();
    button.textContent="Use E-town";
  }
  function endWatch(message){
    if(watch!==null)navigator.geolocation.clearWatch(watch);
    watch=null;locationGeneration++;locating=false;loseLocation(message);button.textContent="Use my location";
  }
  function freshLocation(){
    if(watch===null||locating||document.hidden)return;
    locating=true;const gen=locationGeneration;
    navigator.geolocation.getCurrentPosition(pos=>{if(gen!==locationGeneration)return;locating=false;accept(pos)},error=>{
      if(gen!==locationGeneration)return;locating=false;
      if(error.code===1)endWatch("Location permission denied.");
      else if(Date.now()-locationTime>120000)loseLocation("Current location unavailable. Retrying.");
    },options);
  }
  function begin(){
    if(!navigator.geolocation){$("area-note").textContent="Location not supported; showing Elizabethtown.";return;}
    if(watch!==null)navigator.geolocation.clearWatch(watch);
    locationGeneration++;const gen=locationGeneration;
    $("area-note").textContent="Locating your current area…";
    watch=navigator.geolocation.watchPosition(pos=>{if(gen===locationGeneration)accept(pos)},error=>{
      if(gen!==locationGeneration)return;
      if(error.code===1)endWatch("Location permission denied.");
      else if(Date.now()-locationTime>120000)loseLocation("Current location unavailable. Retrying.");
    },options);
    button.textContent="Use E-town";
  }
  button.addEventListener("click",()=>{
    if(watch!==null){
      navigator.geolocation.clearWatch(watch);watch=null;locationGeneration++;locating=false;position=null;select("home");button.textContent="Use my location";
    }else begin();
  });
  $("refresh-region").addEventListener("click",()=>refresh(true));
  select("home");
  if(navigator.permissions)navigator.permissions.query({name:"geolocation"}).then(p=>{if(p.state==="granted")begin();}).catch(()=>{});
  setInterval(()=>{if(!document.hidden){freshLocation();if(mode==="regional"){if(position&&Date.now()-locationTime>120000)loseLocation("Location is no longer current.");else refresh();}}},30000);
  document.addEventListener("visibilitychange",()=>{if(!document.hidden){freshLocation();refresh();}});
})();
