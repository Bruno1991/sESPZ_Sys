package br.saile.espz

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ArquivosTest {
    @Test fun sanitizaCaracteresEspeciaisECaminhos() {
        assertEquals("rede_teste_1_.hc22000", Arquivos.nomeSeguro("../../pasta/rede:teste<1>.hc22000"))
        assertEquals("meu arquivo (1).json", Arquivos.nomeSeguro("C:\\temp\\meu arquivo (1).json"))
    }

    @Test fun removeEspacosEPontosDasExtremidades() {
        assertEquals("captura.txt", Arquivos.nomeSeguro("  ..captura.txt..  "))
    }

    @Test fun preservaExtensaoAoTruncarAcimaDe80Caracteres() {
        val longo = "a".repeat(100) + ".hc22000"
        val resultado = Arquivos.nomeSeguro(longo)
        assertEquals(80, resultado.length)
        assertTrue(resultado.endsWith(".hc22000"))
        assertEquals("a".repeat(72) + ".hc22000", resultado)
    }

    @Test fun removeEspacosAntesDaExtensaoAoTruncar() {
        val comEspacos = "a".repeat(71) + "   .hc22000"
        val resultado = Arquivos.nomeSeguro(comEspacos)
        assertTrue(resultado.length <= 80)
        assertEquals("a".repeat(71) + ".hc22000", resultado)
    }

    @Test fun trataExtensaoMaiorQueOLimiteESemExtensao() {
        val extLonga = "a." + "x".repeat(90)
        assertEquals(80, Arquivos.nomeSeguro(extLonga).length)

        val semExt = "b".repeat(120)
        assertEquals("b".repeat(80), Arquivos.nomeSeguro(semExt))
    }

    @Test fun nomeVazioOuApenasPontuacaoUsaFallback() {
        assertEquals("arquivo.txt", Arquivos.nomeSeguro(""))
        assertEquals("arquivo.txt", Arquivos.nomeSeguro("   "))
        assertEquals("arquivo.txt", Arquivos.nomeSeguro("..."))
        assertEquals("arquivo.txt", Arquivos.nomeSeguro("///\\\\\\"))
    }

    @Test fun identificaTipoMime() {
        assertEquals("application/json", Arquivos.tipo("config.json"))
        assertEquals("application/json", Arquivos.tipo("DADOS.JSON"))
        assertEquals("text/plain", Arquivos.tipo("captura.hc22000"))
        assertEquals("text/plain", Arquivos.tipo("sem_extensao"))
    }
}
