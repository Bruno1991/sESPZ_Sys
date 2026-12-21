package br.saile.espz

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.ParcelUuid
import java.util.ArrayDeque
import java.util.UUID

/**
 * Conexão com o ESPZ pelo serviço Nordic UART (docs/protocolo.md).
 * Tudo roda na thread principal: os retornos do GATT chegam em outras threads e são repassados para ela.
 * Quem chama garante as permissões e o Bluetooth ligado antes de [conectar].
 */
@SuppressLint("MissingPermission")
class Ble(context: Context, private val ouvinte: Ouvinte) {

    interface Ouvinte {
        /** procurando, conectando, conectado, desconectado ou erro:<texto> */
        fun status(s: String)
        fun mensagem(texto: String)
    }

    companion object {
        val SERVICO: UUID = UUID.fromString("6e400001-b5a3-f393-e0a9-e50e24dcca9e")
        val RX: UUID = UUID.fromString("6e400002-b5a3-f393-e0a9-e50e24dcca9e") // o app escreve aqui
        val TX: UUID = UUID.fromString("6e400003-b5a3-f393-e0a9-e50e24dcca9e") // o aparelho notifica aqui
        val CCCD: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")
        const val NOME = "ESPZ"
        private const val MTU_PEDIDO = 247
        private const val PROCURA_MS = 10_000L
        private const val DIRETO_MS = 6_000L
        private const val HANDSHAKE_MS = 15_000L
        private const val MAX_TENTATIVAS_ESCRITA = 10
        private const val MAX_FILA = 256
        private const val PREFS = "ble"
        private const val ULTIMO = "ultimo_endereco"
    }

    private val app = context.applicationContext
    private val main = Handler(Looper.getMainLooper())
    private val adaptador: BluetoothAdapter? = app.getSystemService(BluetoothManager::class.java)?.adapter
    private val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private var gatt: BluetoothGatt? = null
    private var rx: BluetoothGattCharacteristic? = null
    private var mtu = 23
    private var procurando = false
    private var conectado = false
    private var tentativaDireta = false
    /** Aumenta a cada conexão nova: retornos de uma conexão velha são ignorados. */
    private var geracao = 0
    private val fila = ArrayDeque<ByteArray>()
    private var escrevendo = false
    private var tentativasEscrita = 0
    private val remontador = Pedacos.Remontador()

    val bluetoothLigado: Boolean get() = adaptador?.isEnabled == true
    val estaConectado: Boolean get() = conectado

    fun conectar() {
        val a = adaptador ?: return ouvinte.status("erro:este aparelho não tem Bluetooth")
        if (!a.isEnabled) return ouvinte.status("erro:Bluetooth desligado")
        if (conectado || gatt != null || procurando) return
        val endereco = prefs.getString(ULTIMO, null)
        if (endereco != null && BluetoothAdapter.checkBluetoothAddress(endereco)) {
            tentativaDireta = true
            abrir(a.getRemoteDevice(endereco))
            val g = geracao
            if (gatt != null) {
                // o último aparelho não respondeu a tempo: procura de novo
                main.postDelayed({ if (g == geracao && tentativaDireta && !conectado) { fecharGatt(); procurar() } }, DIRETO_MS)
            }
        } else {
            procurar()
        }
    }

    fun desconectar() {
        pararProcura()
        tentativaDireta = false
        val tinha = gatt != null || conectado
        fecharGatt()
        main.removeCallbacksAndMessages(null)
        if (tinha) ouvinte.status("desconectado")
    }

    /** Manda uma mensagem inteira; devolve false se não estiver conectado, a fila encher ou passar do limite. */
    fun enviar(texto: String): Boolean {
        if (!conectado) return false
        val bytes = texto.toByteArray(Charsets.UTF_8)
        if (bytes.size > Pedacos.MAXIMO) return false
        val pacotes = Pedacos.dividir(bytes, mtu)
        if (fila.size + pacotes.size > MAX_FILA) return false
        pacotes.forEach { fila.addLast(it) }
        escreverProximo()
        return true
    }

    // ---- procura ----

    private val retornoProcura = object : ScanCallback() {
        override fun onScanResult(callbackType: Int, result: ScanResult) {
            main.post {
                if (!procurando) return@post
                pararProcura()
                abrir(result.device)
            }
        }

        override fun onScanFailed(errorCode: Int) {
            main.post {
                procurando = false
                ouvinte.status("erro:a procura falhou ($errorCode)")
            }
        }
    }

    private fun procurar() {
        val scanner = adaptador?.bluetoothLeScanner ?: return ouvinte.status("erro:Bluetooth desligado")
        val g = ++geracao
        tentativaDireta = false
        procurando = true
        ouvinte.status("procurando")
        // filtros valem por OU: pelo serviço ou, se o anúncio não trouxer o serviço, pelo nome
        val filtros = listOf(
            ScanFilter.Builder().setServiceUuid(ParcelUuid(SERVICO)).build(),
            ScanFilter.Builder().setDeviceName(NOME).build(),
        )
        val ajustes = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build()
        try {
            scanner.startScan(filtros, ajustes, retornoProcura)
        } catch (_: SecurityException) {
            procurando = false
            return ouvinte.status("erro:sem permissão de Bluetooth")
        }
        main.postDelayed({
            if (procurando && g == geracao) {
                pararProcura()
                ouvinte.status("erro:ESPZ não encontrado. Ele está ligado e perto?")
            }
        }, PROCURA_MS)
    }

    private fun pararProcura() {
        if (!procurando) return
        procurando = false
        try { adaptador?.bluetoothLeScanner?.stopScan(retornoProcura) } catch (_: Exception) {}
    }

    // ---- conexão ----

    private fun abrir(aparelho: BluetoothDevice) {
        fecharGatt()
        val g = ++geracao
        ouvinte.status("conectando")
        val novoGatt = try {
            aparelho.connectGatt(app, false, Retorno(g), BluetoothDevice.TRANSPORT_LE)
        } catch (_: SecurityException) {
            null
        }
        if (novoGatt == null) {
            tentativaDireta = false
            geracao++
            ouvinte.status("erro:não deu para conectar")
            return
        }
        gatt = novoGatt
        main.postDelayed({
            if (g == geracao && !conectado) caiu(g)
        }, HANDSHAKE_MS)
    }

    private fun fecharGatt() {
        geracao++
        conectado = false
        rx = null
        fila.clear()
        escrevendo = false
        tentativasEscrita = 0
        remontador.limpar()
        mtu = 23
        gatt?.let {
            try { it.disconnect() } catch (_: Exception) {}
            try { it.close() } catch (_: Exception) {}
        }
        gatt = null
    }

    private fun caiu(g: Int) {
        if (g != geracao) return
        val direto = tentativaDireta && !conectado
        val estava = conectado
        fecharGatt()
        when {
            direto -> procurar() // o último endereço falhou: procura
            estava -> ouvinte.status("desconectado")
            else -> ouvinte.status("erro:a conexão falhou")
        }
    }

    private fun escreverProximo() {
        val g = gatt ?: return
        val c = rx ?: return
        if (escrevendo) return
        val pacote = fila.pollFirst() ?: return
        val ger = geracao
        escrevendo = true
        val ok = try {
            if (Build.VERSION.SDK_INT >= 33) {
                g.writeCharacteristic(c, pacote, BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE) == BluetoothStatusCodes.SUCCESS
            } else {
                @Suppress("DEPRECATION")
                run {
                    c.writeType = BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
                    c.value = pacote
                    g.writeCharacteristic(c)
                }
            }
        } catch (_: SecurityException) {
            escrevendo = false
            caiu(ger)
            return
        }
        if (!ok) {
            // pilha ocupada: tenta o mesmo pacote de novo com backoff até o limite
            escrevendo = false
            tentativasEscrita++
            if (tentativasEscrita > MAX_TENTATIVAS_ESCRITA) {
                caiu(ger)
                return
            }
            fila.addFirst(pacote)
            val atrasoMs = (15L * (1 shl (tentativasEscrita - 1).coerceAtMost(4))).coerceAtMost(240L)
            main.postDelayed({ if (ger == geracao) escreverProximo() }, atrasoMs)
        }
    }

    private fun recebido(valor: ByteArray) {
        val m = remontador.receber(valor) ?: return
        ouvinte.mensagem(String(m, Charsets.UTF_8))
    }

    private inner class Retorno(private val g: Int) : BluetoothGattCallback() {
        private fun naPrincipal(bloco: () -> Unit) {
            main.post { if (g == geracao) bloco() }
        }

        private fun falharHandshake(mensagem: String) {
            tentativaDireta = false
            fecharGatt()
            ouvinte.status(mensagem)
        }

        override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
            main.post {
                if (g != geracao) return@post
                if (status == BluetoothGatt.GATT_SUCCESS && newState == BluetoothProfile.STATE_CONNECTED) {
                    try {
                        gatt.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH)
                        if (!gatt.requestMtu(MTU_PEDIDO) && !gatt.discoverServices()) {
                            caiu(g)
                        }
                    } catch (_: SecurityException) {
                        caiu(g)
                    }
                } else {
                    caiu(g)
                }
            }
        }

        override fun onMtuChanged(gatt: BluetoothGatt, novo: Int, status: Int) = naPrincipal {
            if (status == BluetoothGatt.GATT_SUCCESS) mtu = novo
            try {
                if (!gatt.discoverServices()) caiu(g)
            } catch (_: SecurityException) {
                caiu(g)
            }
        }

        override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) = naPrincipal {
            val servico = gatt.getService(SERVICO)
            val tx = servico?.getCharacteristic(TX)
            val cccd = tx?.getDescriptor(CCCD)
            rx = servico?.getCharacteristic(RX)
            if (status != BluetoothGatt.GATT_SUCCESS || tx == null || cccd == null || rx == null) {
                return@naPrincipal falharHandshake("erro:o aparelho não é um ESPZ")
            }
            val notifOk = try {
                gatt.setCharacteristicNotification(tx, true)
            } catch (_: SecurityException) {
                false
            }
            if (!notifOk) {
                return@naPrincipal falharHandshake("erro:não deu para ativar notificações")
            }
            val valor = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
            val descOk = try {
                if (Build.VERSION.SDK_INT >= 33) {
                    gatt.writeDescriptor(cccd, valor) == BluetoothStatusCodes.SUCCESS
                } else {
                    @Suppress("DEPRECATION")
                    run {
                        cccd.value = valor
                        gatt.writeDescriptor(cccd)
                    }
                }
            } catch (_: SecurityException) {
                false
            }
            if (!descOk) {
                falharHandshake("erro:o aparelho recusou as notificações")
            }
        }

        override fun onDescriptorWrite(gatt: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) = naPrincipal {
            if (status != BluetoothGatt.GATT_SUCCESS) {
                return@naPrincipal falharHandshake("erro:o aparelho recusou as notificações")
            }
            conectado = true
            tentativaDireta = false
            prefs.edit().putString(ULTIMO, gatt.device.address).apply()
            ouvinte.status("conectado")
            escreverProximo()
        }

        override fun onCharacteristicWrite(gatt: BluetoothGatt, c: BluetoothGattCharacteristic, status: Int) = naPrincipal {
            escrevendo = false
            if (status != BluetoothGatt.GATT_SUCCESS) {
                caiu(g)
                return@naPrincipal
            }
            tentativasEscrita = 0
            escreverProximo()
        }

        // Android 13+: o valor vem no argumento
        override fun onCharacteristicChanged(gatt: BluetoothGatt, c: BluetoothGattCharacteristic, value: ByteArray) {
            if (c.uuid != TX) return
            val copia = value.copyOf()
            naPrincipal { recebido(copia) }
        }

        // Android 8 a 12
        @Deprecated("Android 12 e anteriores")
        override fun onCharacteristicChanged(gatt: BluetoothGatt, c: BluetoothGattCharacteristic) {
            if (Build.VERSION.SDK_INT >= 33 || c.uuid != TX) return
            @Suppress("DEPRECATION")
            val copia = c.value?.copyOf() ?: return
            naPrincipal { recebido(copia) }
        }
    }
}
