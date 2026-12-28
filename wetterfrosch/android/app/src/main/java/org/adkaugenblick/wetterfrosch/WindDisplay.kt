package org.adkaugenblick.wetterfrosch

import org.json.JSONObject
import java.time.Instant
import java.time.OffsetDateTime
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

internal enum class WindSource { LIVE, STATION, REGIONAL }
internal data class WindDisplay(val speed:Double,val direction:Double?,val gust:Double?,val time:Long,val source:WindSource)

private fun JSONObject.windNumber(key:String,limit:Double):Double? =
    optDouble(key).takeIf{it.isFinite() && it in 0.0..limit}

internal fun chooseWind(home:Boolean,live:PhoneWind?,station:JSONObject?,model:JSONObject?,fetched:Long,now:Long=System.currentTimeMillis()):WindDisplay? {
    if(home){
        if(live!=null && now-live.time in -1000L..10000L && live.speed in 0..254 && live.direction in 0..359)
            return WindDisplay(live.speed.toDouble(),live.direction.toDouble(),live.gust?.toDouble(),live.time,WindSource.LIVE)
        val t=runCatching{OffsetDateTime.parse(station?.optString("observed_at")?:"").toInstant().toEpochMilli()}.getOrNull()
        val speed=station?.windNumber("wind_mph",254.0)
        if(t!=null && speed!=null && now-t in -60000L..1800000L)
            return WindDisplay(speed,station?.windNumber("wind_direction_deg",360.0),null,t,WindSource.STATION)
    }
    return modelWind(model,fetched,now)
}
internal fun modelWind(model:JSONObject?,fetched:Long,now:Long=System.currentTimeMillis()):WindDisplay? {
    if(now-fetched !in -60000L..2700000L)return null
    val c=model?.optJSONObject("current")?:return null
    val speed=c.windNumber("wind_speed_10m",254.0)?:return null
    val t=runCatching{
        val value=c.get("time")
        if(value is Number)value.toLong()*1000L
        else LocalDateTime.parse(value.toString()).atZone(ZoneId.of(model.optString("timezone","UTC"))).toInstant().toEpochMilli()
    }.getOrNull()?:return null
    if(now-t !in -900000L..2700000L)return null
    return WindDisplay(speed,c.windNumber("wind_direction_10m",360.0),c.windNumber("wind_gusts_10m",254.0),t,WindSource.REGIONAL)
}
internal fun windClock(t:Long):String=Instant.ofEpochMilli(t).atZone(ZoneId.of("America/New_York"))
    .format(DateTimeFormatter.ofPattern("h:mm a z",Locale.US))
