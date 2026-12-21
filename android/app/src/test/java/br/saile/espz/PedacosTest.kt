package br.saile.espz

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PedacosTest {
    private fun ida(texto: String, mtu: Int): String {
        val r = Pedacos.Remontador()
        val pacotes = Pedacos.dividir(texto.toByteArray(Charsets.UTF_8), mtu)
        var saida: ByteArray? = null
        pacotes.forEachIndexed { i, p ->
            assertTrue("pacote maior que o MTU", p.size <= mtu - 3)
            val m = r.receber(p)
            if (i < pacotes.lastIndex) assertNull(m) else saida = m
        }
        return String(saida!!, Charsets.UTF_8)
    }

    @Test fun mensagemCurtaVaiNumPacote() {
        val p = Pedacos.dividir("""{"t":"entrar"}""".toByteArray(Charsets.UTF_8), 247)
        assertEquals(1, p.size)
        assertEquals(0, p[0][0].toInt())
    }

    @Test fun idaEVoltaComAcentosEMtuPequeno() {
        val texto = """{"t":"log","linha":"Wi-Fi não conectou: ação ${"é".repeat(300)}"}"""
        assertEquals(texto, ida(texto, 23))
        assertEquals(texto, ida(texto, 247))
        assertEquals(texto, ida(texto, 517))
    }

    @Test fun caractereMultibyteDivididoEntrePacotes() {
        val texto = "😀".repeat(25) + "ação-ESPZ"
        assertEquals(texto, ida(texto, 7))
    }

    @Test fun tamanhoExatoDoPedaco() {
        val texto = "x".repeat(243 * 2)
        val p = Pedacos.dividir(texto.toByteArray(Charsets.UTF_8), 247)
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

    @Test fun pacoteVazioIgnorado() {
        val r = Pedacos.Remontador()
        assertNull(r.receber(ByteArray(0)))
        val ok = "ok"
        val p = Pedacos.dividir(ok.toByteArray(Charsets.UTF_8), 247)
        assertEquals(ok, String(r.receber(p[0])!!, Charsets.UTF_8))
    }

    @Test fun limparDescartaFragmentoPendente() {
        val r = Pedacos.Remontador()
        val parcial = Pedacos.dividir("metade".toByteArray(Charsets.UTF_8), 6)
        assertNull(r.receber(parcial[0]))
        r.limpar()
        val novo = "limpo"
        assertEquals(novo, String(r.receber(Pedacos.dividir(novo.toByteArray(Charsets.UTF_8), 247)[0])!!, Charsets.UTF_8))
    }

    @Test fun maiorQueOLimiteEDescartadaEOProximoChegaInteiro() {
        val r = Pedacos.Remontador()
        Pedacos.dividir(ByteArray(Pedacos.MAXIMO + 1) { 'a'.code.toByte() }, 247).forEach { assertNull(r.receber(it)) }
        val ok = "depois"
        assertEquals(ok, String(Pedacos.dividir(ok.toByteArray(Charsets.UTF_8), 247).map { r.receber(it) }.last()!!, Charsets.UTF_8))
    }

    @Test fun noLimiteAindaPassa() {
        val texto = "b".repeat(Pedacos.MAXIMO)
        assertEquals(texto, ida(texto, 247))
    }
}
