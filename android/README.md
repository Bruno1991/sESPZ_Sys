# ESPZ para Android

App `br.saile.espz`: a mesma página do ESPZ (`../web`) numa WebView, conectada ao aparelho por **Bluetooth LE**. A
WebView do Android não tem Web Bluetooth; por isso o Bluetooth fica no app e a página fala com ele pelo objeto
`EspzNativo` (contrato em [../docs/protocolo.md](../docs/protocolo.md), "Ponte do app Android").

## Compilar

No Git Bash, dentro de `android/` (precisa de `local.properties` com `sdk.dir=C:/dev/android-sdk`, fora do git):

```bash
export JAVA_HOME=/c/dev/jdk-17.0.2
./gradlew testDebugUnitTest        # testes dos pedaços do Bluetooth
./gradlew assembleDebug            # app/build/outputs/apk/debug/app-debug.apk (br.saile.espz.debug)
./gradlew assembleRelease          # app/build/outputs/apk/release/app-release.apk
```

## Assinatura

O release é assinado com as variáveis `ESPZ_KEYSTORE_FILE`, `ESPZ_KEYSTORE_PASSWORD`, `ESPZ_KEY_ALIAS` e
`ESPZ_KEY_PASSWORD`, lidas do ambiente ou de `C:\dev\.env` (outro arquivo: `ESPZ_ENV_FILE`). A chave fica em
`C:\dev\.secrets`, nunca no repositório. Sem as variáveis, o release sai sem assinatura em vez de falhar.

## Como a página entra no APK

A tarefa `copiarPagina` copia `../web` para `app/build/generated/assets/pagina/web` antes de cada build, e esse diretório
é pasta de assets. O `WebViewAssetLoader` serve os arquivos em `https://appassets.androidplatform.net/web/index.html`
(sem `file://`). Mudou a página? Basta compilar de novo.

## Partes

| Arquivo | O que faz |
|---|---|
| `MainActivity.kt` | WebView, permissões, ligar o Bluetooth, escolha de arquivo e gravação em Downloads/ESPZ |
| `Ble.kt` | procura (último endereço primeiro, depois pelo serviço Nordic UART ou pelo nome `ESPZ`), conexão, MTU 247, fila de escrita |
| `Pedacos.kt` | divide e remonta as mensagens (1 byte de controle por pacote, até 8192 bytes) |
| `PonteJs.kt` | o objeto `EspzNativo` da página |
