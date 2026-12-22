// Sessões: quem está conectado (WebSocket ou Bluetooth), quem já entrou com o PIN, as chamadas aos módulos e os
// eventos. Tudo aqui roda no loop(); as outras tarefas só põem mensagens na fila.
#include <Preferences.h>
#include <WiFi.h>
#include <esp_system.h>
#include <mbedtls/sha256.h>

#include <atomic>

#include "sistema.h"

static Preferences prefs;

// ---------------------------------------------------------------- fila (qualquer tarefa -> loop)

enum class Tipo : uint8_t { MENSAGEM, ABRIU, FECHOU };
struct Item {
  uint32_t canal;
  Tipo tipo;
  char *txt;  // só em MENSAGEM; o loop libera
  size_t n;
};
static QueueHandle_t fila;     // mensagens
static QueueHandle_t filaCon;  // abriu/fechou: fila à parte, que mensagens não enchem
// Bytes de mensagens esperando na fila: quem manda rápido demais (ou sem PIN) não esgota a memória.
static std::atomic<size_t> naFila{0};

void chegou(uint32_t canal, const char *txt, size_t n) {
  if (!n || n > MAX_MENSAGEM || naFila + n > FILA_MAX_BYTES) return;
  char *c = (char *)malloc(n + 1);
  if (!c) return;
  memcpy(c, txt, n);
  c[n] = 0;
  naFila += n;
  Item it{canal, Tipo::MENSAGEM, c, n};
  if (xQueueSend(fila, &it, 0) != pdTRUE) {
    naFila -= n;
    free(c);
  }
}
// Espera curta: as tarefas de rede e do NimBLE têm watchdog. Se um "fechou" se perder mesmo assim, o loop
// percebe a conexão sumida sozinho (conferirConexoes).
void abriu(uint32_t canal) {
  Item it{canal, Tipo::ABRIU, nullptr, 0};
  xQueueSend(filaCon, &it, pdMS_TO_TICKS(200));
}
void fechou(uint32_t canal) {
  Item it{canal, Tipo::FECHOU, nullptr, 0};
  xQueueSend(filaCon, &it, pdMS_TO_TICKS(200));
}

// ---------------------------------------------------------------- PIN (hash SHA-256 com salt na NVS)

static uint8_t pinSalt[16];
static uint8_t pinHash[32];
static bool pinDefinido = false;
static uint8_t errosPin = 0;
static uint32_t bloqueadoDesde = 0;

bool temPin() { return pinDefinido; }

static bool pinBloqueado() {
  if (errosPin < PIN_ERROS_MAX) return false;
  if (millis() - bloqueadoDesde < PIN_BLOQUEIO_MS) return true;
  errosPin = 0;
  return false;
}

static bool pinValido(const char *p) {
  if (!p || strlen(p) != 6) return false;
  for (int i = 0; i < 6; i++)
    if (!isdigit((unsigned char)p[i])) return false;
  return true;
}

static int hexValor(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

static bool hexParaBytes(const char *hex, uint8_t *fora, size_t nBytes) {
  if (!hex || strlen(hex) != nBytes * 2) return false;
  for (size_t i = 0; i < nBytes; i++) {
    int hi = hexValor(hex[i * 2]), lo = hexValor(hex[i * 2 + 1]);
    if (hi < 0 || lo < 0) return false;
    fora[i] = (uint8_t)((hi << 4) | lo);
  }
  return true;
}

static void calcularPinHash(const uint8_t *salt, const char *p, uint8_t *foraHash) {
  mbedtls_sha256_context ctx;
  mbedtls_sha256_init(&ctx);
  mbedtls_sha256_starts_ret(&ctx, 0);
  mbedtls_sha256_update_ret(&ctx, salt, 16);
  mbedtls_sha256_update_ret(&ctx, (const uint8_t *)p, 6);
  mbedtls_sha256_finish_ret(&ctx, foraHash);
  mbedtls_sha256_free(&ctx);
}

static bool pinCerto(const char *p) {
  if (pinBloqueado() || !pinDefinido || !pinValido(p)) return false;
  uint8_t cand[32];
  calcularPinHash(pinSalt, p, cand);
  // compara todos os bytes em tempo constante
  uint8_t dif = 0;
  for (int i = 0; i < 32; i++) dif |= cand[i] ^ pinHash[i];
  if (!dif) {
    errosPin = 0;
    return true;
  }
  if (++errosPin >= PIN_ERROS_MAX) bloqueadoDesde = millis();
  return false;
}

static void gravarPin(const char *p) {
  esp_fill_random(pinSalt, sizeof pinSalt);
  calcularPinHash(pinSalt, p, pinHash);
  pinDefinido = true;
  char saltHex[33], hashHex[65];
  bytesParaHex(pinSalt, sizeof pinSalt, saltHex);
  bytesParaHex(pinHash, sizeof pinHash, hashHex);
  prefs.putString("pinSalt", saltHex);
  prefs.putString("pinHash", hashHex);
  prefs.putBool("pinDono", true);
  prefs.remove("pin");
}

static void derrubarTodos(uint32_t exceto);

void apagarPin() {
  memset(pinSalt, 0, sizeof pinSalt);
  memset(pinHash, 0, sizeof pinHash);
  pinDefinido = false;
  prefs.remove("pin");
  prefs.remove("pinSalt");
  prefs.remove("pinHash");
  derrubarTodos(0);  // quem entrou com o PIN antigo sai
  registrar("PIN apagado: o próximo a conectar cria um novo");
}

// ---------------------------------------------------------------- conexões

struct Sessao {
  uint32_t canal;  // 0 = livre
  bool entrou;
  uint32_t desde;          // millis() da conexão: quem não entra em ENTRAR_MS é derrubado
  uint32_t ultimoContato;  // millis() da última mensagem válida (timeout da serial)
};
// sessoes[0] é sempre do Bluetooth e sessoes[1] sempre da USB (serial): a rede não toma essas vagas. As outras são
// da rede, com folga para quem ainda não entrou.
static const int SESSOES_RESERVADAS = 3;  // Bluetooth[0] + serial[1] + 1 de folga, além das MAX_CONEXOES da rede
static Sessao sessoes[MAX_CONEXOES + SESSOES_RESERVADAS];
static bool mandarEstado = false;
static uint32_t canalAtual = 0;  // quem fez a chamada em andamento

static Sessao *achar(uint32_t canal) {
  for (Sessao &s : sessoes)
    if (s.canal == canal) return &s;
  return nullptr;
}

int conectados() {
  int n = 0;
  for (Sessao &s : sessoes) n += s.entrou;
  return n;
}

static void enviar(uint32_t canal, const String &s) {
  if (canal == CANAL_BLE) bleEnviar(s);
  else if (canal == CANAL_SERIAL) {  // uma mensagem JSON por linha; o servidor do PC separa pelo '{' inicial
    Serial.print(s);
    Serial.print('\n');
  } else wsEnviar(canal, s);
}

static void enviarJson(uint32_t canal, JsonDocument &j) {
  String s;
  serializeJson(j, s);
  enviar(canal, s);
}

static void paraTodos(const String &s) {
  for (Sessao &x : sessoes)
    if (x.entrou) enviar(x.canal, s);
}

static void montarEvento(String &s, const char *mod, const char *nome, JsonVariantConst dados) {
  JsonDocument j;
  j["t"] = "evento";
  j["mod"] = mod;
  j["nome"] = nome;
  j["dados"] = dados;
  serializeJson(j, s);
}

void evento(const char *mod, const char *nome, JsonVariantConst dados) {
  String s;
  montarEvento(s, mod, nome, dados);
  paraTodos(s);
}

void eventoCanal(uint32_t canal, const char *mod, const char *nome, JsonVariantConst dados) {
  String s;
  montarEvento(s, mod, nome, dados);
  enviar(canal, s);
}

void estadoMudou() { mandarEstado = true; }

static void infoSistema(JsonVariant v) {
  v["versao"] = VERSAO;
  v["ip"] = ipTexto();
  v["rede"] = nomeRede();
  v["rssi"] = rssiRede();
  v["wifi"] = redeConectada();
  v["ble"] = bleConectado();
  v["memoria"] = ESP.getFreeHeap();
  v["memoriaMin"] = ESP.getMinFreeHeap();
  v["ligado"] = millis() / 1000;
  v["conectados"] = conectados();
  int mv = bateriaMv();
  if (mv >= 0) v["bateria"] = mv;
  else v["bateria"] = nullptr;
  JsonArray m = v["modulos"].to<JsonArray>();
  m.add("sistema");
  listarModulos(m);  // as ferramentas vêm da tabela da suíte
}

static void enviarEstado(uint32_t canal) {
  JsonDocument j;
  j["t"] = "estado";
  infoSistema(j.as<JsonVariant>());
  if (canal) return enviarJson(canal, j);
  String s;
  serializeJson(j, s);
  paraTodos(s);
}

// Todo mundo saiu: nada fica ligado sem alguém olhando.
static void ninguemMais() {
  soltarPinos();
  // A captura segue sozinha mesmo sem ninguém olhando (o PS_NONE pode ter derrubado o BLE); ela guarda o resultado e
  // o reentrega quando o app reconectar. Só a varredura (rápida) é interrompida.
  if (!crackCapturando()) pararCrack();
}

static void entrou(Sessao &s) {
  s.entrou = true;
  s.ultimoContato = millis();
  enviar(s.canal, "{\"t\":\"entrou\",\"ok\":true}");
  JsonDocument hist;
  hist["t"] = "historico";
  JsonArray linhas = hist["linhas"].to<JsonArray>();
  // Quebra o histórico em pedaços que caibam numa mensagem: abaixo de MAX_MENSAGEM (8192), com folga para o envelope.
  const size_t HISTORICO_PEDACO = 7500;
  enviarHistorico([&](const char *l) {
    linhas.add(l);
    if (linhas.size() > 1 && measureJson(hist) >= HISTORICO_PEDACO) {
      linhas.remove(linhas.size() - 1);
      enviarJson(s.canal, hist);
      hist.clear();
      hist["t"] = "historico";
      linhas = hist["linhas"].to<JsonArray>();
      linhas.add(l);
    }
  });
  if (linhas.size() > 0) enviarJson(s.canal, hist);
  enviarEstado(s.canal);
  registrar("entrou: %s", s.canal == CANAL_BLE ? "Bluetooth" : s.canal == CANAL_SERIAL ? "USB" : "rede");
  estadoMudou();
  crackReenviar(s.canal);  // se uma captura terminou enquanto o BLE estava caído, reentrega o resultado só para este canal
}

static void fecharCanal(uint32_t canal) {
  if (canal == CANAL_BLE) bleFechar();
  else if (canal == CANAL_SERIAL) { /* a serial não fecha: o PC manda {"t":"sair"} ao desconectar ou expira por timeout */ }
  else wsFechar(canal);
}

static void sair(Sessao &s) {
  bool estava = s.entrou;
  uint32_t canal = s.canal;
  s = {0, false, 0, 0};
  if (!estava) return;
  registrar("saiu: %s", canal == CANAL_BLE ? "Bluetooth" : canal == CANAL_SERIAL ? "USB" : "rede");
  if (!conectados()) ninguemMais();
  estadoMudou();
}

static void derrubarTodos(uint32_t exceto) {
  for (Sessao &s : sessoes)
    if (s.canal && s.canal != exceto) {
      fecharCanal(s.canal);
      sair(s);
    }
}

// Vaga para uma conexão nova. Rede cheia: sai quem está há mais tempo sem entrar.
static Sessao *vaga(uint32_t canal) {
  if (canal == CANAL_BLE) {
    if (sessoes[0].canal) sair(sessoes[0]);
    return &sessoes[0];
  }
  if (canal == CANAL_SERIAL) {
    if (sessoes[1].canal) sair(sessoes[1]);
    return &sessoes[1];
  }
  Sessao *velha = nullptr;
  for (size_t i = 2; i < sizeof sessoes / sizeof sessoes[0]; i++) {
    Sessao &s = sessoes[i];
    if (!s.canal) return &s;
    if (!s.entrou && (!velha || millis() - s.desde > millis() - velha->desde)) velha = &s;
  }
  if (!velha) return nullptr;
  fecharCanal(velha->canal);
  sair(*velha);
  return velha;
}

static void recusar(uint32_t canal, const char *erro) {
  enviar(canal, String("{\"t\":\"entrou\",\"ok\":false,\"erro\":\"") + erro + "\"}");
}

// ---------------------------------------------------------------- módulo sistema

static bool chamarSistema(const char *fn, Args a, JsonVariant valor, String &erro) {
  if (!strcmp(fn, "info")) {
    infoSistema(valor.to<JsonObject>());
  } else if (!strcmp(fn, "catalogo")) {
    catalogoFerramentas(valor);
  } else if (!strcmp(fn, "redes")) {
    if (redePausada()) return erro = "A ferramenta de rede está usando o Wi-Fi", false;
    if (!buscarRedes()) return erro = "Espere o teste da rede nova terminar", false;
  } else if (!strcmp(fn, "wifi")) {
    if (redePausada()) return erro = "A ferramenta de rede está usando o Wi-Fi", false;
    const char *ssid = a[0] | "";
    const char *senha = a[1] | "";
    if (!ssid[0] || strlen(ssid) > 32 || strlen(senha) > 63) return erro = "Nome ou senha inválidos", false;
    testarRede(ssid, senha);
  } else if (!strcmp(fn, "esquecer_wifi")) {
    if (redePausada()) return erro = "A ferramenta de rede está usando o Wi-Fi", false;
    esquecerRede();
  } else if (!strcmp(fn, "trocar_pin")) {
    if (!pinCerto(a[0] | "")) return erro = "PIN atual errado", false;
    if (!pinValido(a[1] | "")) return erro = "O PIN novo precisa de 6 números", false;
    gravarPin(a[1] | "");
    derrubarTodos(canalAtual);  // os outros entraram com o PIN antigo
    registrar("PIN trocado");
  } else if (!strcmp(fn, "reiniciar")) {
    registrar("reiniciando a pedido do app");
    xTaskCreate([](void *) {
      vTaskDelay(pdMS_TO_TICKS(500));
      ESP.restart();
    }, "reiniciar", 2048, nullptr, 1, nullptr);
  } else {
    return erro = String("sistema.") + fn + " não existe", false;
  }
  return true;
}

// ---------------------------------------------------------------- mensagens

static void chamar(uint32_t canal, JsonDocument &j) {
  const char *mod = j["mod"] | "";
  const char *fn = j["fn"] | "";
  Args a = j["args"].as<JsonArrayConst>();
  JsonDocument r;
  r["t"] = "resposta";
  r["id"] = j["id"];
  String erro;
  JsonVariant valor = r["valor"].to<JsonVariant>();
  bool ok;
  canalAtual = canal;
  if (!strcmp(mod, "sistema")) {
    ok = chamarSistema(fn, a, valor, erro);
  } else {
    bool achou;
    ok = chamarFerramenta(mod, fn, a, valor, erro, achou);  // procura o mod na tabela da suíte
    if (!achou) ok = false, erro = String("módulo ") + mod + " não existe";
  }
  if (erro.isEmpty() && !ok) erro = "falhou";
  r["ok"] = ok;
  if (ok) {
    if (valor.isUnbound() || valor.isNull()) r["valor"] = nullptr;
  } else {
    r.remove("valor");
    r["erro"] = erro;
  }
  enviarJson(canal, r);
}

static void mensagem(uint32_t canal, const char *txt) {
  Sessao *s = achar(canal);
  // A serial não tem "abriu": registra a sessão sozinha na primeira mensagem que chega pela USB.
  if (!s && canal == CANAL_SERIAL) {
    s = vaga(CANAL_SERIAL);
    if (s) {
      uint32_t agora = millis();
      *s = {CANAL_SERIAL, false, agora, agora};
    }
  }
  if (!s) return;
  JsonDocument j;
  if (deserializeJson(j, txt)) return;
  s->ultimoContato = millis();
  const char *t = j["t"] | "";
  if (!strcmp(t, "ping")) {
    if (s->entrou) enviar(canal, "{\"t\":\"pong\"}");
    return;
  }
  // O cliente avisa que saiu (o PC manda ao desconectar o navegador): derruba a sessão em qualquer transporte.
  if (!strcmp(t, "sair")) {
    fecharCanal(canal);
    sair(*s);
    return;
  }
  if (s->entrou) {
    if (!strcmp(t, "chamar")) chamar(canal, j);
    return;
  }
  if (!strcmp(t, "entrar")) {
    if (!temPin()) return recusar(canal, "sem_pin");
    if (conectados() >= MAX_CONEXOES) return recusar(canal, "cheio");
    if (pinBloqueado()) return recusar(canal, "bloqueado");
    // PIN vazio (app sem PIN guardado) ou fora do formato: recusa sem contar como tentativa
    if (!pinValido(j["pin"] | "")) return recusar(canal, "pin");
    if (!pinCerto(j["pin"] | "")) return recusar(canal, pinBloqueado() ? "bloqueado" : "pin");
    entrou(*s);
  } else if (!strcmp(t, "criar_pin")) {
    if (temPin()) return recusar(canal, "pin");
    if (!pinValido(j["pin"] | "")) return recusar(canal, "pin");
    gravarPin(j["pin"] | "");
    registrar("PIN criado pelo dono");
    entrou(*s);
  }
}

// Conexão que não entra segura a vaga (e no Bluetooth, a única conexão): derruba. Conexão que sumiu sem o
// "fechou" chegar: libera.
static void conferirConexoes() {
  static uint32_t quando = 0;
  if (millis() - quando < 1000) return;
  quando = millis();
  uint32_t agora = millis();
  for (Sessao &s : sessoes) {
    if (!s.canal) continue;
    if (s.canal == CANAL_SERIAL) {
      if ((!s.entrou && agora - s.desde >= ENTRAR_MS) ||
          (s.entrou && agora - s.ultimoContato >= SERIAL_TIMEOUT_MS)) {
        sair(s);
      }
      continue;
    }
    bool existe = s.canal == CANAL_BLE ? bleConectado() : wsExiste(s.canal);
    if (!existe) sair(s);
    else if (!s.entrou && agora - s.desde >= ENTRAR_MS) {
      fecharCanal(s.canal);
      sair(s);
    }
  }
}

void cuidarSessoes() {
  Item it;
  while (xQueueReceive(filaCon, &it, 0) == pdTRUE) {
    Sessao *s = achar(it.canal);
    if (it.tipo == Tipo::ABRIU) {
      if (!s) s = vaga(it.canal);
      if (s) {
        uint32_t agora = millis();
        *s = {it.canal, false, agora, agora};
      } else {
        fecharCanal(it.canal);  // rede cheia de sessões que já entraram
      }
    } else if (s) {
      sair(*s);
    }
  }
  while (xQueueReceive(fila, &it, 0) == pdTRUE) {
    naFila -= it.n;
    mensagem(it.canal, it.txt);
    free(it.txt);
  }
  conferirConexoes();
  static uint32_t quando = 0;
  if (mandarEstado || millis() - quando >= ESTADO_MS) {
    mandarEstado = false;
    quando = millis();
    if (conectados()) enviarEstado(0);
  }
}

// O histórico também vai para quem está conectado.
void enviarLogSessoes(const char *linha) {
  if (!conectados()) return;
  JsonDocument m;
  m["t"] = "log";
  m["linha"] = linha;
  String s;
  serializeJson(m, s);
  paraTodos(s);
}

void iniciarSessoes() {
  fila = xQueueCreate(24, sizeof(Item));
  filaCon = xQueueCreate(32, sizeof(Item));
  prefs.begin("espz");
  // Até a 0.1.x o PIN era sorteado pelo aparelho; agora quem cria é o dono.
  if (!prefs.getBool("pinDono", false)) {
    prefs.remove("pin");
    prefs.remove("pinSalt");
    prefs.remove("pinHash");
  }
  String saltHex = prefs.getString("pinSalt", "");
  String hashHex = prefs.getString("pinHash", "");
  if (hexParaBytes(saltHex.c_str(), pinSalt, sizeof pinSalt) &&
      hexParaBytes(hashHex.c_str(), pinHash, sizeof pinHash)) {
    pinDefinido = true;
  } else {
    String p = prefs.getString("pin", "");
    if (pinValido(p.c_str())) {
      gravarPin(p.c_str());
    } else {
      pinDefinido = false;
    }
  }
}
