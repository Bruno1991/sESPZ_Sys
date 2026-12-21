// Wi-Fi (só cliente da rede de casa, nunca ponto de acesso), PIN, API HTTP e WebSocket.
// Os retornos da rede rodam na tarefa async_tcp: nada aqui mexe em tela, SD de programa ou Lua; pedidos vão para a fila.
#include <ESPAsyncWebServer.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <SD.h>
#include <WiFi.h>

#include "sistema.h"

static Preferences prefs;
static AsyncWebServer servidor(80);
static AsyncWebSocket ws("/ws");

// ---------------------------------------------------------------- PIN

char pin[7];
static uint8_t errosPin = 0;
static uint32_t bloqueadoDesde = 0;

static bool pinBloqueado() {
  if (errosPin < 5) return false;
  if (millis() - bloqueadoDesde < 60000) return true;
  errosPin = 0;
  return false;
}

static bool pinCerto(const char *p) {
  if (pinBloqueado() || !p) return false;
  if (strlen(p) == 6 && !strcmp(p, pin)) {
    errosPin = 0;
    return true;
  }
  if (++errosPin >= 5) bloqueadoDesde = millis();
  return false;
}

static bool autorizado(AsyncWebServerRequest *r) {
  const AsyncWebHeader *h = r->getHeader("X-Pin");
  return h && pinCerto(h->value().c_str());
}

// ---------------------------------------------------------------- Wi-Fi

static String ssidSalvo, senhaSalva, ssidNovo, senhaNova;
static bool tentando = false, testandoNova = false, conectado = false;
static uint32_t tentativaDesde = 0;
static int8_t resultado = 0;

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
  resultado = 0;
  tentar(s, p);
}

int8_t resultadoRede() { return resultado; }
bool redeConectada() { return WiFi.status() == WL_CONNECTED; }
String ipTexto() { return redeConectada() ? WiFi.localIP().toString() : String(""); }

void esquecerRede() {
  prefs.remove("ssid");
  prefs.remove("senha");
  ssidSalvo = senhaSalva = "";
  WiFi.disconnect();
  registrar("Wi-Fi esquecido");
}

bool pausarReconexao = false;  // a busca de redes não funciona no meio de uma tentativa

void cuidarRede() {
  bool on = WiFi.status() == WL_CONNECTED;
  if (on && !conectado) {
    tentando = false;
    if (testandoNova) {  // só guarda a rede que funcionou
      testandoNova = false;
      resultado = 1;
      ssidSalvo = ssidNovo;
      senhaSalva = senhaNova;
      prefs.putString("ssid", ssidSalvo);
      prefs.putString("senha", senhaSalva);
    }
    MDNS.end();
    if (MDNS.begin(NOME_REDE)) MDNS.addService("http", "tcp", 80);
    configTzTime("<-04>4", "a.st1.ntp.br", "pool.ntp.org");  // Rondônia, UTC-4 sem horário de verão
    registrar("Wi-Fi conectado: http://%s", WiFi.localIP().toString().c_str());
    telaMudou();
  }
  if (!on && conectado) telaMudou();
  conectado = on;
  if (on) return;
  if (tentando && millis() - tentativaDesde > 25000) {
    tentando = false;
    if (testandoNova) {
      registrar("Wi-Fi: não conectou em %s", ssidNovo.c_str());
      resultado = -1;
      WiFi.disconnect();
    }
    testandoNova = false;
  }
  if (!tentando && !pausarReconexao && ssidSalvo.length()) tentar(ssidSalvo, senhaSalva);
}

// ---------------------------------------------------------------- fila de pedidos (rede -> loop)

static QueueHandle_t fila;

void pedir(const String &json) {
  char *c = strdup(json.c_str());
  if (c && xQueueSend(fila, &c, 0) != pdTRUE) free(c);
}

static Tecla teclaDe(const char *ev) {
  if (!strcmp(ev, "gira")) return Tecla::GIRA;
  if (!strcmp(ev, "segura")) return Tecla::SEGURA;
  if (!strcmp(ev, "cursor")) return Tecla::CURSOR;
  if (!strcmp(ev, "apaga")) return Tecla::APAGA;
  if (!strcmp(ev, "enter")) return Tecla::ENTER;
  return Tecla::CLIQUE;
}

void cuidarPedidos() {
  char *c;
  while (xQueueReceive(fila, &c, 0) == pdTRUE) {
    JsonDocument j;
    if (!deserializeJson(j, c)) {
      const char *t = j["t"] | "";
      if (!strcmp(t, "tecla")) tecla(teclaDe(j["ev"] | ""), constrain(j["n"] | 0, -50, 50));
      else if (!strcmp(t, "abrir")) abrirApp(j["id"] | "");
      else if (!strcmp(t, "fechar")) fecharApp("fechado pela página");
      else if (!strcmp(t, "texto")) responderTexto(j["valor"] | "");
      else if (!strcmp(t, "apps")) listarApps();
      else if (!strcmp(t, "esquecer")) esquecerRede();
      else if (!strcmp(t, "app")) {
        String d;
        serializeJson(j["dados"], d);
        mensagemApp(d.c_str());
      } else if (!strcmp(t, "reiniciar")) {
        registrar("reiniciando a pedido da página");
        fecharApp();
        delay(300);
        ESP.restart();
      }
    }
    free(c);
  }
}

// ---------------------------------------------------------------- WebSocket

static uint32_t clientesOk[6];  // só a tarefa da rede escreve
static volatile bool telaInteira = false;  // alguém entrou: mandar o quadro mesmo sem mudança
static SemaphoreHandle_t travaEstado;
static String estadoJson = "{}";

static bool clienteOk(uint32_t id) {
  for (uint32_t c : clientesOk)
    if (c && c == id) return true;
  return false;
}

static void trocarCliente(uint32_t de, uint32_t para) {
  for (uint32_t &c : clientesOk)
    if (c == de) {
      c = para;
      return;
    }
}

template <typename F>
static void paraCadaCliente(F f) {
  for (uint32_t id : clientesOk) {
    if (!id) continue;
    AsyncWebSocketClient *c = ws.client(id);
    if (c && c->status() == WS_CONNECTED) f(c);
  }
}

static void mensagemWs(AsyncWebSocketClient *cli, const char *dados, size_t n) {
  JsonDocument j;
  if (deserializeJson(j, dados, n)) return;
  const char *t = j["t"] | "";
  if (!strcmp(t, "entrar")) {
    bool certo = pinCerto(j["pin"] | "");
    if (certo && !clienteOk(cli->id())) trocarCliente(0, cli->id());
    if (certo && clienteOk(cli->id())) {
      cli->text("{\"t\":\"entrou\",\"ok\":true}");
      enviarHistorico([cli](const char *l) {
        JsonDocument m;
        m["t"] = "log";
        m["linha"] = l;
        String s;
        serializeJson(m, s);
        cli->text(s);
      });
      xSemaphoreTake(travaEstado, portMAX_DELAY);
      String e = estadoJson;
      xSemaphoreGive(travaEstado);
      cli->text(e);
      telaInteira = true;
    } else {
      cli->text(certo ? "{\"t\":\"entrou\",\"ok\":false,\"erro\":\"cheio\"}"
                : pinBloqueado() ? "{\"t\":\"entrou\",\"ok\":false,\"erro\":\"bloqueado\"}"
                                 : "{\"t\":\"entrou\",\"ok\":false,\"erro\":\"pin\"}");
    }
    return;
  }
  if (clienteOk(cli->id())) pedir(String(dados, n));
}

static void eventoWs(AsyncWebSocket *, AsyncWebSocketClient *cli, AwsEventType tipo, void *arg, uint8_t *d, size_t n) {
  if (tipo == WS_EVT_DISCONNECT) {
    if (clienteOk(cli->id())) trocarCliente(cli->id(), 0);
  } else if (tipo == WS_EVT_DATA) {
    AwsFrameInfo *f = (AwsFrameInfo *)arg;
    if (!f->final || f->index || f->len != n || n >= 2048 || f->opcode != WS_TEXT) return;
    mensagemWs(cli, (char *)d, n);
  }
}

void enviarTelaWeb() {
  static uint8_t ultimo[1024];
  static uint32_t quando = 0;
  bool todos = telaInteira;
  const uint8_t *b = tela.getBufferPtr();
  if (!todos && (millis() - quando < 80 || !memcmp(b, ultimo, sizeof ultimo))) return;
  memcpy(ultimo, b, sizeof ultimo);
  quando = millis();
  telaInteira = false;
  paraCadaCliente([](AsyncWebSocketClient *c) {
    if (!c->queueIsFull()) c->binary(ultimo, sizeof ultimo);
  });
}

static void textoParaTodos(const String &s) {
  paraCadaCliente([&s](AsyncWebSocketClient *c) {
    if (!c->queueIsFull()) c->text(s);
  });
}

void enviarLogWeb(const char *linha) {
  if (!ws.count()) return;
  JsonDocument m;
  m["t"] = "log";
  m["linha"] = linha;
  String s;
  serializeJson(m, s);
  textoParaTodos(s);
}

void enviarAppWeb(const char *id, const String &json) {
  String s = String("{\"t\":\"app\",\"id\":\"") + id + "\",\"dados\":" + json + "}";
  textoParaTodos(s);
}

// Monta o estado no loop() (dono das listas) e manda só quando muda, ou a cada 3 s.
void enviarEstadoWeb() {
  static uint32_t quando = 0;
  JsonDocument j;
  j["t"] = "estado";
  j["versao"] = VERSAO;
  j["ip"] = ipTexto();
  j["rede"] = redeConectada() ? WiFi.SSID() : String("");
  j["rssi"] = redeConectada() ? WiFi.RSSI() : 0;
  j["sd"] = (bool)sdOk;
  j["app"] = appAberto() ? appAberto() : nullptr;
  j["versaoApps"] = versaoApps;
  String titulo, valor;
  if (textoAberto(&titulo, &valor)) {
    j["texto"]["titulo"] = titulo;
    j["texto"]["valor"] = valor;
  }
  JsonArray a = j["apps"].to<JsonArray>();
  for (int i = 0; i < nApps; i++) {
    JsonObject o = a.add<JsonObject>();
    o["id"] = apps[i].id;
    o["nome"] = apps[i].nome;
    o["descricao"] = apps[i].descricao;
    o["versao"] = apps[i].versao;
    o["web"] = apps[i].web;
  }
  String sem;  // sem a memória, que muda o tempo todo
  serializeJson(j, sem);
  j["memoria"] = ESP.getFreeHeap();
  j["memoriaMin"] = ESP.getMinFreeHeap();
  j["ligado"] = millis() / 1000;
  String s;
  serializeJson(j, s);
  static String anterior;
  bool mudou = sem != anterior;
  xSemaphoreTake(travaEstado, portMAX_DELAY);
  estadoJson = s;
  xSemaphoreGive(travaEstado);
  if (!mudou && millis() - quando < 3000) return;
  anterior = sem;
  quando = millis();
  ws.cleanupClients(6);
  textoParaTodos(s);
}

// ---------------------------------------------------------------- API HTTP

static AsyncWebServerRequest *envioDe = nullptr;  // um envio de arquivo por vez
static File envio;
static String envioCaminho;
static size_t envioTotal;
static bool envioOk;

static void receberParte(AsyncWebServerRequest *r, uint8_t *d, size_t n, size_t i, size_t total) {
  if (i == 0 && !envioDe && sdOk && autorizado(r) && r->hasParam("caminho")) {
    String c = r->getParam("caminho")->value();
    if (!caminhoGravavel(c) || total > 512 * 1024) return;
    envioCaminho = c;
    criarPastas(c);
    envio = SD.open(c + ".tmp", FILE_WRITE);
    envioDe = r;
    envioOk = envio;
    envioTotal = total;
    r->onDisconnect([r]() {
      if (envioDe == r) {
        envio.close();
        envioDe = nullptr;
      }
    });
  }
  if (envioDe == r && envioOk) envioOk = envio.write(d, n) == n;
}

static void listar(const String &pasta, JsonArray a, int nivel) {
  File d = SD.open(pasta);
  if (!d) return;
  for (File f = d.openNextFile(); f && a.size() < 200; f = d.openNextFile()) {
    String c = pasta + "/" + f.name();
    if (f.isDirectory()) {
      if (nivel < 4) listar(c, a, nivel + 1);
    } else if (!c.endsWith(".tmp")) {
      JsonObject o = a.add<JsonObject>();
      o["caminho"] = c;
      o["bytes"] = f.size();
    }
  }
}

static void json(AsyncWebServerRequest *r, int codigo, const String &s) {
  AsyncWebServerResponse *resp = r->beginResponse(codigo, "application/json", s);
  resp->addHeader("Cache-Control", "no-store");
  r->send(resp);
}

static void erro(AsyncWebServerRequest *r, int codigo, const char *msg) {
  JsonDocument j;
  j["erro"] = msg;
  String s;
  serializeJson(j, s);
  json(r, codigo, s);
}

static void montarServidor() {
  ws.onEvent(eventoWs);
  servidor.addHandler(&ws);

  servidor.on("/api/estado", HTTP_GET, [](AsyncWebServerRequest *r) {
    if (!autorizado(r)) return erro(r, 401, "PIN errado");
    xSemaphoreTake(travaEstado, portMAX_DELAY);
    String s = estadoJson;
    xSemaphoreGive(travaEstado);
    json(r, 200, s);
  });

  servidor.on("/api/arquivos", HTTP_GET, [](AsyncWebServerRequest *r) {
    if (!autorizado(r)) return erro(r, 401, "PIN errado");
    if (!sdOk) return erro(r, 503, "Sem cartão SD");
    JsonDocument j;
    JsonArray a = j.to<JsonArray>();
    listar("/apps", a, 0);
    listar("/www", a, 0);
    String s;
    serializeJson(j, s);
    json(r, 200, s);
  });

  servidor.on("/api/arquivo", HTTP_DELETE, [](AsyncWebServerRequest *r) {
    if (!autorizado(r)) return erro(r, 401, "PIN errado");
    String c = r->hasParam("caminho") ? r->getParam("caminho")->value() : "";
    if (!caminhoGravavel(c)) return erro(r, 400, "Caminho fora de /www e /apps");
    const char *aberto = appAberto();
    if (aberto && c.startsWith(String("/apps/") + aberto)) return erro(r, 409, "Feche o programa antes");
    bool ok = apagarPasta(c);
    registrar("apagar %s: %s", c.c_str(), ok ? "ok" : "falhou");
    if (c.startsWith("/apps/")) pedir("{\"t\":\"apps\"}");
    ok ? json(r, 200, "{}") : erro(r, 404, "Não apagou");
  });

  servidor.on(
      "/api/arquivo", HTTP_POST,
      [](AsyncWebServerRequest *r) {
        if (envioDe != r) return erro(r, 403, "Recusado: PIN, caminho, tamanho ou outro envio em andamento");
        envio.close();
        File f = SD.open(envioCaminho + ".tmp");
        bool ok = envioOk && f && f.size() == envioTotal;
        f.close();
        ok = ok && trocarTmp(envioCaminho);
        envioDe = nullptr;
        registrar("envio %s: %s", envioCaminho.c_str(), ok ? "ok" : "falhou");
        if (envioCaminho.startsWith("/apps/")) pedir("{\"t\":\"apps\"}");
        ok ? json(r, 200, "{}") : erro(r, 500, "Falha ao gravar no cartão");
      },
      nullptr, receberParte);

  // Ações simples por HTTP (as mesmas do WebSocket): {"t":"abrir","id":"..."} etc.
  servidor.on(
      "/api/pedido", HTTP_POST, [](AsyncWebServerRequest *r) {}, nullptr,
      [](AsyncWebServerRequest *r, uint8_t *d, size_t n, size_t i, size_t total) {
        if (i || n != total || n > 1024) return erro(r, 400, "Pedido grande demais");
        if (!autorizado(r)) return erro(r, 401, "PIN errado");
        pedir(String((char *)d, n));
        json(r, 200, "{}");
      });

  servidor.serveStatic("/apps/", SD, "/apps/").setCacheControl("no-cache");
  servidor.serveStatic("/", SD, "/www/").setDefaultFile("index.html").setCacheControl("no-cache");

  servidor.onNotFound([](AsyncWebServerRequest *r) {
    if (r->url() == "/") return r->send(503, "text/plain; charset=utf-8", "Cartão SD sem /www/index.html");
    r->send(404, "text/plain", "404");
  });
  servidor.begin();
}

// ---------------------------------------------------------------- partida

void iniciarRede() {
  fila = xQueueCreate(16, sizeof(char *));
  travaEstado = xSemaphoreCreateMutex();
  prefs.begin("espz");
  ssidSalvo = prefs.getString("ssid", "");
  senhaSalva = prefs.getString("senha", "");
  if (!ssidSalvo.length()) {  // primeira partida: aproveita a rede que o firmware de estudo (ESPINO) deixou na NVS
    Preferences antigo;
    if (antigo.begin("controle", true)) {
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
  WiFi.setSleep(false);
  String p = prefs.getString("pin", "");
  if (p.length() != 6) {  // sorteado com o rádio ligado, quando esp_random() é aleatório de verdade
    char novo[7];
    snprintf(novo, sizeof novo, "%06lu", (unsigned long)(esp_random() % 1000000));
    prefs.putString("pin", novo);
    p = novo;
  }
  strlcpy(pin, p.c_str(), sizeof pin);
  montarServidor();
  if (!ssidSalvo.length()) abrirRedes();
}
