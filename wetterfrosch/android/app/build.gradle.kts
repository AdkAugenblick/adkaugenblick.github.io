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
        versionCode = 21
        versionName = "0.5.3"
    }
    testOptions { unitTests.isIncludeAndroidResources = true }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}
// Resolve the test framework through Gradle instead of Robolectric's separate downloader.
val roboSdk34 = configurations.create("roboSdk34")
val roboSdk35 = configurations.create("roboSdk35")
dependencies {
    add(roboSdk34.name,"org.robolectric:android-all-instrumented:14-robolectric-10818077-i7@jar")
    add(roboSdk35.name,"org.robolectric:android-all-instrumented:15-robolectric-12650502-i7@jar")
    implementation("androidx.work:work-runtime-ktx:2.9.1")
    implementation("androidx.car.app:app:1.7.0")
    implementation("androidx.car.app:app-projected:1.7.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.14.1")
}

val prepareRobolectricSdk = tasks.register<Sync>("prepareRobolectricSdk") {
    from(roboSdk34,roboSdk35)
    into(layout.buildDirectory.dir("robolectric-sdks"))
}
tasks.withType<Test>().configureEach {
    dependsOn(prepareRobolectricSdk)
    systemProperty("robolectric.offline","true")
    systemProperty("robolectric.dependency.dir",layout.buildDirectory.dir("robolectric-sdks").get().asFile.absolutePath)
    testLogging {
        events("passed","failed","skipped")
        exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    }
}
