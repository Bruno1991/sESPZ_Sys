// ESPZ: sistema que roda programinhas do SD no display (encoder) e no navegador (rede de casa).
// O ESP32 guarda só o firmware; páginas ficam em /www e programas em /apps, no cartão.
#include <SD.h>
#include <mbedtls/base64.h>

#include "sistema.h"

// "gravar <caminho> <tamanho>" e depois linhas em base64, cada uma respondida com "ok <total>".
static File serialArq;
static String serialCaminho;
static size_t serialTotal = 0, serialFeito = 0;

static void linhaArquivo(const String &linha) {
  uint8_t buf[512];
  size_t n = 0;
  if (linha == "cancelar" ||
      mbedtls_base64_decode(buf, sizeof buf, &n, (const uint8_t *)linha.c_str(), linha.length()) ||
      serialArq.write(buf, n) != n || serialFeito + n > serialTotal) {
    serialArq.close();
    serialTotal = 0;
    Serial.println("erro");
    return;
  }
  serialFeito += n;
  if (serialFeito == serialTotal) {
    serialArq.close();
    serialTotal = 0;
    bool ok = trocarTmp(serialCaminho);
    Serial.println(ok ? "gravado" : "erro");
    if (serialCaminho.startsWith("/apps/")) listarApps();
  } else {
    Serial.printf("ok %u\n", (unsigned)serialFeito);
  }
}

static void executar(const String &linha) {
  if (serialTotal) return linhaArquivo(linha);
  int e = linha.lastIndexOf(' ');
  if (linha == "estado") {
    Serial.printf("versao %s | sd %d | wifi %d ip %s | app %s | heap %lu min %lu | repiques %lu giros ignorados %lu\n",
                  VERSAO, sdOk, redeConectada(), ipTexto().c_str(), appAberto() ? appAberto() : "-",
                  (unsigned long)ESP.getFreeHeap(), (unsigned long)ESP.getMinFreeHeap(), (unsigned long)repiquesBotao(),
                  (unsigned long)girosIgnorados());
  } else if (linha == "pin") {
    Serial.println(pin);
  } else if (linha == "foto") {  // buffer da tela em hexadecimal (1024 bytes, 16 por linha de pixels)
    const uint8_t *b = tela.getBufferPtr();
    for (int i = 0; i < 1024; i++) Serial.printf("%02x%s", b[i], i % 64 == 63 ? "\n" : "");
    Serial.println("fim");
  } else if (linha == "log") {
    enviarHistorico([](const char *l) { Serial.println(l); });
    Serial.println("fim");
  } else if (linha == "apps") {
    listarApps();
    for (int i = 0; i < nApps; i++) Serial.printf("  %s  %s%s\n", apps[i].id.c_str(), apps[i].nome.c_str(), apps[i].web ? " (web)" : "");
    Serial.println("fim");
  } else if (linha.startsWith("abrir ")) {
    abrirApp(linha.substring(6));
  } else if (linha == "fechar") {
    fecharApp("fechado pela serial");
  } else if (linha.startsWith("gira ")) {
    tecla(Tecla::GIRA, linha.substring(5).toInt());
  } else if (linha == "clique") {
    tecla(Tecla::CLIQUE);
  } else if (linha == "segura") {
    tecla(Tecla::SEGURA);
  } else if (linha.startsWith("cursor ")) {
    tecla(Tecla::CURSOR, linha.substring(7).toInt());
  } else if (linha == "apaga") {
    tecla(Tecla::APAGA);
  } else if (linha == "enter") {
    tecla(Tecla::ENTER);
  } else if (linha == "tela") {
    tela.begin();
    telaMudou();
  } else if (linha.startsWith("wifi {")) {  // mandado por wifi.py; a senha nunca é repetida na serial
    JsonDocument j;
    if (deserializeJson(j, linha.substring(5)) || !(j["ssid"] | "")[0]) return (void)Serial.println("wifi invalido");
    testarRede(j["ssid"] | "", j["senha"] | "");
    Serial.println("wifi tentando");
  } else if (linha == "esquecer wifi") {
    esquecerRede();
  } else if (linha.startsWith("ls ")) {
    File d = SD.open(linha.substring(3));
    if (!d || !d.isDirectory()) Serial.println("nao existe");
    else
      for (File f = d.openNextFile(); f; f = d.openNextFile())
        Serial.printf("  %s %s %u\n", f.isDirectory() ? "pasta" : "arq  ", f.name(), (unsigned)f.size());
    Serial.println("fim");
  } else if (linha.startsWith("gravar ") && e > 7) {
    serialCaminho = linha.substring(7, e);
    long total = linha.substring(e + 1).toInt();
    if (!sdOk || !caminhoGravavel(serialCaminho) || total <= 0) return (void)Serial.println("erro");
    criarPastas(serialCaminho);
    serialArq = SD.open(serialCaminho + ".tmp", FILE_WRITE);
    if (!serialArq) return (void)Serial.println("erro");
    serialTotal = total;
    serialFeito = 0;
    Serial.println("ok 0");
  } else if (linha.startsWith("apagar ")) {
    String c = linha.substring(7);
    Serial.println(caminhoGravavel(c) && apagarPasta(c) ? "apagado" : "erro");
  } else if (linha == "reiniciar") {
    ESP.restart();
  } else {
    Serial.println(
        "Comandos: estado, pin, foto, log, apps, abrir <id>, fechar, gira <n>, clique, segura, cursor <n>, apaga, enter, "
        "tela, wifi {json}, esquecer wifi, ls <pasta>, gravar <caminho> <tamanho>, apagar <caminho>, reiniciar");
  }
}

void setup() {
  Serial.setRxBufferSize(2048);
  Serial.begin(115200);
  Serial.printf("\nESPZ %s\n", VERSAO);
  iniciarHw();
  iniciarInterface();
  iniciarRede();
}

void loop() {
  cuidarPedidos();
  cuidarBotao();
  cuidarRede();
  cuidarApps();
  cuidarBip();
  desenharSeMudou();
  cuidarApps();

  static String linha;
  while (Serial.available()) {
    char ch = Serial.read();
    if (ch == '\n' || ch == '\r') {
      if (linha.length()) executar(linha);
      linha = "";
    } else if (linha.length() < 900) {
      linha += ch;
    }
  }

  static uint32_t tEstado = 0, tSd = 0;
  if (millis() - tEstado >= 300) {
    tEstado = millis();
    enviarEstadoWeb();
  }
  if (millis() - tSd >= 5000) {
    tSd = millis();
    if (!sdOk && !appAberto()) {
      montarSd();
      if (sdOk) listarApps();
    }
  }
  delay(1);
}
