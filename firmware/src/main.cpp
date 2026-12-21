// ESPZ: o ESP32 guarda só o sistema (rede, Bluetooth, pinos, infravermelho, ferramentas). As ferramentas moram no
// app Android e na página que o próprio aparelho serve; o firmware traz só os motores. Contrato: docs/protocolo.md.
#include "sistema.h"

// ---------------------------------------------------------------- histórico

static char historico[40][120];
static int hIni = 0, hN = 0;

void registrar(const char *fmt, ...) {
  char msg[100];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(msg, sizeof msg, fmt, ap);
  va_end(ap);
  char *l = historico[(hIni + hN) % 40];
  snprintf(l, sizeof historico[0], "%lus %s", (unsigned long)(millis() / 1000), msg);
  if (hN < 40) hN++;
  else hIni = (hIni + 1) % 40;
  Serial.println(l);
  enviarLogSessoes(l);
}

void enviarHistorico(std::function<void(const char *)> f) {
  for (int i = 0; i < hN; i++) f(historico[(hIni + i) % 40]);
}

int bateriaMv() {
  int mv = analogReadMilliVolts(PINO_BATERIA) * BATERIA_DIVISOR;
  return mv >= BATERIA_MINIMA_MV ? mv : -1;
}

// ---------------------------------------------------------------- botão BOOT: segurar 5 s apaga PIN e Wi-Fi

static void resetar() {
  apagarPin();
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
    JsonDocument j;
    if (deserializeJson(j, linha.substring(5)) || !(j["ssid"] | "")[0]) return (void)Serial.println("wifi invalido");
    testarRede(j["ssid"] | "", j["senha"] | "");
  } else if (linha == "esquecer wifi") {
    esquecerRede();
  } else if (linha == "apagar pin") {
    apagarPin();
  } else if (linha == "resetar") {
    resetar();
  } else if (linha == "autoteste ir") {
    autotesteIr();
  } else if (linha == "reiniciar") {
    ESP.restart();
  } else {
    Serial.println("Comandos: estado, log, wifi {json}, esquecer wifi, apagar pin, resetar (apaga PIN e Wi-Fi), autoteste ir, reiniciar");
  }
}

static void cuidarSerial() {
  static String linha;
  while (Serial.available()) {
    char ch = Serial.read();
    if (ch == '\n' || ch == '\r') {
      if (linha.length()) executar(linha);
      linha = "";
    } else if (linha.length() < 300) {
      linha += ch;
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
  iniciarFerramentas();
  iniciarIr();
  iniciarRede();
  iniciarBle();
  registrar("ESPZ %s pronto%s", VERSAO, temPin() ? "" : " (sem PIN: o primeiro app a conectar cria)");
}

void loop() {
  cuidarSessoes();
  cuidarRede();
  cuidarIr();
  cuidarFerramentas();
  cuidarBoot();
  cuidarSerial();
  delay(2);
}
