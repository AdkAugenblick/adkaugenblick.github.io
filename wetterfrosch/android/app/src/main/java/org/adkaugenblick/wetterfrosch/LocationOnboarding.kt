package org.adkaugenblick.wetterfrosch

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager

internal enum class LocationGrant { NONE, APPROXIMATE, PRECISE }
internal fun locationGrant(context:Context):LocationGrant = when {
    context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED -> LocationGrant.PRECISE
    context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)==PackageManager.PERMISSION_GRANTED -> LocationGrant.APPROXIMATE
    else -> LocationGrant.NONE
}
internal val weatherPermissions=listOf(Manifest.permission.ACCESS_FINE_LOCATION,Manifest.permission.ACCESS_COARSE_LOCATION)

internal enum class PermissionPrompt { FIRST, WAITING, PHONE_SETUP, GRANTED }

// Host permission UI may not return a callback, so its pending state is bounded.
internal class LocationOnboarding(private val timeoutMs:Long=15000L){
    private var attempted=false
    private var deadline=0L
    fun begin(now:Long):Boolean {
        if(deadline>now)return false
        attempted=true
        deadline=now+timeoutMs
        return true
    }
    fun finished(){deadline=0L}
    fun status(grant:LocationGrant,now:Long):PermissionPrompt=when {
        grant!=LocationGrant.NONE -> PermissionPrompt.GRANTED
        deadline>now -> PermissionPrompt.WAITING
        attempted -> PermissionPrompt.PHONE_SETUP
        else -> PermissionPrompt.FIRST
    }
}

/** Ask once on the first foreground phone launch, never every time the user returns. */
internal fun shouldRequestPhoneLocation(grant:LocationGrant,alreadyPrompted:Boolean)=
    grant==LocationGrant.NONE&&!alreadyPrompted

internal fun shouldUseGrantedLocation(grant:LocationGrant,hasUserChoice:Boolean)=
    grant!=LocationGrant.NONE&&!hasUserChoice
