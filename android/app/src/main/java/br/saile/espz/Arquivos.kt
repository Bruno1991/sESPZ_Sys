package br.saile.espz

/** Nome de arquivo seguro para gravar em Downloads/ESPZ. */
object Arquivos {
    private const val TAMANHO_MAXIMO = 80
    private val CARACTERES_INVALIDOS = Regex("[^A-Za-z0-9._ ()-]")

    fun nomeSeguro(nome: String): String {
        val base = nome.substringAfterLast('/').substringAfterLast('\\')
            .replace(CARACTERES_INVALIDOS, "_")
            .trim(' ', '.')
        if (base.isEmpty()) return "arquivo.txt"
        if (base.length <= TAMANHO_MAXIMO) return base

        val ponto = base.lastIndexOf('.')
        if (ponto > 0 && ponto < base.lastIndex) {
            val ext = base.substring(ponto)
            if (ext.length < TAMANHO_MAXIMO) {
                val corpo = base.substring(0, TAMANHO_MAXIMO - ext.length).trimEnd(' ', '.')
                if (corpo.isNotEmpty()) return corpo + ext
            }
        }
        return base.take(TAMANHO_MAXIMO).trimEnd(' ', '.')
            .ifEmpty { "arquivo.txt" }
    }

    fun tipo(nome: String): String = when (nome.substringAfterLast('.', "").lowercase()) {
        "json" -> "application/json"
        "pcap" -> "application/vnd.tcpdump.pcap"
        else -> "text/plain"
    }
}
