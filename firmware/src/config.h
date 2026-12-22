#pragma once
// Versão, pinos e limites do ESPZ. Pinos: docs/hardware.md (o que está medido e o que é proposta).

#define VERSAO "0.4.0"
#define NOME_REDE "espz"   // espz.local e nome no roteador
#define NOME_BLE "ESPZ"

// Placa
#define PINO_BOOT 0        // botão BOOT: segurar 5 s apaga PIN e Wi-Fi
#define SEGURAR_BOOT_MS 5000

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
#define SERIAL_TIMEOUT_MS 20000  // timeout de inatividade da sessão USB serial
#define FILA_MAX_BYTES 16384  // mensagens recebidas esperando o loop()

// ESPZcrack: captura de PMKID/handshake no modo monitor
#define CRACK_CAPTURA_MAX_S 60  // tempo máximo de uma captura antes de desistir (o BT fica desligado nesse tempo)
#define CRACK_ESSID_MAX 32      // tamanho máximo do nome da rede
// Deauth (forçar reassociação na própria rede alvo, para o handshake aparecer sem reconectar à mão)
#define CRACK_DEAUTH_INTERVALO_MS 2500  // intervalo entre rajadas de deauth durante a captura
#define CRACK_DEAUTH_RAJADA 4           // quadros por destino em cada rajada
#define CRACK_DEAUTH_ESTACOES 8         // estações distintas do alvo lembradas para deauth dirigido
#define CRACK_DEAUTH_PAUSA_MS 3000      // ao ver EAPOL (handshake em andamento), pausa o deauth esse tempo p/ não cortar o M2
// PCAP: quadros EAPOL crus guardados para exportar um .pcap (diagnóstico no Wireshark). 8 x 256 = 2 KB de RAM;
// o .pcap em base64 cabe folgado no resultado (MAX_MENSAGEM 8192).
#define CRACK_PCAP_QUADROS 8       // quantos quadros EAPOL crus guardar
#define CRACK_PCAP_QUADRO_MAX 256  // bytes por quadro guardado
