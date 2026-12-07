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
    private val poll=object:Runnable{ override fun run(){ refresh(); if(active)handler.postDelayed(this,60000) } }
    private fun dp(x:Int)=(x*resources.displayMetrics.density).roundToInt()
    private fun label(s:String,size:Float=16f,color:Int=Color.WHITE)=TextView(this).apply{text=s;textSize=size;setTextColor(color);setPadding(0,dp(4),0,dp(4))}
    private fun section(s:String)=label(s,21f,Color.rgb(157,220,137))
    private fun column()=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL}
    private fun button(s:String,action:()->Unit)=Button(this).apply{text=s;setOnClickListener{action()}}
    private fun external(url:String){startActivity(Intent(Intent.ACTION_VIEW,Uri.parse(url)))}
    override fun onCreate(b:Bundle?){super.onCreate(b);build();schedule(this)}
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
        reading=column();forecast=column();scores=column()
        body.addView(section(tr(this,"Station observations","Stationsmessungen")));body.addView(reading)
        body.addView(button(tr(this,"▶ Watch nature on YouTube","▶ Natur auf YouTube erleben")){external(YOUTUBE)})
        body.addView(section(tr(this,"🐸 Wetterfrosch forecast","🐸 Wetterfrosch Prognose")));body.addView(forecast)
        body.addView(section(tr(this,"🏆 Head-to-head accuracy","🏆 Prognosevergleich")));body.addView(scores)
        body.addView(button(tr(this,"Open research archive","Forschungsarchiv öffnen")){external(SITE+"forecast/")})
        body.addView(button("Adirondack Augenblick"){external("https://adkaugenblick.github.io/")})
        body.addView(button(tr(this,"Privacy policy","Datenschutz")){external("https://adkaugenblick.github.io/privacy/")})
        body.addView(button(tr(this,"Terms of service","Nutzungsbedingungen")){external("https://adkaugenblick.github.io/terms/")})
        render();refreshButton.isEnabled=!refreshing
    }
    private fun render(){
        val j=read(this,"latest.json")
        reading.removeAllViews()
        reading.addView(label("🌡️ "+temp(this,num(j,"temperature_f")),52f).apply{gravity=android.view.Gravity.CENTER})
        reading.addView(label(currentConditions(this,j),20f).apply{gravity=android.view.Gravity.CENTER})
        reading.addView(label(status(this,j),13f,Color.LTGRAY))
        val rows=listOf(
            tr(this,"Humidity","Luftfeuchte") to fmt(num(j,"humidity_pct"),1,"%"),
            tr(this,"Dew point","Taupunkt") to temp(this,num(j,"dew_point_f")),
            "Wind" to (direction(num(j,"wind_direction_deg"))+" "+wind(this,num(j,"wind_mph"))),
            tr(this,"Pressure","Luftdruck") to pressure(this,num(j,"pressure_inhg")),
            tr(this,"Daily rain","Tagesregen") to rain(this,num(j,"rain_daily_in")),
            tr(this,"Rain rate","Regenrate") to (rain(this,num(j,"rain_rate_in_hr")).let{if(it=="—")it else it+"/h"})
        )
        rows.forEach{(k,v)->reading.addView(label(k+"   ·   "+v,18f))}
        forecast.removeAllViews()
        val lf=read(this,"local_forecast.json")
        forecast.addView(label(tr(this,"Experimental local model · ","Experimentelles Lokalmodell · ")+local(lf?.optString("retrieved_at"))+" · n="+(lf?.optInt("training_observations")?.toString()?:"—"),13f,Color.LTGRAY))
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
        if(refreshing)return;refreshing=true;refreshButton.isEnabled=false;check.text=tr(this,"Checking for readings…","Messungen werden geprüft…")
        executor.execute{
            val errors=mutableListOf<String>()
            for(file in listOf("latest.json","local_forecast.json","accuracy.json")){try{fetch(this,file)}catch(_:Exception){errors.add(file)}; if(file=="latest.json"){updateWidgets(this);handler.post{if(!isDestroyed)render()}}}
            handler.post{if(isDestroyed)return@post;refreshing=false;refreshButton.isEnabled=true;render();updateWidgets(this);check.text=if(errors.isEmpty())tr(this,"Last checked ","Zuletzt geprüft ")+java.time.ZonedDateTime.now(zone).format(clock)else tr(this,"Connection issue · showing saved data where available","Verbindungsproblem · gespeicherte Daten, falls vorhanden")}
        }
    }
    override fun onResume(){super.onResume();active=true;handler.removeCallbacks(poll);handler.post(poll)}
    override fun onPause(){active=false;handler.removeCallbacks(poll);super.onPause()}
    override fun onDestroy(){handler.removeCallbacksAndMessages(null);executor.shutdownNow();super.onDestroy()}
}
private fun currentConditions(c: Context, j: JSONObject?): String =
    if (num(j,"temperature_f") == null) tr(c,"🐸 Awaiting station data","🐸 Warte auf Stationsdaten")
    else when {
        (num(j,"rain_rate_in_hr") ?: 0.0)>0.0 -> tr(c,"🌧️ Local station · Rain detected","🌧️ Lokalstation · Regen erkannt")
        num(j,"rain_rate_in_hr")==null -> tr(c,"🐸 Local station · Rain status unavailable","🐸 Lokalstation · Regenstatus nicht verfügbar")
        else -> tr(c,"🐸 Local station · No rain rate detected","🐸 Lokalstation · Kein Regen gemessen")
    }
private fun updateWidgets(c:Context){
    val manager=AppWidgetManager.getInstance(c)
    val j=read(c,"latest.json")
    for(compact in listOf(false,true)){
        val cls=if(compact)CompactWidget::class.java else WeatherWidget::class.java
        val ids=manager.getAppWidgetIds(ComponentName(c,cls))
        val v=RemoteViews(c.packageName,if(compact)R.layout.compact_widget else R.layout.weather_widget)
        v.setTextViewText(R.id.temperature,"🌡️ "+temp(c,num(j,"temperature_f")))
        v.setTextViewText(R.id.status,"🕒 "+status(c,j))
        if(!compact){
            v.setTextViewText(R.id.current_condition,currentConditions(c,j))
            v.setTextViewText(R.id.humidity,"💧 "+tr(c,"Humidity ","Feuchte ")+fmt(num(j,"humidity_pct"),0,"%"))
            v.setTextViewText(R.id.dewpoint,"🌫️ "+tr(c,"Dew ","Tau ")+temp(c,num(j,"dew_point_f")))
            v.setTextViewText(R.id.windspeed,"💨 Wind "+wind(c,num(j,"wind_mph")))
            v.setTextViewText(R.id.winddirection,"🧭 "+direction(num(j,"wind_direction_deg"))+" "+fmt(num(j,"wind_direction_deg"),0,"°"))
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
    override fun doWork():Result=try{
        val latest=fetch(applicationContext,"latest.json")
        updateWidgets(applicationContext)
        val observed=stamp("latest.json",latest)
        val age=observed?.let { java.time.Duration.between(it,java.time.Instant.now()).seconds }
        if(age==null || age>=1200 || age < -300) Result.retry() else Result.success()
    }catch(_:Exception){updateWidgets(applicationContext);Result.retry()}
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
