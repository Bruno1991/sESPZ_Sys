// Tela, encoder, buzzer, SD e histórico.
#include <SD.h>
#include <SPI.h>

#include "sistema.h"

U8G2_ST7920_128X64_F_SW_SPI tela(U8G2_R0, TELA_E, TELA_RW, TELA_RS, U8X8_PIN_NONE);
volatile bool sdOk = false;

// ---------------------------------------------------------------- encoder (timer de 200 us)
// Filtro do giro medido no ESPINO: o nível só muda depois de 4 amostras iguais (0,8 ms).
// O botão precisa de mais: com 0,8 ms o repique da mola virava um segundo clique. Ele espera 20 ms estável.
// 20 cliques por volta, 4 transições por clique.

static portMUX_TYPE trava = portMUX_INITIALIZER_UNLOCKED;
static volatile int32_t cliques;
static volatile bool apertado;
static const DRAM_ATTR uint8_t POSICAO[4] = {2, 1, 3, 0};  // ciclo 11 -> 01 -> 00 -> 10
static uint8_t nivelA = 1, nivelB = 1, nivelBt = 1, difA, difB, difBt, posEnc;
static const uint8_t AMOSTRAS_GIRO = 4, AMOSTRAS_BOTAO = 100;  // de 200 us: 0,8 ms e 20 ms
static volatile uint32_t repiques;  // mudanças do botão que não duraram 20 ms
static int8_t sentidoEnc = 1, quartos;

static inline void IRAM_ATTR filtrar(uint8_t bruto, uint8_t &estavel, uint8_t &dif, uint8_t amostras) {
  if (bruto == estavel) dif = 0;
  else if (++dif >= amostras) {
    estavel = bruto;
    dif = 0;
  }
}

static void IRAM_ATTR isrEncoder() {
  uint32_t r = REG_READ(GPIO_IN_REG);
  portENTER_CRITICAL_ISR(&trava);
  filtrar((r >> ENC_A) & 1, nivelA, difA, AMOSTRAS_GIRO);
  filtrar((r >> ENC_B) & 1, nivelB, difB, AMOSTRAS_GIRO);
  if (difBt && ((r >> ENC_BOTAO) & 1) == nivelBt) repiques = repiques + 1;
  filtrar((r >> ENC_BOTAO) & 1, nivelBt, difBt, AMOSTRAS_BOTAO);
  apertado = !nivelBt;
  uint8_t p = POSICAO[nivelA << 1 | nivelB];
  uint8_t passo = (p - posEnc) & 3;
  if (passo) {
    posEnc = p;
    if (passo == 2) quartos += 2 * sentidoEnc;
    else quartos += sentidoEnc = passo == 1 ? 1 : -1;
    if (p == 0) {
      cliques = cliques + (quartos >= 2 ? 1 : quartos <= -2 ? -1 : 0);
      quartos = 0;
    }
  }
  portEXIT_CRITICAL_ISR(&trava);
}

int32_t lerGiro() {
  portENTER_CRITICAL(&trava);
  int32_t g = cliques;
  cliques = 0;
  portEXIT_CRITICAL(&trava);
  return g;
}

bool botaoNoFundo() { return apertado; }
uint32_t repiquesBotao() { return repiques; }

// ---------------------------------------------------------------- buzzer

static uint32_t bipAte = 0;

void bip(uint16_t ms) {
  if (!ms) return;
  pinMode(BUZZER, OUTPUT);
  digitalWrite(BUZZER, HIGH);
  bipAte = (millis() + min<uint16_t>(ms, 1000)) | 1;
}

void cuidarBip() {
  if (bipAte && (int32_t)(millis() - bipAte) >= 0) {
    bipAte = 0;
    pinMode(BUZZER, INPUT_PULLDOWN);  // com pull-up ou flutuando ele chia
  }
}

// ---------------------------------------------------------------- histórico

static char historico[60][96];
static uint32_t nHistorico = 0;
static portMUX_TYPE travaLog = portMUX_INITIALIZER_UNLOCKED;

void registrar(const char *fmt, ...) {
  char l[96];
  int n = snprintf(l, sizeof l, "%lus ", (unsigned long)(millis() / 1000));
  va_list a;
  va_start(a, fmt);
  vsnprintf(l + n, sizeof l - n, fmt, a);
  va_end(a);
  portENTER_CRITICAL(&travaLog);
  memcpy(historico[nHistorico++ % 60], l, sizeof l);
  portEXIT_CRITICAL(&travaLog);
  Serial.println(l);
  enviarLogWeb(l);
}

void enviarHistorico(std::function<void(const char *)> f) {
  char l[96];
  for (uint32_t i = nHistorico > 60 ? nHistorico - 60 : 0; i < nHistorico; i++) {
    portENTER_CRITICAL(&travaLog);
    memcpy(l, historico[i % 60], sizeof l);
    portEXIT_CRITICAL(&travaLog);
    f(l);
  }
}

// ---------------------------------------------------------------- pinos e SD

bool pinoPermitido(int p, bool saida) {
  for (uint8_t x : PINOS_SAIDA)
    if (x == p) return true;
  if (!saida)
    for (uint8_t x : PINOS_ENTRADA)
      if (x == p) return true;
  return false;
}

void montarSd() {
  static const uint32_t FREQ[] = {10000000, 4000000, 1000000};
  static uint8_t i = 0;  // uma tentativa por vez: cada uma trava o loop() por ~0,6 s sem cartão
  uint32_t f = FREQ[i];
  i = (i + 1) % 3;
  sdOk = SD.begin(SD_CS, SPI, f, "/sd", 8);
  if (sdOk) registrar("SD montado a %lu kHz", (unsigned long)(f / 1000));
}

// O firmware só escreve em /www e /apps, com nome simples.
bool caminhoGravavel(const String &c) {
  if (!(c.startsWith("/www/") || c.startsWith("/apps/")) || c.endsWith("/") || c.length() > 96 || c.indexOf("..") >= 0 ||
      c.indexOf("//") >= 0)
    return false;
  for (char ch : c)
    if (!isalnum((uint8_t)ch) && !strchr("/._-", ch)) return false;
  return true;
}

void criarPastas(const String &c) {
  for (int i = c.indexOf('/', 1); i > 0; i = c.indexOf('/', i + 1)) SD.mkdir(c.substring(0, i));
}

// Grava em arquivo temporário e troca no fim, para não deixar um arquivo pela metade.
bool trocarTmp(const String &c) {
  SD.remove(c);
  return SD.rename(c + ".tmp", c);
}

bool apagarPasta(const String &c) {
  File d = SD.open(c);
  if (!d) return false;
  if (!d.isDirectory()) {
    d.close();
    return SD.remove(c);
  }
  String filhos[32];
  int n = 0;
  for (File f = d.openNextFile(); f && n < 32; f = d.openNextFile()) filhos[n++] = c + "/" + f.name();
  d.close();
  bool ok = true;
  for (int i = 0; i < n; i++) ok &= apagarPasta(filhos[i]);
  return SD.rmdir(c) && ok;
}

// ---------------------------------------------------------------- partida

void iniciarHw() {
  pinMode(BUZZER, INPUT_PULLDOWN);
  pinMode(ENC_A, INPUT_PULLUP);
  pinMode(ENC_B, INPUT_PULLUP);
  pinMode(ENC_BOTAO, INPUT_PULLUP);
  pinMode(BOTAO_2, INPUT_PULLUP);
  tela.begin();
  tela.enableUTF8Print();
  SPI.begin(SD_SCK, SD_MISO, SD_MOSI, SD_CS);
  montarSd();
  posEnc = POSICAO[digitalRead(ENC_A) << 1 | digitalRead(ENC_B)];
  hw_timer_t *t = timerBegin(0, 80, true);
  timerAttachInterrupt(t, isrEncoder, false);
  timerAlarmWrite(t, 200, true);
  timerAlarmEnable(t);
}
