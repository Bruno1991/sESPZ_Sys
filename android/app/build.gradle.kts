import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
}

/** Assinatura: variáveis ESPZ_* de C:\dev\.env (fora do repositório) ou do ambiente. Nada sensível no código. */
val env: Properties = Properties().apply {
    val f = rootDir.resolve(System.getenv("ESPZ_ENV_FILE") ?: "../../.env")
    if (f.isFile) f.reader(Charsets.UTF_8).use { load(it) }
}

fun secret(name: String): String? =
    System.getenv(name)?.takeIf { it.isNotBlank() } ?: env.getProperty(name)?.trim()?.removeSurrounding("\"")?.takeIf { it.isNotBlank() }

// A página do app é a mesma da web (../web na raiz do repositório), copiada para os assets em /web
val paginaDir = layout.buildDirectory.dir("generated/assets/pagina")
val copiarPagina = tasks.register<Sync>("copiarPagina") {
    from(rootDir.resolve("../web"))
    into(paginaDir.map { it.dir("web") })
}

android {
    namespace = "br.saile.espz"
    compileSdk = 35

    defaultConfig {
        applicationId = "br.saile.espz"
        minSdk = 26
        targetSdk = 35
        versionCode = 5
        versionName = "0.4.0"
    }

    signingConfigs {
        val store = secret("ESPZ_KEYSTORE_FILE")
        if (store != null && file(store).isFile) {
            create("release") {
                storeFile = file(store)
                storePassword = secret("ESPZ_KEYSTORE_PASSWORD")
                keyAlias = secret("ESPZ_KEY_ALIAS")
                keyPassword = secret("ESPZ_KEY_PASSWORD")
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release")
        }
    }

    sourceSets["main"].assets.srcDir(paginaDir)

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { buildConfig = true }
    lint {
        abortOnError = true
        disable += setOf("GradleDependency", "AndroidGradlePluginVersion", "OldTargetApi", "NewerVersionAvailable", "ObsoleteSdkInt")
    }
}

tasks.named("preBuild") { dependsOn(copiarPagina) }

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity)
    implementation(libs.androidx.webkit)
    implementation(libs.usb.serial)
    testImplementation(libs.junit)
}
