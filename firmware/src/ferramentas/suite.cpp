// Catálogo da suíte: a fonte da verdade de quais ferramentas existem, por categoria. O app lê isto
// (sistema.catalogo) e monta o menu — nada de catálogo fica no telefone. Cada ferramenta tem id, título, ícone e
// descrição; o id diz ao renderizador do app qual tela abrir e para qual módulo falar.
#include <ArduinoJson.h>

#include "sistema.h"

static void ferramenta(JsonArray f, const char *id, const char *titulo, const char *icone, const char *descricao) {
  JsonObject o = f.add<JsonObject>();
  o["id"] = id;
  o["titulo"] = titulo;
  o["icone"] = icone;
  o["descricao"] = descricao;
}

static JsonArray categoria(JsonArray cats, const char *nome, const char *icone) {
  JsonObject c = cats.add<JsonObject>();
  c["nome"] = nome;
  c["icone"] = icone;
  return c["ferramentas"].to<JsonArray>();
}

void catalogoFerramentas(JsonVariant v) {
  JsonArray cats = v["categorias"].to<JsonArray>();

  JsonArray rede = categoria(cats, "Rede Wi-Fi", "wifi");
  ferramenta(rede, "espzcrack", "ESPZcrack — captura de handshake", "wifi",
             "Varre as redes, captura o PMKID/handshake de UMA rede sua e exporta o hc22000 para o telefone. Pode "
             "forçar a reconexão (deauth) para o handshake aparecer sozinho. A quebra é feita no PC/celular "
             "(hashcat). Estudo da própria rede.");

  JsonArray pinos = categoria(cats, "Pinos / GPIO", "chip");
  ferramenta(pinos, "pinos", "Pinos e LED da placa", "chip",
             "Liga, desliga e pisca o LED; nos pinos livres: saída, entrada, PWM, leitura de nível e de tensão (mV).");
}
