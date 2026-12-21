// Ferramentas de avaliação que rodam no ESP, mas são comandadas e abastecidas pelo app: nada de ferramenta fica
// fixo no firmware. O firmware traz só os "motores" genéricos (aqui: Wi-Fi); o alvo, a lista de senhas e o
// catálogo moram no telefone e chegam em tempo real. Primeira categoria: Rede Wi-Fi.
//
// Teste de senha (dicionário): avalia a força da senha de uma rede que o dono escolhe, tentando conectar com cada
// senha que o telefone manda. É estudo da própria rede. Enquanto roda, o ESP sai do Wi-Fi de casa, então o
// controle é pelo Bluetooth; a página da rede cai e volta quando o teste termina.
#include <WiFi.h>

#include <vector>

#include "sistema.h"

// ---------------------------------------------------------------- estado

enum class Fase : uint8_t { OCIOSO, VARRENDO, TESTANDO };
static Fase fase = Fase::OCIOSO;

// Alvo do teste
static String alvoSsid;
static uint8_t alvoBssid[6];
static bool temBssid = false;
static int alvoCanal = 0;

// Fila de senhas (abastecida em lotes pelo telefone) e contadores
static std::vector<String> fila;
static bool fimDaLista = false;      // o telefone avisou que mandou a última senha
static uint32_t testadas = 0, puladas = 0;
static String atual;                 // senha em teste agora (vazio = entre tentativas)
static uint32_t tentouDesde = 0;
static bool achou = false;
static String senhaBoa;
static uint32_t ultimoProgresso = 0;

void redePausar(bool p);  // rede.cpp: enquanto pausada, o Wi-Fi é só da ferramenta

bool ferramentasOcupado() { return fase != Fase::OCIOSO; }

static void progresso(bool rodando) {
  JsonDocument j;
  j["testadas"] = testadas;
  j["puladas"] = puladas;
  j["fila"] = fila.size();
  j["atual"] = atual;        // só no evento, nunca no histórico: senha não vai para o log
  j["rodando"] = rodando;
  evento("ferramentas", "progresso", j);
}

static void terminar() {
  WiFi.disconnect(true, false);
  fila.clear();
  atual = "";
  fase = Fase::OCIOSO;
  redePausar(false);  // a rede volta a cuidar do Wi-Fi de casa
}

static void resultado() {
  JsonDocument j;
  j["achou"] = achou;
  if (achou) j["senha"] = senhaBoa;
  j["testadas"] = testadas;
  j["puladas"] = puladas;
  evento("ferramentas", "resultado", j);
  registrar("Teste de senha Wi-Fi: %s (%lu testadas)", achou ? "senha encontrada" : "nenhuma senha serviu",
            (unsigned long)testadas);
  terminar();
}

// Chamado quando ninguém está mais conectado: nada de teste rodando sem ninguém olhando.
void pararFerramentas() {
  if (fase == Fase::OCIOSO) return;
  if (fase == Fase::VARRENDO) WiFi.scanDelete();
  registrar("Ferramenta interrompida");
  terminar();
}

// ---------------------------------------------------------------- varredura (recon)

static const char *segTexto(wifi_auth_mode_t m) {
  switch (m) {
    case WIFI_AUTH_OPEN: return "aberta";
    case WIFI_AUTH_WEP: return "WEP";
    case WIFI_AUTH_WPA_PSK: return "WPA";
    case WIFI_AUTH_WPA2_PSK: return "WPA2";
    case WIFI_AUTH_WPA_WPA2_PSK: return "WPA/WPA2";
    case WIFI_AUTH_WPA2_ENTERPRISE: return "WPA2-Enterprise";
    case WIFI_AUTH_WPA3_PSK: return "WPA3";
    case WIFI_AUTH_WPA2_WPA3_PSK: return "WPA2/WPA3";
    default: return "?";
  }
}

static void bssidTexto(const uint8_t *b, char *fora) {
  snprintf(fora, 18, "%02X:%02X:%02X:%02X:%02X:%02X", b[0], b[1], b[2], b[3], b[4], b[5]);
}

static void mandarVarredura() {
  int n = WiFi.scanComplete();
  JsonDocument j;
  JsonArray a = j["redes"].to<JsonArray>();
  for (int i = 0; i < n && a.size() < 40; i++) {
    JsonObject o = a.add<JsonObject>();
    String s = WiFi.SSID(i);
    o["ssid"] = s;
    o["oculta"] = s.isEmpty();
    char bt[18];
    bssidTexto(WiFi.BSSID(i), bt);
    o["bssid"] = bt;
    o["canal"] = WiFi.channel(i);
    o["rssi"] = WiFi.RSSI(i);
    o["seguranca"] = segTexto(WiFi.encryptionType(i));
  }
  WiFi.scanDelete();
  evento("ferramentas", "wifi_redes", j);
}

// ---------------------------------------------------------------- chamadas

static bool parseBssid(const char *s, uint8_t *fora) {
  int v[6];
  if (sscanf(s, "%x:%x:%x:%x:%x:%x", &v[0], &v[1], &v[2], &v[3], &v[4], &v[5]) != 6) return false;
  for (int i = 0; i < 6; i++) fora[i] = (uint8_t)v[i];
  return true;
}

bool chamarFerramentas(const char *fn, Args a, JsonVariant valor, String &erro) {
  if (!strcmp(fn, "motores")) {
    JsonArray m = valor.to<JsonArray>();
    m.add("wifi_scan");
    m.add("wifi_senha");
    return true;
  }
  if (!strcmp(fn, "wifi_scan")) {
    if (fase != Fase::OCIOSO) return erro = "A ferramenta de rede já está em uso", false;
    redePausar(true);
    fase = Fase::VARRENDO;
    if (WiFi.scanNetworks(true, true) != WIFI_SCAN_RUNNING) {  // async, mostra ocultas
      fase = Fase::OCIOSO;
      redePausar(false);
      return erro = "A varredura não começou; tente de novo", false;
    }
    valor["ok"] = true;
    return true;
  }
  if (!strcmp(fn, "wifi_iniciar")) {
    if (fase != Fase::OCIOSO) return erro = "A ferramenta de rede já está em uso", false;
    const char *ssid = a[0] | "";
    if (!ssid[0] || strlen(ssid) > 32) return erro = "Rede inválida", false;
    const char *bssid = a[1] | "";
    temBssid = bssid[0] && parseBssid(bssid, alvoBssid);
    alvoCanal = a[2] | 0;
    if (alvoCanal < 0 || alvoCanal > 14) alvoCanal = 0;
    alvoSsid = ssid;
    fila.clear();
    fimDaLista = false;
    testadas = puladas = 0;
    atual = "";
    achou = false;
    senhaBoa = "";
    redePausar(true);
    fase = Fase::TESTANDO;
    registrar("Teste de senha Wi-Fi iniciado em %s", ssid);
    progresso(true);
    valor["ok"] = true;
    return true;
  }
  if (!strcmp(fn, "wifi_lote")) {
    if (fase != Fase::TESTANDO) return erro = "Nenhum teste em andamento", false;
    JsonArrayConst senhas = a[0].as<JsonArrayConst>();
    uint32_t aceitas = 0;
    for (JsonVariantConst v : senhas) {
      if (fila.size() >= FILA_SENHAS_MAX) break;
      const char *p = v.as<const char *>();
      if (!p) continue;
      fila.push_back(p);
      aceitas++;
    }
    if (a[1] | false) fimDaLista = true;
    valor["aceitas"] = aceitas;
    valor["fila"] = fila.size();
    valor["max"] = FILA_SENHAS_MAX;
    return true;
  }
  if (!strcmp(fn, "wifi_parar")) {
    if (fase == Fase::OCIOSO) return erro = "Nada para parar", false;
    registrar("Teste de senha Wi-Fi parado");
    terminar();
    valor["ok"] = true;
    return true;
  }
  return erro = String("ferramentas.") + fn + " não existe", false;
}

// ---------------------------------------------------------------- laço

static void cuidarTeste() {
  if (atual.length()) {  // uma senha está sendo testada
    wl_status_t st = (wl_status_t)WiFi.status();
    if (st == WL_CONNECTED) {
      testadas++;
      achou = true;
      senhaBoa = atual;
      atual = "";
      return resultado();
    }
    bool falhou = st == WL_CONNECT_FAILED || st == WL_NO_SSID_AVAIL;
    if (falhou || millis() - tentouDesde > SENHA_TENTATIVA_MS) {
      testadas++;
      atual = "";
      WiFi.disconnect(true, false);
    }
    return;
  }
  // entre tentativas: pega a próxima senha
  if (fila.empty()) {
    if (fimDaLista) { achou = false; return resultado(); }
    if (millis() - ultimoProgresso > 1000) { ultimoProgresso = millis(); progresso(true); }
    return;  // esperando o telefone mandar mais
  }
  String s = fila.front();
  fila.erase(fila.begin());
  if (s.length() < 8 || s.length() > 63) { puladas++; return; }  // fora do tamanho WPA/WPA2
  atual = s;
  tentouDesde = millis();
  if (temBssid) WiFi.begin(alvoSsid.c_str(), atual.c_str(), alvoCanal, alvoBssid);
  else WiFi.begin(alvoSsid.c_str(), atual.c_str());
  if (millis() - ultimoProgresso > 1000) { ultimoProgresso = millis(); progresso(true); }
}

void cuidarFerramentas() {
  if (fase == Fase::VARRENDO) {
    if (WiFi.scanComplete() == WIFI_SCAN_RUNNING) return;
    mandarVarredura();
    fase = Fase::OCIOSO;
    redePausar(false);
  } else if (fase == Fase::TESTANDO) {
    cuidarTeste();
  }
}

void iniciarFerramentas() {}
