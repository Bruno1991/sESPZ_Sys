package br.saile.espz

/** Nome de arquivo seguro para gravar em Downloads/ESPZ. */
object Arquivos {
    fun nomeSeguro(nome: String): String {
        val limpo = nome.substringAfterLast('/').substringAfterLast('\\')
            .replace(Regex("[^A-Za-z0-9._ ()-]"), "_")
            .trim(' ', '.')
            .take(80)
        return limpo.ifEmpty { "arquivo.txt" }
    }

    fun tipo(nome: String): String = when (nome.substringAfterLast('.', "").lowercase()) {
        "json" -> "application/json"
        else -> "text/plain"
    }
}
