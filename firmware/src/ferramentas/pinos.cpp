// Módulo `pino`: só os GPIO livres (config.h). Quem sai por último deixa tudo como entrada.
#include "sistema.h"

static const int SAIDAS[] = PINOS_SAIDA;
static const int ENTRADAS[] = PINOS_ENTRADA;
static const int ADC1[] = {32, 33, 36, 39};  // o ADC2 não lê com o Wi-Fi ligado

// Máscara de 64 bits: com 32, 1 << 39 virava o bit 7 e soltar o GPIO7 (flash) travava o chip.
static uint64_t usados = 0;
static int8_t canalPwm[40] = {};  // canal LEDC + 1 de cada pino (0 = sem PWM)
// Canais LEDC 2k e 2k+1 dividem o timer (mesma frequência): cada pino usa só canal par, um timer só dele.
static uint8_t canaisUsados = 0;  // bits dos canais 0, 2, 4, 6

template <size_t N>
static bool em(const int (&lista)[N], int p) {
  for (int x : lista)
    if (x == p) return true;
  return false;
}

static bool conferir(int n, bool saida, String &erro) {
  if (saida ? em(SAIDAS, n) : em(ENTRADAS, n)) return true;
  erro = String("GPIO") + n + (saida ? " não é saída livre" : " não está livre");
  return false;
}

static void tirarPwm(int n) {
  if (canalPwm[n] <= 0) return;
  int c = canalPwm[n] - 1;
  ledcDetachPin(n);
  canaisUsados &= ~(1 << c);
  canalPwm[n] = 0;
}

static JsonDocument pinosLivres() {
  JsonDocument j;
  JsonArray s = j["saida"].to<JsonArray>();
  for (int p : SAIDAS) s.add(p);
  JsonArray e = j["entrada"].to<JsonArray>();
  for (int p : ENTRADAS) e.add(p);
  JsonArray a = j["analogico"].to<JsonArray>();
  for (int p : ADC1) a.add(p);
  return j;
}

bool chamarPino(const char *fn, Args a, JsonVariant valor, String &erro) {
  if (!strcmp(fn, "livres")) {
    valor.set(pinosLivres());
    return true;
  }
  if (!a[0].is<int>()) return erro = "Falta o número do pino", false;
  int n = a[0];
  if (n < 0 || n > 39) return erro = "Pino inválido", false;

  if (!strcmp(fn, "modo")) {
    const char *m = a[1] | "";
    bool saida = !strcmp(m, "saida");
    if (!conferir(n, saida, erro)) return false;
    tirarPwm(n);
    if (saida) pinMode(n, OUTPUT);
    else if (!strcmp(m, "entrada")) pinMode(n, INPUT);
    else if (!strcmp(m, "pullup") && n < 34) pinMode(n, INPUT_PULLUP);
    else if (!strcmp(m, "pulldown") && n < 34) pinMode(n, INPUT_PULLDOWN);
    else return erro = "Modo inválido (GPIO34-39 não têm pull-up nem pull-down)", false;
  } else if (!strcmp(fn, "escrever")) {
    if (!conferir(n, true, erro)) return false;
    tirarPwm(n);
    pinMode(n, OUTPUT);
    bool nivel = a[1].is<int>() ? (a[1].as<int>() != 0) : a[1].as<bool>();
    digitalWrite(n, nivel ? HIGH : LOW);
  } else if (!strcmp(fn, "ler")) {
    if (!conferir(n, false, erro)) return false;
    tirarPwm(n);
    valor.set(digitalRead(n));
  } else if (!strcmp(fn, "analogico")) {
    if (!em(ADC1, n)) return erro = "Leitura analógica só nos GPIO 32, 33, 36 e 39", false;
    tirarPwm(n);
    valor.set(analogReadMilliVolts(n));
  } else if (!strcmp(fn, "pwm")) {
    if (!conferir(n, true, erro)) return false;
    int freq = a[1] | 1000, duty = constrain(a[2] | 0, 0, 255);
    if (freq < 4 || freq > 40000) return erro = "Frequência de 4 a 40000 Hz", false;
    if (canalPwm[n] <= 0) {
      int c = 0;
      while (c < 8 && (canaisUsados & (1 << c))) c += 2;
      if (c >= 8) return erro = "Já há 4 pinos com PWM (o máximo)", false;
      if (ledcSetup(c, freq, 8) == 0) return erro = "Falha ao configurar PWM", false;
      canaisUsados |= 1 << c;
      canalPwm[n] = c + 1;
      ledcAttachPin(n, c);
    } else if (ledcChangeFrequency(canalPwm[n] - 1, freq, 8) == 0) {
      return erro = "Falha ao ajustar frequência PWM", false;
    }
    ledcWrite(canalPwm[n] - 1, duty);
  } else {
    return erro = String("pino.") + fn + " não existe", false;
  }
  usados |= 1ULL << n;
  return true;
}

void soltarPinos() {
  for (int p : ENTRADAS) {  // a lista de entrada contém todas as saídas
    if (!(usados & (1ULL << p))) continue;
    tirarPwm(p);
    pinMode(p, INPUT);
  }
  usados = 0;
}
