// Wi-Fi (só cliente da rede de casa, nunca ponto de acesso), página embutida e WebSocket.
// Os retornos do servidor rodam na tarefa async_tcp: aqui eles só põem mensagens na fila das sessões.
#include <ESPAsyncWebServer.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <WiFi.h>

#include "sistema.h"
#include "web_embutida.h"  // gerado por ferramentas/embutir_web.py a partir de web/

static Preferences prefs;
static AsyncWebServer servidor(80);
static AsyncWebSocket ws("/ws");

// ---------------------------------------------------------------- Wi-Fi

static String ssidSalvo, senhaSalva, ssidNovo, senhaNova;
static bool tentando = false, testandoNova = false, conectado = false, buscando = false;
static bool pausada = false;  // uma ferramenta (ESPZcrack) está usando o Wi-Fi
static uint32_t tentativaDesde = 0;

// Enquanto pausada, a rede não encosta no Wi-Fi: quem manda é a ferramenta. Ao voltar, zera o estado e deixa a
// reconexão normal religar a rede de casa.
void redePausar(bool p) {
  if (p == pausada) return;
  pausada = p;
  if (p) {
    tentando = testandoNova = buscando = conectado = false;
  } else {
    registrar("Wi-Fi: ferramenta liberou a rede");
    estadoMudou();
  }
}
bool redePausada() { return pausada; }

static void tentar(const String &s, const String &p) {
  WiFi.disconnect();
  // Sem esperar a queda, a conexão antiga passaria por sucesso da rede nova.
  for (int i = 0; i < 100 && WiFi.status() == WL_CONNECTED; i++) delay(10);
  WiFi.begin(s.c_str(), p.c_str());
  tentando = true;
  tentativaDesde = millis();
}

void testarRede(const String &s, const String &p) {
  ssidNovo = s;
  senhaNova = p;
  testandoNova = true;
  conectado = false;
  registrar("Wi-Fi: tentando %s", s.c_str());
  tentar(s, p);
}

bool redeConectada() { return WiFi.status() == WL_CONNECTED; }
String ipTexto() { return redeConectada() ? WiFi.localIP().toString() : String(""); }
String nomeRede() { return redeConectada() ? WiFi.SSID() : String(""); }
int rssiRede() { return redeConectada() ? WiFi.RSSI() : 0; }

void esquecerRede() {
  prefs.remove("ssid");
  prefs.remove("senha");
  Preferences antigo;  // a rede que o firmware de estudo (ESPINO) deixou
  if (antigo.begin("controle")) {
    antigo.clear();
    antigo.end();
  }
  ssidSalvo = senhaSalva = "";
  testandoNova = tentando = false;
  WiFi.disconnect();
  registrar("Wi-Fi esquecido");
  estadoMudou();
}

bool buscarRedes() {
  if (pausada) return false;       // a ferramenta de rede está usando o Wi-Fi
  if (testandoNova) return false;  // interromper o teste deixaria a rede nova sem resultado
  if (buscando) return true;
  if (tentando) {  // a busca não funciona no meio de uma tentativa de reconexão
    WiFi.disconnect();
    tentando = false;
  }
  buscando = WiFi.scanNetworks(true) == WIFI_SCAN_RUNNING;
  if (!buscando) {  // não começou: responde já, senão o app fica esperando
    WiFi.scanDelete();
    JsonDocument j;
    j["redes"].to<JsonArray>();
    j["erro"] = "A busca não começou; tente de novo";
    evento("sistema", "redes", j);
  }
  return true;
}

static void cuidarBusca() {
  int n = WiFi.scanComplete();
  if (n == WIFI_SCAN_RUNNING) return;
  buscando = false;
  JsonDocument j;
  JsonArray a = j["redes"].to<JsonArray>();
  if (n < 0) {
    j["erro"] = "Falha na varredura; tente de novo";
    WiFi.scanDelete();
    evento("sistema", "redes", j);
    return;
  }
  for (int i = 0; i < n && a.size() < 30; i++) {
    String s = WiFi.SSID(i);
    if (s.isEmpty()) continue;
    bool repetida = false;
    for (JsonObject o : a) repetida |= s == (o["ssid"] | "");
    if (repetida) continue;  // a lista vem do sinal mais forte para o mais fraco
    JsonObject o = a.add<JsonObject>();
    o["ssid"] = s;
    o["rssi"] = WiFi.RSSI(i);
    o["aberta"] = WiFi.encryptionType(i) == WIFI_AUTH_OPEN;
  }
  WiFi.scanDelete();
  evento("sistema", "redes", j);
}

void cuidarRede() {
  static uint32_t ultimaLimpeza = 0;
  if (millis() - ultimaLimpeza >= 2000) {
    ultimaLimpeza = millis();
    ws.cleanupClients();
  }
  if (pausada) return;  // a ferramenta cuida do Wi-Fi
  if (buscando) cuidarBusca();
  bool on = WiFi.status() == WL_CONNECTED;
  if (on && !conectado) {
    tentando = false;
    if (testandoNova) {  // só guarda a rede que funcionou
      testandoNova = false;
      ssidSalvo = ssidNovo;
      senhaSalva = senhaNova;
      prefs.putString("ssid", ssidSalvo);
      prefs.putString("senha", senhaSalva);
    }
    MDNS.end();
    if (MDNS.begin(NOME_REDE)) MDNS.addService("http", "tcp", 80);
    registrar("Wi-Fi conectado: http://%s", WiFi.localIP().toString().c_str());
    JsonDocument j;
    j["ok"] = true;
    j["ip"] = ipTexto();
    evento("sistema", "wifi", j);
    estadoMudou();
  }
  if (!on && conectado) {
    registrar("Wi-Fi caiu");
    estadoMudou();
  }
  conectado = on;
  if (on || buscando) return;
  if (tentando && millis() - tentativaDesde > WIFI_TESTE_MS) {
    tentando = false;
    if (testandoNova) {
      testandoNova = false;
      registrar("Wi-Fi: não conectou em %s", ssidNovo.c_str());
      WiFi.disconnect();
      JsonDocument j;
      j["ok"] = false;
      evento("sistema", "wifi", j);
    }
  }
  static uint32_t ultima = 0;  // sem rede salva por perto, tenta de novo de tempos em tempos
  if (!tentando && ssidSalvo.length() && millis() - ultima > WIFI_RECONECTAR_MS) {
    ultima = millis();
    tentar(ssidSalvo, senhaSalva);
  }
}

// ---------------------------------------------------------------- WebSocket

// Mensagem que veio em vários quadros: remonta num buffer por vez (um remetente grande por vez basta).
static uint32_t montandoDe = 0;
static String montando;

static void eventoWs(AsyncWebSocket *, AsyncWebSocketClient *cli, AwsEventType tipo, void *arg, uint8_t *d, size_t n) {
  uint32_t id = cli->id();
  if (tipo == WS_EVT_CONNECT) {
    abriu(id);
  } else if (tipo == WS_EVT_DISCONNECT) {
    if (montandoDe == id) {
      montandoDe = 0;
      montando = "";
    }
    fechou(id);
  } else if (tipo == WS_EVT_DATA) {
    AwsFrameInfo *f = (AwsFrameInfo *)arg;
    if (f->opcode != WS_TEXT && f->opcode != WS_CONTINUATION) return;
    if (f->final && f->index == 0 && f->len == n && f->num == 0) return chegou(id, (char *)d, n);
    // Pedaços: começa no primeiro, junta, entrega no último.
    if (f->index == 0 && f->num == 0) {
      montandoDe = id;
      montando = "";
    }
    if (montandoDe != id) return;
    if (montando.length() + n > MAX_MENSAGEM) {
      montandoDe = 0;
      return;
    }
    montando.concat((char *)d, n);
    if (f->final && f->index + n == f->len) {
      montandoDe = 0;
      chegou(id, montando.c_str(), montando.length());
      montando = "";
    }
  }
}

// Busca e envio sob a trava da biblioteca: o cliente pode sumir na tarefa async_tcp a qualquer momento.
void wsEnviar(uint32_t id, const String &s) {
  if (ws.availableForWrite(id)) ws.text(id, s);
}
void wsFechar(uint32_t id) { ws.close(id); }
bool wsExiste(uint32_t id) { return ws.hasClient(id); }

// ---------------------------------------------------------------- página embutida

static void montarServidor() {
  ws.onEvent(eventoWs);
  // Página de outro site no navegador do dono não abre o WebSocket do aparelho.
  ws.handleHandshake([](AsyncWebServerRequest *r) {
    const AsyncWebHeader *o = r->getHeader("Origin");
    if (!o) return true;  // app Android e ferramentas não mandam Origin
    // Lista fixa, não o Host do pedido: com DNS rebinding um site de fora manda Host e Origin dele mesmo.
    String origem = o->value();
    return origem == "http://" NOME_REDE ".local" || origem == "http://" + WiFi.localIP().toString();
  });
  servidor.addHandler(&ws);
  for (const ArquivoWeb &a : ARQUIVOS_WEB) {
    servidor.on(a.caminho, HTTP_GET, [&a](AsyncWebServerRequest *r) {
      AsyncWebServerResponse *resp = r->beginResponse(200, a.tipo, a.dados, a.tamanho);
      resp->addHeader("Content-Encoding", "gzip");
      resp->addHeader("Cache-Control", "no-cache");
      r->send(resp);
    });
  }
  servidor.onNotFound([](AsyncWebServerRequest *r) { r->send(404, "text/plain", "404"); });
  servidor.begin();
}

// ---------------------------------------------------------------- partida

void iniciarRede() {
  prefs.begin("espz");
  ssidSalvo = prefs.getString("ssid", "");
  senhaSalva = prefs.getString("senha", "");
  if (!prefs.getBool("migrado", false)) {  // uma vez: aproveita a rede que o ESPINO deixou na NVS
    prefs.putBool("migrado", true);
    Preferences antigo;
    if (!ssidSalvo.length() && antigo.begin("controle", true)) {
      ssidSalvo = antigo.getString("ssid", "");
      senhaSalva = antigo.getString("senha", "");
      antigo.end();
      if (ssidSalvo.length()) {
        prefs.putString("ssid", ssidSalvo);
        prefs.putString("senha", senhaSalva);
      }
    }
  }
  WiFi.persistent(false);
  WiFi.setHostname(NOME_REDE);
  WiFi.mode(WIFI_STA);
  // Com Bluetooth ligado o Wi-Fi precisa do modem sleep (a antena é dividida entre os dois).
  WiFi.setSleep(true);
  configTzTime("<-04>4", "a.st1.ntp.br", "pool.ntp.org");  // Rondônia, UTC-4 sem horário de verão
  montarServidor();
  if (ssidSalvo.length()) tentar(ssidSalvo, senhaSalva);
  else registrar("Sem Wi-Fi salvo: configure pelo app (Bluetooth) ou pela serial");
}
