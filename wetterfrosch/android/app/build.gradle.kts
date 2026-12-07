plugins {
    id("com.android.application") version "8.10.1"
    id("org.jetbrains.kotlin.android") version "2.0.21"
}
android {
    namespace = "org.adkaugenblick.wetterfrosch"
    compileSdk = 36
    defaultConfig {
        applicationId = "org.adkaugenblick.wetterfrosch"
        minSdk = 26
        targetSdk = 36
        versionCode = 13
        versionName = "0.4.6"
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}
dependencies { implementation("androidx.work:work-runtime-ktx:2.9.1") }
