#pragma once
// Versão, pinos e limites do ESPZ. Pinos: docs/hardware.md (o que está medido e o que é proposta).

#define VERSAO "0.2.0"
#define NOME_REDE "espz"   // espz.local e nome no roteador
#define NOME_BLE "ESPZ"

// Placa
#define PINO_BOOT 0        // botão BOOT: segurar 5 s apaga PIN e Wi-Fi
#define SEGURAR_BOOT_MS 5000

// Infravermelho (RMT, 1 tick = 1 µs)
#define PINO_IR_TX 25      // emissor por transistor, ativo em nível alto
#define PINO_IR_RX 35      // receptor tipo TSOP/VS1838 (saída em nível baixo com sinal)
#define IR_MAX_TEMPOS 1024 // marcas e espaços de um sinal
#define IR_FIM_US 12000    // silêncio que encerra uma captura
#define IR_APRENDER_MAX_S 30

// Bateria: divisor 100k/100k no GPIO34 (metade da tensão); abaixo do mínimo, sem bateria
#define PINO_BATERIA 34
#define BATERIA_DIVISOR 2.0f
#define BATERIA_MINIMA_MV 2500

// Pinos que o módulo `pino` aceita (o resto é do sistema ou reservado aos módulos)
#define PINOS_SAIDA {2, 4, 13, 14, 17, 32, 33}
#define PINOS_ENTRADA {2, 4, 13, 14, 17, 32, 33, 36, 39}

// PIN e Wi-Fi
#define PIN_ERROS_MAX 5          // erros seguidos que bloqueiam a entrada
#define PIN_BLOQUEIO_MS 60000    // quanto tempo fica bloqueada
#define WIFI_TESTE_MS 25000      // desiste de uma rede nova que não conectou
#define WIFI_RECONECTAR_MS 30000 // intervalo entre tentativas na rede salva

// Conexões e mensagens
#define MAX_CONEXOES 4     // WebSocket + Bluetooth, já com PIN
#define MAX_MENSAGEM 8192  // bytes de uma mensagem JSON, nos dois sentidos
#define ESTADO_MS 5000     // estado periódico para os conectados
#define ENTRAR_MS 60000    // prazo para mandar o PIN depois de conectar
#define FILA_MAX_BYTES 16384  // mensagens recebidas esperando o loop()
