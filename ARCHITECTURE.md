# Alexandrus — arquitetura

Alexandrus transmite a tela (ou uma janela, uma aba, um jogo) para outras pessoas
em tempo real, levando junto **só o som da fonte**. A voz continua no Discord.
Este documento explica o que cada parte faz, por que foi escolhida e onde estão
os limites reais de cada método.

```
┌───────────────────────────── PC do anfitrião (Windows) ─────────────────────────────┐
│                                                                                     │
│  Jogo.exe ──(áudio)──┐                          Discord.exe (voz)  ✗ não capturado   │
│      │               │ WASAPI process loopback                                      │
│      │ (imagem)      ▼                                                              │
│      │        Alexandrus Ponte  ── ws://127.0.0.1:47613 (PCM 48 kHz s16) ──┐        │
│      ▼                                                                  │          │
│  getDisplayMedia (Chrome/Edge) ── vídeo ──► Alexandrus (navegador) ◄─────┘          │
│                                                │ AudioWorklet → faixa de áudio      │
└────────────────────────────────────────────────┼────────────────────────────────────┘
                                                 │ WebRTC (vídeo + áudio, DTLS-SRTP)
                     sinalização (WebSocket /ws) │ uma conexão por espectador (malha)
┌────────────────────┐                           ▼
│ Servidor Alexandrus│◄────────────── Navegador do espectador (PC, tablet, celular)
│ salas, ofertas/ICE,│
│ STUN/TURN, estático│
└────────────────────┘
```

## Partes

| Parte | Onde | Tecnologia | Papel |
| --- | --- | --- | --- |
| Web | `apps/web` | Vite, React 19, TypeScript, CSS próprio | Interface, captura (`getDisplayMedia`), WebRTC, player |
| Servidor | `apps/server` | Node 24 (TypeScript sem build), `ws` | Salas, sinalização, credenciais STUN/TURN, arquivos estáticos |
| Protocolo | `packages/protocol` | TypeScript puro | Tipos e regras compartilhados (mensagens, códigos de sala, limites) |
| Ponte | `native/ponte` | C# (.NET Framework 4.8, já presente no Windows), WASAPI | Captura o áudio de **um processo** e entrega ao navegador |

### Por que estas escolhas

- **Navegador como cliente principal.** Chrome e Edge no Windows já têm captura de
  tela com aceleração (Windows Graphics Capture), codificação por hardware e
  WebRTC maduro. Quem assiste não instala nada, inclusive no celular.
- **React + CSS próprio, sem framework de UI.** A identidade Frutiger Aero vive de
  gradientes, vidro, reflexos e camadas; bibliotecas de componentes trazem uma
  estética pronta que teríamos que desfazer. Rotas com `react-router`.
- **Node com TypeScript nativo.** O servidor é pequeno e de I/O; rodar `.ts` direto
  no Node 24 elimina etapa de build e compartilha o protocolo com o navegador.
- **Ponte em C#/.NET Framework.** O .NET Framework 4.8 vem com o Windows 10/11, então
  a ponte é um `.exe` de poucos KB sem instalador nem runtime extra. A API que
  importa (process loopback) é COM puro; não precisa de Electron nem Rust.
- **Malha (mesh) antes de SFU.** Para o caso de uso (amigos numa call) a malha é
  a menor latência possível e não exige servidor de mídia. O custo é o upload de
  quem compartilha: cada pessoa que assiste recebe uma cópia. Limite padrão: 12
  espectadores.
- **Várias telas por sala (protocolo 2).** Qualquer participante pode compartilhar
  (o anfitrião sempre; os outros se ele deixar ligado "Todos podem compartilhar"),
  até 4 telas ao vivo. Quem assiste é quem pede a conexão (`request-offer`) e a
  fecha ao trocar de tela (`bye`): no modo foco cada pessoa recebe só a tela que
  está vendo; no lado a lado, todas. Ninguém assistindo = nada enviado.

## Áudio — o problema central

Objetivo: o espectador ouve o jogo pelo Alexandrus e a voz pelo Discord, sem ouvir
a própria voz de volta e sem som duplicado. Para isso o Alexandrus **não pode
capturar a saída inteira do Windows** (que contém a call do Discord).

### O que cada método entrega de verdade

| Método | Vídeo | Áudio | Isolado do Discord? | Requisito |
| --- | --- | --- | --- | --- |
| Aba do navegador | aba | som da aba | **Sim** | Chrome/Edge |
| Janela (navegador) | janela | som da janela, quando o navegador oferece (`windowAudio`, Chrome 141+) | Sim, quando há faixa de áudio | Chrome/Edge recentes; o Alexandrus verifica se a faixa veio |
| Tela inteira (navegador) | monitor | som do **sistema inteiro** | **Não** — inclui a call | Chrome/Edge; o Alexandrus avisa e deixa desligado por padrão |
| Jogo/app com a Ponte | janela ou monitor (navegador) | som **de um processo** (WASAPI process loopback) | **Sim** | Windows 10 2004+ / 11 e a Ponte aberta |
| Tudo menos o Discord (Ponte) | qualquer | sistema inteiro **exceto** a árvore de processos escolhida | Sim | Windows 10 2004+ / 11 e a Ponte aberta |
| PS Remote Play | janela do Remote Play | padrão: o som do app pelo navegador ("Compartilhar também o áudio do app", Windows 11 + Chrome/Edge 141+); com a Ponte, só o processo `RemotePlay.exe` ou "tudo menos o Discord"; Ponte fechada cai para o navegador (nunca mudo); sistema inteiro só com consentimento | Sim, exceto no sistema inteiro | Windows 11 + Chrome/Edge 141+ sem instalar nada; Ponte nos outros casos |

### PS Remote Play sem travar

O Remote Play precisa de internet folgada (a Sony recomenda 15 Mbps livres) e
de processador para decodificar o jogo. Como a malha manda uma cópia para cada
espectador, a fonte "PS Remote Play" usa perfis leves (720p; 30 ou 60 FPS) e um
**teto total de envio** (`CaptureSettings.budget` → `SenderLimits.totalBudget`):
cada espectador conectado recebe no máximo total ÷ espectadores, redividido
quando alguém entra ou sai. O Chrome não informa o título da janela capturada
(o rótulo é `window:<id>:<n>`), então o site não confere se a janela escolhida é
mesmo o Remote Play: a interface só orienta. Quem transmite vê um medidor do som
que está saindo e um aviso se a fonte ficar muda por 15 s.

Regras que o Alexandrus segue:

1. **Microfone nunca é capturado.** Nenhuma chamada a `getUserMedia` existe no projeto.
2. **"Áudio da fonte" é um interruptor real**: desligar põe a faixa em
   `enabled = false`, o que faz o WebRTC enviar silêncio imediatamente.
3. **O rótulo diz a verdade.** Depois da captura, o Alexandrus lê
   `track.getSettings().displaySurface` e quantas faixas de áudio vieram, e só então
   decide o rótulo (`tab`, `window`, `system`, `process`…). Se o navegador não
   entregou áudio, a interface diz isso e sugere a Ponte.
4. **Áudio do sistema inteiro é opt-in e vem com aviso** de eco.
5. **Processamento de voz desligado** na faixa de áudio da fonte
   (`echoCancellation`, `noiseSuppression`, `autoGainControl` = false) e Opus estéreo
   a 128–192 kbps: é música e efeito de jogo, não voz.

### Por que existe uma Ponte

O navegador não expõe "capturar o áudio do processo X". A API do Windows que faz
isso é o **WASAPI application loopback** (`ActivateAudioInterfaceAsync` com
`VAD\Process_Loopback` e `PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE`, ou
`EXCLUDE_…` para "tudo menos X"). A mesma API é usada pelo OBS na fonte "Captura
de áudio de aplicativo".

- A Microsoft documenta o recurso a partir do build 20348; o OBS o usa desde o
  Windows 10 2004 (build 19041). A Ponte testa a ativação em tempo de execução e
  informa falha com o código de erro, em vez de supor.
- Só funciona para processos que tocam som pelo mecanismo de áudio do Windows.
  Fluxos em modo exclusivo e alguns jogos com anti-cheat podem não ser capturáveis.
- O modo INCLUDE pega o processo e os filhos. Escolha o processo que aparece na
  lista de sessões de áudio (a Ponte lista exatamente esses).

**Transporte Ponte → página:** WebSocket em `127.0.0.1:47613`, PCM 16-bit estéreo
48 kHz, pacotes enviados assim que o WASAPI os entrega (~10 ms). Na página, um
`AudioWorklet` com buffer elástico (alvo ~40 ms, descarta excesso acima de ~150 ms)
alimenta um `MediaStreamAudioDestinationNode`, cuja faixa entra na conexão WebRTC
como qualquer outra.

**Segurança da Ponte:** escuta só em loopback e recusa qualquer `Origin` fora da
lista permitida (servidor de desenvolvimento e o domínio de produção, configurável
com `--allow-origin`). O Chrome 142+ ainda pede ao usuário a permissão de "rede
local" quando uma página pública fala com `127.0.0.1`; por isso, fora do
localhost, o site só procura a Ponte depois de um clique.

**Um cliente por vez:** a Ponte atende um único WebSocket; uma conexão nova
encerra a anterior. A verificação do site ("Seu computador está pronto?") usa
`GET /status` (JSON com CORS restrito às mesmas origens) justamente para não
derrubar a captura de uma transmissão aberta em outra aba.

### Eco do lado de quem assiste

Se o espectador usa caixas de som, o microfone dele no Discord pode captar o som
do jogo que o Alexandrus está tocando, e esse som volta para a call. Isso é
resolvido pelo cancelamento de eco do Discord ou por fone de ouvido; o Alexandrus
mostra a dica uma vez, na entrada da sala.

## Vídeo e latência

- `contentHint` da faixa: `motion` para jogos/vídeo, `detail` para texto e apps.
- `degradationPreference`: `maintain-framerate` em jogos, `maintain-resolution` em texto.
- Teto de bitrate por espectador (`RTCRtpSender.setParameters`) conforme a qualidade
  escolhida (Leve 2,5 · Equilibrada 6 · Alta 12 · Máxima 20 Mbps).
- Preferência de codec: H.264 (codificação por hardware no Windows) e depois VP9/AV1/VP8.
- No espectador, `jitterBufferTarget = 0` pede o menor buffer de reprodução possível.
- Painel de conexão com números reais de `getStats()`: resolução, FPS, bitrate,
  perda de pacotes, RTT.
- Jogos em **tela cheia exclusiva** podem aparecer pretos na captura de janela; use
  "tela cheia sem bordas" ou capture o monitor.

## Salas e sinalização

- Criação por `POST /api/rooms` → código de 6 caracteres (alfabeto sem 0/O/1/I/L) e um
  `hostKey` secreto guardado só no navegador do anfitrião (sessionStorage).
- Pública aparece em "Salas"; privada só por código ou link.
- WebSocket `/ws`: entrar (com a versão do protocolo; página antiga recebe
  `outdated`), lista de participantes para todos, estado da tela de cada um
  (`room.streams`), e ofertas/respostas/ICE entre quaisquer dois participantes.
  Quem compartilha sempre oferece; o ICE diz o lado (`pub`/`sub`) porque duas
  pessoas podem assistir uma à outra ao mesmo tempo.
- O servidor recusa a 5ª tela ao vivo (`stage-full`) e telas de participantes com
  o compartilhamento fechado (`share-closed`); fechar derruba as que estavam no ar.
- Se o anfitrião cair ou recarregar a página, a sala espera 60 s antes de encerrar.
- `GET /api/ice` entrega STUN e, se configurado, credenciais TURN temporárias
  (formato REST do coturn: HMAC-SHA1 com segredo compartilhado).

## Playground

Um mundinho dentro de cada sala para quem assiste brincar sem sair do vídeo:
aquário compartilhado (Lagoa Aqua), Bolhas com ranking da sala, quadro
coletivo (Ateliê), roleta (Roda da Sorte), sons (Concha Sonora), brinquedos
locais (Nuvens), votações (Praça), desafios e eventos visuais (Palco),
números da sala (Farol), mascote (Ninho) e reações por cima do vídeo.

| Peça | Onde |
| --- | --- |
| Tipos, limites, validação, regras de humor/fase | `packages/protocol/src/playground.ts` |
| Motor (estado, permissões, ritmo, spam) — o mesmo nos dois servidores | `packages/protocol/src/playground-engine.ts` |
| Ligação no servidor Node / no Durable Object | `apps/server/src/signaling.ts`, `apps/edge/src/room.ts` |
| Cliente (store, painel, ferramentas, efeitos no palco) | `apps/web/src/features/playground/` |

Decisões:

- **Mesma conexão da sala.** Mensagens `{t:'pg', a}` (cliente) e `{t:'pg', e}`
  (servidor). O servidor anuncia `features: ['playground']` no `joined`; só quem
  entra no Playground (`sync`) recebe eventos dele. Página ou servidor antigo
  continuam funcionando sem o recurso (o painel diz "indisponível").
- **Identidade.** Cada navegador tem um segredo (`cid`, localStorage) que o
  servidor nunca repassa; todo mundo vê só um id público (`pid`). Um voto por
  pessoa, o mesmo peixe ao voltar, silenciamento pelo anfitrião que sobrevive a
  recarregar a página. Uma conexão não troca de identidade no meio.
- **Pouco tráfego.** Peixes nadam por uma função da semente e do relógio do
  servidor; o humor e a fase do mascote saem de carimbos de tempo. Só ações
  trafegam. O quadro manda traços em pedaços de 60 ms e só para quem está com ele
  aberto (`sub: paint`). Estatísticas são pedidas enquanto o Farol está aberto.
- **Servidor decide o que importa.** Sorteio da roleta, quem come a comida,
  contagem de votos, placar válido das Bolhas (rodada de 60 s, teto de pontos).
- **Limites.** Intervalo por pessoa e por sala para reações, sons, eventos,
  comida, roleta, votações e pedidos; teto de traços/pontos no quadro (os mais
  antigos saem), de peixes, pedidos, sugestões e pessoas guardadas. O anfitrião
  liga/desliga cada parte, ativa o modo calmo, define quem cria votações e quem
  limpa o quadro, e silencia participantes.
- **Persistência.** No Node fica em memória com a sala. No Durable Object vai
  para o armazenamento (`pg` e `pgp`) agrupado a cada 1,5 s e volta depois da
  hibernação.
- **Som.** A Concha Sonora é sintetizada no navegador (Web Audio, nada gravado de
  terceiros) e toca só na página. Se a transmissão de alguém capta o som do
  próprio navegador, os efeitos ficam mudos para não entrarem na transmissão.
  Cada pessoa tem volume e silêncio próprios.
- **Desempenho.** Fechado, o painel não existe (nenhum laço roda). Canvas a no
  máximo 60 quadros (aquário 30), pausados com a aba escondida ou fora da tela;
  só transform/opacity animam; teto de partículas e de reações simultâneas.

### Arremessos na tela

Quem assiste joga coisas **na tela de quem transmite** (tomate, ovo, torta,
balão d'água, gosma, confete, buquê, coração, carimbo, pedrinha que trinca o
vidro), passa o rodo para limpar e solta uma mosquinha que todos tentam acertar.

- **Mesmo ponto para todos.** O clique vira coordenada 0–1000 sobre a *imagem*
  (sem as faixas do `object-fit: contain`); cada navegador mede onde a imagem
  está no seu vídeo (`ScreenFx`), então o tomate cai no mesmo lugar do jogo em
  qualquer tamanho de janela.
- **Só no Alexandrus.** Tudo é desenhado por cima do vídeo em cada página; nada
  chega ao computador nem ao jogo de quem transmite.
- **Servidor confere.** Munição por pessoa (10, recarrega 1 a cada 1,4 s), no
  máximo 8 arremessos por segundo na sala, alvo precisa ser uma tela ao vivo, o
  anfitrião desliga em Ajustes (o modo calmo também). A mosca voa por uma função
  do relógio do servidor (`flyPos`, igual nos dois lados) e o tapa é conferido
  contra o trajeto dos últimos 0,5 s.
- **Leve.** Cada mancha é desenhada uma vez fora da página e vira uma imagem (um
  único nó na tela). Ela só anima ao entrar, ao pingar e ao sumir; movimentos
  longos vão pela Web Animations API em px (GPU). Na prévia de quem transmite
  tudo aparece em versão leve, para não disputar máquina com o codificador.

Testes: `apps/server/test/playground.test.ts` (motor e WebSocket),
`apps/web/e2e/playground.e2e.mjs` (três navegadores reais com transmissão ao vivo)
e `apps/web/e2e/arremessos.e2e.mjs` (arremessos, rodo e mosca, com janelas de
tamanhos diferentes).

## Remote Play (quem assiste também joga)

Quem compartilha pode deixar quem está assistindo mandar teclado, mouse e
controle para o PC dele. Os comandos chegam ao Windows como se os dispositivos
estivessem ligados ali: o jogo não sabe a diferença e não precisa estar
instalado no PC de quem assiste.

```
 espectador (navegador)                    quem compartilha (navegador)               PC de quem compartilha
 teclado/mouse/Gamepad API                                                                Windows
   │  RemotePlayViewer                        RemotePlayHost                           Alexandrus Ponte 0.2
   │                                          (permissões, limites, validação)        ├─ SendInput (scancode, mouse)
   ├─ DataChannel 'rp' (confiável) ───────────►│                                      └─ ViGEmBus (Xbox 360 / DualShock 4 virtual)
   └─ DataChannel 'rp-fast' (sem retransmissão)►│── ws://127.0.0.1:47613/input ───────────►
                     mesma RTCPeerConnection do vídeo (DTLS), sem passar pelo servidor
```

### Por que assim

- **Na mesma conexão do vídeo.** O apresentador cria dois `RTCDataChannel`
  junto com a oferta (`Broadcaster.addViewer`). Os comandos vão direto entre os
  dois navegadores, cifrados (DTLS), com a latência do próprio WebRTC e sem
  mudar o servidor de salas (Node e Worker continuam iguais). Só quem está de
  fato recebendo a transmissão tem canal: comando fora da sessão não tem por
  onde chegar. Quando o espectador reconecta (ICE falhou, oferta nova), os
  canais nascem de novo com a conexão.
- **Dois canais.** `rp` (em ordem, garantido) leva teclas, botões, rolagem e o
  estado do Remote Play; `rp-fast` (`ordered: false`, `maxRetransmits: 0`) leva
  movimento do mouse e o estado completo dos controles. Perder um pacote de
  movimento não importa e não pode atrasar uma tecla. Movimento é agrupado por
  quadro no espectador e descartado se o canal encher (rede travada) em vez de
  acumular atraso.
- **A injeção fica na Ponte.** Navegador não aperta teclas no sistema. A Ponte
  (que já roda no PC para o áudio) ganhou um segundo cliente WebSocket,
  `/input`, independente do áudio: ligar o Remote Play não derruba a captura de
  som. Antes de abrir, a página consulta `GET /status` (`input: true` só existe
  na 0.2): uma Ponte 0.1 trataria `/input` como o cliente de áudio.
- **Teclado por scancode.** O espectador manda `KeyboardEvent.code` (posição
  física); quem compartilha traduz pela tabela `KEY_SCANCODES` e a Ponte usa
  `SendInput` com `KEYEVENTF_SCANCODE`. Jogos leem posição (WASD), inclusive por
  DirectInput/Raw Input, e o caractere sai no layout do anfitrião (ABNT2, US…).
- **Mouse em dois modos.** Livre: posição 0..1 dentro da imagem, mapeada pela
  Ponte no retângulo visível da janela alvo (DWM extended frame bounds, o mesmo
  que a captura de janela mostra) ou no monitor, com a Ponte em DPI por monitor.
  Travado: Pointer Lock no espectador e movimento relativo (`MOUSEEVENTF_MOVE`),
  que gera Raw Input como um mouse de verdade — para câmera e tiro.
- **Controle virtual pelo ViGEmBus.** A Ponte fala com o driver por
  `DeviceIoControl` (protocolo portado do ViGEmClient, MIT), sem DLL extra. Cada
  controle de cada espectador vira um Xbox 360 (XInput) ou DualShock 4 (HID) —
  o PS Remote Play só aceita controle de PlayStation. Até 4 no total (limite do
  XInput), 2 por espectador. O espectador manda o estado inteiro a cada mudança
  e a cada 100 ms; sem notícia por 1 s a Ponte põe o controle em repouso.

### Segurança e permissões

| Camada | Regra |
| --- | --- |
| Padrão | Desligado. A configuração vive só na memória da aba: recarregou, desligou. Parou de compartilhar, desligou. |
| Quem | "Todos que assistem" ou "Só quem eu marcar"; bloquear uma pessoa; tipos de dispositivo (teclado, mouse, controle) separados. Não existe pedido de controle. |
| Página de quem compartilha | `parseRpUp` descarta qualquer mensagem fora do formato (tipo, faixa de valores, tecla fora da tabela, mais de 512 bytes, tipo no canal errado). Balde de fichas por pessoa e por canal (400/s rápido, 120/s confiável); estourar 600 vezes em 10 s bloqueia a pessoa até o anfitrião liberar. Soltar tecla/botão sempre passa (nada fica preso). |
| Ponte | Nada passa sem `arm` (alvo escolhido). Alvo "janela": teclado e mouse só valem com uma janela daquele processo em primeiro plano. Tecla Windows nunca passa; Alt+Tab, Alt+F4, Alt+Esc, Ctrl+Esc e Ctrl+Shift+Esc são descartados. Origem conferida como no áudio; só `127.0.0.1`. |
| Corte | Botão "Cortar todos os comandos", o "×" do chip no topo e o atalho global `Ctrl+Shift+F11` (RegisterHotKey na Ponte) desarmam na hora e soltam tudo. Página fechada, Ponte fechada ou outra aba assumindo: solta tudo e desliga os controles virtuais. A janela alvo fechou: desliga sozinho. |

Alvo "tela inteira" (monitor) existe para jogos que não cabem numa janela só,
mas aí os comandos valem em qualquer janela — o painel avisa. Se o alvo é um
navegador, o painel avisa que quem joga pode clicar em outras abas.

### Limites reais

- **Precisa da Ponte 0.2 no PC de quem compartilha** (Windows). Teclado e mouse
  não precisam de mais nada; controle precisa do driver ViGEmBus instalado.
- **Jogos como administrador** só recebem `SendInput` se a Ponte também estiver
  como administrador (UIPI do Windows).
- **Anti-cheat**: alguns jogos ignoram entrada injetada (marca `LLMHF_INJECTED`)
  ou bloqueiam drivers virtuais. O controle ViGEm costuma passar onde o teclado
  injetado não passa, mas não há garantia.
- **Teclado e mouse são um só** no Windows: comandos de várias pessoas se
  misturam (segurar W de um e S de outro). Controles são separados por pessoa.
- **Gamepad API** só existe em contexto seguro (HTTPS ou localhost) e só entrega
  dados com a aba do espectador em foco. Num teste em rede local por
  `http://192.168…` o controle do espectador não aparece; em produção (HTTPS)
  aparece.
- Remote Play vale na tela em foco (não no modo "Lado a lado").
- Latência medida (mesmo PC, com um jogo rodando ao lado): comandos ~5–8 ms
  de ida e volta até a Ponte; imagem ~40–50 ms da tela do anfitrião até a do
  espectador a 60 FPS (30 FPS soma até 33 ms por comando, esperando o próximo
  quadro — o painel oferece "Usar 60 FPS"). Pela internet soma-se a ida e
  volta da rede.

### O que foi feito para baixar o atraso

- **Sem sincronia áudio/vídeo no jogo.** Vídeo e áudio vão em fluxos (msid)
  separados quando o conteúdo não é filme: o navegador de quem assiste deixa de
  segurar cada quadro pelo buffer do áudio. Com som, a mediana caiu de 56 para
  45–50 ms e o pior caso de 112 para ~55 ms; o buffer de vídeo de 17 para 7 ms.
  O modo Filme continua sincronizado (trocar de/para filme reoferece as conexões).
- **Comandos sem esperar quadro:** movimento do mouse sai no próprio evento;
  movimento bruto (Pointer Lock com `unadjustedMovement`, sem aceleração do
  Windows de quem assiste) sai a cada 4 ms; controles lidos a 250 Hz, botão novo
  na hora e analógico no máximo a 125 Hz; rolagem na hora.
- **H.264 por hardware continua o primeiro codec:** VP8/VP9 por software
  perderam resolução por falta de CPU com um jogo aberto.
- **Medidor no painel do espectador:** ping a cada segundo pelo canal de
  comandos, mais a ida e volta da página do anfitrião até a Ponte.

Testes de atraso (não tocam no PC de quem usa: nada vem para a frente):
`node apps/web/e2e/latencia-video.e2e.mjs [--fps 30|60] [--som] [--comandos]`
e `node apps/web/e2e/remoteplay-sem-foco.e2e.mjs`. Todos os testes de Remote
Play sobem uma Ponte própria na porta 47698 (chave de desenvolvimento
`alexandrus:ponte-port`), para nunca encostar na Ponte aberta de quem usa o PC.

### Testes

- `node native/ponte/tools/input-smoke.mjs` — a Ponte sozinha contra uma janela
  de teste (`janela-teste.ps1`) e o XInput (`xinput.ps1`): teclado, mouse
  absoluto/relativo, botões, rolagem, teclas bloqueadas, atalho de pânico,
  soltar tudo ao desconectar, Xbox 360 e DualShock 4 virtuais.
- `node apps/web/e2e/remoteplay-input.e2e.mjs` — ponta a ponta com dois Chromes
  reais: desligado por padrão, teclado, mouse, controle (gamepad simulado no
  espectador visto pelo XInput do anfitrião), quem está jogando, bloquear e
  cortar. Usa a porta padrão da Ponte: feche a sua antes. A janela de teste vem
  para a frente por alguns segundos.

## Implantação

| Peça | Onde | Observação |
| --- | --- | --- |
| Site | Vercel (`alexandrus.vercel.app`), publicado a cada push na `main` | Estático; `VITE_ALEXANDRUS_SERVER` aponta para o servidor de salas |
| Servidor de salas | Cloudflare Worker `alexandrus-servidor` (`apps/edge`) | Um Durable Object por sala (WebSocket com hibernação, alarmes para a espera do anfitrião) e um para a lista pública |
| Servidor Node | `apps/server` | Desenvolvimento local e hospedagem própria; mesmo protocolo |

A Vercel não mantém WebSockets abertos, por isso o servidor de salas fica na
Cloudflare. O WebSocket leva o código na URL (`/ws?code=K7Q2MX`) para o Worker
entregar a conexão ao Durable Object daquela sala; o servidor Node ignora esse
parâmetro, então o mesmo site funciona com os dois.

## Como cresce

| Quando | Mudança | Por quê |
| --- | --- | --- |
| Mais de ~8 espectadores por sala | SFU (LiveKit auto-hospedado ou mediasoup) atrás da mesma interface `Broadcaster` | Tira o custo de upload do anfitrião |
| Muitas salas / vários servidores | Registro de salas em Redis ou um Durable Object por sala | O registro já é uma interface |
| Redes restritas (4G, empresas) | coturn próprio ou TURN gerenciado | Já suportado por variáveis de ambiente |
| Captura sem navegador no PC do anfitrião | App desktop (Tauri/WebView2) reaproveitando a web e a Ponte | Um único instalador; Windows Graphics Capture direto |
| Contas, salas fixas, convites | Autenticação + banco | Hoje as salas são efêmeras por desenho |

## O que ainda não existe (honestidade)

Veja a seção "Estado" do `README.md`; tudo que a interface mostra está ligado a
código real ou aparece marcado como indisponível, com o motivo.
