<p align="center">
  <img src="build/icon.svg" width="128" height="128" alt="Ícone do Poglive">
</p>

<h1 align="center">Poglive</h1>

<p align="center">
  Voz, chat e compartilhamento de tela em salas privadas, direto entre amigos.
</p>

<p align="center">
  <a href="https://github.com/RenanHCosta/poglive/actions/workflows/ci.yml"><img src="https://github.com/RenanHCosta/poglive/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/RenanHCosta/poglive/releases/latest"><img src="https://img.shields.io/github/v/release/RenanHCosta/poglive" alt="Última versão"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/RenanHCosta/poglive" alt="Licença MIT"></a>
  <img src="https://img.shields.io/badge/platform-Windows%20x64-0078D4" alt="Windows x64">
</p>

Poglive é um aplicativo open source para conversar por voz, trocar mensagens e
compartilhar janelas e monitores com áudio no Windows, com uma interface no estilo dos
aplicativos de voz que você já conhece. Não exige conta: o anfitrião cria a sala, envia
um convite e voz e vídeo trafegam por conexões WebRTC diretas entre os participantes.

> [!WARNING]
> As versões atuais ainda não possuem assinatura Authenticode e podem gerar um aviso do
> Windows SmartScreen. Baixe somente pelas
> [Releases oficiais](https://github.com/RenanHCosta/poglive/releases) e confira o hash
> SHA-256 publicado. [Entenda o status da assinatura](CODE_SIGNING_POLICY.md).

## Recursos

- Salas privadas sem limite prático de participantes, sem cadastro ou servidor de mídia.
- Canal de voz com supressão de ruído, cancelamento de eco, sensibilidade automática,
  indicador de quem está falando, volume por pessoa, silenciar e desativar áudio.
- Atalhos globais para silenciar e desativar o áudio mesmo com um jogo em foco.
- Chat de texto com menções, formatação, links e histórico enquanto a sala existe.
- Transmissão de monitor ou janela em 720p, 1080p ou resolução nativa (até 4K), 30/60
  FPS, codificada em H.264 pela GPU quando disponível, com áudio estéreo do computador
  e opção de incluir o Discord. Os modos de áudio do computador filtram o Poglive.
- Câmera no canal de voz, inclusive durante uma transmissão de tela.
- Clipes: salve os últimos 15, 30 ou 60 segundos de uma transmissão com um clique ou
  atalho global.
- Reações ao vivo por cima da transmissão e miniatura antes de começar a assistir.
- Chat com respostas, edição, exclusão e moderação do anfitrião.
- Qualidade adaptativa por espectador, com redução rápida e recuperação gradual.
- Várias transmissões abertas simultaneamente, com foco, tela cheia e picture-in-picture.
- Reconexão automática das conexões diretas entre participantes.
- Convites autenticados com segredo aleatório e pinning do certificado temporário da sala.
- Conexão em LAN e redes virtuais, incluindo descoberta pela interface do Radmin VPN.
- Atualizações automáticas na versão instalada; atualização manual na versão portátil.
- Sem anúncios, analytics ou coleta operada pelo desenvolvedor.

## Download

Acesse a [versão mais recente](https://github.com/RenanHCosta/poglive/releases/latest) e
escolha um dos pacotes:

| Pacote                   | Indicado para                                    | Atualização |
| ------------------------ | ------------------------------------------------ | ----------- |
| `Poglive-*-setup.exe`    | Uso normal, com atalhos e instalação por usuário | Automática  |
| `Poglive-*-portable.exe` | Executar sem instalar                            | Manual      |

O Poglive requer Windows x64. Os modos de áudio seletivo usam a API Application
Loopback, disponível a partir do Windows build 20348; em sistemas incompatíveis, use
vídeo sem áudio ou o loopback global oferecido pelo Windows.

## Como usar

1. Abra o Poglive e escolha seu nome local.
2. O anfitrião cria uma sala selecionando o IPv4 da LAN ou VPN que será usada.
3. Em **Convidar pessoas**, copie o convite e envie somente a pessoas de confiança.
4. Os convidados colam o convite em **Entrar com convite**.
5. Entre na **Sala de voz** para conversar e use o `#chat` para mensagens.
6. Qualquer participante pode transmitir uma janela ou monitor; os demais escolhem
   quais transmissões assistir.

O convite funciona como uma credencial enquanto a sala estiver aberta. Ele contém o
endereço necessário à conexão, um segredo e a impressão digital do certificado da sala.
Não o publique em issues, prints ou canais abertos.

Para instruções de rede, áudio, qualidade e solução de problemas, consulte o
[Guia do usuário](docs/user-guide.md).

## Como funciona

```mermaid
flowchart LR
  A[Participante A] <-->|sala e signaling TLS| H[Host]
  H <-->|sala e signaling TLS| B[Participante B]
  A <-->|áudio, vídeo e controles WebRTC| B
```

O anfitrião coordena entrada, presença, chat e signaling. Depois da negociação, voz,
vídeo, áudio das transmissões e controles seguem diretamente entre os participantes. Não há TURN ou
relay público; fora de uma rede roteável em comum, use uma VPN como o Radmin.

## Privacidade e segurança

- Tela e áudio só são capturados depois de uma escolha explícita.
- O microfone só é aberto ao entrar na voz ou testar o microfone. A câmera só é
  aberta quando você a ativa na sala de voz.
- O chat existe apenas na memória da sala e some quando ela é encerrada.
- Identidade e preferências ficam no perfil local do Windows.
- Convites, mídia e descrições WebRTC não são armazenados pelo Poglive após a sala.
- O diagnóstico de conexão mostra estados e contagens, sem copiar IPs ou SDP completo.

Leia a [Política de privacidade](PRIVACY.md) e a [Política de segurança](SECURITY.md).
Vulnerabilidades devem ser enviadas pelo
[canal privado do GitHub](https://github.com/RenanHCosta/poglive/security/advisories/new),
nunca por uma issue pública.

## Desenvolvimento

Requisitos: Windows x64, Node.js 22.12 ou superior, npm, CMake, Windows SDK e MSVC para
o helper nativo de áudio.

```powershell
npm ci
npm run dev
```

Verificação principal:

```powershell
npm run check
npm test
npm run build
```

Consulte [Desenvolvimento](docs/development.md) para ambiente e comandos,
[Testes](docs/testing.md) para os roteiros manuais e
[Releases](docs/releases.md) para empacotamento e publicação.

## Documentação

| Documento                                        | Conteúdo                                                    |
| ------------------------------------------------ | ----------------------------------------------------------- |
| [Guia do usuário](docs/user-guide.md)            | Salas, voz, chat, transmissões, rede e diagnóstico          |
| [Desenvolvimento](docs/development.md)           | Ambiente local, comandos e estrutura do projeto             |
| [Testes](docs/testing.md)                        | Verificações automatizadas e testes em uma ou duas máquinas |
| [Releases](docs/releases.md)                     | Instalador, portátil, atualizador e processo de publicação  |
| [Arquitetura](docs/architecture.md)              | Protocolos, limites, segurança e decisões técnicas          |
| [Política de assinatura](CODE_SIGNING_POLICY.md) | Integridade dos artefatos e status do Authenticode          |
| [Contribuindo](CONTRIBUTING.md)                  | Fluxo para issues e pull requests                           |

## Contribuindo

Issues e pull requests são bem-vindos. Para mudanças relevantes de comportamento,
protocolo, captura, rede ou atualização, abra primeiro uma issue descrevendo o problema
e a proposta. Veja [CONTRIBUTING.md](CONTRIBUTING.md).

## Licença

Poglive é distribuído sob a [licença MIT](LICENSE), copyright 2026 Renan Costa.
Dependências mantêm suas próprias licenças, listadas em
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
