// ESPZ: suíte de ferramentas nativas no ESP32 (sistema: rede, Bluetooth, pinos; ferramentas: ESPZcrack). O app é só
// display + armazenamento; o catálogo e a lógica ficam no firmware. Contrato: docs/protocolo.md.
#include "sistema.h"

// ---------------------------------------------------------------- histórico

static const int HISTORICO_N = 40;    // linhas guardadas (anel)
static const int HISTORICO_COL = 120; // tamanho máximo de cada linha
static char historico[HISTORICO_N][HISTORICO_COL];
static int hIni = 0, hN = 0;

void registrar(const char *fmt, ...) {
  char msg[100];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(msg, sizeof msg, fmt, ap);
  va_end(ap);
  char *l = historico[(hIni + hN) % HISTORICO_N];
  snprintf(l, sizeof historico[0], "%lus %s", (unsigned long)(millis() / 1000), msg);
  if (hN < HISTORICO_N) hN++;
  else hIni = (hIni + 1) % HISTORICO_N;
  Serial.println(l);
  enviarLogSessoes(l);
}

void enviarHistorico(std::function<void(const char *)> f) {
  for (int i = 0; i < hN; i++) f(historico[(hIni + i) % HISTORICO_N]);
}

int bateriaMv() {
  long soma = 0;
  for (int i = 0; i < 8; i++) soma += analogReadMilliVolts(PINO_BATERIA);
  int mv = (int)((soma / 8.0f) * BATERIA_DIVISOR);
  return mv >= BATERIA_MINIMA_MV ? mv : -1;
}

// ---------------------------------------------------------------- botão BOOT: segurar 5 s apaga PIN e Wi-Fi

static void resetar() {
  apagarPin();
  pararCrack();
  esquecerRede();
}

static void cuidarBoot() {
  static uint32_t desde = 0;
  static bool feito = false;
  if (digitalRead(PINO_BOOT) == HIGH) {
    desde = 0;
    feito = false;
    return;
  }
  if (!desde) desde = millis();
  if (!feito && millis() - desde >= SEGURAR_BOOT_MS) {
    feito = true;
    registrar("botão BOOT segurado: PIN e Wi-Fi apagados");
    resetar();
  }
}

// ---------------------------------------------------------------- serial

static void executar(const String &linha) {
  if (linha == "estado") {
    Serial.printf("versao %s | wifi %d ip %s | ble %d | conectados %d | pin %s | heap %lu min %lu | bateria %d\n",
                  VERSAO, redeConectada(), ipTexto().c_str(), bleConectado(), conectados(),
                  temPin() ? "criado" : "sem dono", (unsigned long)ESP.getFreeHeap(),
                  (unsigned long)ESP.getMinFreeHeap(), bateriaMv());
  } else if (linha == "log") {
    enviarHistorico([](const char *l) { Serial.println(l); });
    Serial.println("fim");
  } else if (linha.startsWith("wifi {")) {  // mandado por wifi.py; a senha nunca é repetida na serial
    if (redePausada()) return (void)Serial.println("rede ocupada (ESPZcrack em uso)");
    JsonDocument j;
    if (deserializeJson(j, linha.substring(5)) || !(j["ssid"] | "")[0]) return (void)Serial.println("wifi invalido");
    testarRede(j["ssid"] | "", j["senha"] | "");
  } else if (linha == "esquecer wifi") {
    pararCrack();
    esquecerRede();
  } else if (linha == "apagar pin") {
    apagarPin();
  } else if (linha == "resetar") {
    resetar();
  } else if (linha == "reiniciar") {
    ESP.restart();
  } else {
    Serial.println("Comandos: estado, log, wifi {json}, esquecer wifi, apagar pin, resetar (apaga PIN e Wi-Fi), reiniciar");
  }
}

static void cuidarSerial() {
  static String linha;
  static bool descartando = false;
  while (Serial.available()) {
    char ch = Serial.read();
    if (ch == '\n' || ch == '\r') {
      // Linha começando com '{' é mensagem do protocolo (servidor do PC / OTG); o resto são comandos de serviço.
      if (!descartando && linha.length()) {
        if (linha[0] == '{') chegou(CANAL_SERIAL, linha.c_str(), linha.length());
        else executar(linha);
      }
      linha = "";
      descartando = false;
    } else if (!descartando) {
      if (linha.length() < MAX_MENSAGEM) {
        linha += ch;
      } else {
        descartando = true;
        linha = "";
      }
    }
  }
}

// ---------------------------------------------------------------- partida e laço

void setup() {
  Serial.begin(115200);
  Serial.printf("\nESPZ %s\n", VERSAO);
  pinMode(PINO_BOOT, INPUT_PULLUP);
  analogSetPinAttenuation(PINO_BATERIA, ADC_11db);
  iniciarSessoes();
  iniciarCrack();
  iniciarRede();
  iniciarBle();
  registrar("ESPZ %s pronto%s", VERSAO, temPin() ? "" : " (sem PIN: o primeiro app a conectar cria)");
  // Diagnóstico: por que o chip reiniciou da última vez (brownout = queda de tensão; panic/wdt = travou no código).
  switch (esp_reset_reason()) {
    case ESP_RST_BROWNOUT: registrar("reset anterior: QUEDA DE TENSÃO (brownout)"); break;
    case ESP_RST_PANIC: registrar("reset anterior: crash (panic)"); break;
    case ESP_RST_TASK_WDT:
    case ESP_RST_INT_WDT:
    case ESP_RST_WDT: registrar("reset anterior: watchdog"); break;
    default: break;
  }
}

void loop() {
  cuidarSessoes();
  cuidarBle();
  cuidarRede();
  cuidarFerramentas();  // um passo em cada ferramenta da suíte (ex.: captura do ESPZcrack)
  cuidarBoot();
  cuidarSerial();
  delay(2);
}
