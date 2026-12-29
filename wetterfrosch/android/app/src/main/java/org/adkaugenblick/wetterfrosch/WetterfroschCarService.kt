package org.adkaugenblick.wetterfrosch

import android.annotation.SuppressLint
import android.content.Intent
import android.content.Context
import android.location.LocationManager
import android.location.LocationListener
import android.location.Location
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.car.app.CarAppService
import androidx.car.app.CarContext
import androidx.car.app.CarToast
import androidx.car.app.Screen
import androidx.car.app.Session
import androidx.car.app.hardware.CarHardwareManager
import androidx.car.app.hardware.common.CarValue
import androidx.car.app.hardware.common.OnCarDataAvailableListener
import androidx.car.app.hardware.info.CarHardwareLocation
import androidx.car.app.hardware.info.CarSensors
import androidx.car.app.model.Action
import androidx.car.app.model.ItemList
import androidx.car.app.model.ListTemplate
import androidx.car.app.model.MessageTemplate
import androidx.car.app.model.ParkedOnlyOnClickListener
import androidx.car.app.model.Row
import androidx.car.app.model.Template
import androidx.car.app.validation.HostValidator
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

// Center is the public Wetterfrosch forecast point, not a private address.
private const val HOME_LAT=44.23
private const val HOME_LON=-73.59
private const val HOME_RADIUS_M=32186.88
private const val BASE_CAR="https://raw.githubusercontent.com/AdkAugenblick/adkaugenblick.github.io/main/wetterfrosch/data/"
private const val WEATHER_HOST="https://alrhbqwxvawmlvsetgch.supabase.co"
private const val BROADCAST_TOPIC="realtime:wetterfrosch-wind"
// Only this project's publishable, read-only key is distributed.
private const val PUBLIC_KEY="sb_publishable_qsl3mDHMEZO1LGVuBkrTfQ_nJT56s4O"

class WetterfroschCarService:CarAppService() {
    override fun createHostValidator():HostValidator =
        HostValidator.Builder(this).addAllowedHosts(androidx.car.app.R.array.hosts_allowlist_sample).build()
    override fun onCreateSession():Session = object:Session(){
        override fun onCreateScreen(intent:Intent):Screen=WeatherCarScreen(carContext)
    }
}

private data class Wind(val speed:Int,val direction:Int,val gust:Int?,val time:Long)
private data class Point(val lat:Double,val lon:Double)
private fun cardinal(degrees:Int):String = listOf("N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSW","SW","WSW","W","WNW","NW","NNW")[
    ((degrees / 22.5).roundToInt()+16)%16]
private fun JSONObject.number(key:String):Double?=optDouble(key).takeIf{it.isFinite()}
private fun JSONObject.freshTime(key:String,seconds:Long):Boolean = runCatching {
    val age=Instant.now().epochSecond-Instant.parse(getString(key)).epochSecond
    age in -60L..seconds
}.getOrDefault(false)
private fun distance(a:Point,b:Point):Float {
    val d=FloatArray(1)
    Location.distanceBetween(a.lat,a.lon,b.lat,b.lon,d)
    return d[0]
}
private fun regionCode(code:Int):String=when(code){
    0->"Clear"
    1,2->"Partly cloudy"
    3->"Overcast"
    45,48->"Fog"
    51,53,55->"Drizzle"
    56,57,66,67->"Freezing precipitation"
    61,63,65,80,81,82->"Rain"
    71,73,75,77,85,86->"Snow"
    95,96,99->"Thunderstorms"
    else->"Conditions unavailable"
}

private class WeatherCarScreen(private val context:CarContext):Screen(context),DefaultLifecycleObserver{
    private val handler=Handler(Looper.getMainLooper())
    private val io=Executors.newSingleThreadExecutor()
    private val http=OkHttpClient.Builder().connectTimeout(8,TimeUnit.SECONDS).readTimeout(10,TimeUnit.SECONDS).build()
    private var active=false
    private var sensor:CarSensors?=null
    private var point:Point?=null
    private var lastLocation=0L
    private var home: Boolean?=null
    private var sourceGen=0
    private var lastFetch=0L
    private var lastPoint:Point?=null
    private var inFlight=false
    private var station:JSONObject?=null
    private var localForecast:JSONObject?=null
    private var regional:JSONObject?=null
    private var regionalFetched=0L
    private var wind:Wind?=null
    private var socket:WebSocket?=null
    private var joined=false
    private var wsGeneration=0
    private var ref=1
    private var retryAt=0L
    private var lastBeat=0L
    private var beatReply=0L
    private val onboarding=LocationOnboarding()
    private var activeGrant=LocationGrant.NONE
    private var shownPrompt:PermissionPrompt?=null
    private var nextSensorAttempt=0L
    private var nextPhoneAttempt=0L
    private var lastCarFix=0L
    private var phoneListening=false
    private val phoneLocation get()=context.getSystemService(Context.LOCATION_SERVICE) as LocationManager
    private fun acceptLocation(l:Location,fromCar:Boolean){
        if(!active || locationGrant(context)==LocationGrant.NONE)return
        if(!l.latitude.isFinite()||!l.longitude.isFinite()||l.latitude !in -90.0..90.0||l.longitude !in -180.0..180.0||
            l.time<=0L||System.currentTimeMillis()-l.time !in -30000L..120000L)return
        val now=SystemClock.elapsedRealtime()
        if(fromCar){
            if(locationGrant(context)!=LocationGrant.PRECISE)return
            lastCarFix=now
            stopPhoneLocation()
        }else if(lastCarFix>0L && now-lastCarFix<30000L)return
        lastLocation=now
        val next=Point(l.latitude,l.longitude)
        point=next
        val within=distance(next,Point(HOME_LAT,HOME_LON))<=HOME_RADIUS_M
        if(home!=within)selectSource(within)
    }
    private val phoneListener=object:LocationListener{
        override fun onLocationChanged(location:Location){acceptLocation(location,false)}
        override fun onProviderEnabled(provider:String){}
        override fun onProviderDisabled(provider:String){}
        @Deprecated("Legacy location callback")
        override fun onStatusChanged(provider:String?,status:Int,extras:android.os.Bundle?){}
    }
    private val locationListener=OnCarDataAvailableListener<CarHardwareLocation>{ data ->
        val value=data.location
        if(value.status==CarValue.STATUS_SUCCESS)value.value?.let{acceptLocation(it,true)}
    }
    private fun stopPhoneLocation(){
        if(phoneListening)runCatching{phoneLocation.removeUpdates(phoneListener)}
        phoneListening=false
    }
    private fun stopLocation(){
        sensor?.let{runCatching{it.removeCarHardwareLocationListener(locationListener)}}
        sensor=null;stopPhoneLocation();lastCarFix=0L;nextSensorAttempt=0L;nextPhoneAttempt=0L
    }
    @SuppressLint("MissingPermission")
    private fun startLocation(now:Long){
        if(!active||activeGrant==LocationGrant.NONE)return
        // The vehicle API needs precise permission; approximate grants can use phone location.
        if(activeGrant==LocationGrant.PRECISE && sensor==null && now>=nextSensorAttempt){
            nextSensorAttempt=now+15000L
            try{
                val s=context.getCarService(CarHardwareManager::class.java).carSensors
                s.addCarHardwareLocationListener(CarSensors.UPDATE_RATE_NORMAL,java.util.concurrent.Executor { handler.post(it) },locationListener)
                sensor=s
            }catch(_:Exception){sensor=null}
        }
        if((lastCarFix==0L||now-lastCarFix>=30000L)&&!phoneListening&&now>=nextPhoneAttempt){
            nextPhoneAttempt=now+15000L
            runCatching{
                val providers=phoneLocation.getProviders(true).filter{it=="network"||(it=="gps"&&activeGrant==LocationGrant.PRECISE)}
                for(provider in providers){
                    runCatching{
                        phoneLocation.requestLocationUpdates(provider,15000L,0f,phoneListener,Looper.getMainLooper())
                        phoneListening=true
                    }
                    runCatching{phoneLocation.getLastKnownLocation(provider)?.let{acceptLocation(it,false)}}
                }
            }
        }
    }
    private fun syncPermission(now:Long){
        val grant=locationGrant(context)
        if(grant!=activeGrant){
            stopLocation()
            activeGrant=grant
            point=null;selectSource(null)
            if(grant!=LocationGrant.NONE)onboarding.finished()
            invalidate()
        }
        if(grant!=LocationGrant.NONE)startLocation(now)
        val status=onboarding.status(grant,now)
        if(status!=shownPrompt){shownPrompt=status;invalidate()}
    }
    private fun requestLocation(){
        if(!active)return
        val now=SystemClock.elapsedRealtime()
        if(locationGrant(context)!=LocationGrant.NONE){syncPermission(now);return}
        if(!onboarding.begin(now))return
        // The host presents Android's permission dialogue on the phone, not the head unit.
        CarToast.makeText(context,"While parked, check your phone for the location prompt.",CarToast.LENGTH_LONG).show()
        invalidate()
        try{
            context.requestPermissions(weatherPermissions,java.util.concurrent.Executor { handler.post(it) }){ _,_->
                onboarding.finished()
                if(active){syncPermission(SystemClock.elapsedRealtime());invalidate()}
            }
        }catch(_:Exception){
            onboarding.finished();invalidate()
        }
    }
    private val tick=object:Runnable{
        override fun run(){
            if(!active)return
            val now=SystemClock.elapsedRealtime()
            syncPermission(now)
            if(activeGrant!=LocationGrant.NONE){
                if(point!=null && now-lastLocation>120000){
                    point=null;selectSource(null)
                }
                if(home==true){
                    if(socket==null && now>=retryAt)openWind()
                    if(joined && now-lastBeat>=20000){
                        if(now-beatReply>45000){closeWind();retryAt=now+3000}
                        else {send("phoenix","heartbeat",JSONObject(),null);lastBeat=now}
                    }
                }
                refreshIfNeeded()
                invalidate()
            }
            handler.postDelayed(this,3000)
        }
    }
    init{lifecycle.addObserver(this)}
    override fun onStart(owner:LifecycleOwner){
        active=true
        handler.removeCallbacks(tick)
        handler.post(tick)
    }
    override fun onStop(owner:LifecycleOwner){
        active=false
        handler.removeCallbacks(tick)
        stopLocation()
        activeGrant=LocationGrant.NONE;shownPrompt=null
        point=null;home=null;sourceGen++;station=null;localForecast=null;regional=null;lastPoint=null;lastFetch=0;inFlight=false
        closeWind()
    }
    override fun onDestroy(owner:LifecycleOwner){
        stopLocation()
        handler.removeCallbacksAndMessages(null)
        http.dispatcher.cancelAll()
        io.shutdownNow()
    }
    private fun selectSource(next:Boolean?){
        if(next==home)return
        home=next
        sourceGen++
        lastFetch=0
        lastPoint=null
        inFlight=false
        regional=null;station=null;localForecast=null
        closeWind()
        if(next==true){retryAt=0;openWind()}
        refreshIfNeeded()
        invalidate()
    }
    private fun getJson(url:String):JSONObject{
        val request=Request.Builder().url(url).header("Cache-Control","no-cache").build()
        http.newCall(request).execute().use{response->
            if(!response.isSuccessful)throw IllegalStateException("Weather HTTP "+response.code)
            return JSONObject(response.body?.string()?:throw IllegalStateException("Missing body"))
        }
    }
    private fun refreshIfNeeded(){
        val p=point?:return
        val isHome=home?:return
        val now=SystemClock.elapsedRealtime()
        if(inFlight)return
        val moved=lastPoint?.let{distance(it,p)>8046.72}?:true
        val due=lastFetch==0L || now-lastFetch>(if(isHome)60000 else 300000) || (!isHome && moved && now-lastFetch>30000)
        if(!due)return
        inFlight=true;lastFetch=now;lastPoint=p
        val generation=sourceGen
        val fetchHomeModel=isHome && (regional==null || System.currentTimeMillis()-regionalFetched>300000L)
        io.execute{
            val result=if(isHome){
                val current=runCatching{getJson(BASE_CAR+"latest.json?t="+System.currentTimeMillis())}.getOrNull()
                val forecast=runCatching{getJson(BASE_CAR+"local_forecast.json?t="+System.currentTimeMillis())}.getOrNull()
                val model=if(fetchHomeModel)runCatching{getJson("https://api.open-meteo.com/v1/forecast?latitude=44.2&longitude=-73.6&current=wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=mph&timezone=America%2FNew_York&timeformat=unixtime&forecast_days=1")}.getOrNull()else null
                Triple(current,forecast,model)
            }else{
                // Round to ~1 mile: regional forecast doesn't require exact GPS coordinates.
                val lat=String.format(Locale.US,"%.2f",p.lat)
                val lon=String.format(Locale.US,"%.2f",p.lon)
                val url="https://api.open-meteo.com/v1/forecast?latitude=$lat&longitude=$lon&current=temperature_2m,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m&hourly=precipitation_probability,snowfall&forecast_days=2&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch&timezone=auto&timeformat=unixtime"
                Triple(null,null,runCatching{getJson(url)}.getOrNull())
            }
            handler.post{
                if(active && sourceGen==generation){
                    inFlight=false
                    if(isHome){
                        result.first?.let{station=it};result.second?.let{localForecast=it}
                    }
                    if(result.third!=null){
                        regional=result.third;regionalFetched=System.currentTimeMillis()
                    }
                    invalidate()
                }
            }
        }
    }
    private fun send(topic:String,event:String,payload:JSONObject,joinRef:String?){
        socket?.send(JSONObject().put("topic",topic).put("event",event).put("payload",payload)
            .put("ref",(ref++).toString()).put("join_ref",joinRef?:JSONObject.NULL).toString())
    }
    private fun closeWind(){
        wsGeneration++
        socket?.cancel();socket=null;wind=null;joined=false
    }
    private fun openWind(){
        if(!active||home!=true||socket!=null)return
        val generation=++wsGeneration
        val req=Request.Builder().url(WEATHER_HOST.replace("https://","wss://")+"/realtime/v1/websocket?vsn=1.0.0&apikey="+PUBLIC_KEY).build()
        val listener=object:WebSocketListener(){
            override fun onOpen(ws:WebSocket,response:Response){
                handler.post{
                    if(!active||generation!=wsGeneration||home!=true){ws.cancel();return@post}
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
                    if(!active||generation!=wsGeneration||home!=true)return@post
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
                        wind=Wind(speed,dir,gust,t)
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
    private val metric get()=context.getSharedPreferences("weather",0).getBoolean("metric",false)
    private fun temperature(f:Double?):String = if(f==null)"Unavailable" else if(metric)"${((f-32)*5/9).roundToInt()} °C" else "${f.roundToInt()} °F"
    private fun speed(mph:Double?):String = if(mph==null)"Unavailable" else if(metric)"${(mph*1.609344).roundToInt()} km/h" else "${mph.roundToInt()} mph"
    override fun onGetTemplate():Template{
        val grant=locationGrant(context)
        if(grant==LocationGrant.NONE){
            val state=onboarding.status(grant,SystemClock.elapsedRealtime())
            val message=when(state){
                PermissionPrompt.WAITING->"Check your unlocked phone while parked for the Android location prompt."
                PermissionPrompt.PHONE_SETUP->"While parked, open Adirondack Augenblick on your phone and tap Enable location. If needed, allow Location in Android Settings. Weather will appear here automatically."
                else->"Enable location while parked. Android will show the permission request on your phone. If no prompt appears, open Adirondack Augenblick on your phone and tap Enable location."
            }
            val template=MessageTemplate.Builder(message).setTitle("Wetterfrosch").setHeaderAction(Action.APP_ICON)
            if(state!=PermissionPrompt.WAITING)template.addAction(Action.Builder()
                .setTitle(if(state==PermissionPrompt.PHONE_SETUP)"Try again" else "Enable location")
                .setOnClickListener(ParkedOnlyOnClickListener.create{requestLocation()}).build())
            return template.build()
        }
        val rows=ItemList.Builder()
        fun row(title:String,detail:String){rows.addItem(Row.Builder().setTitle(title).addText(detail).build())}
        fun windRow(sample:WindDisplay?){
            if(sample==null)return
            val title=when(sample.source){
                WindSource.LIVE->"Live wind"
                WindSource.STATION->"Station wind · "+windClock(sample.time)
                WindSource.REGIONAL->"Regional wind · Open-Meteo"
            }
            val dir=sample.direction?.roundToInt()?.let{" "+cardinal(it)}?:""
            val gust=sample.gust?.let{" · Gust "+speed(it)}?:""
            row(title,speed(sample.speed)+dir+gust)
        }
        when(home){
            null->{
                row("Location","Waiting for vehicle or phone location")
                row("Temperature","Unavailable")
                row("Forecast","Unavailable")
            }
            true->{
                val live=wind?.takeIf{joined&&System.currentTimeMillis()-it.time in -1000L..10000L}
                row("Elizabethtown · station","Within 20 miles")
                val current=station?.takeIf{it.freshTime("observed_at",1800)}
                row("Temperature",temperature(current?.number("temperature_f")))
                windRow(chooseWind(true,live?.let{PhoneWind(it.speed,it.direction,it.gust,it.time)},station,regional,regionalFetched))
                val f=localForecast?.takeIf{it.freshTime("retrieved_at",7200)}?.optJSONArray("periods")
                val next=(0 until (f?.length()?:0)).mapNotNull{f?.optJSONObject(it)}.firstOrNull{
                    runCatching{Instant.parse(it.optString("end")).isAfter(Instant.now())}.getOrDefault(false)}
                row("Local forecast",if(next!=null) "${temperature(next.number("temperature"))} · ${next.optString("summary","")}" else "Forecast unavailable")
            }
            false->{
                val current=regional?.takeIf{System.currentTimeMillis()-regionalFetched<900000}?.optJSONObject("current")
                    ?.takeIf{System.currentTimeMillis()/1000-it.optLong("time",0) in -900L..3600L}
                row("Your area · regional","Open-Meteo forecast")
                row("Temperature",if(current!=null) temperature(current.number("temperature_2m"))+" · "+regionCode(current.optInt("weather_code",-1)) else "Unavailable")
                windRow(chooseWind(false,null,null,regional,regionalFetched))
                val hourly=regional?.takeIf{current!=null}?.optJSONObject("hourly")
                val times=hourly?.optJSONArray("time")
                val now=System.currentTimeMillis()/1000
                val future=(0 until (times?.length()?:0)).filter{ i -> (times?.optLong(i,0)?:0L) in now..(now+21600) }
                val chance=future.mapNotNull{hourly?.optJSONArray("precipitation_probability")?.optDouble(it)?.takeIf{v->v.isFinite()}}.maxOrNull()
                row("Next 6 hours",if(chance!=null) "${chance.roundToInt()}% peak precipitation chance" else "Forecast unavailable")
            }
        }
        return ListTemplate.Builder().setTitle("Wetterfrosch").setHeaderAction(Action.APP_ICON).setSingleList(rows.build()).build()
    }
}
