// Bluetooth LE: serviço Nordic UART, uma conexão por vez (o app Android).
// Cada pacote: 1 byte de controle (bit 0 = continua) + um pedaço da mensagem JSON em UTF-8. docs/protocolo.md.
#include <NimBLEDevice.h>

#include "sistema.h"

#define UUID_SERVICO "6e400001-b5a3-f393-e0a9-e50e24dcca9e"
#define UUID_RX "6e400002-b5a3-f393-e0a9-e50e24dcca9e"  // o app escreve
#define UUID_TX "6e400003-b5a3-f393-e0a9-e50e24dcca9e"  // o aparelho notifica

static NimBLEServer *servidor;
static NimBLECharacteristic *tx;
static volatile bool ligado = false;
static bool pausado = false;  // Bluetooth desligado durante a captura do ESPZcrack (libera a antena para o Wi-Fi)
static volatile uint16_t conexao = 0, mtu = 23;
static String montando;  // só a tarefa do NimBLE mexe
static bool descartando = false;

bool bleConectado() { return ligado; }

class Retornos : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer *s, ble_gap_conn_desc *desc) override {
    conexao = desc->conn_handle;
    mtu = 23;
    ligado = true;
    montando = "";
    descartando = false;
    Serial.printf("BLE: conectou (intervalo %u)\n", desc->conn_itvl);
    abriu(CANAL_BLE);
  }
  void onDisconnect(NimBLEServer *, ble_gap_conn_desc *) override {
    Serial.println("BLE: desconectou");
    ligado = false;
    fechou(CANAL_BLE);
    if (!pausado) NimBLEDevice::startAdvertising();  // não re-anuncia se é a pausa da captura
  }
  void onMTUChange(uint16_t m, ble_gap_conn_desc *) override {
    mtu = m;
    Serial.printf("BLE: MTU %u\n", m);
  }
};

class Escrita : public NimBLECharacteristicCallbacks {
  void onWrite(NimBLECharacteristic *c) override {
    NimBLEAttValue v = c->getValue();
    if (v.length() < 1) return;
    const uint8_t *d = v.data();
    bool continua = d[0] & 1;
    if (!descartando) {
      if (montando.length() + v.length() - 1 > MAX_MENSAGEM) {
        descartando = true;
        montando = "";
      } else {
        montando.concat((const char *)d + 1, v.length() - 1);
      }
    }
    if (continua) return;
    if (!descartando) chegou(CANAL_BLE, montando.c_str(), montando.length());
    montando = "";
    descartando = false;
  }
};

// O NimBLE tem poucos buffers: se a fila de saída encher, espera um pouco (até 200 ms por pacote).
static bool notificar(const uint8_t *d, size_t n) {
  for (int tentativa = 0; tentativa < 40 && ligado; tentativa++) {
    // ble_gattc_notify_custom consome o mbuf mesmo quando falha: cada tentativa monta outro.
    os_mbuf *om = ble_hs_mbuf_from_flat(d, n);
    if (om && ble_gattc_notify_custom(conexao, tx->getHandle(), om) == 0) return true;
    vTaskDelay(pdMS_TO_TICKS(5));
  }
  return false;
}

void bleEnviar(const String &s) {
  if (!ligado || !tx) return;
  size_t pedaco = (mtu > 23 ? mtu : 23) - 3 - 1;
  uint8_t buf[256];
  if (pedaco > sizeof buf - 1) pedaco = sizeof buf - 1;
  size_t total = s.length();
  for (size_t i = 0; i < total || i == 0; i += pedaco) {
    size_t n = min(pedaco, total - i);
    buf[0] = i + n < total ? 1 : 0;
    memcpy(buf + 1, s.c_str() + i, n);
    if (!notificar(buf, n + 1)) {
      // Desiste da mensagem. Um pedaço vazio "último" faz o app descartar o que juntou (a mensagem vira JSON
      // inválido e é ignorada). Se nem ele passa, derruba a conexão: o app reconecta do zero.
      buf[0] = 0;
      if (!notificar(buf, 1) && ligado) servidor->disconnect(conexao);
      return;
    }
    if (total == 0) break;
  }
}

void bleFechar() {
  if (ligado && servidor) servidor->disconnect(conexao);
}

// Desliga o Bluetooth e libera o controlador do rádio, para o Wi-Fi poder usar RX contínuo na captura do ESPZcrack.
void blePausar() {
  if (pausado) return;
  pausado = true;
  ligado = false;
  NimBLEDevice::deinit(true);  // desconecta, para o anúncio e devolve a antena ao Wi-Fi
  servidor = nullptr;
  tx = nullptr;
}

// Religa o Bluetooth depois da captura (o app reconecta sozinho pelo último endereço).
void bleRetomar() {
  if (!pausado) return;
  pausado = false;
  iniciarBle();
}

void iniciarBle() {
  NimBLEDevice::init(NOME_BLE);
  NimBLEDevice::setMTU(247);
  NimBLEDevice::setPower(ESP_PWR_LVL_P9);
  servidor = NimBLEDevice::createServer();
  servidor->setCallbacks(new Retornos());
  NimBLEService *svc = servidor->createService(UUID_SERVICO);
  tx = svc->createCharacteristic(UUID_TX, NIMBLE_PROPERTY::NOTIFY);
  NimBLECharacteristic *rx = svc->createCharacteristic(UUID_RX, NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_NR);
  rx->setCallbacks(new Escrita());
  svc->start();
  NimBLEAdvertising *adv = NimBLEDevice::getAdvertising();
  adv->addServiceUUID(UUID_SERVICO);
  adv->setScanResponse(true);  // o nome vai na resposta (o UUID de 128 bits ocupa o anúncio)
  NimBLEDevice::startAdvertising();
}
