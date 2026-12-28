/* Private Realtime channel, public read-only policy. No local storage. */
(() => {
  const validSpeed=n=>Number.isFinite(n)&&n>=0&&n<300;
  const validDir=n=>Number.isFinite(n)&&n>=0&&n<=360;
  const fresh=(t,now,limit)=>Number.isFinite(t)&&now-t>=-60000&&now-t<=limit;
  const modelWind=(snapshot,now)=>{
    const c=snapshot?.d?.current||snapshot?.payload?.current;
    const fetched=snapshot?.fetched??snapshot?.fetchedAt;
    const t=c?.time*1000;
    if(!validSpeed(c?.wind_speed_10m)||!fresh(t,now,45*60000)||!fresh(fetched,now,45*60000))return null;
    return {speed:c.wind_speed_10m,dir:validDir(c.wind_direction_10m)?c.wind_direction_10m%360:null,gust:validSpeed(c.wind_gusts_10m)?c.wind_gusts_10m:null,t,type:"regional",tz:snapshot?.d?.timezone||snapshot?.payload?.timezone||"UTC"};
  };
  function chooseWind(home,joined,live,station,homeModel,awayModel,now){
    if(home&&joined&&validSpeed(live?.speed_mph)&&validDir(live?.direction_deg)&&fresh(live.timestamp_ms,now,10000)){
      return {speed:live.speed_mph,dir:live.direction_deg,gust:validSpeed(live.gust_mph)&&fresh(live.gust_timestamp_ms,now,120000)?live.gust_mph:null,t:live.timestamp_ms,type:"live",tz:"America/New_York"};
    }
    const t=Date.parse(station?.observed_at||"");
    if(home&&validSpeed(station?.wind_mph)&&fresh(t,now,30*60000)){
      return {speed:station.wind_mph,dir:validDir(station.wind_direction_deg)?station.wind_direction_deg%360:null,gust:null,t,type:"station",tz:"America/New_York"};
    }
    return modelWind(home?homeModel:awayModel,now);
  }
  if(typeof module!=="undefined"&&module.exports){module.exports={chooseWind};return;}
  const KEY = "sb_publishable_qsl3mDHMEZO1LGVuBkrTfQ_nJT56s4O";
  const TOPIC = "realtime:wetterfrosch-wind";
  const URL = "wss://alrhbqwxvawmlvsetgch.supabase.co/realtime/v1/websocket?vsn=1.0.0&apikey="+encodeURIComponent(KEY);
  const $ = id => document.getElementById(id);
  const panel = $("live-wind");
  if (!panel) return;
  let socket=null, retry=null, heartbeat=null, latest=null, joined=false, generation=0, ref=1, backoff=1, lastHeartbeat=0;
  const wanted=()=>!document.hidden && !$("now").hidden && !$("home-now-body").hidden;
  const cardinal=d=>["N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSW","SW","WSW","W","WNW","NW","NNW"][Math.round(d/22.5)%16];
  let awayModel=null;
  const time=(t,tz)=>{try{return new Intl.DateTimeFormat("en-US",{timeZone:tz,hour:"numeric",minute:"2-digit",timeZoneName:"short"}).format(t)}catch{return new Date(t).toLocaleTimeString()}};
  const number=n=>Number.isInteger(n)?String(n):n.toFixed(1);
  function render(){
    const home=!$("home-now-body").hidden;
    const sample=chooseWind(home,joined,latest,window.wetterfroschStationObservation,window.wetterfroschHomeWind,awayModel,Date.now());
    panel.hidden=!sample;
    if(!sample)return;
    const isLive=sample.type==="live";
    $("live-wind-status").textContent=isLive?"● LIVE":sample.type==="station"?"Station reading":"Regional estimate";
    panel.classList.toggle("wind-active",isLive);
    $("live-wind-speed").textContent=number(sample.speed);
    $("wind-direction-row").hidden=sample.dir===null;
    $("live-wind-direction").textContent=sample.dir===null?"":cardinal(sample.dir)+" "+Math.round(sample.dir)%360+"°";
    $("wind-gust-row").hidden=sample.gust===null;
    $("live-wind-gust").textContent=sample.gust===null?"":number(sample.gust)+" mph";
    $("live-wind-arrow").style.transform="rotate("+(sample.dir??0)+"deg)";
    $("wind-source").textContent=isLive?"Direct Davis radio · verified packets":sample.type==="station"?"Davis observation · "+time(sample.t,sample.tz):"Open-Meteo model · "+time(sample.t,sample.tz);
  }
  window.WetterfroschWind={refresh:render,setRegional(snapshot){awayModel=snapshot;render();}};
  function stop(){
    generation++;clearTimeout(retry);clearInterval(heartbeat);
    if(socket){socket.onclose=null;socket.close();socket=null;}
    joined=false;latest=null;render();
  }
  function connect(){
    if(!wanted() || socket)return;
    const gen=++generation;
    let ws=new WebSocket(URL);socket=ws;joined=false;render();
    function send(topic,event,payload,joinRef){
      if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({topic,event,payload,ref:String(ref++),join_ref:joinRef}));
    }
    const joinRef=String(ref);
    let joinTimer=setTimeout(()=>ws.close(),12000);
    ws.onopen=()=>{
      if(gen!==generation)return;
      send(TOPIC,"phx_join",{config:{private:true,broadcast:{ack:false,self:false},presence:{enabled:false},postgres_changes:[]}},joinRef);
      lastHeartbeat=Date.now();
      heartbeat=setInterval(()=>{
        if(Date.now()-lastHeartbeat>45000){ws.close();return}
        send("phoenix","heartbeat",{},null);
      },20000);
    };
    ws.onmessage=e=>{
      if(gen!==generation)return;
      try{
        const m=JSON.parse(e.data);
        if(m.topic==="phoenix" && m.event==="phx_reply"){lastHeartbeat=Date.now();return}
        if(m.topic!==TOPIC)return;
        if(m.event==="phx_reply" && m.ref===joinRef){
          clearTimeout(joinTimer);
          if(m.payload?.status!=="ok"){ws.close();return}
          joined=true;backoff=1;render();return;
        }
        if(m.event==="phx_error" || m.event==="phx_close"){ws.close();return}
        if(m.event!=="broadcast" || m.payload?.event!=="wind" || !joined)return;
        const v=m.payload.payload;
        if(v?.station!==1 || !Number.isInteger(v.speed_mph) || v.speed_mph<0 || v.speed_mph>254 ||
           !Number.isInteger(v.direction_deg) || v.direction_deg<0 || v.direction_deg>=360 ||
           !Number.isFinite(v.timestamp_ms) || Math.abs(Date.now()-v.timestamp_ms)>10000 ||
           (latest && v.timestamp_ms<=latest.timestamp_ms))return;
        if(!Number.isInteger(v.gust_mph) || v.gust_mph<0 || v.gust_mph>254 ||
           !Number.isFinite(v.gust_timestamp_ms) || v.gust_timestamp_ms>v.timestamp_ms){
          v.gust_mph=null;v.gust_timestamp_ms=null;
        }
        latest=v;render();
      }catch{}
    };
    ws.onerror=()=>ws.close();
    ws.onclose=()=>{
      clearTimeout(joinTimer);
      if(gen!==generation)return;
      clearInterval(heartbeat);socket=null;joined=false;latest=null;render();
      if(wanted()){retry=setTimeout(connect,backoff*1000);backoff=Math.min(30,backoff*2)}
    };
  }
  function activity(){if(wanted())connect();else stop();render();}
  new MutationObserver(activity).observe($("now"),{attributes:true,attributeFilter:["hidden"]});
  new MutationObserver(activity).observe($("home-now-body"),{attributes:true,attributeFilter:["hidden"]});
  document.addEventListener("visibilitychange",activity);
  window.addEventListener("online",activity);
  window.addEventListener("pagehide",stop);
  window.addEventListener("pageshow",activity);
  setInterval(render,1000);
  activity();
})();
