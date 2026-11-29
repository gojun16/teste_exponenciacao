# Teste Exponenciação — V3 · Mundo VR (WebXR / Meta Quest 2)

A V3 acrescenta um **Santuário Matemático imersivo** com **rastreamento de mãos nativo** à V2.
No desktop nada muda; dentro do headset **não existe nenhuma interface HTML**: botões, sliders,
consoles e menus são objetos 3D no mundo.

> Observação: no briefing o arquivo principal aparece como `main_2.js`; no ZIP ele é `js/main.js`.

## Como rodar no Quest 2

WebXR exige **HTTPS ou `localhost`**. O `three` vem do `unpkg` (import map), então o Quest precisa de internet.

```bash
# Opção A — USB (localhost conta como contexto seguro)
npx http-server -p 8080 .            # no PC, dentro desta pasta
adb reverse tcp:8080 tcp:8080        # Quest em modo desenvolvedor, via USB
# no Meta Quest Browser abra: http://localhost:8080

# Opção B — HTTPS na rede local
npx http-server -S -C cert.pem -K key.pem -p 8443 .    # certificado do mkcert
# ou publique em GitHub Pages / Netlify (HTTPS automático)
```

Abra a página no Quest Browser → **🥽 Entrar no Mundo VR (Quest 2)**. Ative *Rastreamento de mãos* em
Configurações do Quest; sem ele os **controles Touch** funcionam como fallback automático.

> O seletor de arquivos não funciona dentro do VR: carregue o MP4 (Voxel Video) e a imagem (mosaico)
> **antes** de entrar. Sem vídeo, roda a demonstração.

## Gestos (mãos)

| Ação | Gesto |
|---|---|
| Mover / girar 360° / escalar o palco | **Pinça nas duas mãos** no espaço vazio (ou com uma mão perto do palco para mover/girar) |
| Explosão contínua (`setExplodeFactor`) | Pinça nas duas mãos **dentro** do cubo e afastar/aproximar os braços |
| **BOOM** | Duas mãos **abertas**, juntas no centro, abrir rápido para os lados (> 1,5 m/s) |
| Rebobinar | **Dois punhos fechados por 0,6 s** (ou botão Rewind) |
| Tocar notas | Encostar a ponta do indicador num voxel (com Gravidade ativa, empurra o voxel) |
| Girar camada do Cubo Mágico | Pinçar um cubinho e arrastar > 2,5 cm (qualquer camada, inclusive M/E/S e fatias de 4³–8³) |
| Botões / sliders | Tocar com o indicador **ou** apontar e pinçar à distância |
| Menu holográfico | Virar a **palma esquerda** para o rosto → botões acionados pelo indicador direito |
| Scanner manual | Pinçar a alça luminosa ao lado do plano do scanner |
| Plano de corte | Pinçar a alça verde sob o cubo e deslizar |
| 4D XW / YW | Girar os anéis (giroscópios) ao redor do pedestal |

**Controles Touch:** gatilho = pinça/clique · grip = agarrar o palco · **A** (direito) = BOOM · **B** = Rewind ·
**X** (esquerdo) = menu · **Y** = recentralizar.

## Arquitetura (novo: `vr/`)

| Arquivo | Papel |
|---|---|
| `vr/vrWorldEnvironment.js` | Plataforma octogonal de obsidiana (topo em y = 0), grade luminosa com ondas de impacto, pedestal/feixe, pilares, domo de nebulosa reativo a `player.getAudioEnergy()`, luzes, **sincronia do piso físico** (`syncPhysicsFloor`) |
| `vr/handTrackingEngine.js` | 25 juntas XRHand, pinça com histerese (2,2/4,0 cm), punho, mão aberta, BOOM, poke, visual holográfico, **fallback Touch**, háptico |
| `vr/diegeticControls3D.js` | Botões com curso físico, sliders, giroscópios 4D, alças, consoles curvos, menu na palma, cartão do Cinema, sistema poke/pinça/raio, áudio de UI espacializado |
| `vr/webxrDirector.js` | Sessão (`local-floor`, `hand-tracking`, `bounded-floor`), palco, manipulação bimanual, integração com todos os modos, teto de instâncias, governador de qualidade, restauração total |
| `vr/vrMath.js` | Matemática pura (testável em Node): pinça, BOOM, solvers de 1 e 2 mãos |
| `rubiks/dragMath.js` | Matemática pura do arrasto 3D → giro de camada |

### Como o "palco" funciona
`WebXRDirector` cria um `Group` (`stage`) em `(0, 1.25, −1.15)` e **adota** `rootGroup`, `cubeGroup`, vídeo,
scanner, curva Z, wireframe e luz do núcleo. Mover/girar/escalar o palco move tudo junto; ao sair, cada objeto
volta ao seu pai original.

### Piso físico = piso real
`physics.floorY = (0 − stage.y) / stage.scale` a cada quadro; gravidade ≈ 0,85 g em m/s²; arena circular dentro
da plataforma; o palco só gira em torno do eixo vertical enquanto a física roda (mantém local‑Y = mundo‑Y).

## Patches nos módulos da V2
- **`js/renderer3D.js`** — `xr.enabled`; `setXRMode()`; `_present()` (sem `EffectComposer` em stereo); `worldClipPlane`
  (o corte Raio‑X acompanha o palco); picking analítico por AABB (`pickBlockIndexByLocalPoint/Ray`, sem Raycaster);
  `uCullScale` (culling por instância correto com o palco reduzido); `_applyPhysicsTransforms` sem alocações;
  pulso de escala desligado em VR; **correção de bug da V2** (`updateData` usava `dt` inexistente).
- **`js/main.js`** — `renderer.setAnimationLoop`; ponte `vrBridge` (reutiliza os mesmos `<input>`/`<button>`,
  então Cinema e desktop seguem idênticos); teto de instâncias.
- **`rubiks/rubiksCube.js`** — `applyWorldDragMove(cubie, worldNormal, worldDelta)`, `pickCubieAtWorldPoint`, `isBusy`,
  `getStatus`, `cycleSpeed`; câmera intocada em XR.
- **`physics/sandboxPhysics.js`** — `setFloorY`, arena circular, `restoreDefaults`, `onFloorImpact`, opções em
  `enable()`/`applyShockwave()` (retrocompatíveis).
- **`instrument/cubeInstrument.js`** — `blockMapper` (áudio HRTF em metros) e scanner manual.
- **`cinema/cinemaDirector.js`** — `vrMode` (nunca move a câmera) e `onSceneApplied`.
- **`videoplayer/videoDirector.js`** — API sem DOM (`getPlaybackInfo`, `seekTo`, `setStageMode`, `setColorMode`); sem câmera em XR.
- **`index.html` / `css/style.css`** — botão de entrada e ocultação total do DOM em `body.xr-active`.

## Desempenho (Quest 2)
Teto automático de **40.000 instâncias** ao entrar (restaurado ao sair), sem bloom em VR, foveação 0,5 → 1,0 e
**governador adaptativo** (se o quadro médio passar de ~18 ms: foveação máxima e depois reduz o limite em 35 %).
Vídeo voxel limitado ao mesmo teto. Taxa de quadros pedida: 90 Hz quando disponível, senão 72 Hz.

## Testes executados
Sem three.js/headset no ambiente de desenvolvimento, os testes rodam em Node com um mini‑`three` (matemática real):
- arrasto → giro de camada: **2.832 combinações** (N = 2…8, 6 faces × 4 direções), com verificação física do sentido;
- gestos e solvers (pinça/histerese, punho, BOOM, filtro de glitch, escala/rotação bimanual): **29 verificações**;
- UI diegética (poke, curso do botão, sliders por toque/raio/pinça, giroscópio, menu na palma): **26**;
- motor de mãos com juntas sintéticas e controles Touch: **21**;
- diretor ponta a ponta (sessão, adoção/devolução de objetos, bimanual, explosão, poke, BOOM, piso, Rubik, vídeo,
  Cinema, restauração): **48**.

**Não foi possível testar em um Quest físico.** Os limiares ajustáveis (pinça, razões de extensão dos dedos, BOOM,
escala dos consoles) estão no topo de `vrMath.js` / `handTrackingEngine.js` / `diegeticControls3D.js`.

## Limitações conhecidas
- Mergulho (`Mergulhar`) e órbita de câmera são exclusivos do desktop (no VR a câmera é o headset).
- Sem Bloom em VR (o `EffectComposer` não suporta stereo); o brilho vem de materiais aditivos.
- Mãos não têm háptico; o "clique" tátil é visual (curso do botão) e sonoro.
