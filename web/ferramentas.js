'use strict';
// Ferramentas do ESPZ: catálogo por categoria, lista de senhas e o fluxo de cada ferramenta. Tudo mora aqui, no
// telefone/navegador; o firmware só tem os motores genéricos (ferramentas.*). A primeira categoria é Rede Wi-Fi.
//
// Teste de senha (dicionário): avalia a força da senha de uma rede do próprio dono. O telefone manda a lista de
// senhas em lotes; o ESP tenta conectar com cada uma e avisa o resultado. É estudo da própria rede.
//
// Usa funções globais do app.js (el, button, chamar, balloon…) só em tempo de execução, então a ordem de
// carregamento não importa. Expõe o objeto Ferramentas.
const Ferramentas = (() => {
  // ---- catálogo: categorias e ferramentas; cada ferramenta aponta um motor do firmware ----
  const CATEGORIAS = [
    ['Rede Wi-Fi', 'wifi', [
      ['wifi_scan', 'Varredura de redes', 'wifi',
        'Lista as redes por perto com nome, canal, sinal, tipo de segurança e BSSID. Não conecta em nada.'],
      ['wifi_senha', 'Teste de senha (dicionário)', 'wifi',
        'Avalia a força da senha de UMA rede sua, tentando uma lista de senhas uma por uma. Estudo da própria rede.'],
    ]],
    ['Infravermelho', 'controle', [
      ['ir', 'Controle remoto', 'controle',
        'Aprende e envia botões de controle remoto; monta controles e importa/exporta .ir do Flipper.'],
    ]],
    ['Pinos / GPIO', 'chip', [
      ['pinos', 'Pinos e LED da placa', 'chip',
        'Liga, desliga e pisca o LED; nos pinos livres: saída, entrada, PWM, leitura de nível e de tensão (mV).'],
    ]],
  ];

  // ---- lista de exemplo: senhas comuns (8+ caracteres, mínimo do WPA/WPA2). Serve de demonstração; o forte é
  //      carregar um .txt do telefone. Fonte: senhas mais repetidas em vazamentos públicos. ----
  const EXEMPLO = [
    '12345678', '123456789', '1234567890', '12345678910', '123123123', '111111111', '000000000', 'senha1234',
    'password', 'password1', 'password123', 'senha123', 'minhasenha', 'mudar123', 'admin123', 'root1234',
    'qwertyuiop', 'abc12345', 'a1234567', '1q2w3e4r', '1qaz2wsx', 'zaq12wsx', '12341234', '87654321',
    'internet', 'internet123', 'wifi1234', 'wifisenha', 'roteador123', 'familia123', 'brasil123', 'deus1234',
    'amor12345', 'casa1234', 'teste123', 'master123', 'sucesso10', '10203040', '11223344', 'asdfghjkl',
    '147258369', 'gabriel123', 'rafael123', 'joao1234', 'maria123', 'ana12345', '99887766', 'vamos1234',
    'flamengo1', 'corinthians', 'palmeiras1', 'saopaulo1', 'cruzeiro1', 'gremio123', 'brasil2024', 'mudar@123',
    'senha@123', 'admin@123', 'Senha123', 'Password1', 'Brasil123', '2021wifi', '2022wifi', '2023wifi',
  ];

  // Um .txt (ou .dic): uma senha por linha. Fica só o que serve ao WPA/WPA2 (8 a 63 caracteres), sem repetir.
  function lerArquivo(texto) {
    const vistas = new Set();
    const senhas = [];
    let fora = 0;
    for (const linha of texto.split(/\r?\n/)) {
      const s = linha.replace(/\s+$/, '');
      if (s.length < 8 || s.length > 63) { if (s.trim()) fora++; continue; }
      if (vistas.has(s)) continue;
      vistas.add(s);
      senhas.push(s);
    }
    return { senhas, fora };
  }

  // ---- estado desta aba (em state.ferr) ----
  const inicio = () => (state.ferr ||= { tela: 'menu', cat: 0, redes: null, varrendo: false, alvo: null, teste: null });

  // ---- varredura ----
  function varrer() {
    const f = inicio();
    f.varrendo = true;
    f.redes = null;
    render();
    chamar('ferramentas', 'wifi_scan').catch((err) => { f.varrendo = false; render(); showError(err); });
  }

  // ---- teste de senha: o telefone abastece o ESP em lotes ----
  const LOTE = 20;  // senhas por envio; o ESP guarda até FILA_SENHAS_MAX e pede mais pelos eventos de progresso

  function iniciarTeste(alvo, lista) {
    const f = inicio();
    f.teste = { alvo, lista, i: 0, total: lista.length, rodando: true, testadas: 0, puladas: 0, fila: 0,
      atual: '', achou: false, senha: '', inicio: Date.now() };
    render();
    chamar('ferramentas', 'wifi_iniciar', alvo.ssid, alvo.bssid || null, alvo.canal || 0)
      .then(() => enviarLote())
      .catch((err) => { f.teste.rodando = false; render(); showError(err); });
  }

  function enviarLote() {
    const t = inicio().teste;
    if (!t || !t.rodando || t.i >= t.lista.length) return;
    const lote = t.lista.slice(t.i, t.i + LOTE);
    t.i += lote.length;
    const fim = t.i >= t.lista.length;
    chamar('ferramentas', 'wifi_lote', lote, fim).then((r) => { if (r) t.fila = r.fila; }).catch((err) => {
      if (t.rodando) { t.rodando = false; render(); showError(err); }
    });
  }

  async function pararTeste() {
    const t = inicio().teste;
    if (!t) return;
    t.rodando = false;
    render();  // troca o botão Parar por "Nova rede / nova lista"
    try { await chamar('ferramentas', 'wifi_parar'); } catch { /* já pode ter parado */ }
  }

  function init() {
    conexao.ouvir('ferramentas', 'wifi_redes', ({ redes }) => {
      const f = inicio();
      f.varrendo = false;
      f.redes = (redes || []).sort((a, b) => b.rssi - a.rssi);
      if (state.tab === 'ferramentas') render();
    });
    conexao.ouvir('ferramentas', 'progresso', (d) => {
      const t = inicio().teste;
      if (!t) return;
      t.testadas = d.testadas; t.puladas = d.puladas; t.fila = d.fila; t.atual = d.atual || '';
      // o ESP esvaziou parte da fila: manda o próximo lote
      if (t.rodando && t.i < t.lista.length && d.fila <= LOTE / 2) enviarLote();
      atualizarTeste();
    });
    conexao.ouvir('ferramentas', 'resultado', (d) => {
      const t = inicio().teste;
      if (!t) return;
      t.rodando = false; t.achou = d.achou; t.senha = d.senha || ''; t.testadas = d.testadas; t.puladas = d.puladas;
      render();  // teste acabou: mostra o resultado e troca o botão
      balloon(d.achou ? `Senha encontrada: ${d.senha}` : `Nenhuma das ${t.testadas} senhas serviu.`, d.achou ? 'error' : 'ok', 9000);
    });
  }

  // ---- telas ----
  const voltar = () => { const f = inicio(); f.tela = 'menu'; render(); };
  const render = () => { if (state.tab === 'ferramentas') drawPanel(); };

  function draw(panel) {
    const f = inicio();
    if (f.tela === 'wifi_scan') return drawScan(panel, f);
    if (f.tela === 'wifi_senha') return drawSenha(panel, f);
    // Infravermelho e Pinos moram no app.js (drawIr/drawPinos); aqui só emolduramos com o "Voltar".
    if (f.tela === 'ir') return embutir(panel, drawIr);
    if (f.tela === 'pinos') return embutir(panel, drawPinos);
    drawMenu(panel, f);
  }

  function embutir(panel, fn) {
    panel.append(el('div', { className: 'row' }, button('‹ Voltar', voltar, { cls: 'small' })));
    fn(panel);
  }

  // true quando a aba Ferramentas está aberta nesta tela (para os ouvintes do app.js saberem se devem redesenhar)
  const ativa = (tela) => state.tab === 'ferramentas' && state.ferr && state.ferr.tela === tela;

  function drawMenu(panel, f) {
    for (const [nome, ico, ferrs] of CATEGORIAS) {
      const grade = el('div', { className: 'ferr-grade' }, ferrs.map(([id, titulo, , desc]) =>
        el('button', { type: 'button', className: 'ferr-cartao', onclick: () => { f.tela = id; f.alvo = null; render(); } },
          icon(ico, true), el('div', {}, el('b', {}, titulo), el('span', { className: 'muted' }, desc)))));
      panel.append(fieldset(nome, grade));
    }
    panel.append(note('info', 'As ferramentas são carregadas do telefone para o ESP na hora: nada fica gravado no aparelho. Use só em redes e aparelhos seus. Tudo aqui é para estudo.'));
  }

  function drawScan(panel, f) {
    panel.append(el('div', { className: 'row' }, button('‹ Voltar', voltar, { cls: 'small' }),
      button(f.varrendo ? 'Varrendo…' : 'Varrer redes', varrer, { ico: 'update', cls: 'primary', disabled: f.varrendo })));
    if (f.varrendo) { panel.append(el('p', { className: 'muted' }, 'Procurando redes por perto…')); return; }
    if (!f.redes) { panel.append(note('wifi', 'Toque em "Varrer redes" para listar o que há por perto.')); return; }
    if (!f.redes.length) { panel.append(el('p', { className: 'empty' }, 'Nenhuma rede encontrada.')); return; }
    const linha = (r) => el('tr', {},
      el('td', { className: 'name' }, r.oculta ? el('i', {}, '(oculta)') : r.ssid, el('br'), el('small', { className: 'muted' }, r.bssid)),
      el('td', { className: 'fit' }, el('span', { className: 'seg seg-' + (r.seguranca === 'aberta' ? 'aberta' : r.seguranca.startsWith('WEP') ? 'fraca' : 'ok') }, r.seguranca)),
      el('td', { className: 'fit' }, `ch ${r.canal}`),
      el('td', { className: 'fit' }, `${r.rssi} dBm`),
      el('td', { className: 'fit' }, r.seguranca === 'aberta' || r.oculta ? '' :
        button('Testar senha', () => { f.alvo = r; f.tela = 'wifi_senha'; render(); }, { cls: 'small' })));
    panel.append(fieldset(`Redes encontradas (${f.redes.length})`,
      el('table', { className: 'detailed list' }, el('tbody', {}, f.redes.map(linha))),
      el('p', { className: 'muted' }, 'BSSID é o endereço do ponto de acesso. "Testar senha" leva o alvo para a ferramenta de dicionário.')));
  }

  function drawSenha(panel, f) {
    const t = f.teste;
    panel.append(el('div', { className: 'row' }, button('‹ Voltar', voltar, { cls: 'small', disabled: t && t.rodando })));

    // aviso de uso
    panel.append(note('info', 'Teste apenas a SUA rede, para medir se a senha é forte. Enquanto roda, o ESP sai do Wi-Fi de casa; por isso use pelo app (Bluetooth). A página da rede cai e volta quando o teste termina.'));

    if (t) return drawTesteAndamento(panel, f, t);

    if (!NATIVO) {
      panel.append(note('error', 'Este teste desliga o Wi-Fi do ESP e derrubaria esta página (que vem pela rede). Abra o ESPZ pelo app Android (Bluetooth) para testar a senha.'));
    }

    // alvo
    const alvo = f.alvo;
    panel.append(fieldset('Rede alvo', alvo
      ? el('div', {}, el('p', {}, el('b', {}, alvo.oculta ? '(oculta)' : alvo.ssid), ` · ${alvo.seguranca} · canal ${alvo.canal}`),
        el('p', { className: 'muted' }, alvo.bssid),
        button('Escolher outra', () => { f.tela = 'wifi_scan'; render(); }, { cls: 'small' }))
      : el('div', {}, el('p', { className: 'muted' }, 'Nenhuma rede escolhida.'),
        button('Varrer e escolher', () => { f.tela = 'wifi_scan'; render(); }, { ico: 'update', cls: 'primary' }))));

    // lista de senhas
    const arquivo = el('input', { type: 'file', accept: '.txt,.dic,text/plain', hidden: true });
    arquivo.addEventListener('change', async () => {
      const file = arquivo.files[0];
      arquivo.remove();
      if (!file) return;
      try {
        const { senhas, fora } = lerArquivo(await file.text());
        if (!senhas.length) return message('Lista', 'Nenhuma senha de 8 a 63 caracteres no arquivo.', 'info');
        f.lista = { nome: file.name, senhas };
        balloon(`${senhas.length} senhas carregadas${fora ? ` (${fora} fora do tamanho ignoradas)` : ''}.`);
        render();
      } catch (err) { showError(err); }
    });
    const temLista = f.lista;
    panel.append(fieldset('Lista de senhas',
      el('div', { className: 'buttons' },
        button(`Lista de exemplo (${EXEMPLO.length})`, () => { f.lista = { nome: 'exemplo', senhas: EXEMPLO }; render(); }, { ico: 'disk' }),
        button('Carregar .txt do telefone', () => { document.body.append(arquivo); arquivo.click(); }, { ico: 'up' })),
      temLista ? el('p', {}, `Escolhida: `, el('b', {}, temLista.nome === 'exemplo' ? 'lista de exemplo' : temLista.nome), ` · ${temLista.senhas.length} senhas`)
        : el('p', { className: 'muted' }, 'Escolha a lista de exemplo ou carregue um arquivo .txt (uma senha por linha).')));

    // iniciar
    const pode = alvo && temLista && (NATIVO || false);
    panel.append(el('div', { className: 'buttons' },
      button('Iniciar teste', () => iniciarTeste(alvo, temLista.senhas), { ico: 'play', cls: 'primary', disabled: !pode })),
      el('p', { className: 'muted' }, 'A cada senha leva ~1 a 6 segundos (o ESP tenta conectar de verdade). Dá para parar quando quiser.'));
  }

  function drawTesteAndamento(panel, f, t) {
    const box = el('div', { id: 'ferr-teste' });
    panel.append(fieldset('Teste em andamento', box));
    panel.append(el('div', { className: 'buttons' },
      t.rodando ? button('Parar', pararTeste, { ico: 'stop' })
        : button('Nova rede / nova lista', () => { f.teste = null; render(); }, { ico: 'update', cls: 'primary' })));
    desenharTeste(box, t);
  }

  function desenharTeste(box, t) {
    const alvoNome = t.alvo.oculta ? '(oculta)' : t.alvo.ssid;
    const seg = Math.max(1, (Date.now() - t.inicio) / 1000);
    const vel = t.testadas / seg;
    const filhos = [
      el('p', {}, 'Rede: ', el('b', {}, alvoNome), ` · ${t.alvo.seguranca}`),
      el('div', { className: 'field' },
        el('label', {}, `Testadas: ${t.testadas} de ${t.total}${t.puladas ? ` · ${t.puladas} puladas` : ''}`),
        el('progress', { max: t.total, value: t.testadas })),
    ];
    if (t.achou) {
      filhos.push(note('error', [el('b', {}, 'Senha encontrada: '), el('code', {}, t.senha),
        el('br'), 'Sua rede está vulnerável a essa lista. Troque por uma senha longa, com letras, números e símbolos.']));
    } else if (t.rodando) {
      filhos.push(el('p', { className: 'muted' }, t.atual ? `Tentando: ${t.atual}` : 'Preparando…'),
        el('p', { className: 'muted' }, `~${vel.toFixed(1)} senhas/s · fila no ESP: ${t.fila}`));
    } else {
      filhos.push(note('ok', `Terminou: nenhuma das ${t.testadas} senhas serviu. Nada garante que a senha seja forte, mas ela resistiu a esta lista.`));
    }
    box.replaceChildren(...filhos);
  }

  function atualizarTeste() {
    const box = document.getElementById('ferr-teste');
    const t = inicio().teste;
    if (!box || !t) { render(); return; }
    desenharTeste(box, t);
  }

  return { CATEGORIAS, EXEMPLO, lerArquivo, init, draw, ativa };
})();
