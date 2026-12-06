# Alexandrus Ponte

App auxiliar minúsculo para Windows que captura o áudio de **um único processo** (WASAPI application/process loopback) e o transmite como PCM por um WebSocket em localhost para a página web. Desde a 0.2 também faz o **Remote Play**: injeta no Windows o teclado, o mouse e os controles de quem assiste à transmissão.

- Formato: PCM s16le, estéreo, 48 kHz, em quadros binários enviados assim que cada pacote do WASAPI é lido.
- Protocolo: ver a seção "Alexandrus Ponte" em `packages/protocol/src/index.ts`.

## Requisitos

- Windows 10 2004 (build 19041) ou superior, ou Windows 11. A Microsoft documenta o process loopback a partir do build 20348, mas o OBS o usa desde o Windows 10 2004; o app testa a ativação em tempo de execução.
- .NET Framework 4.x (já incluso no Windows). Nada a instalar.

## Compilar

```powershell
powershell -ExecutionPolicy Bypass -File native/ponte/build.ps1
```

Gera `native/ponte/bin/AlexandrusPonte.exe` (usa o `csc.exe` do .NET Framework; C# 5).

## Executar

```powershell
bin\AlexandrusPonte.exe                    # serve em ws://127.0.0.1:47613
bin\AlexandrusPonte.exe --port 50000
bin\AlexandrusPonte.exe --allow-origin https://meu.site   # repetível
bin\AlexandrusPonte.exe --allow-no-origin                 # só para testes locais
bin\AlexandrusPonte.exe --list                            # lista sessões de áudio (JSON)
bin\AlexandrusPonte.exe --capture <pid> <segundos> saida.wav [--exclude]
```

`--capture` grava um WAV e imprime o pico (valor absoluto máximo de amostra) e o total de bytes.

## Teste com Node

```powershell
node native/ponte/tools/ws-smoke.mjs <pid-com-audio> [porta]
```

Com o Ponte rodando, verifica que uma origem não permitida recebe 403, faz hello/ping/list/start, conta os bytes binários por 2 s (esperado ~384000) e envia stop. Usa o pacote `ws` de `node_modules`.

## Status sem WebSocket

`GET http://127.0.0.1:47613/status` devolve `{ app, version, windowsBuild, processLoopback, connected, capturing }`, com CORS liberado só para as origens permitidas (outras recebem `403`). O site usa isso na verificação “Seu computador está pronto?”: como a Ponte atende um WebSocket por vez, abrir um segundo derrubaria a captura de uma transmissão em andamento.

## Segurança

- Escuta apenas em `127.0.0.1`.
- Checa o cabeçalho `Origin` contra uma lista: `http://localhost:5173`, `http://127.0.0.1:5173`, `http://localhost:8790`, `http://127.0.0.1:8790`, o site publicado `https://alexandrus.vercel.app` e as passadas com `--allow-origin`. Origem ausente ou fora da lista recebe `403 Forbidden` (ausente só é aceita com `--allow-no-origin`).
- Um cliente por vez: nova conexão substitui a anterior. Mensagens de entrada limitadas a 64 KB.

## Limitações conhecidas

- O processo precisa estar produzindo áudio pelo motor de áudio do Windows.
- Streams WASAPI em modo exclusivo e alguns jogos protegidos por anti-cheat podem não ser capturáveis.
- Áudio de processo filho/auxiliar (ex.: navegadores): capture o PID que é dono da sessão de áudio (veja `list`). O modo `include` inclui a árvore de processos filhos do PID alvo; `exclude` captura tudo menos essa árvore.
- Só o modo `include` detecta o fim do processo (`process-exited`).

## Remote Play (0.2)

Segundo cliente WebSocket em `ws://127.0.0.1:47613/input`, separado do áudio (uma conexão nova em `/input` substitui só a anterior em `/input`). Protocolo: `PonteInputClientMessage` / `PonteInputServerMessage` em `packages/protocol/src/remote-play.ts`. `GET /status` passa a informar `input`, `gamepad` (driver disponível) e `armed`.

- **Teclado:** `SendInput` com `KEYEVENTF_SCANCODE` (+ `EXTENDEDKEY` para setas, Insert/Delete, Ctrl/Alt direitos, Enter do teclado numérico…).
- **Mouse:** absoluto (`MOUSEEVENTF_ABSOLUTE | VIRTUALDESK`, mapeado na janela alvo ou no monitor) ou relativo; botões esquerdo, direito, meio, voltar e avançar; roda vertical e horizontal. O processo é DPI-aware por monitor.
- **Controles:** Xbox 360 ou DualShock 4 virtuais pelo driver **ViGEmBus** (`DeviceIoControl` direto, sem `ViGEmClient.dll`). Sem o driver, teclado e mouse continuam funcionando e `hello.gamepad` é `false` com o motivo em `gamepadError`.
- **Proteções:** nada passa sem `arm`; com alvo janela, teclado/mouse só com uma janela daquele processo em primeiro plano; tecla Windows, Alt+Tab, Alt+F4, Alt+Esc, Ctrl+Esc e Ctrl+Shift+Esc descartados; atalho global `Ctrl+Shift+F11` desarma; desconectar solta tudo e desliga os controles.

### Dependências

- Teclado e mouse: nada além da Ponte.
- Controle: driver ViGEmBus instalado (é o mesmo usado pelo DS4Windows e outros). O projeto do ViGEmBus foi arquivado pelo autor em 2023, mas o instalador final continua funcionando no Windows 10/11.

### Testar

```powershell
node native/ponte/tools/input-smoke.mjs
```

Sobe uma Ponte na porta 47699 e uma janela de teste que registra o que recebe (`tools/janela-teste.ps1`), e confere cada tipo de comando, os bloqueios, o atalho e os controles virtuais (o Xbox 360 pelo XInput, `tools/xinput.ps1`). A janela de teste vem para a frente por alguns segundos.

### Limites

- Jogos abertos como administrador só recebem comandos com a Ponte também como administrador (UIPI).
- Alguns anti-cheats ignoram entrada injetada ou bloqueiam controles virtuais.
