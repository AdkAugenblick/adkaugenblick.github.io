package org.adkaugenblick.wetterfrosch

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import okhttp3.*
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

private const val WEATHER_HOST="https://alrhbqwxvawmlvsetgch.supabase.co"
private const val BROADCAST_TOPIC="realtime:wetterfrosch-wind"
// Only this project's publishable, read-only key is distributed.
private const val PUBLIC_KEY="sb_publishable_qsl3mDHMEZO1LGVuBkrTfQ_nJT56s4O"


internal data class PhoneWind(val speed:Int,val direction:Int,val gust:Int?,val time:Long)

// Foreground-only, read-only subscriber. Nothing is written to disk.
internal class PhoneWindRelay(private val changed:(PhoneWind?)->Unit) {
    private val handler=Handler(Looper.getMainLooper())
    private val http=OkHttpClient.Builder().connectTimeout(8,TimeUnit.SECONDS).readTimeout(0,TimeUnit.SECONDS).build()
    private var active=false
    private var wind:PhoneWind?=null
    private var socket:WebSocket?=null
    private var joined=false
    private var wsGeneration=0
    private var ref=1
    private var retryAt=0L
    private var lastBeat=0L
    private var beatReply=0L

    private val tick=object:Runnable {
        override fun run(){
            if(!active)return
            val now=SystemClock.elapsedRealtime()
            if(socket==null&&now>=retryAt)openWind()
            if(joined&&now-lastBeat>=20000){
                if(now-beatReply>45000){closeWind();retryAt=now+3000}
                else {send("phoenix","heartbeat",JSONObject(),null);lastBeat=now}
            }
            changed(current())
            handler.postDelayed(this,1000)
        }
    }
    fun current():PhoneWind?=wind?.takeIf{joined&&System.currentTimeMillis()-it.time in -1000L..10000L}
    fun start(){if(active)return;active=true;retryAt=0;handler.post(tick)}
    fun stop(){active=false;handler.removeCallbacksAndMessages(null);closeWind();changed(null)}
    fun destroy(){stop();http.dispatcher.cancelAll();http.connectionPool.evictAll()}
    private fun send(topic:String,event:String,payload:JSONObject,joinRef:String?){
        socket?.send(JSONObject().put("topic",topic).put("event",event).put("payload",payload)
            .put("ref",(ref++).toString()).put("join_ref",joinRef?:JSONObject.NULL).toString())
    }
    private fun closeWind(){
        wsGeneration++
        socket?.cancel();socket=null;wind=null;joined=false
    }
    private fun openWind(){
        if(!active||socket!=null)return
        val generation=++wsGeneration
        val req=Request.Builder().url(WEATHER_HOST.replace("https://","wss://")+"/realtime/v1/websocket?vsn=1.0.0&apikey="+PUBLIC_KEY).build()
        val listener=object:WebSocketListener(){
            override fun onOpen(ws:WebSocket,response:Response){
                handler.post{
                    if(!active||generation!=wsGeneration){ws.cancel();return@post}
                    lastBeat=SystemClock.elapsedRealtime();beatReply=lastBeat
                    val config=JSONObject().put("private",true).put("broadcast",JSONObject().put("ack",false).put("self",false))
                        .put("presence",JSONObject().put("enabled",false)).put("postgres_changes",JSONArray())
                    val joinRef=ref.toString()
                    send(BROADCAST_TOPIC,"phx_join",JSONObject().put("config",config),joinRef)
                    handler.postDelayed({if(generation==wsGeneration&&!joined){closeWind();retryAt=SystemClock.elapsedRealtime()+5000}},12000)
                }
            }
            override fun onMessage(ws:WebSocket,text:String){
                val msg=runCatching{JSONObject(text)}.getOrNull()?:return
                handler.post{
                    if(!active||generation!=wsGeneration)return@post
                    val event=msg.optString("event");val topic=msg.optString("topic")
                    val body=msg.optJSONObject("payload")?:return@post
                    if(topic=="phoenix"&&event=="phx_reply"){beatReply=SystemClock.elapsedRealtime();return@post}
                    if(topic!=BROADCAST_TOPIC)return@post
                    if(event=="phx_reply"){
                        joined=body.optString("status")=="ok"
                        if(!joined){closeWind();retryAt=SystemClock.elapsedRealtime()+5000}
                    }else if(event=="phx_error"||event=="phx_close"){
                        closeWind();retryAt=SystemClock.elapsedRealtime()+5000
                    }else if(joined&&event=="broadcast"&&body.optString("event")=="wind"){
                        val v=body.optJSONObject("payload")?:return@post
                        val t=v.optLong("timestamp_ms",0)
                        val speed=v.optInt("speed_mph",-1);val dir=v.optInt("direction_deg",-1)
                        if(v.optInt("station")!=1||speed !in 0..254||dir !in 0..359||System.currentTimeMillis()-t !in -10000L..10000L || t<=(wind?.time?:0))return@post
                        val gust=v.optInt("gust_mph",-1).takeIf{it in 0..254&&System.currentTimeMillis()-v.optLong("gust_timestamp_ms",0) in -1000L..120000L}
                        wind=PhoneWind(speed,dir,gust,t);changed(current())
                    }
                }
            }
            override fun onClosed(ws:WebSocket,code:Int,reason:String)=failed(generation)
            override fun onFailure(ws:WebSocket,t:Throwable,response:Response?)=failed(generation)
        }
        socket=http.newWebSocket(req,listener)
    }
    private fun failed(generation:Int){
        handler.post{
            if(generation==wsGeneration){closeWind();retryAt=SystemClock.elapsedRealtime()+5000}
        }
    }

}
