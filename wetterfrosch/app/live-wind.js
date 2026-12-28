/* Private Realtime channel, public read-only policy. No local storage. */
(() => {
  const KEY = "sb_publishable_qsl3mDHMEZO1LGVuBkrTfQ_nJT56s4O";
  const TOPIC = "realtime:wetterfrosch-wind";
  const URL = "wss://alrhbqwxvawmlvsetgch.supabase.co/realtime/v1/websocket?vsn=1.0.0&apikey="+encodeURIComponent(KEY);
  const $ = id => document.getElementById(id);
  const panel = $("live-wind");
  if (!panel) return;
  let socket=null, retry=null, heartbeat=null, latest=null, joined=false, generation=0, ref=1, backoff=1, lastHeartbeat=0;
  const wanted=()=>!document.hidden && !$("now").hidden && !$("home-now-body").hidden;
  const cardinal=d=>["N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSW","SW","WSW","W","WNW","NW","NNW"][Math.round(d/22.5)%16];
  function render(){
    const age=latest ? Math.max(0,(Date.now()-latest.timestamp_ms)/1000) : Infinity;
    const fresh=joined && age<=10;
    $("live-wind-status").textContent=fresh?"● LIVE":joined?"Waiting for fresh station packets…":"Connecting to station…";
    panel.classList.toggle("wind-active",fresh);
    $("live-wind-speed").textContent=fresh ? latest.speed_mph : "—";
    $("live-wind-direction").textContent=fresh ? cardinal(latest.direction_deg)+" "+latest.direction_deg+"°" : "—";
    $("live-wind-gust").textContent=fresh && Number.isFinite(latest.gust_mph) && Date.now()-latest.gust_timestamp_ms<=120000 ? latest.gust_mph+" mph" : "—";
    $("live-wind-arrow").style.transform=fresh?"rotate("+latest.direction_deg+"deg)":"rotate(0deg)";
    if(!fresh && joined && latest && age>10)$("live-wind-status").textContent="Signal delayed · awaiting new packet";
  }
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
  function activity(){if(wanted())connect();else stop();}
  new MutationObserver(activity).observe($("now"),{attributes:true,attributeFilter:["hidden"]});
  new MutationObserver(activity).observe($("home-now-body"),{attributes:true,attributeFilter:["hidden"]});
  document.addEventListener("visibilitychange",activity);
  window.addEventListener("online",activity);
  window.addEventListener("pagehide",stop);
  window.addEventListener("pageshow",activity);
  setInterval(render,1000);
  activity();
})();
