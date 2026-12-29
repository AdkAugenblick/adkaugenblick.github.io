package org.adkaugenblick.wetterfrosch

import android.app.Activity
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.*
import androidx.work.*
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlin.math.roundToInt

private const val BASE = "https://raw.githubusercontent.com/AdkAugenblick/adkaugenblick.github.io/main/wetterfrosch/data/"
private const val YOUTUBE = "https://www.youtube.com/@AdkAugenblick"
private const val SITE = "https://adkaugenblick.github.io/wetterfrosch/"
private val zone = ZoneId.of("America/New_York")
private val clock = DateTimeFormatter.ofPattern("MMM d, h:mm a z", Locale.US)
private fun prefs(c: Context) = c.getSharedPreferences("weather", Context.MODE_PRIVATE)
private fun metric(c: Context) = prefs(c).getBoolean("metric", false)
private fun german(c: Context) = prefs(c).getBoolean("german", false)
private fun tr(c: Context, en: String, de: String) = if (german(c)) de else en
private fun read(c: Context, file: String): JSONObject? = try { JSONObject(prefs(c).getString(file, "") ?: "") } catch (_: Exception) { null }
private fun requestJson(url: String): JSONObject {
    val conn = URL(url).openConnection() as HttpURLConnection
    conn.connectTimeout = 8000; conn.readTimeout = 8000; conn.useCaches = false
    conn.setRequestProperty("Cache-Control", "no-cache")
    try {
        if (conn.responseCode != 200) throw IllegalStateException("HTTP " + conn.responseCode)
        return JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
    } finally { conn.disconnect() }
}
private fun stamp(file: String, obj: JSONObject?): java.time.Instant? = runCatching {
    val field = when(file) { "latest.json" -> "observed_at"; "forecast.json", "local_forecast.json" -> "retrieved_at"; else -> "updated_at" }
    OffsetDateTime.parse(obj?.optString(field) ?: "").toInstant()
}.getOrNull()
private fun fetch(c: Context, file: String): JSONObject {
    val nonce = System.currentTimeMillis()
    var best: JSONObject? = null
    fun consider(candidate: JSONObject?) {
        val incoming = stamp(file,candidate) ?: return
        val prior = stamp(file,best)
        if (incoming.isAfter(java.time.Instant.now().plusSeconds(300))) return
        fun rainFields(obj: JSONObject?) = listOf("rain_daily_in","rain_rate_in_hr").count { num(obj,it)!=null }
        if (prior == null || incoming.isAfter(prior) ||
            (file=="latest.json" && incoming==prior && rainFields(candidate)>rainFields(best))) best = candidate
    }
    for (root in listOf(BASE, SITE + "data/")) {
        consider(runCatching { requestJson(root + file + "?t=" + nonce) }.getOrNull())
    }
    val latest = stamp(file,best)
    if ((file == "latest.json" && (latest == null || java.time.Duration.between(latest,java.time.Instant.now()).toMinutes() >= 17 || num(best,"rain_rate_in_hr")==null)) ||
        (file=="local_forecast.json" && (latest==null || java.time.Duration.between(latest,java.time.Instant.now()).toMinutes()>=90))) {
        runCatching {
            val sha = requestJson("https://api.github.com/repos/AdkAugenblick/adkaugenblick.github.io/commits/main?t=" + nonce).getString("sha")
            if (sha.matches(Regex("[a-f0-9]{40}"))) consider(requestJson(BASE.replace("/main/","/" + sha + "/") + file + "?t=" + nonce))
        }
    }
    if (best == null) throw IllegalStateException("No valid network response")
    // The worker and foreground refresh can overlap; serialize comparison and cache writes.
    synchronized(cacheLock) {
        consider(read(c,file))
        val result = best ?: throw IllegalStateException("No valid reading")
        prefs(c).edit().putString(file,result.toString()).apply()
        return result
    }
}
private val cacheLock = Any()

private const val REGIONAL = "regional_weather.json"
private const val REGIONAL_URL = "https://api.open-meteo.com/v1/forecast?latitude=44.2&longitude=-73.6&current=weather_code,is_day,wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=mph&hourly=snowfall,snow_depth&daily=snowfall_sum&timezone=America%2FNew_York&past_days=2&forecast_days=7&timeformat=unixtime"
private val regionalLock = Any()
private var lastRegionalAttempt = 0L
private fun refreshRegional(c: Context) = synchronized(regionalLock) {
    val now = System.currentTimeMillis()
    val saved = read(c,REGIONAL)
    val age = now - (saved?.optLong("fetchedAt",0) ?: 0)
    if (saved != null && age in 0 until 900000L && modelWind(saved.optJSONObject("payload"),saved.optLong("fetchedAt",0),now)!=null) return@synchronized
    if (now - lastRegionalAttempt in 0 until 300000L) return@synchronized
    lastRegionalAttempt=now
    val payload=requestJson(REGIONAL_URL)
    if(payload.optJSONObject("current")==null || payload.optJSONObject("hourly")?.optJSONArray("time")==null ||
        payload.optJSONObject("daily")?.optJSONArray("time")==null) throw IllegalStateException("Incomplete regional response")
    prefs(c).edit().putString(REGIONAL,JSONObject().put("payload",payload).put("fetchedAt",System.currentTimeMillis()).toString()).apply()
}
private data class RegionalCondition(val icon:String,val en:String,val de:String)
private fun regionalCondition(c:Context):RegionalCondition? {
    val snapshot=read(c,REGIONAL) ?: return null
    val now=System.currentTimeMillis()
    if(now-snapshot.optLong("fetchedAt",0) !in 0..3600000L) return null
    val current=snapshot.optJSONObject("payload")?.optJSONObject("current") ?: return null
    val time=current.optLong("time",0)
    if(time<=0 || now-time*1000L !in -300000L..3600000L) return null
    val night=current.optInt("is_day",1)==0
    return when(current.optInt("weather_code",-1)){
        0 -> RegionalCondition(if(night)"🌙" else "☀️","Clear sky","Klar")
        1 -> RegionalCondition(if(night)"🌙" else "🌤️","Mostly clear","Überwiegend klar")
        2 -> RegionalCondition("⛅","Partly cloudy","Teilweise bewölkt")
        3 -> RegionalCondition("☁️","Overcast","Bedeckt")
        45 -> RegionalCondition("🌫️","Fog","Nebel")
        48 -> RegionalCondition("🌫️","Freezing fog","Gefrierender Nebel")
        51,53,55 -> RegionalCondition("🌦️","Drizzle","Nieselregen")
        56,57 -> RegionalCondition("🧊","Freezing drizzle","Gefrierender Nieselregen")
        61 -> RegionalCondition("🌦️","Light rain","Leichter Regen")
        63 -> RegionalCondition("🌧️","Rain","Regen")
        65 -> RegionalCondition("🌧️","Heavy rain","Starker Regen")
        66,67 -> RegionalCondition("🧊","Freezing rain","Eisregen")
        71 -> RegionalCondition("🌨️","Light snow","Leichter Schneefall")
        73 -> RegionalCondition("🌨️","Snow","Schnee")
        75 -> RegionalCondition("❄️","Heavy snow","Starker Schneefall")
        77 -> RegionalCondition("❄️","Snow grains","Schneegriesel")
        80,81,82 -> RegionalCondition("🌧️","Rain showers","Regenschauer")
        85,86 -> RegionalCondition("🌨️","Snow showers","Schneeschauer")
        95 -> RegionalCondition("⛈️","Thunderstorm","Gewitter")
        96,99 -> RegionalCondition("⛈️","Thunderstorm with hail","Gewitter mit Hagel")
        else -> null
    }
}
private data class SnowDay(val date:java.time.LocalDate,val cm:Double?)
private data class SnowSummary(val depth:Double?,val past:Double?,val next:Double?,val days:List<SnowDay>,val fetchedAt:Long)
private fun snowSummary(c:Context):SnowSummary? {
    val snapshot=read(c,REGIONAL) ?: return null
    val now=System.currentTimeMillis()
    val fetched=snapshot.optLong("fetchedAt",0)
    if(now-fetched !in 0..21600000L) return null
    val payload=snapshot.optJSONObject("payload") ?: return null
    val h=payload.optJSONObject("hourly") ?: return null
    val d=payload.optJSONObject("daily") ?: return null
    val hu=payload.optJSONObject("hourly_units")
    val du=payload.optJSONObject("daily_units")
    fun cm(values:org.json.JSONArray?,i:Int,unit:String?):Double? {
        val n=values?.optDouble(i)?.takeIf{it.isFinite()&&it>=0} ?: return null
        return when(unit){"cm"->n;"m"->100*n;"inch","in"->2.54*n;else->null}
    }
    val times=h.optJSONArray("time") ?: return null
    val indexes=(0 until times.length()).associateBy{times.optLong(it)}
    val hour=(now/3600000L)*3600L
    fun snowAt(t:Long):Double? = indexes[t]?.let{cm(h.optJSONArray("snowfall"),it,hu?.optString("snowfall"))}
    fun span(start:Long):Double? {
        val values=(0 until 24).map{snowAt(start+it*3600L)}
        return if(values.any{it==null}) null else values.filterNotNull().sum()
    }
    val depth=indexes[hour]?.let{cm(h.optJSONArray("snow_depth"),it,hu?.optString("snow_depth"))}
    val today=java.time.LocalDate.now(zone)
    val dt=d.optJSONArray("time") ?: return null
    val days=(0 until dt.length()).mapNotNull{i->
        val epoch=dt.optLong(i,0)
        if(epoch<=0) null else {
            val date=java.time.Instant.ofEpochSecond(epoch).atZone(zone).toLocalDate()
            SnowDay(date,cm(d.optJSONArray("snowfall_sum"),i,du?.optString("snowfall_sum")))
        }
    }.filter{!it.date.isBefore(today)}.take(7)
    return SnowSummary(depth,span(hour-23*3600L),span(hour+3600L),days,fetched)
}
private fun snowAmount(c:Context,cm:Double?):String {
    if(cm==null)return "—"
    val n=if(metric(c))cm else cm/2.54
    val unit=if(metric(c))" cm" else " in"
    return if(n>0 && n<0.05)"<0.1"+unit else fmt(n,1,unit)
}

private fun num(j: JSONObject?, key: String): Double? = j?.optDouble(key)?.takeIf { it.isFinite() }
private fun fmt(n: Double?, digits: Int, unit: String) = n?.let { String.format(Locale.US, "%."+digits+"f", it) + unit } ?: "—"
private fun temp(c: Context, n: Double?) = if(metric(c)) fmt(n?.let{(it-32)*5/9},1,"°C") else fmt(n,1,"°F")
private fun wind(c: Context,n:Double?)=if(metric(c))fmt(n?.times(1.609344),1," km/h")else fmt(n,1," mph")
private fun pressure(c:Context,n:Double?)=if(metric(c))fmt(n?.times(33.86389),1," hPa")else fmt(n,3," inHg")
private fun rain(c:Context,n:Double?)=if(metric(c))fmt(n?.times(25.4),1," mm")else fmt(n,2," in")
private fun local(s:String?)=try{OffsetDateTime.parse(s).atZoneSameInstant(zone).format(clock)}catch(_:Exception){"—"}
private fun status(c:Context,j:JSONObject?):String{
    if(j==null)return tr(c,"Waiting for data","Warte auf Daten")
    val t=j.optString("observed_at")
    val seconds=runCatching{java.time.Duration.between(OffsetDateTime.parse(t).toInstant(),java.time.Instant.now()).seconds}.getOrDefault(599940L)
    val age=seconds/60
    return (if(seconds>=1800)tr(c,"🔴 Stale · ","🔴 Veraltet · ")else if(seconds>=1200)tr(c,"🟡 Delayed · ","🟡 Verzögert · ")else "🟢 ")+local(t)+" · "+age.coerceAtLeast(0)+" min"+(if(j.optString("quality")=="commissioning")tr(c," · Test"," · Testbetrieb")else "")
}
private fun direction(n:Double?):String = n?.let{ listOf("N","NE","E","SE","S","SW","W","NW")[(((it%360+360)%360)/45).roundToInt()%8] } ?: "—"

class MainActivity: Activity(){
    private val handler=Handler(Looper.getMainLooper())
    private val executor=java.util.concurrent.Executors.newSingleThreadExecutor()
    private lateinit var body: LinearLayout
    private lateinit var refreshButton: Button
    private lateinit var check: TextView
    private lateinit var reading: LinearLayout
    private lateinit var forecast: LinearLayout
    private lateinit var scores: LinearLayout
    private var hourlyForecast=false
    private var refreshing=false
    private var active=false
    private var locationOn=false
    private var pendingLocationSettings=false
    private var locationDenied=false
    private var requestingLocation=false
    private var area: Boolean? = true
    private var lastCoordinate: android.location.Location?=null
    private var travel: JSONObject?=null
    private var travelAt=0L
    private var travelGeneration=0
    private var travelBusy=false
    private var lastTravelAttempt=0L
    private var lastTravelLocation: android.location.Location?=null
    private lateinit var areaLabel: TextView
    private lateinit var areaButton: Button
    private lateinit var currentHeading: TextView
    private lateinit var forecastHeading: TextView
    private lateinit var scoresHeading: TextView
    private var liveLabel: TextView?=null
    private var lastWidget=0L
    private val liveRelay=PhoneWindRelay { sample ->
        showWind(sample)
        if(active && area==true && ((sample!=null && System.currentTimeMillis()-lastWidget>15000)||(sample==null && widgetWind!=null))){
            lastWidget=System.currentTimeMillis();widgetWind=sample;updateWidgets(this)
        }
    }
    private fun showWind(sample:PhoneWind?){
        val view=liveLabel?:return
        val saved=if(area==true && sample==null)read(this,REGIONAL) else null
        val selected=when(area){
            true->chooseWind(true,sample,if(sample==null)read(this,"latest.json") else null,saved?.optJSONObject("payload"),saved?.optLong("fetchedAt",0)?:0L)
            false->chooseWind(false,null,null,travel,travelAt)
            null->null
        }
        view.visibility=if(selected==null)View.GONE else View.VISIBLE
        if(selected==null)return
        val title=when(selected.source){
            WindSource.LIVE->"💨 LIVE WIND"
            WindSource.STATION->"💨 STATION WIND · "+windClock(selected.time)
            WindSource.REGIONAL->"💨 REGIONAL WIND · Open-Meteo"
        }
        view.text=title+"\n"+wind(this,selected.speed)+(selected.direction?.let{" "+direction(it)}?:"")+(selected.gust?.let{" · Gust "+wind(this,it)}?:"")
    }
    private val locationManager get()=getSystemService(Context.LOCATION_SERVICE) as android.location.LocationManager
    private val locationListener=object:android.location.LocationListener{
        override fun onLocationChanged(location:android.location.Location){acceptLocation(location)}
        override fun onProviderEnabled(provider:String){}
        override fun onProviderDisabled(provider:String){}
        @Deprecated("Legacy location callback")
        override fun onStatusChanged(provider:String?,status:Int,extras:Bundle?){}
    }
    private val poll=object:Runnable{ override fun run(){ refresh(); if(active)handler.postDelayed(this,60000) } }
    private fun dp(x:Int)=(x*resources.displayMetrics.density).roundToInt()
    private fun label(s:String,size:Float=16f,color:Int=Color.WHITE)=TextView(this).apply{text=s;textSize=size;setTextColor(color);setPadding(0,dp(4),0,dp(4))}
    private fun section(s:String)=label(s,21f,Color.rgb(157,220,137))
    private fun column()=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL}
    private fun button(s:String,action:()->Unit)=Button(this).apply{text=s;setOnClickListener{action()}}
    private fun external(url:String){startActivity(Intent(Intent.ACTION_VIEW,Uri.parse(url)))}
    override fun onCreate(b:Bundle?){super.onCreate(b);locationOn=prefs(this).getBoolean("use_location",false);if(locationOn)area=null;build();schedule(this)}
    private fun build(){
        val scroll=ScrollView(this);body=column();body.setPadding(dp(20),dp(16),dp(20),dp(24));body.setBackgroundColor(Color.rgb(15,30,26));scroll.addView(body)
        scroll.setOnApplyWindowInsetsListener{v,i->v.setPadding(0,i.systemWindowInsetTop,0,i.systemWindowInsetBottom);i}
        setContentView(scroll)
        body.addView(label("Adirondack Augenblick",30f,Color.rgb(157,220,137)))
        body.addView(label(tr(this,"Nature observatory. Meditation in your pocket.","Naturobservatorium. Meditation für die Hosentasche."),16f))
        body.addView(label(tr(this,"Where natural science meets stillness.","Wo Naturwissenschaft auf Stille trifft."),14f,Color.LTGRAY))
        body.addView(section("🐸 Wetterfrosch · Adirondacks, New York"))
        val controls=LinearLayout(this).apply{orientation=LinearLayout.HORIZONTAL}
        controls.addView(button(if(metric(this))"°C / SI" else "°F / US"){prefs(this).edit().putBoolean("metric",!metric(this)).apply();build();updateWidgets(this)})
        controls.addView(button(if(german(this))"DE / EN" else "EN / DE"){prefs(this).edit().putBoolean("german",!german(this)).apply();build();updateWidgets(this)})
        refreshButton=button(tr(this,"Refresh","Aktualisieren")){refresh()}
        controls.addView(refreshButton);body.addView(controls)
        check=label("",12f,Color.LTGRAY);body.addView(check)
        areaLabel=label("",14f,Color.LTGRAY);body.addView(areaLabel)
        areaButton=button(locationButtonTitle()){toggleLocation()};body.addView(areaButton)
        body.addView(label("Optional location enables weather for your area on this phone and Android Auto. Precise location supports vehicle GPS; approximate location also works.",13f,Color.LTGRAY))
        body.addView(button("❄️ Snow Storm Tracker · NWS"){external(SITE+"app/snow-tracker.html")})
        liveLabel=label("",23f,Color.rgb(157,220,137)).apply{visibility=View.GONE;setPadding(dp(12),dp(12),dp(12),dp(12));setBackgroundColor(Color.rgb(22,47,35))}
        body.addView(liveLabel!!)
        reading=column();forecast=column();scores=column()
        currentHeading=section("");body.addView(currentHeading);body.addView(reading)
        body.addView(button(tr(this,"▶ Watch nature on YouTube","▶ Natur auf YouTube erleben")){external(YOUTUBE)})
        forecastHeading=section("");body.addView(forecastHeading);body.addView(forecast)
        scoresHeading=section(tr(this,"🏆 Head-to-head accuracy","🏆 Prognosevergleich"));body.addView(scoresHeading);body.addView(scores)
        body.addView(button(tr(this,"Open research archive","Forschungsarchiv öffnen")){external(SITE+"forecast/")})
        body.addView(button("Adirondack Augenblick"){external("https://adkaugenblick.github.io/")})
        body.addView(button(tr(this,"Privacy policy","Datenschutz")){external("https://adkaugenblick.github.io/privacy/")})
        body.addView(button(tr(this,"Terms of service","Nutzungsbedingungen")){external("https://adkaugenblick.github.io/terms/")})
        render();refreshButton.isEnabled=!refreshing
    }
    private fun render(){
        areaLabel.text=when(area){true->if(locationOn)"Elizabethtown station · within 20 miles" else if(locationDenied)"E-town station · location permission not granted" else "Elizabethtown station · fixed location";false->"Your area · regional forecast";null->"Waiting for current location"}
        areaButton.text=locationButtonTitle()
        currentHeading.text=if(area==true)tr(this,"Station observations","Stationsmessungen")else "Current regional weather"
        forecastHeading.text=if(area==true)tr(this,"🐸 Wetterfrosch forecast","🐸 Wetterfrosch Prognose")else "7-day regional outlook"
        scoresHeading.visibility=if(area==true)View.VISIBLE else View.GONE
        scores.visibility=if(area==true)View.VISIBLE else View.GONE
        showWind(liveRelay.current())
        if(area!=true){renderTravel();return}
        val j=read(this,"latest.json")
        reading.removeAllViews()
        reading.addView(label("🌡️ "+temp(this,num(j,"temperature_f")),52f).apply{gravity=android.view.Gravity.CENTER})
        reading.addView(label(currentConditions(this),24f).apply{gravity=android.view.Gravity.CENTER})
        reading.addView(label(tr(this,"Regional conditions · Open-Meteo","Regionale Wetterlage · Open-Meteo"),13f,Color.LTGRAY).apply{gravity=android.view.Gravity.CENTER})
        reading.addView(label(status(this,j),13f,Color.LTGRAY))
        val rows=listOf(
            tr(this,"Humidity","Luftfeuchte") to fmt(num(j,"humidity_pct"),1,"%"),
            tr(this,"Dew point","Taupunkt") to temp(this,num(j,"dew_point_f")),
            tr(this,"Pressure","Luftdruck") to pressure(this,num(j,"pressure_inhg")),
            tr(this,"Daily rain","Tagesregen") to rain(this,num(j,"rain_daily_in")),
            tr(this,"Rain rate","Regenrate") to (rain(this,num(j,"rain_rate_in_hr")).let{if(it=="—")it else it+"/h"})
        )
        rows.forEach{(k,v)->reading.addView(label(k+"   ·   "+v,18f))}
        val snow=snowSummary(this)
        reading.addView(section(tr(this,"❄️ Schneefrosch · Snow","❄️ Schneefrosch · Schnee")))
        reading.addView(label(tr(this,"Regional estimates near Elizabethtown · Open-Meteo","Regionale Schätzwerte bei Elizabethtown · Open-Meteo"),13f,Color.LTGRAY))
        listOf(tr(this,"Snow depth","Schneehöhe") to snow?.depth,
            tr(this,"Snow · last 24 hours","Schnee · letzte 24 Std.") to snow?.past,
            tr(this,"Snow · next 24 hours","Schnee · nächste 24 Std.") to snow?.next).forEach{(k,v)->reading.addView(label(k+"   ·   "+snowAmount(this,v),18f))}
        if(snow==null)reading.addView(label(tr(this,"Snow data unavailable","Schneedaten nicht verfügbar"),13f,Color.LTGRAY))
        else reading.addView(label(tr(this,"Updated ","Aktualisiert ")+java.time.Instant.ofEpochMilli(snow.fetchedAt).atZone(zone).format(clock),13f,Color.LTGRAY))
        forecast.removeAllViews()
        val lf=read(this,"local_forecast.json")
        forecast.addView(label(tr(this,"Local forecast issued · ","Lokale Prognose · ")+local(lf?.optString("retrieved_at"))+" · n="+(lf?.optInt("training_observations")?.toString()?:"—"),13f,Color.LTGRAY))
        val localPeriods=lf?.optJSONArray("periods")
        val now=java.time.Instant.now()
        val periods=mutableListOf<JSONObject>()
        if(localPeriods!=null) for(i in 0 until localPeriods.length()){
            val p=localPeriods.optJSONObject(i)?:continue
            val end=runCatching{OffsetDateTime.parse(p.optString("end")).toInstant()}.getOrNull()?:continue
            if(end.isAfter(now))periods.add(p)
        }
        val today=java.time.LocalDate.now(zone)
        val locale=if(german(this))Locale.GERMANY else Locale.US
        val dayFormat=DateTimeFormatter.ofPattern("EEE, MMM d",locale)
        fun peak(p:JSONObject)=num(p,"precipitation_pct")
        fun icon(p:Double?)=when{p==null->"🐸";p>=60->"🌧️";p>=30->"☔";else->"🌂"}
        fun chance(p:Double?)=if(p==null)tr(this,"Precipitation unavailable","Niederschlag nicht verfügbar")else fmt(p,0,"%")+" "+tr(this,"peak hourly chance","höchste stündliche Chance")
        val rangeControls=LinearLayout(this).apply{orientation=LinearLayout.HORIZONTAL}
        rangeControls.addView(button(tr(this,"📅 5 days","📅 5 Tage")){hourlyForecast=false;render()}.apply{isEnabled=hourlyForecast},LinearLayout.LayoutParams(0,LinearLayout.LayoutParams.WRAP_CONTENT,1f))
        rangeControls.addView(button(tr(this,"🕒 48 hours","🕒 48 Stunden")){hourlyForecast=true;render()}.apply{isEnabled=!hourlyForecast},LinearLayout.LayoutParams(0,LinearLayout.LayoutParams.WRAP_CONTENT,1f))
        forecast.addView(rangeControls)
        if(!hourlyForecast){
        forecast.addView(section(tr(this,"📅 5-day outlook","📅 5-Tage-Prognose")))
        forecast.addView(label(tr(this,"Low / high · peak hourly precipitation chance, not a daily probability","Tiefst- / Höchstwert · höchste stündliche Niederschlagschance, keine Tageswahrscheinlichkeit"),13f,Color.LTGRAY))
        for(i in 0L..4L){
            val date=today.plusDays(i)
            val day=periods.filter{p->runCatching{OffsetDateTime.parse(p.optString("start")).atZoneSameInstant(zone).toLocalDate()==date}.getOrDefault(false)}
            val title=when(i){0L->tr(this,"Today · remaining hours","Heute · verbleibende Stunden");1L->tr(this,"Tomorrow","Morgen");else->date.format(dayFormat)}
            val temps=day.mapNotNull{num(it,"temperature")}
            val rain=day.mapNotNull{peak(it)}.maxOrNull()
            forecast.addView(label(title,15f,Color.LTGRAY))
            if(temps.isEmpty()){forecast.addView(label(tr(this,"Awaiting forecast","Warte auf Prognose")));continue}
            forecast.addView(label(icon(rain)+" "+temp(this,temps.minOrNull())+" / "+temp(this,temps.maxOrNull()),20f))
            forecast.addView(label(chance(rain)+(if(i>0 && day.size<23)tr(this," · partial day"," · Teiltag")else ""),13f,Color.LTGRAY))
        }
        } else {
            forecast.addView(section(tr(this,"🕒 Next 48 hours","🕒 Nächste 48 Stunden")))
            if(periods.isEmpty())forecast.addView(label(tr(this,"Awaiting local forecast","Warte auf lokale Prognose")))
            for(p in periods.take(48)){
                val rain=peak(p)
                forecast.addView(label(local(p.optString("start")),14f,Color.LTGRAY))
                forecast.addView(label(icon(rain)+" "+temp(this,num(p,"temperature")),19f))
                forecast.addView(label(if(rain==null)tr(this,"Precipitation unavailable","Niederschlag nicht verfügbar")else fmt(rain,0,"%")+" "+tr(this,"precipitation chance","Niederschlagschance"),13f,Color.LTGRAY))
            }
        }
        forecast.addView(section(tr(this,"❄️ 7-day snowfall outlook","❄️ 7-Tage-Schneefallprognose")))
        forecast.addView(label(tr(this,"Regional estimated snowfall totals · Open-Meteo","Regionale Schneefall-Schätzwerte · Open-Meteo"),13f,Color.LTGRAY))
        if(snow==null || snow.days.isEmpty()) forecast.addView(label(tr(this,"Snowfall outlook unavailable","Schneefallprognose nicht verfügbar"),15f,Color.LTGRAY))
        else snow.days.forEach{day->
            val date=if(day.date==today)tr(this,"Today","Heute")else day.date.format(dayFormat)
            forecast.addView(label(date+"   ·   "+snowAmount(this,day.cm),18f))
        }
        scores.removeAllViews()
        val a=read(this,"accuracy.json")
        val group=if(java.time.LocalDate.now(zone).isBefore(java.time.LocalDate.of(2027,1,1)))"commissioning" else "formal"
        scores.addView(label(if(group=="commissioning")tr(this,"December commissioning","Dezember Testbetrieb")else tr(this,"Formal research archive","Formales Forschungsarchiv"),13f,Color.LTGRAY))
        val g=a?.optJSONObject("comparison")?.optJSONObject(group)
        scores.addView(label(tr(this,"Same observations · lower average error wins","Gleiche Messwerte · kleinerer mittlerer Fehler gewinnt"),14f,Color.LTGRAY))
        fun error(e:Double?)=if(metric(this))fmt(e?.times(5.0/9),2,"°C")else fmt(e,2,"°F")
        for(h in listOf("1","6","12","24")){
            val pair=g?.optJSONObject(h); val l=pair?.optJSONObject("local");val n=pair?.optJSONObject("nws")
            val le=num(l,"mae_f");val ne=num(n,"mae_f");val count=l?.optInt("n")?:0
            val leader=when{count==0||le==null||ne==null->tr(this,"Awaiting results","Warte auf Ergebnisse");le<ne->"🐸 Wetterfrosch";ne<le->"NWS";else->tr(this,"Tie","Gleichstand")}
            scores.addView(label(h+"h · "+leader+" · n="+count,17f,Color.rgb(157,220,137)))
            scores.addView(label("🐸 "+error(le)+"   |   NWS "+error(ne),17f))
        }
    }
    private fun refresh(){
        if(locationOn && lastCoordinate?.let{System.currentTimeMillis()-it.time>180000}!=false){
            lastCoordinate=null;selectArea(null);if(active)startLocation()
        }
        if(area!=true){if(area==false)refreshTravel(true);return}
        if(refreshing)return;refreshing=true;refreshButton.isEnabled=false;check.text=tr(this,"Checking for readings…","Messungen werden geprüft…")
        executor.execute{
            val errors=mutableListOf<String>()
            try{fetch(this,"latest.json")}catch(_:Exception){errors.add("latest.json")}
            updateWidgets(this);handler.post{if(!isDestroyed)render()}
            try{refreshRegional(this)}catch(_:Exception){errors.add(REGIONAL)}
            updateWidgets(this);handler.post{if(!isDestroyed)render()}
            for(file in listOf("local_forecast.json","accuracy.json")){try{fetch(this,file)}catch(_:Exception){errors.add(file)}}
            handler.post{if(isDestroyed)return@post;refreshing=false;refreshButton.isEnabled=true;render();updateWidgets(this);check.text=if(errors.isEmpty())tr(this,"Last checked ","Zuletzt geprüft ")+java.time.ZonedDateTime.now(zone).format(clock)else tr(this,"Connection issue · showing saved data where available","Verbindungsproblem · gespeicherte Daten, falls vorhanden")}
        }
    }
    private fun permission()=locationGrant(this)!=LocationGrant.NONE
    private fun locationButtonTitle()=when {
        locationOn -> "Use E-town weather"
        permission() -> "Use my location"
        else -> "Enable location · phone & car"
    }
    private fun enableLocation(){
        locationDenied=false
        locationOn=true;prefs(this).edit().putBoolean("use_location",true).apply()
        selectArea(null);render();startLocation()
    }
    private fun launchLocationPrompt(){
        if(requestingLocation||!active||permission())return
        requestingLocation=true
        prefs(this).edit().putBoolean("location_prompted",true).apply()
        runCatching{requestPermissions(weatherPermissions.toTypedArray(),412)}.onFailure{
            requestingLocation=false;locationDenied=true;render()
            check.text="Location request unavailable. Tap Enable location to open app settings."
        }
    }
    private fun toggleLocation(){
        if(locationOn){
            locationOn=false;prefs(this).edit().putBoolean("use_location",false).apply()
            locationManager.removeUpdates(locationListener);lastCoordinate=null;selectArea(true);render()
        }else if(permission()){
            enableLocation()
        }else if(prefs(this).getBoolean("location_prompted",false) &&
            !shouldShowRequestPermissionRationale(android.Manifest.permission.ACCESS_COARSE_LOCATION) &&
            !shouldShowRequestPermissionRationale(android.Manifest.permission.ACCESS_FINE_LOCATION)){
            android.app.AlertDialog.Builder(this).setTitle("Enable location")
                .setMessage("Allow location in Android app settings to use weather near you. This is optional; E-town weather remains available without it.")
                .setPositiveButton("App settings"){_,_->
                    pendingLocationSettings=true
                    runCatching{startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:"+packageName)))}
                        .onFailure{pendingLocationSettings=false;check.text="Open Android Settings → Apps → Adirondack Augenblick → Permissions → Location."}
                }.setNegativeButton("Not now",null).show()
        }else{
            launchLocationPrompt()
        }
    }
    override fun onRequestPermissionsResult(requestCode:Int,permissions:Array<out String>,grantResults:IntArray){
        super.onRequestPermissionsResult(requestCode,permissions,grantResults)
        if(requestCode==412){
            requestingLocation=false
            if(permission())enableLocation()
            else{locationDenied=true;render();check.text="Location not granted. E-town weather is still available. Tap Enable location to try again."}
        }
    }
    @android.annotation.SuppressLint("MissingPermission")
    private fun startLocation(){
        if(!active||!locationOn)return
        if(!permission()){locationOn=false;prefs(this).edit().putBoolean("use_location",false).apply();selectArea(true);render();return}
        runCatching{
            locationManager.removeUpdates(locationListener)
            val providers=locationManager.getProviders(true).filter{it=="network"||(it=="gps"&&locationGrant(this)==LocationGrant.PRECISE)}
            if(providers.isEmpty())check.text="Location is unavailable. Enable phone Location in Android Settings."
            for(provider in providers){
                runCatching{locationManager.requestLocationUpdates(provider,15000L,0f,locationListener,Looper.getMainLooper())}
                runCatching{locationManager.getLastKnownLocation(provider)?.let{acceptLocation(it)}}
            }
        }
    }
    private fun acceptLocation(l:android.location.Location){
        if(!active||!locationOn||System.currentTimeMillis()-l.time !in -30000L..180000L)return
        lastCoordinate=l
        val d=FloatArray(1);android.location.Location.distanceBetween(l.latitude,l.longitude,44.23,-73.59,d)
        selectArea(d[0]<=32186.88)
        if(area==false)refreshTravel(false)
    }
    private fun selectArea(next:Boolean?){
        if(area==next)return
        area=next;travelGeneration++;travelBusy=false;travel=null;travelAt=0;lastTravelAttempt=0;lastTravelLocation=null
        if(next==true&&active)liveRelay.start()else{liveRelay.stop();widgetWind=null;updateWidgets(this)}
        render()
        if(next==true&&active)refresh()
    }
    private fun refreshTravel(force:Boolean){
        val l=lastCoordinate?:return
        if(!active||area!=false||travelBusy)return
        val now=System.currentTimeMillis()
        val moved=lastTravelLocation?.distanceTo(l)?.let{it>8046.72f}?:true
        if(!force&&now-lastTravelAttempt<300000&&!(moved&&now-lastTravelAttempt>30000))return
        travelBusy=true;lastTravelAttempt=now;lastTravelLocation=l
        check.text="Checking regional weather…"
        val generation=travelGeneration
        val latitude=String.format(Locale.US,"%.2f",l.latitude)
        val longitude=String.format(Locale.US,"%.2f",l.longitude)
        executor.execute{
            val result=runCatching{requestJson("https://api.open-meteo.com/v1/forecast?latitude=$latitude&longitude=$longitude&current=temperature_2m,weather_code,relative_humidity_2m,wind_speed_10m,wind_direction_10m,wind_gusts_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto&forecast_days=7")}.getOrNull()
            handler.post{
                if(isDestroyed||!active||generation!=travelGeneration)return@post
                travelBusy=false
                if(result?.optJSONObject("current")!=null){travel=result;travelAt=System.currentTimeMillis()}
                check.text=if(result!=null)"Regional weather · Open-Meteo" else "Regional weather connection unavailable"
                render()
            }
        }
    }
    private fun renderTravel(){
        reading.removeAllViews();forecast.removeAllViews()
        val j=travel?.takeIf{System.currentTimeMillis()-travelAt<=900000L}
        val c=j?.optJSONObject("current")
        if(c==null){reading.addView(label(if(area==null)"Waiting for location. You can switch to E-town at any time." else "Regional weather unavailable"));return}
        reading.addView(label("🌡️ "+temp(this,num(c,"temperature_2m")),48f))
        reading.addView(label("Regional model estimate · not the Davis station",13f,Color.LTGRAY))
        reading.addView(label("Humidity · "+fmt(num(c,"relative_humidity_2m"),0,"%")))
        val d=j?.optJSONObject("daily")?:return
        val days=d.optJSONArray("time")?:return
        fun value(key:String,i:Int)=d.optJSONArray(key)?.optDouble(i)?.takeIf{it.isFinite()}
        for(i in 0 until days.length()){
            forecast.addView(label(days.optString(i),15f,Color.LTGRAY))
            forecast.addView(label(temp(this,value("temperature_2m_min",i))+" / "+temp(this,value("temperature_2m_max",i))+" · "+fmt(value("precipitation_probability_max",i),0,"%")+" precip.",18f))
        }
    }
    override fun onResume(){
        super.onResume();active=true
        if(pendingLocationSettings){pendingLocationSettings=false;if(permission())enableLocation()}
        val grant=locationGrant(this)
        if(shouldUseGrantedLocation(grant,prefs(this).contains("use_location")))enableLocation()
        if(locationOn){selectArea(null);startLocation()}else liveRelay.start()
        render();handler.removeCallbacks(poll);handler.post(poll)
        if(shouldRequestPhoneLocation(grant,prefs(this).getBoolean("location_prompted",false))){
            // Request only after the foreground activity and explanation are visible.
            handler.post{if(active&&shouldRequestPhoneLocation(locationGrant(this),prefs(this).getBoolean("location_prompted",false)))launchLocationPrompt()}
        }
    }
    override fun onPause(){active=false;handler.removeCallbacks(poll);locationManager.removeUpdates(locationListener);lastCoordinate=null;travelGeneration++;travelBusy=false;travel=null;lastTravelAttempt=0;lastTravelLocation=null;liveRelay.stop();widgetWind=null;updateWidgets(this);super.onPause()}
    override fun onDestroy(){liveRelay.destroy();handler.removeCallbacksAndMessages(null);executor.shutdownNow();super.onDestroy()}
}
private fun currentConditions(c: Context): String {
    val condition=regionalCondition(c)
    if(condition!=null) return condition.icon+" "+tr(c,condition.en,condition.de)
    return tr(c,"Conditions unavailable","Wetterlage nicht verfügbar")
}
@Volatile private var widgetWind:PhoneWind?=null
private fun updateWidgets(c:Context){
    val manager=AppWidgetManager.getInstance(c)
    val j=read(c,"latest.json")
    for(compact in listOf(false,true)){
        val cls=if(compact)CompactWidget::class.java else WeatherWidget::class.java
        val ids=manager.getAppWidgetIds(ComponentName(c,cls))
        val v=RemoteViews(c.packageName,if(compact)R.layout.compact_widget else R.layout.weather_widget)
        v.setTextViewText(R.id.temperature,"🌡️ "+temp(c,num(j,"temperature_f")))
        v.setTextViewText(R.id.status,"E-town · "+status(c,j))
        v.setTextViewText(R.id.current_condition,if(compact)currentConditions(c) else currentConditions(c)+" · Regional")
        if(!compact){
            v.setTextViewText(R.id.humidity,"💧 "+tr(c,"Humidity ","Feuchte ")+fmt(num(j,"humidity_pct"),0,"%"))
            v.setTextViewText(R.id.dewpoint,"🌫️ "+tr(c,"Dew ","Tau ")+temp(c,num(j,"dew_point_f")))
            val saved=read(c,REGIONAL)
            val sample=chooseWind(true,widgetWind,j,saved?.optJSONObject("payload"),saved?.optLong("fetchedAt",0)?:0L)
            v.setViewVisibility(R.id.windspeed,if(sample==null)View.GONE else View.VISIBLE)
            v.setViewVisibility(R.id.winddirection,if(sample?.direction==null)View.GONE else View.VISIBLE)
            if(sample!=null){
                val source=if(sample.source==WindSource.REGIONAL)"Regional" else "Station "+windClock(sample.time)
                v.setTextViewText(R.id.windspeed,"💨 "+wind(c,sample.speed)+" · "+source)
                v.setTextViewText(R.id.winddirection,"🧭 "+direction(sample.direction)+" "+fmt(sample.direction,0,"°"))
            }
            v.setTextViewText(R.id.pressure,"📊 "+pressure(c,num(j,"pressure_inhg")))
            v.setTextViewText(R.id.rainfall,"🌧️ "+tr(c,"Rain ","Regen ")+rain(c,num(j,"rain_daily_in")))
        }
        v.setOnClickPendingIntent(R.id.root,PendingIntent.getActivity(c,0,Intent(c,MainActivity::class.java),PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
        if(ids.isNotEmpty())manager.updateAppWidget(ids,v)
    }
}
private fun constraints()=Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
private fun schedule(c:Context){
    val wm=WorkManager.getInstance(c)
    wm.enqueueUniquePeriodicWork("weather-periodic",ExistingPeriodicWorkPolicy.KEEP,PeriodicWorkRequestBuilder<WeatherWorker>(15,TimeUnit.MINUTES).setConstraints(constraints()).build())
}
private fun quick(c:Context){
    WorkManager.getInstance(c).enqueueUniqueWork("weather-now",ExistingWorkPolicy.KEEP,OneTimeWorkRequestBuilder<WeatherWorker>().setConstraints(constraints()).build())
}
class WeatherWorker(c:Context,p:WorkerParameters):Worker(c,p){
    override fun doWork():Result {
        val latest=runCatching{fetch(applicationContext,"latest.json")}.getOrNull()
        updateWidgets(applicationContext)
        runCatching{refreshRegional(applicationContext)}
        updateWidgets(applicationContext)
        val observed=stamp("latest.json",latest)
        val age=observed?.let{java.time.Duration.between(it,java.time.Instant.now()).seconds}
        return if(age==null || age>=1200 || age < -300) Result.retry() else Result.success()
    }
}
open class WeatherWidget:AppWidgetProvider(){
    override fun onUpdate(c:Context,m:AppWidgetManager,ids:IntArray){updateWidgets(c);schedule(c);quick(c)}
}
class CompactWidget:WeatherWidget()

class ObservatoryWidget:AppWidgetProvider(){
    override fun onUpdate(c:Context,m:AppWidgetManager,ids:IntArray){
        for(id in ids){
            val v=RemoteViews(c.packageName,R.layout.observatory_widget)
            val intent=Intent(Intent.ACTION_VIEW,Uri.parse(YOUTUBE))
            v.setOnClickPendingIntent(R.id.observatory_root,PendingIntent.getActivity(c,100,intent,PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
            m.updateAppWidget(id,v)
        }
    }
}
