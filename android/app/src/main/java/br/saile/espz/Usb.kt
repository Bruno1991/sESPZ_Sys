package br.saile.espz

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import com.hoho.android.usbserial.driver.UsbSerialDriver
import com.hoho.android.usbserial.driver.UsbSerialPort
import com.hoho.android.usbserial.driver.UsbSerialProber
import com.hoho.android.usbserial.util.SerialInputOutputManager
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit

/**
 * Conexão com o ESPZ pela USB (cabo OTG): transporte serial do firmware (CANAL_SERIAL), uma mensagem JSON por linha.
 * É o transporte que NÃO cai na captura do ESPZcrack (lá o Bluetooth é desligado). Mesma interface do [Ble]
 * ([Ble.Ouvinte]): o resto do app não precisa saber qual transporte está ativo.
 *
 * Como a USB não avisa quando o cabo sai, o app manda `{"t":"sair"}` ao desconectar para o ESP liberar a sessão;
 * manda um `{"t":"sair"}` ao abrir para limpar sessão pendurada, e envia `{"t":"ping"}` a cada 5 s como keepalive.
 */
class Usb(context: Context, private val ouvinte: Ble.Ouvinte) {

    companion object {
        private const val BAUD = 115200
        private const val ESCRITA_MS = 2000
        private const val PING_INTERVALO_MS = 5_000L
        private const val ACAO_PERMISSAO = "br.saile.espz.USB_PERMISSAO"
        private val SAIR_BYTES = "{\"t\":\"sair\"}\n".toByteArray(Charsets.UTF_8)
        private const val PING_MSG = "{\"t\":\"ping\"}"
    }

    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val usb = app.getSystemService(Context.USB_SERVICE) as UsbManager
    private val escritor = Executors.newSingleThreadExecutor()

    private var porta: UsbSerialPort? = null
    private var io: SerialInputOutputManager? = null
    @Volatile
    private var conectado = false
    private val buf = ByteArrayOutputStream()
    private var descartando = false
    private var receptorRegistrado = false

    private val pingRunnable = object : Runnable {
        override fun run() {
            if (!conectado) return
            enviar(PING_MSG)
            main.postDelayed(this, PING_INTERVALO_MS)
        }
    }

    val estaConectado: Boolean get() = conectado

    /** Há um adaptador serial USB (o ESP por OTG) espetado? */
    fun temDispositivo(): Boolean = acharDriver() != null

    private fun acharDriver(): UsbSerialDriver? =
        UsbSerialProber.getDefaultProber().findAllDrivers(usb).firstOrNull { it.ports.isNotEmpty() }

    fun conectar() {
        if (conectado) return
        val driver = acharDriver() ?: return ouvinte.status("erro:nenhum aparelho USB conectado")
        if (usb.hasPermission(driver.device)) abrir(driver)
        else pedirPermissao(driver.device)
    }

    fun desconectar() {
        val tinha = conectado || porta != null
        fechar(avisarEsp = true)
        if (tinha) ouvinte.status("desconectado")
    }

    /** Encerra recursos e threads da USB ao destruir a tela. */
    fun destruir() {
        fechar(avisarEsp = true)
        main.removeCallbacksAndMessages(null)
        escritor.shutdown()
        try {
            if (!escritor.awaitTermination(300, TimeUnit.MILLISECONDS)) {
                escritor.shutdownNow()
            }
        } catch (_: InterruptedException) {
            escritor.shutdownNow()
            Thread.currentThread().interrupt()
        }
    }

    /** Manda uma mensagem inteira; devolve false se não estiver conectado, contiver quebras de linha ou passar do limite. */
    fun enviar(texto: String): Boolean {
        if (!conectado || texto.contains('\r') || texto.contains('\n')) return false
        val payload = texto.toByteArray(Charsets.UTF_8)
        if (payload.size > Pedacos.MAXIMO) return false
        val p = porta ?: return false
        val bytes = ByteArray(payload.size + 1).apply {
            System.arraycopy(payload, 0, this, 0, payload.size)
            this[payload.size] = '\n'.code.toByte()
        }
        return try {
            escritor.execute {
                try {
                    p.write(bytes, ESCRITA_MS)
                } catch (_: Exception) {
                    main.post { if (conectado) caiu() }
                }
            }
            true
        } catch (_: RejectedExecutionException) {
            false
        }
    }

    // ---- permissão ----

    private val receptor = object : BroadcastReceiver() {
        override fun onReceive(c: Context, intent: Intent) {
            if (intent.action != ACAO_PERMISSAO) return
            desregistrar()
            val concedida = intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)
            main.post {
                if (!concedida) return@post ouvinte.status("erro:sem permissão para a USB")
                val driver = acharDriver() ?: return@post ouvinte.status("erro:aparelho USB sumiu")
                abrir(driver)
            }
        }
    }

    private fun pedirPermissao(device: UsbDevice) {
        if (!receptorRegistrado) {
            ContextCompat.registerReceiver(
                app, receptor, IntentFilter(ACAO_PERMISSAO), ContextCompat.RECEIVER_NOT_EXPORTED)
            receptorRegistrado = true
        }
        val flags = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
        val pi = PendingIntent.getBroadcast(
            app, 0, Intent(ACAO_PERMISSAO).setPackage(app.packageName), flags)
        usb.requestPermission(device, pi)
    }

    private fun desregistrar() {
        if (!receptorRegistrado) return
        try { app.unregisterReceiver(receptor) } catch (_: Exception) {}
        receptorRegistrado = false
    }

    // ---- conexão ----

    private fun abrir(driver: UsbSerialDriver) {
        if (porta != null) fechar(avisarEsp = false)
        ouvinte.status("conectando")
        val conn = usb.openDevice(driver.device)
            ?: return ouvinte.status("erro:não deu para abrir a USB")
        val p = driver.ports[0]
        try {
            p.open(conn)
            p.setParameters(BAUD, 8, UsbSerialPort.STOPBITS_1, UsbSerialPort.PARITY_NONE)
            try { p.dtr = false; p.rts = false } catch (_: Exception) {}  // não reinicia o ESP
        } catch (e: Exception) {
            try { p.close() } catch (_: Exception) {}
            return ouvinte.status("erro:a USB não abriu (${e.message})")
        }
        porta = p
        synchronized(buf) {
            buf.reset()
            descartando = false
        }
        io = SerialInputOutputManager(p, ouvinteIo).apply { start() }
        conectado = true
        try {
            escritor.execute {  // limpa uma sessão serial pendurada antes de o app mandar "entrar"
                try { p.write(SAIR_BYTES, ESCRITA_MS) } catch (_: Exception) {}
            }
        } catch (_: RejectedExecutionException) {}
        main.removeCallbacks(pingRunnable)
        main.postDelayed(pingRunnable, PING_INTERVALO_MS)
        ouvinte.status("conectado")
    }

    private val ouvinteIo = object : SerialInputOutputManager.Listener {
        override fun onNewData(data: ByteArray) {
            synchronized(buf) {
                for (b in data) {
                    if (b == '\n'.code.toByte()) {
                        if (descartando) {
                            descartando = false
                            buf.reset()
                            continue
                        }
                        val linha = String(buf.toByteArray(), Charsets.UTF_8).trim()
                        buf.reset()
                        if (linha.startsWith("{")) {  // só mensagens do protocolo; logs humanos do ESP são ignorados
                            main.post { if (conectado) ouvinte.mensagem(linha) }
                        }
                    } else if (!descartando) {
                        if (buf.size() >= Pedacos.MAXIMO * 2) {  // lixo sem fim de linha: descarta até o próximo '\n'
                            descartando = true
                            buf.reset()
                        } else {
                            buf.write(b.toInt() and 0xFF)
                        }
                    }
                }
            }
        }

        override fun onRunError(e: Exception) {
            main.post { if (conectado) caiu() }
        }
    }

    private fun caiu() {
        val estava = conectado
        fechar(avisarEsp = false)  // o cabo caiu: não dá para avisar o ESP
        ouvinte.status(if (estava) "desconectado" else "erro:a conexão USB caiu")
    }

    private fun fechar(avisarEsp: Boolean) {
        main.removeCallbacks(pingRunnable)
        val p = porta
        val enviarSair = avisarEsp && p != null && conectado
        conectado = false
        porta = null
        io?.let { it.listener = null; it.stop() }
        io = null
        synchronized(buf) {
            buf.reset()
            descartando = false
        }
        desregistrar()
        if (p != null) {
            val fecharPorta = Runnable {
                try {
                    if (enviarSair) {
                        try { p.write(SAIR_BYTES, 200) } catch (_: Exception) {}
                    }
                } finally {
                    try { p.close() } catch (_: Exception) {}
                }
            }
            if (!escritor.isShutdown) {
                try {
                    escritor.execute(fecharPorta)
                } catch (_: RejectedExecutionException) {
                    try { p.close() } catch (_: Exception) {}
                }
            } else {
                try { p.close() } catch (_: Exception) {}
            }
        }
    }
}
