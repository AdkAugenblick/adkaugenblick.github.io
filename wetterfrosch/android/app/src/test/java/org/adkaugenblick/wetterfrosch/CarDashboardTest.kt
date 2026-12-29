package org.adkaugenblick.wetterfrosch

import androidx.car.app.model.GridSection
import androidx.car.app.model.Row
import androidx.car.app.model.RowSection
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.time.Instant

@RunWith(RobolectricTestRunner::class)
@Config(sdk=[34])
class CarDashboardTest {
    private val now=Instant.parse("2026-12-29T01:30:00Z").toEpochMilli()
    private val key="44.23,-73.59"
    private fun model()=JSONObject("""{
      "current":{"time":${now/1000},"temperature_2m":32,"apparent_temperature":21,"wind_speed_10m":12,"wind_direction_10m":90,"wind_gusts_10m":25},
      "hourly":{"time":[${now/1000-1800},${now/1000+1800}],"precipitation_probability":[10,60],"visibility":[1609.344,3218.688]}
    }""")
    private fun station()=JSONObject("""{"observed_at":"2026-12-29T01:29:00Z","temperature_f":35,"wind_mph":3,"wind_direction_deg":180}""")
    private fun forecast()=JSONObject("""{"retrieved_at":"2026-12-29T01:00:00Z","periods":[{"start":"2026-12-29T01:00:00Z","end":"2026-12-29T02:00:00Z","precipitation_pct":42}]}""")
    private fun tiles(home:Boolean?,live:PhoneWind?,fetched:Long=now,metric:Boolean=false)=
        dashboardTiles(home,live,station(),forecast(),model(),fetched,metric,now)
    private fun notices(vararg events:Pair<String,String>):List<NwsNotice> {
        val items=events.joinToString(","){(e,severity)->"""{"properties":{"status":"Actual","messageType":"Alert","event":"$e","severity":"$severity","expires":"2026-12-29T04:00:00Z"}}"""}
        return parseNwsNotices(JSONObject("""{"features":[$items]}"""),now)!!
    }
    @Test fun sixTilesInSameOrderWithLiveAndRegionalWind(){
        val inside=tiles(true,PhoneWind(8,270,15,now))
        val outside=tiles(false,PhoneWind(8,270,15,now))
        assertEquals(WeatherTileKind.entries.toList(),inside.map{it.kind})
        assertEquals(inside.map{it.kind},outside.map{it.kind})
        assertEquals(listOf("35 °F","8 mph W","15 mph","42%","21 °F","1.0 mi"),inside.map{it.value})
        assertEquals(listOf("32 °F","12 mph E","25 mph","60%","21 °F","1.0 mi"),outside.map{it.value})
        assertTrue(inside[1].label.contains("live"))
        assertTrue(outside[1].label.contains("regional"))
    }
    @Test fun missingGustUsesLabeledRegionalAndStaleDataDoesNotMasqueradeAsLive(){
        val inside=tiles(true,PhoneWind(8,270,null,now))
        assertEquals("25 mph",inside[2].value)
        assertTrue(inside[2].label.contains("regional"))
        val stale=tiles(true,PhoneWind(8,270,15,now-12000),now-3600000)
        assertEquals("3 mph S",stale[1].value)
        assertTrue(stale[1].label.contains("station"))
        assertEquals("—",stale[2].value)
        assertEquals("—",stale[4].value)
        assertTrue(tiles(null,null).all{it.value=="—"})
        assertEquals("0 °C",tiles(false,null,metric=true)[0].value)
    }
    @Test fun officialAlertPriorityAndFreshness(){
        val clear=NwsSnapshot(key,now,notices())
        assertEquals(AlertTone.CLEAR,nwsAlertLine(clear,key,now).tone)
        assertEquals(AlertTone.UNKNOWN,nwsAlertLine(clear,"44.24,-73.59",now).tone)
        assertEquals(AlertTone.UNKNOWN,nwsAlertLine(clear,key,now+ALERT_MAX_AGE_MS+1).tone)
        assertEquals(AlertTone.UNKNOWN,nwsAlertLine(clear,key,now,true).tone)
        val watch=NwsSnapshot(key,now,notices("Winter Storm Watch" to "Severe"))
        assertEquals(AlertTone.ADVISORY,nwsAlertLine(watch,key,now).tone)
        val warning=NwsSnapshot(key,now,notices("Wind Advisory" to "Moderate","Winter Storm Warning" to "Severe"))
        val alert=nwsAlertLine(warning,key,now)
        assertEquals(AlertTone.WARNING,alert.tone)
        assertTrue(alert.text.startsWith("Winter Storm Warning"))
        assertTrue(alert.text.contains("+1"))
        assertNull(parseNwsNotices(JSONObject("""{"features":[{}]}"""),now))
    }
    @androidx.annotation.OptIn(androidx.car.app.annotations.ExperimentalCarApi::class)
    @Test fun actualAndroidTemplatesBuildForNewAndOldHosts(){
        val context=RuntimeEnvironment.getApplication()
        val data=tiles(true,PhoneWind(8,270,15,now))
        val alert=AlertLine(AlertTone.WARNING,"Winter Storm Warning")
        assertTrue(dashboardLayout(8,6,7))
        assertFalse(dashboardLayout(7,6,7))
        assertFalse(dashboardLayout(8,4,7))
        for(wide in listOf(false,true)){
            val result=sectionedDashboard(context,data,alert,wide)
            assertEquals(2,result.sections.size)
            assertTrue(result.sections[0] is GridSection)
            assertTrue(result.sections[1] is RowSection)
        }
        assertEquals(3,sectionedDashboard(context,data,alert,false,false,"Elizabethtown · Snow").sections.size)
        val old=fallbackDashboard(context,data,alert,7,"Elizabethtown · Snow",true)
        assertEquals(7,old.singleList!!.items.size)
        assertTrue((old.singleList!!.items.last() as Row).title.toString().contains("NWS"))
        val limited=fallbackDashboard(context,data,alert,4,"Elizabethtown · Snow",true)
        assertEquals(4,limited.singleList!!.items.size)
        assertTrue((limited.singleList!!.items.first() as Row).title.toString().contains("NWS"))
        for(tone in AlertTone.entries)assertEquals(1,alertRow(AlertLine(tone,"Test alert")).texts.size)
    }
    @Test fun locationAndConditionHeaderTracksCurrentModel(){
        assertEquals("Sunny",weatherCondition(0,1))
        assertEquals("Clear",weatherCondition(0,0))
        assertEquals("Partly cloudy",weatherCondition(2,1))
        assertEquals("Cloudy",weatherCondition(3,1))
        assertEquals("Rain",weatherCondition(63,1))
        assertEquals("Freezing rain",weatherCondition(66,0))
        assertEquals("Snow",weatherCondition(73,0))
        assertEquals("Thunderstorms with hail",weatherCondition(99,1))
        val m=model()
        m.getJSONObject("current").put("weather_code",73).put("is_day",0)
        assertEquals("Elizabethtown · Snow",weatherHeading("Elizabethtown",currentCondition(m,now,now)))
        assertEquals("Current area · Conditions unavailable",weatherHeading(null,currentCondition(m,now-1000000L,now)))
        assertEquals("Conditions unavailable",currentCondition(model(),now,now))
    }
    @Test fun welcomeOnlyBeforeFirstRealDashboard(){
        assertTrue(shouldShowWelcome(false,false))
        assertFalse(shouldShowWelcome(true,false))
        assertFalse(shouldShowWelcome(false,true))
        assertFalse(shouldShowWelcome(true,true))
        assertTrue(weatherWelcomeTemplate().message.toString().contains("Froschkönig der Autobahn"))
    }
    @Test fun phonePermissionOnceAndExistingChoiceRespected(){
        assertTrue(shouldRequestPhoneLocation(LocationGrant.NONE,false))
        assertFalse(shouldRequestPhoneLocation(LocationGrant.NONE,true))
        assertFalse(shouldRequestPhoneLocation(LocationGrant.APPROXIMATE,false))
        assertFalse(shouldRequestPhoneLocation(LocationGrant.PRECISE,false))
        assertTrue(shouldUseGrantedLocation(LocationGrant.APPROXIMATE,false))
        assertFalse(shouldUseGrantedLocation(LocationGrant.PRECISE,true))
        val car=LocationOnboarding()
        assertTrue(car.begin(100))
        assertEquals(PermissionPrompt.WAITING,car.status(LocationGrant.NONE,101))
        assertEquals(PermissionPrompt.GRANTED,car.status(LocationGrant.APPROXIMATE,101))
        assertEquals(PermissionPrompt.PHONE_SETUP,car.status(LocationGrant.NONE,15100))
    }
}
