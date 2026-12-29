package org.adkaugenblick.wetterfrosch

import android.annotation.SuppressLint
import android.content.Intent
import android.content.Context
import android.location.LocationManager
import android.location.LocationListener
import android.location.Location
import android.location.Geocoder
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
import androidx.car.app.constraints.ConstraintManager
import androidx.car.app.model.MessageTemplate
import androidx.car.app.model.ParkedOnlyOnClickListener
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
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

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
private fun distance(a:Point,b:Point):Float {
    val d=FloatArray(1)
    Location.distanceBetween(a.lat,a.lon,b.lat,b.lon,d)
    return d[0]
}

private class WeatherCarScreen(private val context:CarContext):Screen(context),DefaultLifecycleObserver{
    private val handler=Handler(Looper.getMainLooper())
    private val io=Executors.newSingleThreadExecutor()
    private val alertsIo=Executors.newSingleThreadExecutor()
    private val placeIo=Executors.newSingleThreadExecutor()
    private val http=OkHttpClient.Builder().connectTimeout(8,TimeUnit.SECONDS).readTimeout(10,TimeUnit.SECONDS).build()
    private var active=false
    private var shownDashboard=false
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
    private var modelPoint:Point?=null
    private var town:String?=null
    private var townPoint:Point?=null
    private var placeAttemptPoint:Point?=null
    private var placeAttemptAt=0L
    private var placePending=false
    private var placeGen=0
    private var alertSnapshot:NwsSnapshot?=null
    private var alertInFlight=false
    private var alertLastAttempt=0L
    private var alertAttemptKey:String?=null
    private var alertFailureKey:String?=null
    private var alertGen=0
    private var nwsCoverageKey:String?=null
    private var nwsCoverageAt=0L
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
        runCatching{CarToast.makeText(context,"While parked, check your phone for the location prompt.",CarToast.LENGTH_LONG).show()}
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
                refreshPlace(now)
                refreshAlerts(now)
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
        resetAlerts();modelPoint=null;resetPlace()
        closeWind()
    }
    override fun onDestroy(owner:LifecycleOwner){
        stopLocation()
        handler.removeCallbacksAndMessages(null)
        http.dispatcher.cancelAll()
        io.shutdownNow()
        alertsIo.shutdownNow()
        placeIo.shutdownNow()
    }
    private fun selectSource(next:Boolean?){
        if(next==home)return
        home=next
        sourceGen++
        lastFetch=0
        lastPoint=null
        inFlight=false
        regional=null;station=null;localForecast=null;modelPoint=null
        resetAlerts()
        resetPlace()
        closeWind()
        if(next==true){retryAt=0;openWind()}
        refreshIfNeeded()
        invalidate()
    }
    private fun getJson(url:String):JSONObject{
        val builder=Request.Builder().url(url).header("Cache-Control","no-cache")
        if(url.startsWith("https://api.weather.gov/"))builder
            .header("User-Agent","Wetterfrosch/0.5.3 (https://adkaugenblick.github.io/wetterfrosch/app/)")
            .header("Accept","application/geo+json")
        val request=builder.build()
        http.newCall(request).execute().use{response->
            if(!response.isSuccessful)throw IllegalStateException("Weather HTTP "+response.code)
            return JSONObject(response.body?.string()?:throw IllegalStateException("Missing body"))
        }
    }
    private fun resetAlerts(){
        alertGen++;alertSnapshot=null;alertInFlight=false;alertLastAttempt=0L
        alertAttemptKey=null;alertFailureKey=null
    }
    private fun refreshAlerts(now:Long){
        val p=point?:return
        if(!active||home==null||alertInFlight)return
        // Only use the same rounded area coordinates already used for regional weather.
        val key=roundedWeatherPoint(p.lat,p.lon)
        if(alertLastAttempt!=0L&&now-alertLastAttempt<(if(key==alertAttemptKey)60000L else 15000L))return
        alertLastAttempt=now;alertAttemptKey=key;alertInFlight=true
        val generation=alertGen
        val coverageKnown=nwsCoverageKey==key&&System.currentTimeMillis()-nwsCoverageAt in 0L..21600000L
        alertsIo.execute{
            var verifiedCoverage=coverageKnown
            val result=runCatching{
                val data=getJson("https://api.weather.gov/alerts/active?point="+key)
                val notices=parseNwsNotices(data,System.currentTimeMillis())
                    ?:throw IllegalStateException("Invalid NWS alert response")
                // A geographically unsupported point can never show green simply because the alert list is empty.
                if(notices.isEmpty()&&!verifiedCoverage){
                    val location=getJson("https://api.weather.gov/points/"+key).optJSONObject("properties")
                    verifiedCoverage=location?.optString("forecast")?.startsWith("https://api.weather.gov/") == true
                    if(!verifiedCoverage)throw IllegalStateException("NWS coverage unavailable")
                }
                NwsSnapshot(key,System.currentTimeMillis(),notices)
            }.getOrNull()
            handler.post{
                if(active&&generation==alertGen){
                    alertInFlight=false
                    if(verifiedCoverage){nwsCoverageKey=key;nwsCoverageAt=System.currentTimeMillis()}
                    if(result!=null){alertSnapshot=result;alertFailureKey=null}
                    else{alertFailureKey=key}
                    invalidate()
                }
            }
        }
    }
    private fun resetPlace(){
        placeGen++;town=null;townPoint=null;placeAttemptPoint=null;placeAttemptAt=0L;placePending=false
    }
    @Suppress("DEPRECATION")
    private fun refreshPlace(now:Long){
        val p=point?:return
        if(!active||placePending)return
        val moved=placeAttemptPoint?.let{distance(it,p)>1500}?:true
        if(placeAttemptAt!=0L&&(now-placeAttemptAt<30000L||(!moved&&now-placeAttemptAt<300000L)))return
        placePending=true;placeAttemptAt=now;placeAttemptPoint=p
        val gen=placeGen
        // Resolve only rounded area coordinates, never a street address; no effect on alerts/weather.
        val key=roundedWeatherPoint(p.lat,p.lon).split(',')
        placeIo.execute{
            val label=runCatching{
                if(!Geocoder.isPresent())null else Geocoder(context).getFromLocation(key[0].toDouble(),key[1].toDouble(),1)
                    ?.firstOrNull()?.let{it.locality?.trim()?.takeIf{v->v.isNotEmpty()}?:it.subLocality?.trim()?.takeIf{v->v.isNotEmpty()}}
            }.getOrNull()
            handler.post{
                if(active&&gen==placeGen){
                    placePending=false
                    if(label!=null){town=label;townPoint=p}
                    invalidate()
                }
            }
        }
    }
    private fun refreshIfNeeded(){
        val p=point?:return
        val isHome=home?:return
        val now=SystemClock.elapsedRealtime()
        if(inFlight)return
        val modelMoved=modelPoint?.let{distance(it,p)>8046.72}?:true
        val due=lastFetch==0L || now-lastFetch>(if(isHome)60000 else 300000) || (modelMoved && now-lastFetch>30000)
        if(!due)return
        inFlight=true;lastFetch=now;lastPoint=p
        val generation=sourceGen
        val fetchModel=modelMoved||regional==null||System.currentTimeMillis()-regionalFetched>300000L
        if(modelMoved){regional=null;regionalFetched=0L}
        val key=roundedWeatherPoint(p.lat,p.lon).split(',')
        val url="https://api.open-meteo.com/v1/forecast?latitude=${key[0]}&longitude=${key[1]}&current=temperature_2m,apparent_temperature,wind_speed_10m,wind_direction_10m,wind_gusts_10m,weather_code,is_day&hourly=precipitation_probability,visibility&forecast_days=2&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&timeformat=unixtime"
        io.execute{
            val model=if(fetchModel)runCatching{getJson(url)}.getOrNull()else null
            val current=if(isHome)runCatching{getJson(BASE_CAR+"latest.json?t="+System.currentTimeMillis())}.getOrNull()else null
            val forecast=if(isHome)runCatching{getJson(BASE_CAR+"local_forecast.json?t="+System.currentTimeMillis())}.getOrNull()else null
            handler.post{
                if(active && sourceGen==generation){
                    inFlight=false
                    current?.let{station=it};forecast?.let{localForecast=it}
                    if(model!=null){regional=model;regionalFetched=System.currentTimeMillis();modelPoint=p}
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
    @androidx.annotation.OptIn(androidx.car.app.annotations.ExperimentalCarApi::class)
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
        if(shouldShowWelcome(point!=null,shownDashboard))return weatherWelcomeTemplate()
        if(point!=null)shownDashboard=true
        val now=System.currentTimeMillis()
        val live=wind?.takeIf{joined&&now-it.time in -1000L..10000L}
            ?.let{PhoneWind(it.speed,it.direction,it.gust,it.time)}
        val tiles=dashboardTiles(home,live,station,localForecast,regional,regionalFetched,metric,now)
        val pointKey=point?.let{roundedWeatherPoint(it.lat,it.lon)}
        val alert=nwsAlertLine(alertSnapshot,pointKey,now,alertFailureKey==pointKey&&pointKey!=null)
        val p=point
        val actualTown=town?.takeIf{p!=null&&townPoint?.let{distance(it,p)<=3000}==true}
        val heading=weatherHeading(actualTown?:if(home==true)"Near Elizabethtown" else null,currentCondition(regional,regionalFetched,now))
        val api=context.carAppApiLevel
        val manager=runCatching{context.getCarService(ConstraintManager::class.java)}.getOrNull()
        val gridLimit=runCatching{manager?.getContentLimit(ConstraintManager.CONTENT_LIMIT_TYPE_GRID)?:6}.getOrDefault(6)
        val listLimit=runCatching{manager?.getContentLimit(ConstraintManager.CONTENT_LIMIT_TYPE_LIST)?:7}.getOrDefault(7)
        val appDriven=runCatching{manager?.isAppDrivenRefreshEnabled==true}.getOrDefault(false)
        if(api>=8&&dashboardLayout(api,gridLimit,listLimit)&& (appDriven||listLimit>=2)){
            // Host lays out the grid; choose larger items only for wider car configurations.
            return sectionedDashboard(context,tiles,alert,context.resources.configuration.screenWidthDp>=720,appDriven,heading)
        }
        return fallbackDashboard(context,tiles,alert,listLimit.coerceAtLeast(1),heading,appDriven)
    }
}
