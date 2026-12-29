package org.adkaugenblick.wetterfrosch

import org.junit.Test
import org.junit.Assert.*

class LocationOnboardingTest {
    @Test fun firstRequestHasVisibleWaitingStateAndPreventsDuplicatePrompts(){
        val flow=LocationOnboarding(15000)
        assertEquals(PermissionPrompt.FIRST,flow.status(LocationGrant.NONE,1000))
        assertTrue(flow.begin(1000))
        assertEquals(PermissionPrompt.WAITING,flow.status(LocationGrant.NONE,1001))
        assertFalse(flow.begin(2000))
    }
    @Test fun noCallbackExpiresAndAllowsRetry(){
        val flow=LocationOnboarding(15000)
        flow.begin(1000)
        assertEquals(PermissionPrompt.PHONE_SETUP,flow.status(LocationGrant.NONE,16000))
        assertTrue(flow.begin(16001))
    }
    @Test fun rejectedRequestOffersPhoneSetup(){
        val flow=LocationOnboarding()
        flow.begin(1000);flow.finished()
        assertEquals(PermissionPrompt.PHONE_SETUP,flow.status(LocationGrant.NONE,1001))
    }
    @Test fun detectsBothGrantsEvenWithoutCallback(){
        val flow=LocationOnboarding()
        flow.begin(1000)
        assertEquals(PermissionPrompt.GRANTED,flow.status(LocationGrant.APPROXIMATE,1001))
        assertEquals(PermissionPrompt.GRANTED,flow.status(LocationGrant.PRECISE,1001))
        flow.finished()
        assertEquals(PermissionPrompt.PHONE_SETUP,flow.status(LocationGrant.NONE,1002))
    }
}
