"""Ensina ao ESPZ a rede de casa, pelo USB. A senha não aparece na tela nem fica em arquivo.
Também dá para escolher a rede no próprio display: Configurações > Wi-Fi.

  python ferramentas/wifi.py --porta COM3
"""
import argparse, getpass, json, sys, time
import serial

p = argparse.ArgumentParser()
p.add_argument("--porta", default="COM3")
a = p.parse_args()
ssid = input("Nome da rede (2,4 GHz): ").strip()
senha = getpass.getpass("Senha (não aparece ao digitar): ")
s = serial.Serial()
s.port, s.baudrate, s.timeout = a.porta, 115200, 1
s.dtr = s.rts = False  # não reinicia o ESP32
s.open()
s.reset_input_buffer()
s.write(b"wifi " + json.dumps({"ssid": ssid, "senha": senha}).encode() + b"\n")
print("Conectando...")
fim = time.time() + 35
while time.time() < fim:
    r = s.readline().decode("utf-8", "replace").strip()
    if "Wi-Fi conectado" in r:
        sys.exit(print("Pronto! Abra no celular ou PC:", r.split()[-1], "(ou http://espz.local)"))
    if "não conectou" in r or r == "wifi invalido":
        sys.exit("Não conectou. Confira o nome, a senha e se a rede é de 2,4 GHz.")
sys.exit("O ESP32 não respondeu.")
