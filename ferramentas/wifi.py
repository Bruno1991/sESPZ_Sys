"""Ensina ao ESPZ a rede de casa, pelo USB. A senha não aparece na tela nem fica em arquivo.
Também dá para escolher a rede pelo app: aba Aparelho > Buscar redes.

  python ferramentas/wifi.py --porta COM3
"""
import argparse
import getpass
import json
import sys
import time

import serial


def main():
    p = argparse.ArgumentParser(description="Configura a rede Wi-Fi do ESPZ via USB serial.")
    p.add_argument("--porta", default="COM3")
    a = p.parse_args()
    ssid = input("Nome da rede (2,4 GHz): ").strip()
    senha = getpass.getpass("Senha (não aparece ao digitar): ")

    s = serial.Serial()
    s.port, s.baudrate, s.timeout = a.porta, 115200, 1
    s.dtr = s.rts = False  # não reinicia o ESP32
    try:
        s.open()
        s.reset_input_buffer()
        s.write(b"wifi " + json.dumps({"ssid": ssid, "senha": senha}).encode("utf-8") + b"\n")
        print("Conectando...")
        fim = time.time() + 35
        while time.time() < fim:
            r = s.readline().decode("utf-8", "replace").strip()
            if "Wi-Fi conectado" in r:
                print("Pronto! Abra no celular ou PC:", r.split()[-1], "(ou http://espz.local)")
                return
            if "não conectou" in r or r == "wifi invalido":
                sys.exit("Não conectou. Confira o nome, a senha e se a rede é de 2,4 GHz.")
        sys.exit("O ESP32 não respondeu.")
    except serial.SerialException as e:
        sys.exit(f"Erro na porta serial {a.porta}: {e}")
    finally:
        if s.is_open:
            s.close()


if __name__ == "__main__":
    main()
