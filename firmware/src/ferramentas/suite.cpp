// Registro único da suíte: a fonte da verdade de quais ferramentas existem. Uma tabela (FERRAMENTAS) diz, por
// ferramenta, a identidade do catálogo (o app lê por sistema.catalogo e monta o menu), o módulo do protocolo (para
// onde o `chamar` vai) e o ciclo (`chamar`, e `cuidar` opcional no loop()). sessao.cpp e main.cpp roteiam por esta
// tabela — nada de lista de módulos repetida. Nada de catálogo fica no telefone.
#include <ArduinoJson.h>
#include <string.h>

#include "sistema.h"

// Uma ferramenta da suíte. `mod` é o nome no protocolo (chamar/estado); `id` é a tela que o app abre.
struct FerramentaDef {
  const char *mod;          // módulo do protocolo (ex.: "crack")
  const char *categoria;    // categoria no catálogo (agrupa as ferramentas)
  const char *catIcone;     // ícone da categoria
  const char *id;           // id da tela no catálogo (ex.: "espzcrack")
  const char *titulo;
  const char *icone;
  const char *descricao;
  bool (*chamar)(const char *fn, Args a, JsonVariant valor, String &erro);
  void (*cuidar)();         // chamado a cada loop(); nullptr se a ferramenta não precisa
};

static const FerramentaDef FERRAMENTAS[] = {
  {"crack", "Rede Wi-Fi", "wifi", "espzcrack", "Captura de handshake", "wifi",
   "Varre as redes, captura o PMKID/handshake de UMA rede sua e guarda o hc22000 no telefone. Pode "
   "forçar a reconexão (deauth) para o handshake aparecer sozinho. A quebra fica na ferramenta Crack "
   "(hashcat, no PC). Estudo da própria rede.",
   chamarCrack, cuidarCrack},
  {"pino", "Pinos / GPIO", "chip", "pinos", "Pinos e LED da placa", "chip",
   "Liga, desliga e pisca o LED; nos pinos livres: saída, entrada, PWM, leitura de nível e de tensão (mV).",
   chamarPino, nullptr},
};
static const size_t N_FERRAMENTAS = sizeof FERRAMENTAS / sizeof FERRAMENTAS[0];

// Catálogo que o app lê (sistema.catalogo): agrupa as ferramentas por categoria, mantendo a ordem da tabela.
void catalogoFerramentas(JsonVariant v) {
  JsonArray cats = v["categorias"].to<JsonArray>();
  for (size_t i = 0; i < N_FERRAMENTAS; i++) {
    const FerramentaDef &fd = FERRAMENTAS[i];
    JsonArray fs;
    for (JsonObject c : cats) {
      if (!strcmp(c["nome"] | "", fd.categoria)) { fs = c["ferramentas"].as<JsonArray>(); break; }
    }
    if (fs.isNull()) {
      JsonObject c = cats.add<JsonObject>();
      c["nome"] = fd.categoria;
      c["icone"] = fd.catIcone;
      fs = c["ferramentas"].to<JsonArray>();
    }
    JsonObject o = fs.add<JsonObject>();
    o["id"] = fd.id;
    o["titulo"] = fd.titulo;
    o["icone"] = fd.icone;
    o["descricao"] = fd.descricao;
  }
}

// Despacha para o módulo da ferramenta. achou = false quando o `mod` não é de nenhuma ferramenta (o chamador decide o erro).
bool chamarFerramenta(const char *mod, const char *fn, Args a, JsonVariant valor, String &erro, bool &achou) {
  for (size_t i = 0; i < N_FERRAMENTAS; i++) {
    if (!strcmp(mod, FERRAMENTAS[i].mod)) {
      achou = true;
      return FERRAMENTAS[i].chamar(fn, a, valor, erro);
    }
  }
  achou = false;
  return false;
}

// Chamado pelo loop(): dá um passo em cada ferramenta que precisa (ex.: a captura do ESPZcrack).
void cuidarFerramentas() {
  for (size_t i = 0; i < N_FERRAMENTAS; i++) {
    if (FERRAMENTAS[i].cuidar) FERRAMENTAS[i].cuidar();
  }
}

// Acrescenta o nome de cada módulo de ferramenta ao array (o "sistema" é acrescentado por quem chama).
void listarModulos(JsonArray m) {
  for (size_t i = 0; i < N_FERRAMENTAS; i++) m.add(FERRAMENTAS[i].mod);
}
