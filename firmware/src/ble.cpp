// Bluetooth LE: serviço Nordic UART, uma conexão por vez (o app Android).
// Cada pacote: 1 byte de controle (bit 0 = continua) + um pedaço da mensagem JSON em UTF-8. docs/protocolo.md.
#include <NimBLEDevice.h>

#include <atomic>

#include "sistema.h"

#define UUID_SERVICO "6e400001-b5a3-f393-e0a9-e50e24dcca9e"
#define UUID_RX "6e400002-b5a3-f393-e0a9-e50e24dcca9e"  // o app escreve
#define UUID_TX "6e400003-b5a3-f393-e0a9-e50e24dcca9e"  // o aparelho notifica

static NimBLEServer *servidor;
static NimBLECharacteristic *tx;
static std::atomic<bool> ligado{false};
static std::atomic<bool> pausado{false};  // Bluetooth desligado durante a captura do ESPZcrack (libera a antena para o Wi-Fi)
static std::atomic<uint16_t> conexao{0}, mtu{23};
static std::atomic<bool> evConectou{false}, evDesconectou{false}, evMtuMudou{false};
static std::atomic<uint16_t> evItvl{0}, evMtuValor{23};
static String montando;  // só a tarefa do NimBLE mexe
static bool descartando = false;

bool bleConectado() { return ligado.load(std::memory_order_acquire); }

class Retornos : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer *s, ble_gap_conn_desc *desc) override {
    conexao.store(desc->conn_handle, std::memory_order_release);
    mtu.store(23, std::memory_order_release);
    ligado.store(true, std::memory_order_release);
    montando = "";
    descartando = false;
    evItvl.store(desc->conn_itvl, std::memory_order_release);
    evConectou.store(true, std::memory_order_release);
    abriu(CANAL_BLE);
  }
  void onDisconnect(NimBLEServer *, ble_gap_conn_desc *) override {
    ligado.store(false, std::memory_order_release);
    evDesconectou.store(true, std::memory_order_release);
    fechou(CANAL_BLE);
    if (!pausado.load(std::memory_order_acquire)) NimBLEDevice::startAdvertising();  // não re-anuncia se é a pausa da captura
  }
  void onMTUChange(uint16_t m, ble_gap_conn_desc *) override {
    mtu.store(m, std::memory_order_release);
    evMtuValor.store(m, std::memory_order_release);
    evMtuMudou.store(true, std::memory_order_release);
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

static Retornos retornos;
static Escrita escrita;

// O NimBLE tem poucos buffers: se a fila de saída encher, espera um pouco (até 50 ms por pacote).
static bool notificar(const uint8_t *d, size_t n) {
  for (int tentativa = 0; tentativa < 10 && ligado.load(std::memory_order_acquire); tentativa++) {
    // ble_gattc_notify_custom consome o mbuf mesmo quando falha: cada tentativa monta outro.
    os_mbuf *om = ble_hs_mbuf_from_flat(d, n);
    if (om && ble_gattc_notify_custom(conexao.load(std::memory_order_acquire), tx->getHandle(), om) == 0) return true;
    vTaskDelay(pdMS_TO_TICKS(5));
  }
  return false;
}

void bleEnviar(const String &s) {
  if (!ligado.load(std::memory_order_acquire) || !tx) return;
  uint16_t m = mtu.load(std::memory_order_acquire);
  size_t pedaco = (m > 23 ? m : 23) - 3 - 1;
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
      if (!notificar(buf, 1) && ligado.load(std::memory_order_acquire) && servidor) {
        servidor->disconnect(conexao.load(std::memory_order_acquire));
      }
      return;
    }
    if (total == 0) break;
  }
}

void bleFechar() {
  if (ligado.load(std::memory_order_acquire) && servidor) {
    servidor->disconnect(conexao.load(std::memory_order_acquire));
  }
}

// Desliga o Bluetooth e libera o controlador do rádio, para o Wi-Fi poder usar RX contínuo na captura do ESPZcrack.
void blePausar() {
  if (pausado.exchange(true, std::memory_order_acq_rel)) return;
  if (ligado.exchange(false, std::memory_order_acq_rel)) fechou(CANAL_BLE);
  NimBLEDevice::deinit(true);  // desconecta, para o anúncio e devolve a antena ao Wi-Fi
  servidor = nullptr;
  tx = nullptr;
}

// Religa o Bluetooth depois da captura (o app reconecta sozinho pelo último endereço).
void bleRetomar() {
  if (!pausado.exchange(false, std::memory_order_acq_rel)) return;
  iniciarBle();
}

void bleCuidar() {
  if (evConectou.exchange(false, std::memory_order_acq_rel)) {
    registrar("BLE: conectou (intervalo %u)", (unsigned)evItvl.load(std::memory_order_acquire));
  }
  if (evMtuMudou.exchange(false, std::memory_order_acq_rel)) {
    registrar("BLE: MTU %u", (unsigned)evMtuValor.load(std::memory_order_acquire));
  }
  if (evDesconectou.exchange(false, std::memory_order_acq_rel)) {
    registrar("BLE: desconectou");
  }
}

void iniciarBle() {
  NimBLEDevice::init(NOME_BLE);
  NimBLEDevice::setMTU(247);
  NimBLEDevice::setPower(ESP_PWR_LVL_P9);
  servidor = NimBLEDevice::createServer();
  servidor->setCallbacks(&retornos, false);
  NimBLEService *svc = servidor->createService(UUID_SERVICO);
  tx = svc->createCharacteristic(UUID_TX, NIMBLE_PROPERTY::NOTIFY);
  NimBLECharacteristic *rx = svc->createCharacteristic(UUID_RX, NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_NR);
  rx->setCallbacks(&escrita);
  svc->start();
  NimBLEAdvertising *adv = NimBLEDevice::getAdvertising();
  adv->addServiceUUID(UUID_SERVICO);
  adv->setScanResponse(true);  // o nome vai na resposta (o UUID de 128 bits ocupa o anúncio)
  NimBLEDevice::startAdvertising();
}
