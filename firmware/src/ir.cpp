// Módulo `ir`: o aparelho só capta e envia tempos brutos (µs). Decodificar NEC, RC5 etc. e ler/gravar os arquivos
// .ir do Flipper fica no app (web/js/ir.js).
#include <driver/rmt.h>

#include <vector>

#include "sistema.h"

#define CANAL_TX RMT_CHANNEL_0  // 1 bloco de memória (o driver reabastece)
#define CANAL_RX RMT_CHANNEL_2  // blocos 2 a 7: 384 itens, 768 tempos numa captura
#define TEMPOS_RX 768

static RingbufHandle_t anel = nullptr;
static bool aprendendo = false;
static uint32_t aprenderAte = 0;

void iniciarIr() {
  rmt_config_t t = RMT_DEFAULT_CONFIG_TX((gpio_num_t)PINO_IR_TX, CANAL_TX);
  t.clk_div = 80;  // 1 µs
  t.tx_config.carrier_en = true;
  t.tx_config.carrier_freq_hz = 38000;
  t.tx_config.carrier_duty_percent = 33;
  t.tx_config.carrier_level = RMT_CARRIER_LEVEL_HIGH;
  t.tx_config.idle_output_en = true;
  t.tx_config.idle_level = RMT_IDLE_LEVEL_LOW;  // emissor apagado
  rmt_config(&t);
  rmt_driver_install(CANAL_TX, 0, 0);

  rmt_config_t r = RMT_DEFAULT_CONFIG_RX((gpio_num_t)PINO_IR_RX, CANAL_RX);
  r.clk_div = 80;
  r.mem_block_num = 6;
  r.rx_config.filter_en = true;
  r.rx_config.filter_ticks_thresh = 100;  // ignora pulsos menores que ~1,25 µs (relógio de 80 MHz)
  r.rx_config.idle_threshold = IR_FIM_US;
  rmt_config(&r);
  rmt_driver_install(CANAL_RX, 4096, 0);
  rmt_get_ringbuf_handle(CANAL_RX, &anel);
}

// Portadora: contagens no relógio de 80 MHz, não divididas.
static void portadora(uint32_t freq, uint32_t duty) {
  if (!freq) {
    rmt_set_tx_carrier(CANAL_TX, false, 0, 0, RMT_CARRIER_LEVEL_HIGH);
    return;
  }
  uint32_t periodo = 80000000UL / freq, alto = periodo * duty / 100;
  rmt_set_tx_carrier(CANAL_TX, true, alto, periodo - alto, RMT_CARRIER_LEVEL_HIGH);
}

static bool enviar(Args a, String &erro) {
  uint32_t freq = a[0] | 38000, duty = a[1] | 33;
  JsonArrayConst tempos = a[2].as<JsonArrayConst>();
  if (freq && (freq < 10000 || freq > 500000)) return erro = "Portadora de 10 a 500 kHz (ou 0 sem portadora)", false;
  if (duty < 1 || duty > 90) return erro = "Ciclo de 1 a 90%", false;
  if (!tempos.size() || tempos.size() > IR_MAX_TEMPOS) return erro = "De 1 a " + String(IR_MAX_TEMPOS) + " tempos", false;
  // Confere tudo antes de alocar: um sinal longo demais não pode tomar a memória.
  uint32_t totalUs = 0, pedacos = 0;
  for (JsonVariantConst t : tempos) {
    long us = t | 0L;
    if (us <= 0 || us > 1000000) return erro = "Tempo fora de 1 µs a 1 s", false;
    totalUs += us;
    pedacos += (us + 32766) / 32767;
    if (totalUs > 3000000) return erro = "Sinal maior que 3 s", false;
  }
  // Cada tempo vira um ou mais pedaços de até 32767 µs; dois pedaços por item do RMT.
  std::vector<rmt_item32_t> itens;
  itens.reserve((pedacos + 1) / 2);
  bool meio = false;
  for (size_t i = 0; i < tempos.size(); i++) {
    long us = tempos[i] | 0L;
    uint32_t nivel = i % 2 == 0;  // marca, espaço, marca...
    while (us > 0) {
      uint32_t d = us > 32767 ? 32767 : us;
      us -= d;
      if (!meio) {
        itens.push_back({});
        itens.back().level0 = nivel;
        itens.back().duration0 = d;
      } else {
        itens.back().level1 = nivel;
        itens.back().duration1 = d;
      }
      meio = !meio;
    }
  }
  if (meio) {  // fecha o último item com duração 0 (fim)
    itens.back().level1 = 0;
    itens.back().duration1 = 0;
  }
  bool ouvia = aprendendo;
  if (ouvia) rmt_rx_stop(CANAL_RX);  // não captar o próprio sinal
  portadora(freq, duty);
  esp_err_t e = rmt_write_items(CANAL_TX, itens.data(), itens.size(), true);
  if (ouvia) rmt_rx_start(CANAL_RX, true);
  if (e != ESP_OK) return erro = "RMT recusou o sinal", false;
  return true;
}

void pararIr() {
  if (!aprendendo) return;
  aprendendo = false;
  rmt_rx_stop(CANAL_RX);
}

static void descartarAnel() {
  size_t n;
  void *p;
  while ((p = xRingbufferReceive(anel, &n, 0))) vRingbufferReturnItem(anel, p);
}

// Tempos de uma captura: o receptor fica em nível baixo durante a marca.
static int lerCaptura(uint32_t *tempos, int max, TickType_t espera) {
  size_t bytes = 0;
  rmt_item32_t *it = (rmt_item32_t *)xRingbufferReceive(anel, &bytes, espera);
  if (!it) return -1;
  int n = 0;
  bool comecou = false;
  for (size_t i = 0; i < bytes / sizeof(rmt_item32_t) && n < max; i++) {
    uint32_t d[2] = {it[i].duration0, it[i].duration1};
    uint32_t l[2] = {it[i].level0, it[i].level1};
    for (int k = 0; k < 2 && n < max; k++) {
      if (!d[k]) goto fim;
      if (!comecou && l[k]) continue;  // nível alto antes da primeira marca
      comecou = true;
      tempos[n++] = d[k];
    }
  }
fim:
  vRingbufferReturnItem(anel, it);
  return n;
}

// Ruído (lâmpada, pino solto sem receptor) dá pulsos de poucos µs. Controle remoto: marcas e espaços de 200 µs para
// cima, pelo menos 6.
static bool pareceSinal(const uint32_t *t, int n) {
  if (n < 6) return false;
  int curtos = 0;
  for (int i = 0; i < n; i++) curtos += t[i] < 150;
  return curtos * 10 <= n;  // até 10% de curtos (bordas do receptor)
}

void cuidarIr() {
  if (!aprendendo) return;
  static uint32_t tempos[TEMPOS_RX];
  int n = lerCaptura(tempos, TEMPOS_RX, 0);
  if (n >= 0 && pareceSinal(tempos, n)) {
    pararIr();
    JsonDocument j;
    JsonArray a = j["tempos"].to<JsonArray>();
    for (int i = 0; i < n; i++) a.add(tempos[i]);
    registrar("IR: sinal com %d tempos", n);
    petUsou();
    evento("ir", "sinal", j);
    return;
  }
  if ((int32_t)(millis() - aprenderAte) >= 0) {
    pararIr();
    evento("ir", "fim", JsonDocument());
  }
}

bool chamarIr(const char *fn, Args a, JsonVariant, String &erro) {
  if (!strcmp(fn, "enviar")) {
    if (!enviar(a, erro)) return false;
    petUsou();
  } else if (!strcmp(fn, "aprender")) {
    int s = constrain(a[0] | 10, 1, IR_APRENDER_MAX_S);
    rmt_rx_stop(CANAL_RX);
    descartarAnel();
    rmt_rx_start(CANAL_RX, true);
    aprendendo = true;
    aprenderAte = millis() + s * 1000;
  } else if (!strcmp(fn, "parar")) {
    pararIr();
  } else {
    return erro = String("ir.") + fn + " não existe", false;
  }
  return true;
}

// Fio do GPIO25 ao GPIO35, sem portadora: o RX vê o sinal invertido (nível alto = marca), então compara durações.
bool autotesteIr() {
  const uint32_t padrao[] = {9000, 4500, 560, 560, 560, 1690, 560, 560, 560, 1690, 560};
  const int np = sizeof padrao / sizeof padrao[0];
  pararIr();
  rmt_rx_stop(CANAL_RX);
  descartarAnel();
  rmt_rx_start(CANAL_RX, true);
  portadora(0, 33);
  std::vector<rmt_item32_t> itens;
  for (int i = 0; i < np; i += 2) {
    rmt_item32_t it{};
    it.level0 = 1;
    it.duration0 = padrao[i];
    it.level1 = 0;
    it.duration1 = i + 1 < np ? padrao[i + 1] : 0;
    itens.push_back(it);
  }
  rmt_write_items(CANAL_TX, itens.data(), itens.size(), true);
  // No fio o nível alto é a marca: lê os itens crus.
  size_t bytes = 0;
  rmt_item32_t *it = (rmt_item32_t *)xRingbufferReceive(anel, &bytes, pdMS_TO_TICKS(300));
  rmt_rx_stop(CANAL_RX);
  portadora(38000, 33);
  if (!it) return Serial.println("autoteste IR: nada recebido (o fio está do 25 ao 35?)"), false;
  uint32_t lidos[32];
  int n = 0;
  bool comecou = false;
  for (size_t i = 0; i < bytes / sizeof(rmt_item32_t) && n < 32; i++) {
    uint32_t d[2] = {it[i].duration0, it[i].duration1};
    uint32_t l[2] = {it[i].level0, it[i].level1};
    for (int k = 0; k < 2 && n < 32 && d[k]; k++) {
      if (!comecou && !l[k]) continue;
      comecou = true;
      lidos[n++] = d[k];
    }
  }
  vRingbufferReturnItem(anel, it);
  bool ok = n >= np - 1;  // o último espaço não tem fim
  for (int i = 0; i < np - 1 && ok; i++) ok = abs((int)lidos[i] - (int)padrao[i]) <= 30;
  Serial.printf("autoteste IR: %d tempos lidos, %s\n", n, ok ? "ok" : "diferentes");
  for (int i = 0; i < n; i++) Serial.printf("%lu%s", (unsigned long)lidos[i], i + 1 < n ? " " : "\n");
  return ok;
}
