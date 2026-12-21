// O pet do ESPZ, um creeper. Vive no aparelho (NVS); o app só desenha o que ele manda.
// Experiência: uso do aparelho e carinho. Humor: cai 1 ponto a cada 30 min ligado, sobe com uso e carinho.
#include <Preferences.h>

#include "sistema.h"

static Preferences prefs;
static String nome;
static uint32_t xp, minutos;  // minutos ligado, somados entre partidas
static int humor;
static uint32_t ultimoCarinho = 0, ultimoUso = 0;
static bool sujo = false;  // mudou e ainda não foi para a NVS

static int nivel() { return 1 + (int)sqrtf(xp / 20.0f); }

void petJson(JsonVariant v) {
  int n = nivel();
  v["nome"] = nome;
  v["nivel"] = n;
  v["xp"] = xp;
  v["xpNivel"] = 20 * (n - 1) * (n - 1);  // xp onde o nível atual começou
  v["xpProximo"] = 20 * n * n;
  v["humor"] = humor;
  v["idadeDias"] = minutos / 1440;
}

static void mudou() {
  sujo = true;
  JsonDocument j;
  petJson(j.to<JsonObject>());
  evento("pet", "mudou", j);
}

static void ganhar(uint32_t x, int h) {
  int antes = nivel();
  xp += x;
  humor = constrain(humor + h, 0, 100);
  if (nivel() > antes) registrar("%s subiu para o nível %d", nome.c_str(), nivel());
  mudou();
}

void petUsou() {
  if (millis() - ultimoUso < 60000 && ultimoUso) return;  // no máximo uma vez por minuto
  ultimoUso = millis();
  ganhar(2, 3);
}

static void gravar() {
  prefs.putString("petNome", nome);
  prefs.putUInt("petXp", xp);
  prefs.putUInt("petMin", minutos);
  prefs.putUChar("petHumor", humor);
  sujo = false;
}

void cuidarPet() {
  static uint32_t minuto = millis();
  if (millis() - minuto < 60000) return;
  minuto += 60000;
  minutos++;
  if (minutos % 30 == 0 && humor > 0) {
    humor--;
    mudou();
  }
  if (sujo || minutos % 10 == 0) gravar();  // a NVS aguenta: no máximo uma gravação por minuto
}

bool chamarPet(const char *fn, Args a, JsonVariant valor, String &erro) {
  if (!strcmp(fn, "carinho")) {
    bool cedo = ultimoCarinho && millis() - ultimoCarinho < 60000;
    ultimoCarinho = millis();
    ganhar(cedo ? 1 : 5, cedo ? 1 : 15);
  } else if (!strcmp(fn, "nome")) {
    String n = a[0] | "";
    n.trim();
    if (n.isEmpty() || n.length() > 16) return erro = "Nome de 1 a 16 letras", false;
    nome = n;
    mudou();
    gravar();
  } else if (strcmp(fn, "ver")) {
    return erro = String("pet.") + fn + " não existe", false;
  }
  petJson(valor.to<JsonObject>());
  return true;
}

void iniciarPet() {
  prefs.begin("espz");
  nome = prefs.getString("petNome", "Creeper");
  xp = prefs.getUInt("petXp", 0);
  minutos = prefs.getUInt("petMin", 0);
  humor = prefs.getUChar("petHumor", 70);
}
