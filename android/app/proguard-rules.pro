# Mantém número de linha nos relatórios de falha
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# Métodos chamados pela página (@JavascriptInterface)
-keepclassmembers class br.saile.espz.PonteJs {
    @android.webkit.JavascriptInterface <methods>;
}
