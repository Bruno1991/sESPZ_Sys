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
import java.util.concurrent.Executors

/**
 * Conexão com o ESPZ pela USB (cabo OTG): transporte serial do firmware (CANAL_SERIAL), uma mensagem JSON por linha.
 * É o transporte que NÃO cai na captura do ESPZcrack (lá o Bluetooth é desligado). Mesma interface do [Ble]
 * ([Ble.Ouvinte]): o resto do app não precisa saber qual transporte está ativo.
 *
 * Como a USB não avisa quando o cabo sai, o app manda `{"t":"sair"}` ao desconectar para o ESP liberar a sessão;
 * e manda um `{"t":"sair"}` ao abrir, para limpar uma sessão pendurada de uma conexão anterior.
 */
class Usb(context: Context, private val ouvinte: Ble.Ouvinte) {

    companion object {
        private const val BAUD = 115200
        private const val ESCRITA_MS = 2000
        private const val ACAO_PERMISSAO = "br.saile.espz.USB_PERMISSAO"
    }

    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val usb = app.getSystemService(Context.USB_SERVICE) as UsbManager
    private val escritor = Executors.newSingleThreadExecutor()

    private var porta: UsbSerialPort? = null
    private var io: SerialInputOutputManager? = null
    private var conectado = false
    private val buf = StringBuilder()
    private var receptorRegistrado = false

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

    /** Manda uma mensagem inteira; devolve false se não estiver conectado ou passar do limite. */
    fun enviar(texto: String): Boolean {
        val bytes = (texto + "\n").toByteArray(Charsets.UTF_8)
        if (!conectado || texto.toByteArray(Charsets.UTF_8).size > Pedacos.MAXIMO) return false
        val p = porta ?: return false
        escritor.execute {
            try {
                p.write(bytes, ESCRITA_MS)
            } catch (e: Exception) {
                main.post { if (conectado) caiu() }
            }
        }
        return true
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
            val flags = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_IMMUTABLE else 0
            val pi = PendingIntent.getBroadcast(
                app, 0, Intent(ACAO_PERMISSAO).setPackage(app.packageName), flags)
            ContextCompat.registerReceiver(
                app, receptor, IntentFilter(ACAO_PERMISSAO), ContextCompat.RECEIVER_NOT_EXPORTED)
            receptorRegistrado = true
            usb.requestPermission(device, pi)
        }
    }

    private fun desregistrar() {
        if (!receptorRegistrado) return
        try { app.unregisterReceiver(receptor) } catch (_: Exception) {}
        receptorRegistrado = false
    }

    // ---- conexão ----

    private fun abrir(driver: UsbSerialDriver) {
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
        buf.setLength(0)
        io = SerialInputOutputManager(p, ouvinteIo).apply { start() }
        conectado = true
        escritor.execute {  // limpa uma sessão serial pendurada antes de o app mandar "entrar"
            try { p.write("{\"t\":\"sair\"}\n".toByteArray(Charsets.UTF_8), ESCRITA_MS) } catch (_: Exception) {}
        }
        ouvinte.status("conectado")
    }

    private val ouvinteIo = object : SerialInputOutputManager.Listener {
        override fun onNewData(data: ByteArray) {
            val pedaco = String(data, Charsets.UTF_8)
            synchronized(buf) {
                buf.append(pedaco)
                var corte = buf.indexOf("\n")
                while (corte >= 0) {
                    val linha = buf.substring(0, corte).trim()
                    buf.delete(0, corte + 1)
                    if (linha.startsWith("{")) {  // só mensagens do protocolo; logs humanos do ESP são ignorados
                        main.post { if (conectado) ouvinte.mensagem(linha) }
                    }
                    corte = buf.indexOf("\n")
                }
                if (buf.length > Pedacos.MAXIMO * 2) buf.setLength(0)  // lixo sem fim de linha: não cresce sem limite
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
        val p = porta
        if (avisarEsp && p != null && conectado) {
            try { p.write("{\"t\":\"sair\"}\n".toByteArray(Charsets.UTF_8), 500) } catch (_: Exception) {}
        }
        conectado = false
        io?.let { it.listener = null; it.stop() }
        io = null
        try { p?.close() } catch (_: Exception) {}
        porta = null
        synchronized(buf) { buf.setLength(0) }
        desregistrar()
    }
}
