package br.saile.espz

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PedacosTest {
    private fun ida(texto: String, mtu: Int): String {
        val r = Pedacos.Remontador()
        val pacotes = Pedacos.dividir(texto.toByteArray(), mtu)
        var saida: ByteArray? = null
        pacotes.forEachIndexed { i, p ->
            assert(p.size <= mtu - 3) { "pacote maior que o MTU" }
            val m = r.receber(p)
            if (i < pacotes.lastIndex) assertNull(m) else saida = m
        }
        return String(saida!!)
    }

    @Test fun mensagemCurtaVaiNumPacote() {
        val p = Pedacos.dividir("""{"t":"entrar"}""".toByteArray(), 247)
        assertEquals(1, p.size)
        assertEquals(0, p[0][0].toInt())
    }

    @Test fun idaEVoltaComAcentosEMtuPequeno() {
        val texto = """{"t":"log","linha":"Wi-Fi não conectou: ação ${"é".repeat(300)}"}"""
        assertEquals(texto, ida(texto, 23))
        assertEquals(texto, ida(texto, 247))
        assertEquals(texto, ida(texto, 517))
    }

    @Test fun tamanhoExatoDoPedaco() {
        val texto = "x".repeat(243 * 2)
        val p = Pedacos.dividir(texto.toByteArray(), 247)
        assertEquals(2, p.size)
        assertEquals(1, p[0][0].toInt())
        assertEquals(0, p[1][0].toInt())
        assertEquals(texto, ida(texto, 247))
    }

    @Test fun vazio() {
        val p = Pedacos.dividir(ByteArray(0), 247)
        assertArrayEquals(byteArrayOf(0), p[0])
        assertEquals(0, Pedacos.Remontador().receber(p[0])!!.size)
    }

    @Test fun maiorQueOLimiteEDescartadaEOProximoChegaInteiro() {
        val r = Pedacos.Remontador()
        Pedacos.dividir(ByteArray(Pedacos.MAXIMO + 1) { 'a'.code.toByte() }, 247).forEach { assertNull(r.receber(it)) }
        val ok = "depois"
        assertEquals(ok, String(Pedacos.dividir(ok.toByteArray(), 247).map { r.receber(it) }.last()!!))
    }

    @Test fun noLimiteAindaPassa() {
        val texto = "b".repeat(Pedacos.MAXIMO)
        assertEquals(texto, ida(texto, 247))
    }
}
