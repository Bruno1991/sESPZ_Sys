package br.saile.espz

import android.util.Base64
import android.webkit.JavascriptInterface

/**
 * Objeto `EspzNativo` da página (docs/protocolo.md, "Ponte do app Android").
 * Os métodos rodam na thread da ponte do WebView; quem mexe em Bluetooth ou na tela repassa para a principal.
 */
class PonteJs(private val activity: MainActivity) {

    companion object {
        private const val MAXIMO_ARQUIVO_BYTES = 1_048_576 // 1 MB
    }

    @JavascriptInterface
    fun conectar() = activity.naPrincipal { activity.conectarComPermissoes() }

    @JavascriptInterface
    fun desconectar() = activity.naPrincipal { activity.desconectarAtivo() }

    @JavascriptInterface
    fun enviar(json: String?) {
        if (json.isNullOrEmpty() || json.length > Pedacos.MAXIMO) return
        if (json.toByteArray(Charsets.UTF_8).size > Pedacos.MAXIMO) return
        activity.naPrincipal { activity.enviarAtivo(json) }
    }

    @JavascriptInterface
    fun versao(): String = BuildConfig.VERSION_NAME

    /** Grava um arquivo de texto em Downloads/ESPZ; devolve true se gravou. */
    @JavascriptInterface
    fun salvar(nome: String?, texto: String?): Boolean {
        if (nome.isNullOrBlank() || texto == null) return false
        if (texto.length > MAXIMO_ARQUIVO_BYTES || texto.toByteArray(Charsets.UTF_8).size > MAXIMO_ARQUIVO_BYTES) {
            return false
        }
        return activity.salvarArquivo(nome, texto)
    }

    /** Grava um arquivo binário (base64) em Downloads/ESPZ; devolve true se gravou. Ex.: .pcap. */
    @JavascriptInterface
    fun salvarBase64(nome: String?, base64: String?): Boolean {
        if (nome.isNullOrBlank() || base64.isNullOrEmpty()) return false
        if (base64.length > MAXIMO_ARQUIVO_BYTES * 2) return false  // base64 cresce ~4/3; corte generoso
        val bytes = try {
            Base64.decode(base64, Base64.DEFAULT)
        } catch (_: IllegalArgumentException) {
            return false
        }
        if (bytes.size > MAXIMO_ARQUIVO_BYTES) return false
        return activity.salvarArquivoBytes(nome, bytes)
    }
}
