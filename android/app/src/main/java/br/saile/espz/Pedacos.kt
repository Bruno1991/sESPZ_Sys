package br.saile.espz

import java.io.ByteArrayOutputStream

/**
 * Pedaços do Bluetooth (docs/protocolo.md): cada pacote tem 1 byte de controle e um pedaço do texto UTF-8.
 * Bit 0 do controle = 1: a mensagem continua no próximo pacote; = 0: último pedaço.
 */
object Pedacos {
    /** Maior mensagem aceita nos dois sentidos. */
    const val MAXIMO = 8192
    private const val CONTINUA = 0x01

    /** Divide [mensagem] em pacotes que cabem no [mtu] (ATT tira 3 bytes; o controle, 1). */
    fun dividir(mensagem: ByteArray, mtu: Int): List<ByteArray> {
        val pedaco = (mtu - 3 - 1).coerceAtLeast(1)
        if (mensagem.isEmpty()) return listOf(byteArrayOf(0))
        val pacotes = ArrayList<ByteArray>((mensagem.size + pedaco - 1) / pedaco)
        var i = 0
        while (i < mensagem.size) {
            val n = minOf(pedaco, mensagem.size - i)
            val ultimo = i + n >= mensagem.size
            val p = ByteArray(n + 1)
            p[0] = if (ultimo) 0 else CONTINUA.toByte()
            System.arraycopy(mensagem, i, p, 1, n)
            pacotes += p
            i += n
        }
        return pacotes
    }

    /** Junta pacotes recebidos; [receber] devolve a mensagem quando chega o último pedaço. */
    class Remontador {
        private val buffer = ByteArrayOutputStream()
        private var estourou = false

        fun receber(pacote: ByteArray): ByteArray? {
            if (pacote.isEmpty()) return null
            if (!estourou) {
                if (buffer.size() + pacote.size - 1 > MAXIMO) {
                    estourou = true
                    buffer.reset()
                } else {
                    buffer.write(pacote, 1, pacote.size - 1)
                }
            }
            if (pacote[0].toInt() and CONTINUA != 0) return null
            // último pedaço: entrega (ou descarta, se passou do limite) e recomeça
            val pronta = if (estourou) null else buffer.toByteArray()
            buffer.reset()
            estourou = false
            return pronta
        }

        fun limpar() {
            buffer.reset()
            estourou = false
        }
    }
}
