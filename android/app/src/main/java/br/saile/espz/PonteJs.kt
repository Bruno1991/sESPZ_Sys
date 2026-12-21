package br.saile.espz

import android.webkit.JavascriptInterface

/**
 * Objeto `EspzNativo` da página (docs/protocolo.md, "Ponte do app Android").
 * Os métodos rodam na thread da ponte do WebView; quem mexe em Bluetooth ou na tela repassa para a principal.
 */
class PonteJs(private val activity: MainActivity) {

    @JavascriptInterface
    fun conectar() = activity.naPrincipal { activity.conectarComPermissoes() }

    @JavascriptInterface
    fun desconectar() = activity.naPrincipal { activity.desconectarAtivo() }

    @JavascriptInterface
    fun enviar(json: String) {
        if (json.length > Pedacos.MAXIMO) return
        activity.naPrincipal { activity.enviarAtivo(json) }
    }

    @JavascriptInterface
    fun versao(): String = BuildConfig.VERSION_NAME

    /** Grava um arquivo de texto em Downloads/ESPZ; devolve true se gravou. */
    @JavascriptInterface
    fun salvar(nome: String, texto: String): Boolean = activity.salvarArquivo(nome, texto)
}
