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
  ferramenta(rede, "wifi_scan", "Varredura de redes", "wifi",
             "Lista as redes por perto com nome, canal, sinal, tipo de segurança e BSSID. Não conecta em nada.");
  ferramenta(rede, "wifi_senha", "Teste de senha (dicionário)", "wifi",
             "Avalia a força da senha de UMA rede sua, tentando uma lista de senhas uma por uma. Estudo da própria rede.");

  JsonArray ir = categoria(cats, "Infravermelho", "controle");
  ferramenta(ir, "ir", "Controle remoto", "controle",
             "Aprende e envia botões de controle remoto; monta controles e importa/exporta .ir do Flipper.");

  JsonArray pinos = categoria(cats, "Pinos / GPIO", "chip");
  ferramenta(pinos, "pinos", "Pinos e LED da placa", "chip",
             "Liga, desliga e pisca o LED; nos pinos livres: saída, entrada, PWM, leitura de nível e de tensão (mV).");
}
