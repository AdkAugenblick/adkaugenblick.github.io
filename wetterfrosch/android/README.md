# Adirondack Augenblick Android (0.2.0)
Native Android pilot for Adirondack Augenblick. Minimum Android 8.0 (API 26); build with JDK 17, Android SDK 35 and Gradle 8.9.

## Features
- Public station observations, 24-hour NWS forecast and forecast-error summaries.
- Foreground polling every two minutes, manual refresh, saved last readings and observation timestamps with a delayed flag after 35 minutes.
- Three home-screen widgets (compact temperature, full station, and a direct YouTube channel shortcut); the two weather widgets; WorkManager requests a 15-minute update interval, subject to Android scheduling and network availability.
- US/SI unit switch; English/German dashboard labels. Forecast summaries remain as published by NWS.
- Commissioning and formal accuracy data remain separate. No location permission, WeatherLink credential, account or duplicate data collector.
- Archive opens in the browser. Native historical charts, records, individual sensor widgets and camera integration are future work.

## Install a test build
On GitHub, open Actions > Wetterfrosch Android test build, choose the successful branch run and download the wetterfrosch-android-debug artifact. Unzip it and open app-debug.apk on Android. The APK is a debug-signed test build, not a production release. A later debug build from a different signing key may require uninstalling the old one.

Local build: from this directory, run gradle :app:assembleDebug :app:lintDebug. The APK is at app/build/outputs/apk/debug/app-debug.apk.

For widgets, long-press an empty home-screen area, choose Widgets, find Adirondack Augenblick and drag a widget to the screen. Open the app once for an initial refresh. Actual widget refresh timing is controlled by Android. The app cannot fetch readings faster than the upstream collector publishes them.

Data contract: https://raw.githubusercontent.com/AdkAugenblick/adkaugenblick.github.io/main/wetterfrosch/data/ (latest.json, forecast.json, accuracy.json). Missing fields display a dash, never a zero.

## Android Auto 0.4.9 (staged)
The native weather category uses Car App API 7+ and driver-safe templates. Grant precise location while parked. Within a 20-mile straight-line distance from the public E-town forecast point the display uses the station observations, local forecast, and verified live wind broadcast. Outside the radius it requests regional current conditions and a six-hour precipitation outlook from Open-Meteo worldwide using approximately mile-scale rounded coordinates. No car location or individual wind reading is saved by this app; the provider receives rounded coordinates to provide the forecast. No background location access. The live socket closes when the screen stops or the car leaves the zone. Local and regional sources are clearly labeled and stale values are not treated as live. No existing phone views, widgets, app package, or signing configuration changed. Release requires live reception verification and Android Auto host/Play testing.