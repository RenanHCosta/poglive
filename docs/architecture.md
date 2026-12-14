# Poglive — salas privadas

## Escopo atual

Aplicativo independente, sem conta, backend ou servidor de mídia. Salas, captura,
streaming WebRTC, múltiplos players e áudio opcional estão implementados. Desempenho,
60 FPS e áudio seletivo ainda exigem validação contínua entre computadores reais.
O host coordena admissão, presença e signaling WebRTC. Controle de transmissão e
vídeo passam diretamente entre os renderers dos participantes.

```mermaid
flowchart LR
  Perfil[Nome e UUID persistidos] --> Main[Main: RoomService]
  UI[React] <-->|Preload / IPC validado| Main
  Main <-->|TLS 1.3: entrada e presença| Host[Host da sala]
  B[Peer B] <-->|TLS 1.3| Host
  C[Peer C] <-->|TLS 1.3| Host
  RB[Renderer B] <-->|DataChannel + vídeo WebRTC| RC[Renderer C]
  B <-->|IPC signaling| RB
  C <-->|IPC signaling| RC
```

## Estrutura e responsabilidades

```text
src/
  main/
    index.ts                 janela, perfil e ciclo do aplicativo
    ipc.ts                   validação de origem/argumentos e comandos
    room/
      identity.ts            leitura e escrita atômica da identidade
      invite.ts              geração e parsing de convites compactos PL1
      service.ts             coordenação de ações e estado local
      host.ts                admissão, roster e saída
      client.ts              entrada, snapshots e desconexão
    transport/
      certificate.ts         certificado efêmero e pinning
      channel.ts             framing, validação, limites e heartbeat
  preload/index.ts            API restrita: informações, snapshot, comando
  renderer/
    components/              perfil, lobby, sessão, status
    pages/HomePage.tsx
    hooks/                   estado desktop e snapshots de sala
  shared/
    contracts.ts             ponte e estados compartilhados
    schemas/room.ts          identidade, convite, estado e comandos
    protocols/network.ts    união discriminada de mensagens
tests/room.test.ts
```

main/capture/service.ts cuida das fontes e autorizações de captura.
main/signaling/router.ts coordena o encaminhamento; renderer/services/PeerLink.ts
e PeerMesh.ts mantêm PeerConnections e presença. shared/protocols/signaling.ts
valida as mensagens e o lote IPC. discovery/networking, types/states separados só serão criados se
necessários. Evitamos diretórios vazios e camadas que apenas repassam chamadas.
Contratos não dependem de Electron. Rust/Tauri poderão substituir adaptadores;
captura/codecs/WebView precisarão de avaliação própria nessa migração.

## Identidade e estado

Sem perfil salvo, a UI pede nome. Salvar gera peerId com randomUUID e persiste
identity.json em userData. Mudanças de nome preservam o ID e são permitidas fora
da sala. Escrita temporária seguida de rename evita arquivo parcialmente escrito.
Arquivo inválido é preservado e causa erro explícito, em vez de identidade nova
silenciosa. Diretórios de perfis permitem duas instâncias independentes.
Uma instância por perfil impede gravações concorrentes no mesmo arquivo.

Estados da sala são uniões discriminadas: IDLE, CONNECTING, HOSTING, JOINED,
DISCONNECTED. HOSTING inclui convite e snapshot; JOINED inclui snapshot sem segredo.
Ações assíncronas são serializadas. O renderer consulta snapshots a cada 750 ms,
sem acesso direto aos sockets ou ao sistema de arquivos.

A identidade de rede é declarada pelo cliente; UUID não é autenticação. Quem tem
o segredo pode escolher outro nome/UUID. O host rejeita duplicação de ID ativa,
mas não faz verificação de pessoa, banimento persistente ou prevenção de Sybil.

## Convite e conexão

Formato textual: VS1. + base64url de JSON estrito:

```typescript
interface InviteV1 {
  version: 1;
  host: string; // IPv4 da interface selecionada
  port: number; // TCP, escolhido pelo SO
  roomId: string; // UUID aleatório da sala
  secret: string; // randomBytes(32), base64url
  fingerprint: string; // SHA-256 do certificado DER, 64 hex
}
```

O código contém os dados para conexão direta, não exige consulta externa.
IPv4 literal evita resolução DNS. O parser limita tamanho, versão e campos,
rejeita conteúdo adicional e verifica codificação canônica.
Base64url é transporte, não confidencialidade. Compartilhar o código inteiro
concede acesso à sala. Convites nunca são registrados nem enviados em broadcast; uma sala
pública o entrega por unicast a quem a procurar na mesma sub-rede (abaixo).

O host escuta apenas no endereço escolhido, em porta dinâmica; não em todas as
interfaces. Loopback serve duas instâncias locais. IPv4 Wi-Fi/Ethernet serve a LAN.

## Descoberta na rede

Salas criadas como públicas (padrão na UI; `CREATE_ROOM.public`) aparecem na tela inicial
de quem está na mesma rede, sem colar o convite. Não há servidor:
`main/networking/discovery.ts` faz pergunta e resposta em UDP na porta fixa `52110`, fora
da faixa WebRTC.

- `DiscoveryScanner`: enquanto a tela inicial está aberta e fora de sala, o renderer chama
  `room:discovery-scan` a cada 2,5 s. Cada chamada envia `PROBE` (nonce aleatório) ao
  broadcast direcionado de cada interface IPv4 (endereço | ~máscara, por exemplo
  `192.168.0.255` e `26.255.255.255` no Radmin) e a `127.0.0.1`. O Windows só envia
  `255.255.255.255` pela interface principal, por isso um destino por adaptador. O socket
  efêmero fecha após 10 s sem chamadas.
- `DiscoveryResponder`: o host público escuta `0.0.0.0:52110` com `reuseAddr` (vários
  perfis no mesmo PC). Responde por unicast com `ROOM` (nonce, versão do protocolo da sala,
  roomId, nomes, ocupação e convite) somente a origens na sub-rede da interface da sala
  (ou loopback, para sala em loopback), com limite de 100 respostas/s e 10/s por origem.
  Falha ao abrir a porta não impede a sala; ela só não aparece.
- Validação no cliente: pacote de até 1 KiB, schema Zod, nonce de um dos últimos 8
  probes e convite decodificado cujo IPv4 seja o remetente e cujo roomId confira. Uma
  resposta não consegue apontar para outra máquina. Entradas expiram em 8 s; a lista não
  passa de 64. Salas com outra versão do protocolo aparecem sem convite e não podem ser
  abertas. Os objetos descartam campos desconhecidos para versões futuras continuarem
  listáveis.

Entrar pela lista usa o mesmo `JOIN_ROOM` com o convite: TLS com pin, segredo e
admissão não mudam. O efeito de segurança é deliberado: qualquer pessoa da sub-rede
(inclusive membros desconhecidos de uma rede Radmin pública) recebe o convite de uma sala
pública. Salas privadas não abrem a porta de descoberta. Redes que bloqueiam broadcast
ou isolam clientes não mostram salas; o convite continua como alternativa. No mesmo PC,
o probe unicast a `127.0.0.1` chega a apenas um dos sockets compartilhados.

## Transporte seguro

TLS 1.3 nativo, certificado EC P-256/SHA-256 novo a cada sala. Certificado/chave
privada ficam em memória, sem gravação em disco. Validade: 7 dias.
A dependência [selfsigned](https://github.com/jfromaniello/selfsigned) gera X.509
usando crypto nativo; não implementamos certificados ou criptografia própria.

O cliente conclui TLS e compara SHA-256 do certificado apresentado com o pin do
convite, além do período de validade. Somente depois instala o canal de mensagens
e envia ROOM_JOIN com segredo. Não usa autoridades certificadoras públicas como
fonte de confiança: rejectUnauthorized=false está restrito a esse socket porque
o critério é o pin exato, verificado obrigatoriamente antes de dados da aplicação.
Não existe fallback que aceite pin incorreto. Há teste que comprova zero bytes
de aplicação enviados para host com certificado diferente.

O host compara o segredo com timingSafeEqual antes de aceitar o participante.
Segredo incorreto, ID duplicado e sala cheia geram recusa sem revelar o roster.
Certificado e segredo são separados: um membro com convite não possui a chave
privada do host original. Entretanto, quem conseguir substituir o convite por
outro completo controla o destino; compartilhe por canal confiável.

Base técnica: [Node TLS](https://nodejs.org/api/tls.html).
A cifra PSK inicialmente avaliada funcionou no Node de desenvolvimento mas não
no Electron; o transporte final acima foi validado em ambos os runtimes.
Não há mudança global em TLS, Chromium, CSP ou webSecurity.

## Protocolo e autoridade

Todas as mensagens têm version=5 (`PROTOCOL_VERSION`) e type discriminado; Zod infere
NetworkMessage. A versão 2 adicionou presença de voz e chat; a 3, respostas, edição e
exclusão no chat, reações, miniaturas e remoção de membros. Builds anteriores são
recusados já no convite (prefixo `PL5.`). A versão 4 acrescenta uma faixa WebRTC
para câmera; a 5, a lista de quem assiste cada transmissão e salas com mais de oito
pessoas. A partir da v3, mensagens com a versão atual
e um `type` desconhecido são ignoradas (contam no limite de taxa), tanto no canal TLS
quanto no canal de controle WebRTC. Recursos aditivos não exigem nova versão; um tipo
conhecido com formato inválido continua encerrando a conexão.
Framing: 4 bytes unsigned big-endian de tamanho + JSON UTF-8, no máximo 64 KiB.
Limites: teto técnico de 64 participantes (`MAX_PEERS`: o snapshot cabe em um frame e a
faixa UDP não se esgota; a malha completa deixa de ser prática bem antes), 72 conexões
simultâneas, handshake/admissão de 5 s, 120 frames por segundo de cada membro para o host
e 4000 do host para cada membro (o host retransmite signaling e presença de todos, o que
cresce com a sala), fila de saída de até 4 MiB. A fila de signaling entre o main e o
renderer descarta o excedente em vez de encerrar a sala: um sinal perdido só derruba
aquele link, que tenta de novo sozinho.
Payloads malformados e mensagens fora do estado permitido encerram a conexão.
Estas defesas limitam recursos, mas não prometem resistir a DoS de rede dedicado.

| Mensagem                      | Uso                                                        |
| ----------------------------- | ---------------------------------------------------------- |
| ROOM_JOIN                     | roomId, segredo e identidade; primeira mensagem de domínio |
| ROOM_JOIN_ACCEPTED            | Snapshot completo após autenticação                        |
| ROOM_JOIN_REJECTED            | INVALID_SECRET, WRONG_ROOM, DUPLICATE_ID ou FULL           |
| PEER_JOINED / PEER_LEFT       | Notificações emitidas somente pelo host                    |
| ROOM_STATE                    | Snapshot autoritativo, IDs únicos e exatamente um host     |
| PING / PONG                   | Nonce novo e resposta correspondente para liveness         |
| WEBRTC_OFFER / WEBRTC_ANSWER  | Sala, remetente, destino e negotiationId validados no M4   |
| ICE_CANDIDATE                 | Candidato limitado, inclusive null; negociação validada    |
| VOICE_STATE                   | Membro → host: a própria presença de voz                   |
| CHAT_SEND                     | Membro → host: id UUID e texto validado                    |
| CHAT_MESSAGE                  | Host → membros: mensagem carimbada pelo host               |
| CHAT_HISTORY                  | Host → novo membro: até 100 mensagens em lotes ≤ 48 KiB    |
| CHAT_REJECTED                 | Host → autor: RATE_LIMITED ou UNAVAILABLE                  |
| TYPING / PEER_TYPING          | Membro → host / host → demais: aviso de digitação          |
| CHAT_EDIT / CHAT_DELETE       | Membro → host: editar (autor) ou apagar (autor ou host)    |
| CHAT_UPDATED / CHAT_DELETED   | Host → membros: resultado da edição ou exclusão            |
| REACT / PEER_REACTION         | Reação a uma transmissão; 8 a cada 2 s, lista fixa         |
| STREAM_PREVIEW / PEER_PREVIEW | Miniatura JPEG da transmissão (até 40 KB), 1 a cada 2,5 s  |
| KICKED                        | Host → membro removido, antes de fechar a conexão          |

O host não aceita roster, identidade alheia ou eventos de mídia enviados por
participantes neste marco. Um cliente aceita estados somente da conexão ao host
fixado no convite, para a sala correta, contendo seu ID e o mesmo host da admissão.
O host transmite snapshots somente aos canais admitidos.
PEER_JOINED/LEFT são notificações; ROOM_STATE é a fonte de verdade para a UI.

No M4 o host autentica remetente pela conexão, valida fromPeerId e preenche esse
campo no encaminhamento. Valida sala, destino e negociação ativa por par.
Não confiar em um fromPeerId declarado na rede. Controle de mídia no M5 tem schema
separado e não é aceito no transporte TLS da sala (detalhes abaixo).

## Presença de voz e chat (protocolo v2)

Cada participante do snapshot carrega
`voice: { connected, muted, deafened, streaming, watching }`. `watching` lista os peerIds
cujas transmissões a pessoa está recebendo (até 8), para todos verem quem assiste o quê.
O host aceita VOICE_STATE apenas para a conexão autenticada que o enviou; um membro nunca
altera a presença de outro. Atualizações idênticas são ignoradas. Acima de 10 por
segundo, o host agrega e aplica o último estado após 1 s; apenas mais de 50 por segundo
encerram a conexão. O cliente envia no máximo 4 por segundo. Cada mudança gera um ROOM_STATE autoritativo. O host mantém a
própria presença localmente. A presença controla o roteamento da voz (abaixo) e a UI.

O chat é retransmitido pelo host, não pelo WebRTC, para funcionar mesmo quando o caminho
direto entre dois membros falha. O membro envia CHAT_SEND com um UUID gerado localmente;
o host valida o texto (1–2.000 caracteres, não apenas espaços, sem controles C0/C1 nem
overrides bidirecionais, preservando o ZWJ de emojis), aplica janela deslizante de 5
mensagens a cada 5 s por autor, descarta IDs repetidos e carimba autor, nome e horário
estritamente crescente antes de difundir CHAT_MESSAGE a todos, inclusive ao autor, que
usa o eco como confirmação. Excesso gera CHAT_REJECTED sem derrubar a conexão.

Reenviar uma mensagem mantém o id. Se o original já foi aceito, o host apenas o
reconfirma ao autor, sem publicar de novo. Avisos de digitação (TYPING) são aceitos uma
vez a cada 2 s por autor; excedentes são descartados. O host os retransmite como
PEER_TYPING com o id da conexão, nunca ao próprio remetente, e cada aviso expira em 6 s
na interface.

O host guarda até 200 mensagens apenas em memória (`ChatLog`). Quem entra recebe as
últimas 100 (até 160 KiB, para que a rajada de admissão fique abaixo do limite de 256
KiB de fila do Channel) em CHAT_HISTORY, empacotadas para caber no frame de 64 KiB. O
cliente avisa o renderer quando o histórico chega. Clientes
deduplicam por id. Nada é gravado em disco e encerrar a sala apaga o histórico. Nomes no
histórico são os do momento do envio; mensagens de quem já saiu permanecem.

O main empurra ao renderer eventos validados (`room:event`): STATE (sem payload; o
renderer refaz `getState`), CHAT_MESSAGE e CHAT_REJECTED. O poll de 750 ms virou um
fallback de 3 s. O renderer obtém o histórico por `room:chat-history`. Com a janela em
segundo plano, mensagens de outros participantes piscam o ícone na barra de tarefas.

A renderização do chat usa um subconjunto de Markdown convertido diretamente em
elementos React, sem HTML: negrito, itálico, sublinhado, riscado, spoiler, código e
blocos de código, links e menções a nomes da sala. Apenas URLs http(s) sem credenciais,
com até 2.048 caracteres, viram links. Abri-los passa pelo IPC `app:open-external`,
que revalida a URL antes de `shell.openExternal`; a navegação da janela continua
bloqueada.

### Moderação, reações e miniaturas

O host remove um membro enviando KICKED e fechando a conexão; o `peerId` entra numa
lista de bloqueio que dura enquanto a sala existir (ROOM_JOIN_REJECTED `KICKED`). O
UUID é declarado pelo cliente, então isso afasta quem usa o app normalmente, não um
adversário que troque de perfil.

Reações aceitam apenas oito emojis e alvos presentes na sala. O host as retransmite a
todos exceto ao remetente, que já as mostra localmente. Miniaturas são data URLs JPEG
validadas por regex e tamanho, desenhadas como `<img>` (CSP `img-src data:`). O host
não as armazena: quem entra recebe a próxima atualização, em até 10 s. A edição
preserva `sentAt` e define `editedAt`. `replyTo` aponta para um id existente no log,
ou vira null.

## Clipes

`ClipRecorder` grava cada transmissão assistida com MediaRecorder (H.264 em WebM,
preferido por usar o encoder da GPU e cerca de um terço da CPU do VP8; fallback VP8),
quadros-chave a cada 2 s e fatias de 500 ms. O MediaRecorder lê uma cópia em canvas a
30 FPS, nunca a faixa recebida: ele retém cada quadro enquanto codifica, e os quadros
de uma transmissão assistida pertencem ao pequeno pool do decoder da GPU. Retidos ali,
faziam o WebRTC descartar quadros do player ao vivo (60 FPS recebidos viravam 40 a 48
exibidos). A cópia custa um blit na GPU e devolve o quadro ao decoder na hora. `WebmClipBuffer` interpreta o WebM ao
vivo, com Segment e Clusters de tamanho desconhecido, de forma incremental. Ele guarda
o cabeçalho (EBML, Info, Tracks) e os clusters recentes (duração do clipe + 8 s) e
classifica cada bloco: SimpleBlock com flag de chave, ou BlockGroup sem ReferenceBlock,
é quadro-chave de vídeo. O clipe começa no último quadro-chave antes do início da
janela, em um Cluster novo, com Timecodes rebaseados para zero. Entrada corrompida
desativa o buffer em vez de gerar arquivos inválidos.

Clipes enviados no chat viram anexos (`attachment`: id, nome, tamanho até 512 MiB,
duração). O host só retransmite essa descrição. Quem abre envia `FILE_REQUEST` pelo canal
de controle; o autor, se ainda tiver o clipe na memória (até 8 clipes e 400 MB por
sessão), abre um canal de dados `poglive-file-v1:<id>` e envia blocos de 64 KB com
backpressure, seguidos de `END`. O receptor só aceita canais de arquivo de um download
que iniciou, do autor anunciado, sem exceder o tamanho declarado, e aborta após 20 s sem
progresso. Canais de arquivo só são aceitos depois que o link foi confirmado.

O main grava em `Vídeos\Poglive` com nome sanitizado, verificação do número mágico
EBML, limite de 512 MiB e `wx` contra sobrescrita. O renderer só pode revelar arquivos
salvos por este processo. Quem assiste avisa quem transmite com `CLIP_SAVED` no canal
de controle; o aviso aparece no máximo uma vez a cada 10 s por espectador.

## Saída e falhas

Saída voluntária fecha o socket; host remove o peer e publica estado.
Fechamento abrupto é detectado por TCP ou heartbeat. PING a cada 4 s quando não
há desafio pendente; deadline de resposta 12 s, detecção em aproximadamente 16–20 s
para perda silenciosa, mais atraso de UI/event loop.
PONG só conta se corresponder ao nonce pendente. Frames quaisquer não mantêm vivo
um participante que não responde ao desafio.

Fechar o host encerra a sala. Os clientes mostram DISCONNECTED e podem entrar de
novo ou criar sala. Sem migração de host, restauração ou reconexão automática.
Erro de criação/entrada devolve mensagem recuperável. Sockets, timers e listas são
limpos ao sair. Uma sala nova gera novas credenciais e invalida o convite anterior.

Logs mostram apenas categoria e evento: Hosting, Joined, Peer joined/left,
Disconnected. Não registrar nomes, IPs, convites, segredos, certificados privados,
SDP ou payloads. Snapshot da UI inclui o convite apenas para quem hospeda.
A cópia para clipboard é explícita; o app não promete limpar histórico/sincronização
do clipboard do sistema. O teste visual usa sala efêmera já encerrada.

## Electron e UI

Preservados contextIsolation=true, sandbox=true, nodeIntegration=false,
webSecurity=true, protocolo local com restrição de caminhos, CSP, nonce do
desenvolvimento e bloqueio de navegação/janelas/webview. Permissões permanecem
negadas, exceto tela cheia e display-capture para o mainFrame do renderer local;
captura exige seleção pendente válida. Tela cheia usa gesto no botão do player.
O handler de captura mantém
compatibilidade com Electron 44: a permissão antiga media com mediaTypes vazio
também é aceita somente no mainFrame confiável e com seleção ainda válida. A
captura de tela passou a usar uma permissão distinta no Electron 45. Essa diferença foi
corrigida no Electron 45 ([PR oficial](https://github.com/electron/electron/pull/52824)).
O handler específico de captura exige
mainFrame, gesto do usuário, fonte previamente selecionada e autorização de uso
único válida por 10 segundos. Áudio só é liberado se a seleção IPC o autorizou
explicitamente no Windows, com audioRequested correspondente. A fonte é reconsultada antes de liberar.
Novos comandos IPC validam origem, mainFrame, quantidade de argumentos e payload.
Preload valida respostas e só expõe métodos fixos; não expõe ipcRenderer nem
clipboard genérico. Clipboard só recebe o convite atual gerado pelo main.

Componentes reutilizáveis: IdentityForm, RoomLobby, SessionCard, StatusBadge.
CapturePanel e useCapture adicionam seleção de monitor/janela, miniaturas e preview
local com getDisplayMedia. RoomMedia disponibiliza a captura ao PeerMesh para o M5.
Estados explícitos da captura: IDLE, LOADING,
SELECTING_SOURCE, STARTING, PREVIEW e ERROR. Stream só vive no renderer.
Cancelar, encerrar ou desmontar o componente ao sair da sala libera todas as tracks;
respostas assíncronas antigas são descartadas e streams tardios são encerrados.
Track ended gera aviso recuperável. Fontes minimizadas/protegidas podem congelar
sem emitir ended; ainda exigem encerramento manual nesses casos.
Schema de captura valida fonte/miniatura e IPC; nenhuma API Node nova é exposta.

## Conexão direta WebRTC

Cada par cria uma PeerConnection com o endpoint STUN local do host. Ele usa o mesmo
IP/porta do convite, em UDP, para produzir um candidato pela rota explícita da sala;
não existe STUN público nem TURN. O UUID lexicograficamente menor oferece; o outro responde.
Signaling segue por IPC e TLS pelo host, inclusive entre dois convidados.
O host mantém uma negociação ativa por par e descarta ICE/respostas obsoletos.
Filas de entrada têm limite de 128 sinais/512 KB; polling IPC a cada 250 ms.
SDP local precede o envio de ICE; ICE remoto aguarda remoteDescription em fila
limitada. Saída encerra os recursos e remove negociações do peer.

DataChannel `poglive-control-v2` troca HELLO/ACK e controle de mídia validado, com
limite de tamanho e quantidade. A UI só indica WebRTC conectado após confirmação por esse
canal direto. Não comprova desempenho de vídeo; apenas estabelecimento do caminho.
Timeout inicial de 25 segundos gera erro. Sem ICE restart/reconexão automática
neste marco: sair/entrar reinicia o fluxo. Use a mesma versão do app em todos os PCs.
O host é a autoridade de signaling e precisa ser confiável.
Logs registram transições, nunca SDP ou endereços ICE. Uma sala TCP funcionando
não garante que o firewall permita o caminho WebRTC.

No Windows, o main process define a política WebRTC `default`, que permite enumerar
todas as interfaces, inclusive adaptadores de LAN virtual. Antes de o Chromium iniciar,
o app também desativa `WebRtcHideLocalIpsWithMdns`: peers em Radmin e redes equivalentes
recebem candidatos host com IP literal em vez de aliases `.local` que podem não ser
resolvidos pelo outro PC. Esta última integração é uma feature flag do Chromium e deve
ser revalidada a cada atualização do Electron.

O trade-off é explícito: endereços das interfaces locais/VPN fazem parte do signaling
e são visíveis aos participantes que possuem o convite. Eles não são mostrados na UI
nem registrados; o diagnóstico expõe somente contagens de candidatos mDNS/IP. O segredo
da sala, TLS com pin e validação do protocolo continuam inalterados.

O `WebContents` limita candidatos WebRTC à faixa UDP `51100-52100` usando a API oficial
`setWebRTCUDPPortRange`. Separadamente, `LanStunServer` implementa apenas Binding Request
IPv4 e XOR-MAPPED-ADDRESS no host, com limite global e por origem. Ele escuta no endereço
selecionado para a sala e na mesma porta numérica do listener TLS, possível porque um usa
UDP e o outro TCP. Mensagens inválidas são ignoradas e nenhum endereço é registrado.
O diagnóstico conta candidatos UDP, Radmin e STUN sem revelar portas/IPs individuais.

## Qualidade e conectividade externa

O host coordena signaling, não atua como relay de vídeo por ser host.
O streamer usa a PeerConnection de cada espectador; upload cresce por espectador.
Captura usa desktopCapturer/main e getDisplayMedia/renderer com autorização de
fonte. Chromium/WebRTC negocia codecs disponíveis; sem encoder próprio.
720p/1080p, 30/60 FPS e áudio opcional estão disponíveis, sem garantia de taxa efetiva.
Loopback global pode incluir qualquer áudio do sistema; os modos seletivos e o
desempenho continuam sujeitos ao hardware e à versão do Windows.

Internet exige distinguir alcance do host TCP de ICE para mídia. STUN não abre
o listener TCP do host atrás de NAT/CGNAT. Pode ser necessário signaling externo
mínimo ou rota explicitamente configurada; não usaremos UPnP automático no MVP.
STUN auxilia descoberta de candidatos WebRTC. TURN autenticado retransmite mídia
quando ICE não encontra rota direta. Vídeo direto não passa pelo signaling.
O tipo de rota selecionada será medido e mostrado; não prometer P2P universal.
Referências: [WebRTC connections](https://webrtc.org/getting-started/peer-connections),
[TURN](https://webrtc.org/getting-started/turn-server).

## Streaming

Arquivos: shared/protocols/media.ts (Zod/união discriminada), PeerMedia.ts
(controle e sender), PeerLink.ts (transceiver/DataChannel), PeerMesh.ts
(captura e seleção do espectador), RoomMedia.tsx, CapturePanel.tsx,
PeerConnections.tsx e RemoteVideo.tsx. O controle de mídia preserva as fronteiras de
IPC/preload e TLS; as opções de captura são validadas ponta a ponta.
network.ts remove os schemas reservados de stream: não são mensagens de sala TLS.

Cada par negocia transceivers video e audio sendrecv vazios junto ao DataChannel.
O respondente também declara sendrecv antes da resposta. PeerMedia usa
replaceTrack somente após WATCH_REQUEST válido para o streamId atual e com
captura local viva; null desliga o envio sem parar a captura compartilhada.
Isso segue a [API WebRTC do W3C](https://www.w3.org/TR/webrtc/#dom-rtcrtpsender-replacetrack).
A API pode recusar troca que exija renegociação: neste MVP isso gera erro de
conexão, não fallback silencioso ou upload por servidor.

Controle direto, ordenado e confiável: STREAM_STARTED, STREAM_STOPPED, WATCH_REQUEST,
WATCH_STOP, WATCH_ACCEPTED, QUALITY_REPORT e QUALITY_STATE; version=1 e streamId UUID.
Schema estrito, máximo 1024 caracteres por mensagem, 20 mensagens/s por peer e
buffer de saída limitado a 64 KiB. Payload inválido fecha apenas aquele PeerLink.
Operações replaceTrack pendentes também são limitadas a 8 por PeerLink.
Identidade vem da conexão negociada através do host confiável, nunca do payload.
O host é autoridade de admissão/signaling, não há proteção contra um host malicioso.
Todos os membros admitidos podem assistir/compartilhar; não há ACL individual.

Selecionar uma fonte anuncia sua disponibilidade. Sem solicitação de espectador,
nenhuma track local é ligada ao sender. Novos links confirmados recebem o anúncio
atual. Encerrar captura limpa subscriptions, desliga senders e envia STOPPED.
Fim da fonte também encerra as tracks pelo useCapture; fechar a sala desmonta
captura, players, DataChannels, PeerConnections e timers. Fonte que congela sem
evento ended continua exigindo encerramento manual.

Assistir envia solicitação explícita. Estado remoto: IDLE, CONNECTING, WATCHING,
ERROR; timeout de início de 15 s. O player também aguarda reprodução e oferece
erro se vídeo não iniciar. Cada peer mantém uma assinatura independente, permitindo
assistir a várias transmissões ao mesmo tempo e encerrar somente o player escolhido.
No transmissor, cada peer aparece em “Assistindo sua Live” somente após as tracks
serem ligadas ao sender com sucesso; WATCH_STOP, troca de captura, falha ou saída
do peer removem o espectador da lista.
Sair do player não sai da sala nem encerra o stream para outros espectadores.
Uma captura por participante, um player remoto por peer; até 7 cópias de vídeo
por transmissor. Não há garantia de capacidade/latência nessa cardinalidade.
Vídeo/áudio usam Chromium/WebRTC; codecs automáticos, sem encoder próprio.
STUN público e TURN continuam ausentes. Presets e áudio opcional são descritos abaixo.

## Áudio e qualidade

CAPTURE_PROFILES centraliza 720p (1280×720) e 1080p (1920×1080).
captureOptionsSchema valida frameRate como 30 ou 60 e audioMode como
NONE/SYSTEM/SYSTEM_WITH_DISCORD/WINDOW, ponta a ponta no IPC.
CapturePanel seleciona opções antes da fonte; useCapture aplica constraints máximas
e mostra getSettings (configuração da captura, não estatística do RTP remoto).
Sem upscale garantido; uma captura nova mantém o fluxo de anúncio/subscription existente.
60 FPS foi adicionado e exige validação manual de desempenho.

captureSelectionSchema valida id + opções no preload e main. A autorização da
captura de tela é de uso único e o áudio é capturado pelo helper nativo.
Referência: [Electron setDisplayMediaRequestHandler](https://www.electronjs.org/docs/latest/api/session#sessetdisplaymediarequesthandlerhandler-opts).
Nenhum modo de áudio pede áudio ao Chromium: `getDisplayMedia` sempre usa
`audio: false` e o handler recusa pedidos com `audioRequested`. O loopback global do
Chromium incluiria o próprio Poglive (voz da sala e players), gerando eco para quem
assiste.

A API de process loopback aceita uma única árvore por cliente, para incluir ou para
excluir. Excluir duas árvores (Poglive e Discord) exige outro caminho, então SYSTEM usa
o modo mixer do helper (`--system-except <PID> --except-discord`):

- A cada 2 s, enumera as sessões de áudio de todos os dispositivos de saída ativos
  (`IAudioSessionManager2`), ignorando a sessão de sons do sistema.
- Descarta processos cuja ancestralidade inclui o PID do processo principal do
  Electron (raiz de renderer, GPU e serviço de áudio) ou qualquer executável do
  Discord. A relação pai e filho do Toolhelp só é aceita quando o pai foi criado antes
  do filho, para que PIDs reutilizados não criem ancestralidade falsa.
- Também descarta processos cuja árvore contém um processo excluído (por exemplo, um
  launcher que abriu o Discord), porque incluí-los vazaria o excluído.
- Um processo abaixo de outro com sessão (o ancestral mais próximo é a "cobertura")
  vira sombra: é capturado e medido, mas não mixado, para não tocar duas vezes. O
  Windows nem sempre trata o processo como parte da árvore do ancestral (o League of
  Legends sob o cliente da Riot, depois que o cliente passou a tocar o voice chat), então
  a sombra passa a ser mixada quando fica audível por 500 ms seguidos com a cobertura
  ao menos 12 dB abaixo. Isso é impossível se a cobertura contém a sombra, porque a
  defasagem entre filas é de no máximo 100 ms.
- Abre um cliente `INCLUDE_TARGET_PROCESS_TREE` por processo restante (até 48) e
  mistura tudo em ticks de 10 ms no relógio do sistema. Cada fonte tem 20 ms de
  pré-buffer e no máximo 100 ms em fila; underruns refazem o pré-buffer, excessos
  descartam o mais antigo, e as somas são saturadas em 16 bits.

O modo SYSTEM_WITH_DISCORD usa o mesmo mixer e omite `--except-discord`. O PID do
Poglive vem do main (`process.pid`). Sons de notificação do Windows ficam fora
dos dois modos porque a sessão do sistema não pertence a um processo capturável.

WINDOW não solicita áudio ao Chromium. O ID `window:HWND:...` documentado pelo Electron
é validado contra a lista recém-autorizada e encaminhado como argumento numérico fixo
ao helper C++ `poglive-process-audio`, iniciado sem shell/janela. Ele resolve HWND
para PID e usa `AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK` com
`INCLUDE_TARGET_PROCESS_TREE`. PCM estéreo 48 kHz/16-bit segue por stdout para IPC
unidirecional limitado; AudioWorklet mantém jitter buffer adaptativo de 40–160 ms,
inicia em 80 ms, aumenta após underrun e reduz lentamente após reprodução estável.
Correção de taxa de ±0,5% com interpolação aproxima a fila do alvo sem saltos abruptos.
O worklet cria a MediaStreamTrack com fila máxima limitada a um segundo.
Encerrar captura mata o helper, remove listeners e fecha AudioContext/tracks.

O helper aceita somente `--include-window <HWND>` ou
`--system-except <PID>[,<PID>…] [--except-discord]` (até 8 PIDs), com números decimais
validados no main e de novo no executável.

O helper é um sidecar separado para preservar isolamento e facilitar futura migração
para Rust/Tauri. É compilado via CMake/MSVC antes do empacotamento e incluído em
extraResources. A API requer Windows build 20348+. Uma falha do helper não interrompe a
transmissão: o vídeo continua e a UI mostra um aviso.

PeerLink pré-negocia quatro transceivers sendrecv em ordem fixa para vídeo da
transmissão, áudio da transmissão, voz e câmera, além do DataChannel
`poglive-control-v4`. O respondente verifica exatamente `video,audio,audio,video`.
O índice do transceiver (`MEDIA_SECTION`)
identifica o papel de cada track em `ontrack`. Antes de `setLocalDescription`, `tuneOpus`
ajusta o fmtp do Opus por seção: estéreo, `sprop-stereo` e 128 kbps médios no áudio da
transmissão; DTX e FEC na voz. Seções sem Opus ficam intactas. PeerMedia mantém um
MediaStream remoto com os receivers da transmissão; só liga tracks locais após
WATCH_REQUEST válido. WATCH_STOP/encerramento desliga ambos os senders com null.
A câmera é roteada entre participantes da voz, com estado enviado no canal de
controle. Cada player de transmissão reproduz sua faixa de áudio por uma saída
separada da renderização WebRTC usada pela chamada.
mediaSender.ts configura os limites iniciais: 2,5 Mbps para 720p30, 5 Mbps para
720p60/1080p30 e 10 Mbps para 1080p60. Áudio usa 128 kbps por espectador. Esses valores
não incluem todo overhead nem garantem throughput/resolução.
Referência: [WebRTC RTCRtpSender](https://www.w3.org/TR/webrtc/#dom-rtcrtpsender-setparameters).
Chromium escolhe os codecs/encoder disponíveis; NVENC/AMF/Quick Sync, AV1 e outros
controles explícitos permanecem futuros, sem prometer aceleração ativa.

### Adaptação automática de vídeo

Cada PeerMedia coleta `RTCPeerConnection.getStats()` em intervalos de dois segundos. O
receptor calcula deltas limitados de perda, frames descartados, congelamentos, atraso do
jitter buffer e atividade do decoder e envia QUALITY_REPORT pelo DataChannel validado.
O transmissor combina esse relatório com RTT, bitrate de saída disponível e
`qualityLimitationReason` do sender.

A escolha do usuário é o teto da escada, e nenhuma escada desce abaixo de 720p.
O FPS escolhido nunca muda: 1080p60 → 1080p60 econômico → 720p60 → 720p60 econômico;
com 30 FPS, o mesmo caminho em 30. Cada escada reduz o bitrate antes da resolução. A
opção Nativa começa no tamanho da fonte (até 4K) e desce para 1080p e 720p.

O sender usa `degradationPreference: 'maintain-framerate'` e `contentHint: 'motion'`
em toda transmissão: sob pressão momentânea de CPU ou banda, o WebRTC reduz a
resolução e mantém os quadros. O modo `balanced` cortava 60 FPS em picos curtos, e o
hint `detail` ativava o modo screencast, que descarta quadros por conta própria. O
processo principal desativa o rebaixamento de prioridade do renderer
(`disable-renderer-backgrounding`, `disable-backgrounding-occluded-windows`), porque
a janela fica coberta pelo jogo enquanto captura e codifica.

`ScreenShare` mede a cada 2 s os quadros entregues pela fonte (`MediaStreamTrack.stats`)
e avisa quando ficam abaixo de 90% do FPS escolhido por duas amostras seguidas. A captura
de monitor inteiro do Chromium fica em 53-55 FPS em 1080p para qualquer taxa pedida (o
mesmo vale para o dispositivo falso de testes); uma janela do mesmo tamanho, capturada
por WGC, entrega 60. Nenhuma flag do Chromium desta versão muda isso (testadas:
`AlignWakeUps`, `ExplicitHighResolutionTimerWin`, `ZeroCopyDesktopCapture`,
`WebRtcAllowWgcUsingTexture`, `RunVideoCaptureServiceInBrowserProcess`). O aviso
recomenda a janela do jogo.

Só sinais reais rebaixam:

- `qualityLimitationReason` igual a `bandwidth` ou `cpu`;
- perda acima de 3%, jitter acima de 80 ms, buffer acima de 300 ms ou RTT acima de
  400 ms;
- decodificação parada, descarte de quadros acima de 15%, ou congelamentos
  acompanhados de perda.

A estimativa de banda disponível não é mais usada: ela fica perto do que já está sendo
enviado (cerca de 5 Mbps num link ocioso), o que rebaixava toda transmissão 1080p60 e
impedia a recuperação. Congelamentos isolados também não contam, porque a captura de
tela só gera quadros quando a imagem muda.

As 3 primeiras amostras (6 s) são aquecimento. Duas amostras ruins reduzem um degrau.
Seis estáveis permitem subir; se uma subida falha em até 30 s, a espera dobra (até
48 amostras) e volta ao normal após um longo período saudável. Dentro de um degrau, o
sender usa `degradationPreference: balanced`.

O vídeo da transmissão prefere H.264 (`setCodecPreferences`: High, Main e Baseline com
packetization-mode=1, depois os demais codecs). No Windows, o Chromium o envia ao
encoder de hardware por Media Foundation: numa máquina de teste, 1080p de tela ficou em
29 FPS com H.264 contra 14 FPS com VP8 por software. O codec negociado aparece no selo
do player. `maxBitrate`, `maxFramerate` e
`scaleResolutionDownBy` mudam no RTCRtpSender sem substituir a captura. Cada PeerLink
mantém estado independente, portanto um receptor ruim não reduz os demais.

QUALITY_STATE informa ao receptor o degrau, se o modo é automático, se houve redução e
o motivo. As métricas não são persistidas ou enviadas para fora da conexão P2P. Falha ao
coletar stats ou aplicar um degrau não encerra a mídia; mantém os últimos parâmetros
válidos. No modo fixo, o Poglive não muda de degrau, mas o controle de congestionamento
interno do WebRTC permanece ativo.

Sem track de áudio: aviso e vídeo continua. Pedido de captura ou constraints que
falha: erro recuperável, usuário pode tentar sem som ou em outra qualidade. Track
de áudio encerrada: aviso; vídeo segue. Erro ao configurar sender fecha o PeerLink.
Preview local é sempre mudo; player remoto começa mudo e exige botão Ativar áudio.
Silenciar não cancela a assinatura, apenas a reprodução. Sair cancela ambos os envios.
Loopback pode recapturar o player: fones não evitam esse ciclo de software; silenciar
o player é necessário para evitá-lo ao compartilhar e assistir simultaneamente.

## Voz

A voz usa o mesmo PeerLink de cada par. `MicrophoneInput` abre `getUserMedia` somente
com áudio (mono, 48 kHz) e as opções do usuário para cancelamento de eco, supressão de
ruído e AGC do Chromium. O grafo Web Audio aplica o volume de entrada, mede o nível
(RMS em dBFS a cada 40 ms) e passa por um gate de atividade de voz antes de um
`MediaStreamAudioDestinationNode`, cuja track é compartilhada por todos os links. No modo
automático, o gate acompanha o piso de ruído (desce rápido, sobe devagar) e abre 12 dB
acima, limitado entre -62 e -28 dBFS. No manual, usa o limite escolhido. Abertura rápida,
liberação suave e 320 ms de retenção evitam cortar sílabas. Silenciado, a track fica
desabilitada e transmite apenas silêncio, reduzido pelo DTX.

PeerMesh liga a track ao transceiver de voz somente quando os dois lados estão
conectados à voz, segundo a presença autoritativa do host. O sender de voz usa 64 kbps e
prioridade alta de RTP e rede, à frente do vídeo sob congestionamento.

`VoicePlayback` mistura as vozes remotas em um AudioContext com ganho por pessoa (0–200%,
silêncio local), ganho mestre (volume de saída e ensurdecer) e `setSinkId` para o
dispositivo de saída. Cada track remota também fica presa a um elemento de áudio mudo,
porque o Chromium só alimenta o Web Audio com áudio WebRTC remoto nessa condição. O
indicador de fala dos outros é medido localmente no áudio recebido, sem mensagens extras.
Ensurdecer força o silenciamento; reativar o microfone também reativa o áudio.

Mudar dispositivo ou processamento reabre o microfone e troca a track em todos os links
antes de fechar o grafo anterior. Volume e sensibilidade se aplicam sem reabrir. Um
microfone desconectado volta ao padrão do sistema. Sem microfone, a entrada na voz
acontece em modo somente escuta. A janela usa `backgroundThrottling: false`, para que
detecção e gate não parem com o app minimizado, e `autoplayPolicy:
'no-user-gesture-required'`, para tocar a voz sem clique.

O lado que oferece (UUID menor) refaz automaticamente um link que falhou, com espera de
2, 5, 10, 20 e depois 30 s, e uma nova negociação aceita pelo host após 2 s. Versões
incompatíveis não tentam de novo. A UI também oferece uma nova tentativa manual.

### Permissões

O handler de permissões continua negando tudo por padrão. Além de tela cheia e da
captura de tela de uso único, permite `media` para um único dispositivo
(`['audio']` ou `['video']`), `speaker-selection` e a checagem `media` para os
rótulos desses dispositivos, sempre para o mainFrame do renderer confiável.

## Configurações e atalhos

`SettingsStore` grava `settings.json` no perfil por arquivo temporário seguido de rename,
com escritas serializadas. O schema estrito cobre dispositivos, volumes, sensibilidade,
processamento, atalhos, sons, padrões de transmissão e preferências locais de volume
por `peerId` (até 200). Arquivos de versões anteriores são completados com os padrões;
um arquivo ilegível é renomeado para `settings.invalid.json` e substituído pelos padrões,
porque preferências, ao contrário da identidade, não são críticas. O renderer aplica as
mudanças de forma otimista e persiste com debounce de 250 ms.

Atalhos globais usam `globalShortcut` no main e exigem ao menos um modificador (ou
F13–F24), para não capturar a digitação comum em outros aplicativos. Combinações
ocupadas por outro programa são informadas na UI. O main envia apenas a ação
(`TOGGLE_MUTE`, `TOGGLE_DEAFEN`), validada no preload. Push-to-talk global não é
possível: `globalShortcut` não informa quando a tecla é solta.

## Interface

A estrutura segue o padrão de aplicativos de voz, mas a identidade visual é própria
("sua frequência privada"), derivada do ícone do sapo pirata: superfícies preto-tinta,
texto e ações principais em branco-osso, vermelho-sinal reservado para o que está no
ar (transmissões, indicador na barra de título, ações destrutivas) e verde-sapo para
voz e conexão. Bahnschrift, fonte do Windows, dá aos títulos e rótulos um tom
condensado de transmissão, sem embutir arquivos de fonte. Outras assinaturas:
avatares em squircle, etiquetas de nome em fita, console de controles com teclas
quadradas, equalizador animado em quem fala, granulado sutil no palco e sons
sintetizados com chiado de rádio e "roger beep". Os tokens ficam no topo de
`styles.css`.

Fechar a janela com uma sala ativa a oculta e cria um ícone na bandeja (`TrayService`),
com menu para reabrir, alternar mudo e ensurdecer (as mesmas ações dos atalhos) e sair.
O ícone vem de `build/icon.ico`, empacotado como `tray.ico`. Sair pelo menu, pelo
encerramento do Windows ou pelo atualizador define `quitting` e fecha normalmente.
`window-state.json` guarda posição, tamanho e maximização. É validado por schema e
ignorado quando não cabe em um monitor conectado. Smoke e e2e usam tamanho fixo e
não criam bandeja.

O renderer segue o layout de aplicativos de voz: barra de salas, barra lateral da sala
(canal `#chat`, sala de voz com participantes, painel de conexão de voz e painel do
usuário), palco da voz com blocos de participantes e transmissões, chat, lista de
participantes e configurações em tela cheia. O estado de cada sala fica em `RoomSession`
(PeerMesh, VoiceController, ScreenShare e ChatController), criado ao entrar e fechado ao
sair. Os componentes leem stores observáveis via `useSyncExternalStore`, e a fala é um
store próprio, para não redesenhar a interface inteira a cada amostra.

## Roadmap e verificação

### Distribuição e atualizações

electron-builder.json gera NSIS e portable Windows x64 como usuário comum, com saída
em release/. `npm run dist:win` compila antes e usa `--publish never`. O NSIS é a
distribuição principal e recebe atualizações por `electron-updater` a partir das Releases
públicas de `RenanHCosta/poglive`; o portátil é secundário e permanece manual.

O build gera `latest.yml` e o `.blockmap` do instalador. O processo principal consulta
ao abrir e a cada seis horas, baixa automaticamente e publica apenas estado validado
pelo preload. Reinício manual é recusado enquanto houver sala ativa; uma atualização
baixada também pode ser aplicada no encerramento normal. Desenvolvimento, outras
plataformas e execução portátil desativam o updater. CSP, sandbox e preload permanecem.

Os executáveis ainda não possuem Authenticode. O manifesto contém SHA-512 e o GitHub
fornece HTTPS, mas assinatura de código continua recomendada antes de tratar o canal
como distribuição de produção plenamente endurecida.

Após a candidatura gratuita à SignPath Foundation não ser aceita por visibilidade
pública ainda insuficiente, tags estáveis continuam usando o job de release não
assinada. Esse job confirma que os artefatos estão sem Authenticode, publica um aviso
explícito e não inclui `publisherName` no canal de atualização. Uma futura aprovação e
a variável de repositório `SIGNPATH_ENABLED=true` trocarão o mesmo gatilho de tags para
o job assinado e passarão a exigir `SignPath Foundation` nas atualizações.

ASAR inclui somente bundles main/preload/renderer e metadados do pacote; fontes,
source maps, testes, perfis e segredos ficam de fora. node_modules não é incluído:
esbuild empacota as dependências de runtime, exceto Electron/APIs nativas do Node.
npmRebuild está desligado porque não há addon Node nativo; o helper WASAPI é um sidecar
compilado separadamente. Revisar essa decisão se um addon for introduzido. ASAR não é
criptografia nem proteção de código.

Portátil é sem instalação, não perfil transportável: userData continua em AppData
por usuário, com --profile para instâncias independentes. Distribui-se somente o
.exe portátil, nunca perfis nem o .exe avulso de win-unpacked. O pacote não publica
dados e não altera as limitações LAN/áudio. Validação de funcionamento empacotado
é manual; geração e inspeção do arquivo não comprovam funcionamento em outro PC.

1. Concluído: Electron, React, IPC e CSP.
2. Concluído: identidade local, sala privada, convite, admissão, roster e saída;
   usuário confirmou funcionamento.
3. Concluído: captura de monitor/janela e preview local, confirmado pelo usuário.
4. Concluído: signaling WebRTC coordenado pelo host e conexão peer-to-peer;
   usuário confirmou funcionamento.
5. Concluído: streaming entre participantes autorizados, confirmado pelo usuário.
6. Áudio opcional, 720p/1080p e 30 FPS validados inicialmente pelo usuário.
   60 FPS e exclusão da árvore do Discord implementados, aguardando teste manual
   em dois PCs.
7. Concluído: protocolo v2 com presença de voz e chat; canal de voz com processamento,
   gate, volume por pessoa e atalhos globais; áudio de transmissão sem o próprio
   Poglive; interface no estilo de aplicativos de voz; teste e2e com duas instâncias.
8. Internet: STUN, NAT traversal, TURN e signaling mínimo conforme necessidade.

Testes automatizados exercitam TLS real em loopback e runtime Electron, segurança
da ponte e CSP. Não substituem validação visual nem conectividade entre dois PCs.
O e2e (`npm run e2e`) conduz duas instâncias reais com microfone sintético e cobre
sala, voz, detecção de fala, chat, transmissão e presença. Os M3–M6 não adicionaram
testes automatizados, por solicitação do usuário.
Compilação/lint e instruções de teste manual acompanham a entrega.
Funcionalidades de mídia permanecem sujeitas a teste manual entre duas máquinas; build,
lint e smoke não comprovam continuidade, isolamento, latência ou desempenho reais.
