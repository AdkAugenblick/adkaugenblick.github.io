package org.adkaugenblick.wetterfrosch

import org.json.JSONObject
import java.time.Instant
import java.util.Locale
import kotlin.math.roundToInt

internal enum class WeatherTileKind { TEMPERATURE, WIND, GUST, PRECIPITATION, FEELS_LIKE, VISIBILITY }
internal data class WeatherTile(val kind:WeatherTileKind,val value:String,val label:String)
internal enum class AlertTone { UNKNOWN, CLEAR, ADVISORY, WARNING }
internal data class AlertLine(val tone:AlertTone,val text:String)
internal data class NwsNotice(val event:String,val tone:AlertTone,val expires:Long)
internal data class NwsSnapshot(val pointKey:String,val fetched:Long,val notices:List<NwsNotice>)
internal const val ALERT_MAX_AGE_MS=180000L

internal fun roundedWeatherPoint(lat:Double,lon:Double)=String.format(Locale.US,"%.2f,%.2f",lat,lon)

internal fun alertTone(event:String,severity:String):AlertTone {
    val lower=event.lowercase(Locale.US)
    return when {
        "warning" in lower || "emergency" in lower -> AlertTone.WARNING
        "watch" in lower || "advisory" in lower -> AlertTone.ADVISORY
        severity.equals("Extreme",true) || severity.equals("Severe",true) -> AlertTone.WARNING
        else -> AlertTone.ADVISORY
    }
}

// The endpoint is active alerts for a point. Never treat a malformed response as clear.
internal fun parseNwsNotices(json:JSONObject,now:Long):List<NwsNotice>? {
    val features=json.optJSONArray("features")?:return null
    val notices=mutableListOf<NwsNotice>()
    for(i in 0 until features.length()){
        val props=features.optJSONObject(i)?.optJSONObject("properties")?:return null
        val status=props.optString("status")
        if(status.isEmpty())return null
        if(status!="Actual")continue
        if(props.optString("messageType")=="Cancel")continue
        val event=props.optString("event").trim().takeIf{it.isNotEmpty()&&it!="null"}?:return null
        val expiry=runCatching{Instant.parse(props.optString("expires")).toEpochMilli()}.getOrNull()?:return null
        if(expiry<=now)continue
        val end=runCatching{Instant.parse(props.optString("ends")).toEpochMilli()}.getOrNull()
        if(end!=null&&end<=now)continue
        notices.add(NwsNotice(event,alertTone(event,props.optString("severity")),if(end!=null)minOf(expiry,end)else expiry))
    }
    return notices.distinctBy{it.event}.sortedWith(compareByDescending<NwsNotice>{it.tone.ordinal}.thenBy{it.event})
}
internal fun nwsAlertLine(snapshot:NwsSnapshot?,pointKey:String?,now:Long,unavailable:Boolean=false):AlertLine {
    if(pointKey==null)return AlertLine(AlertTone.UNKNOWN,"Waiting for location")
    if(snapshot==null||snapshot.pointKey!=pointKey||now-snapshot.fetched !in 0L..ALERT_MAX_AGE_MS)
        return AlertLine(AlertTone.UNKNOWN,if(unavailable)"NWS alerts unavailable" else "Checking NWS alerts")
    val active=snapshot.notices.filter{it.expires>now}
    if(active.isEmpty()){
        if(snapshot.notices.isNotEmpty())return AlertLine(AlertTone.UNKNOWN,"Refreshing NWS alerts")
        if(unavailable)return AlertLine(AlertTone.UNKNOWN,"NWS alerts unavailable")
        return AlertLine(AlertTone.CLEAR,"No active NWS alerts")
    }
    val top=active.first()
    return AlertLine(top.tone,top.event+if(active.size>1)" · +${active.size-1} more" else "")
}

private fun JSONObject.valid(key:String):Double?=optDouble(key).takeIf{it.isFinite()}
private fun JSONObject.age(key:String,now:Long,limit:Long)=runCatching{
    now-Instant.parse(getString(key)).toEpochMilli() in -60000L..limit
}.getOrDefault(false)
private fun source(wind:WindDisplay?)=when(wind?.source){
    WindSource.LIVE->"live"
    WindSource.STATION->"station"
    WindSource.REGIONAL->"regional"
    null->""
}
private fun label(name:String,source:String)=if(source.isEmpty())name else "$name · $source"
private fun dir(degrees:Double?):String {
    val d=degrees?.takeIf{it.isFinite()&&it in 0.0..360.0}?:return ""
    return listOf("N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSW","SW","WSW","W","WNW","NW","NNW")[((d/22.5).roundToInt()+16)%16]
}
private fun temp(v:Double?,metric:Boolean):String=if(v==null)"—" else if(metric)"${((v-32)*5/9).roundToInt()} °C" else "${v.roundToInt()} °F"
private fun speed(v:Double?,metric:Boolean):String=if(v==null)"—" else if(metric)"${(v*1.609344).roundToInt()} km/h" else "${v.roundToInt()} mph"
private fun visibility(v:Double?,metric:Boolean):String {
    if(v==null)return "—"
    val distance=if(metric)v/1000 else v/1609.344
    return if(distance<0.1)"<0.1 "+if(metric)"km"else"mi"
    else String.format(Locale.US,"%.1f %s",distance,if(metric)"km"else"mi")
}
private fun modelHour(model:JSONObject?,key:String,now:Long,future:Boolean):Double?{
    val h=model?.optJSONObject("hourly")?:return null
    val times=h.optJSONArray("time")?:return null
    val values=h.optJSONArray(key)?:return null
    val time=now/1000
    // Probability describes the preceding hour; select the first hour ending after now.
    val candidates=(0 until times.length()).filter{
        val t=times.optLong(it,0)
        if(future)t in (time+1)..(time+3600) else kotlin.math.abs(t-time)<=3600
    }
    val i=candidates.minByOrNull{kotlin.math.abs(times.optLong(it,0)-time)}?:return null
    return values.optDouble(i).takeIf{it.isFinite()}
}
internal fun dashboardTiles(home:Boolean?,live:PhoneWind?,station:JSONObject?,forecast:JSONObject?,model:JSONObject?,
    fetched:Long,metric:Boolean,now:Long):List<WeatherTile> {
    val usableModel=model?.takeIf{home!=null&&now-fetched in -60000L..900000L}
    val current=usableModel?.optJSONObject("current")
        ?.takeIf{now/1000-it.optLong("time",0) in -900L..3600L}
    val stationTemp=station?.takeIf{home==true&&it.age("observed_at",now,1800000L)}?.valid("temperature_f")
    val modelTemp=current?.valid("temperature_2m")
    val temperature=stationTemp?:modelTemp
    val tempSource=if(stationTemp!=null)"station"else if(modelTemp!=null)"regional"else ""
    val wind=if(home==null)null else chooseWind(home,live,station,usableModel,fetched,now)
    val regionalWind=if(home==null)null else modelWind(usableModel,fetched,now)
    val gust=wind?.gust?:regionalWind?.gust
    val gustSource=if(wind?.gust!=null)source(wind)else if(regionalWind?.gust!=null)"regional"else ""
    val local=forecast?.takeIf{home==true&&it.age("retrieved_at",now,7200000L)}?.optJSONArray("periods")
    val localChance=(0 until (local?.length()?:0)).asSequence().mapNotNull{local?.optJSONObject(it)}
        .firstOrNull{p->runCatching{
            val start=Instant.parse(p.optString("start")).toEpochMilli()
            val end=Instant.parse(p.optString("end")).toEpochMilli()
            end>now&&start<=now+3600000L
        }.getOrDefault(false)}?.valid("precipitation_pct")?.takeIf{it in 0.0..100.0}
    val chance=localChance?:modelHour(usableModel,"precipitation_probability",now,true)?.takeIf{it in 0.0..100.0}
    val chanceSource=if(localChance!=null)"local"else if(chance!=null)"regional"else ""
    val feels=current?.valid("apparent_temperature")
    val vis=modelHour(usableModel,"visibility",now,false)?.takeIf{it>=0}
    val windValue=speed(wind?.speed,metric)+((wind?.direction?.let{dir(it)}?:"").takeIf{it.isNotEmpty()}?.let{" $it"}?:"")
    return listOf(
        WeatherTile(WeatherTileKind.TEMPERATURE,temp(temperature,metric),label("Temp",tempSource)),
        WeatherTile(WeatherTileKind.WIND,windValue,label("Wind",source(wind))),
        WeatherTile(WeatherTileKind.GUST,speed(gust,metric),label("Gust",gustSource)),
        WeatherTile(WeatherTileKind.PRECIPITATION,chance?.let{"${it.roundToInt()}%"}?:"—",label("Precip 1h",chanceSource)),
        WeatherTile(WeatherTileKind.FEELS_LIKE,temp(feels,metric),label("Feels like",if(feels!=null)"model"else"")),
        WeatherTile(WeatherTileKind.VISIBILITY,visibility(vis,metric),label("Visibility",if(vis!=null)"model"else""))
    )
}

internal fun weatherCondition(code:Int,day:Int?):String=when(code){
    0->if(day==1)"Sunny" else "Clear"
    1->if(day==1)"Mostly sunny" else "Mostly clear"
    2->"Partly cloudy"
    3->"Cloudy"
    45,48->"Fog"
    51,53,55->"Drizzle"
    56,57->"Freezing drizzle"
    61,63,65->"Rain"
    66,67->"Freezing rain"
    71,73,75,77->"Snow"
    80,81,82->"Rain showers"
    85,86->"Snow showers"
    95->"Thunderstorms"
    96,99->"Thunderstorms with hail"
    else->"Conditions unavailable"
}
internal fun currentCondition(model:JSONObject?,fetched:Long,now:Long):String {
    val current=model?.takeIf{now-fetched in -60000L..900000L}?.optJSONObject("current")
        ?.takeIf{now/1000-it.optLong("time",0) in -900L..3600L}
        ?:return "Conditions unavailable"
    return weatherCondition(current.optInt("weather_code",-1),current.optInt("is_day",-1).takeIf{it in 0..1})
}
internal fun weatherHeading(town:String?,condition:String):String =
    "${town?.trim()?.takeIf{it.isNotEmpty()}?:"Current area"} · $condition"
