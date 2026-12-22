package br.saile.espz

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.view.ViewGroup
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.File
import java.io.IOException

/** Tela única: a página do ESPZ (a mesma da web) numa WebView, com o Bluetooth feito aqui no app. */
class MainActivity : ComponentActivity(), Ble.Ouvinte {

    companion object {
        private const val HOST = "appassets.androidplatform.net"
        private const val INICIO = "https://$HOST/web/index.html"
    }

    lateinit var ble: Ble
        private set
    lateinit var usb: Usb
        private set
    private var usarUsb = false
    private lateinit var web: WebView
    private val main = Handler(Looper.getMainLooper())
    private var escolhaArquivo: ValueCallback<Array<Uri>>? = null

    private val pedirPermissoes = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { r ->
        if (r.isNotEmpty() && r.values.all { it }) conectarComPermissoes()
        else status("erro:sem permissão de Bluetooth")
    }

    private val pedirLigar = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (ble.bluetoothLigado) ble.conectar() else status("erro:Bluetooth desligado")
    }

    private val pedirEscrita = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (ok) Toast.makeText(this, "Permitido: salve de novo", Toast.LENGTH_SHORT).show()
    }

    private val escolher = registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        escolhaArquivo?.onReceiveValue(if (uri != null) arrayOf(uri) else null)
        escolhaArquivo = null
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ble = Ble(this, this)
        usb = Usb(this, this)

        // a página ocupa a área entre as barras do sistema; o fundo azul do tema aparece atrás delas
        WindowCompat.setDecorFitsSystemWindows(window, false)
        WindowCompat.getInsetsController(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }
        val raiz = FrameLayout(this)
        web = WebView(this)
        raiz.addView(web, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        ViewCompat.setOnApplyWindowInsetsListener(raiz) { v, insets ->
            val b = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime() or WindowInsetsCompat.Type.displayCutout())
            v.setPadding(b.left, b.top, b.right, b.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(raiz)

        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mediaPlaybackRequiresUserGesture = true
        }
        val carregador = WebViewAssetLoader.Builder()
            .setDomain(HOST)
            .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                carregador.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (url.scheme == "https" && url.host == HOST) return false
                // links externos HTTP/HTTPS abrem no navegador
                if (url.scheme == "http" || url.scheme == "https") {
                    try { startActivity(Intent(Intent.ACTION_VIEW, url)) } catch (_: ActivityNotFoundException) {}
                }
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                escolhaArquivo?.onReceiveValue(null)
                escolhaArquivo = callback
                return try {
                    // arquivos (.hc22000, .json, .txt) não têm tipo MIME único: aceita qualquer arquivo e a página confere o conteúdo
                    escolher.launch("*/*")
                    true
                } catch (_: ActivityNotFoundException) {
                    escolhaArquivo = null
                    false
                }
            }
        }
        web.addJavascriptInterface(PonteJs(this), "EspzNativo")

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) web.goBack() else finish()
            }
        })

        if (savedInstanceState == null) web.loadUrl(INICIO) else web.restoreState(savedInstanceState)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        usb.destruir()
        ble.desconectar()
        escolhaArquivo?.onReceiveValue(null)
        escolhaArquivo = null
        web.stopLoading()
        web.removeJavascriptInterface("EspzNativo")
        web.webChromeClient = null
        web.webViewClient = WebViewClient()
        (web.parent as? ViewGroup)?.removeView(web)
        web.removeAllViews()
        web.destroy()
        super.onDestroy()
    }

    fun naPrincipal(bloco: () -> Unit) {
        main.post { if (!isDestroyed) bloco() }
    }

    // ---- Bluetooth ----

    private fun permissoesBle(): Array<String> =
        if (Build.VERSION.SDK_INT >= 31) arrayOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
        else arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)

    fun conectarComPermissoes() {
        // Cabo OTG com o ESP espetado: usa a USB (não cai na captura do ESPZcrack). Senão, Bluetooth.
        if (usb.temDispositivo()) {
            ble.desconectar()
            usarUsb = true
            return usb.conectar()
        }
        usb.desconectar()
        usarUsb = false
        val faltam = permissoesBle().filter { ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED }
        if (faltam.isNotEmpty()) return pedirPermissoes.launch(faltam.toTypedArray())
        if (!ble.bluetoothLigado) {
            return try {
                pedirLigar.launch(Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE))
            } catch (_: Exception) {
                status("erro:Bluetooth desligado")
            }
        }
        ble.conectar()
    }

    /** Manda uma mensagem pelo transporte ativo (USB se um cabo estiver em uso, senão Bluetooth). */
    fun enviarAtivo(json: String): Boolean = if (usarUsb) usb.enviar(json) else ble.enviar(json)

    /** Fecha a conexão ativa (chama os dois; cada um ignora se não estiver conectado). */
    fun desconectarAtivo() {
        usb.desconectar()
        ble.desconectar()
    }

    override fun status(s: String) = chamarPagina("status", s)

    override fun mensagem(texto: String) = chamarPagina("receber", texto)

    private fun chamarPagina(funcao: String, texto: String) {
        // JSONObject.quote escapa aspas, barras e quebras; \u2028/\u2029 precisam de escape extra em literal JS
        val literal = JSONObject.quote(texto)
            .replace("\u2028", "\\u2028")
            .replace("\u2029", "\\u2029")
        val js = "window.espzNativo && window.espzNativo.$funcao($literal)"
        naPrincipal { web.evaluateJavascript(js, null) }
    }

    // ---- arquivos ----

    /** Chamado pela ponte (fora da thread principal). Texto gravado como UTF-8. */
    fun salvarArquivo(nome: String, texto: String): Boolean = salvarArquivoBytes(nome, texto.toByteArray(Charsets.UTF_8))

    /** Grava bytes crus em Downloads/ESPZ (ex.: .pcap). */
    fun salvarArquivoBytes(nome: String, bytes: ByteArray): Boolean {
        val arquivo = Arquivos.nomeSeguro(nome)
        val ok = try {
            if (Build.VERSION.SDK_INT >= 29) salvarMediaStore(arquivo, bytes) else salvarAntigo(arquivo, bytes)
        } catch (_: Exception) {
            false
        }
        naPrincipal {
            Toast.makeText(this, if (ok) "Salvo em Downloads/ESPZ/$arquivo" else "Não deu para salvar $arquivo", Toast.LENGTH_SHORT).show()
        }
        return ok
    }

    @RequiresApi(29)
    private fun salvarMediaStore(nome: String, bytes: ByteArray): Boolean {
        val valores = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, nome)
            put(MediaStore.MediaColumns.MIME_TYPE, Arquivos.tipo(nome))
            put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/ESPZ")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, valores) ?: return false
        return try {
            val saida = contentResolver.openOutputStream(uri)
                ?: throw IOException("Falha ao abrir fluxo de saída")
            saida.use { it.write(bytes) }
            val pronto = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
            contentResolver.update(uri, pronto, null, null)
            true
        } catch (_: Exception) {
            try { contentResolver.delete(uri, null, null) } catch (_: Exception) {}
            false
        }
    }

    @Suppress("DEPRECATION")
    private fun salvarAntigo(nome: String, bytes: ByteArray): Boolean {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            naPrincipal { pedirEscrita.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE) }
            return false
        }
        val pasta = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "ESPZ")
        if (!pasta.isDirectory && !pasta.mkdirs()) return false
        File(pasta, nome).writeBytes(bytes)
        return true
    }
}
