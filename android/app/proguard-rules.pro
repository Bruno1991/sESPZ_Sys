# Mantém número de linha nos relatórios de falha
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# Métodos chamados pela página (@JavascriptInterface)
-keepclassmembers class br.saile.espz.PonteJs {
    @android.webkit.JavascriptInterface <methods>;
}

# Drivers da usb-serial-for-android (achados pela ProbeTable; não quebrar no shrink)
-keep class com.hoho.android.usbserial.driver.** { *; }
