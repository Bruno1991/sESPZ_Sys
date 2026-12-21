'use strict';
// Ferramentas do ESPZ: menu (montado do catálogo do firmware, sistema.catalogo) e a tela de cada ferramenta. A
// lógica roda no ESP; aqui ficam só a UI e os dados do telefone (o hc22000 capturado, exportado como arquivo).
//
// ESPZcrack (Rede Wi-Fi): varre as redes, captura o PMKID de UMA rede do dono e exporta o hc22000; a quebra é no
// PC/celular (hashcat). Enquanto captura, o ESP sai do Wi-Fi de casa, então use pelo app (Bluetooth). Estudo da
// própria rede. Usa funções globais do app.js (el, button, chamar, balloon, baixarTexto…) em tempo de execução.
const Ferramentas = (() => {
  // ---- catálogo: vem do firmware (sistema.catalogo), não fica fixo no telefone. Carregado ao abrir a aba. ----
  let catalogo = null;
  function carregarCatalogo() {
    if (catalogo || carregarCatalogo.indo) return;
    carregarCatalogo.indo = true;
    chamar('sistema', 'catalogo')
      .then((c) => { catalogo = (c && c.categorias) || []; carregarCatalogo.indo = false; render(); })
      .catch(() => { carregarCatalogo.indo = false; });
  }

  // ---- estado desta aba (em state.ferr) ----
  const inicio = () => (state.ferr ||= { tela: 'menu', redes: null, varrendo: false, alvo: null, captura: null });
  const render = () => { if (state.tab === 'ferramentas') drawPanel(); };
  const voltar = () => { const f = inicio(); if (f.captura && f.captura.rodando) return; f.tela = 'menu'; render(); };

  // ---- ESPZcrack: varredura e captura ----
  function varrer() {
    const f = inicio();
    f.varrendo = true;
    f.redes = null;
    render();
    chamar('crack', 'scan').catch((err) => { f.varrendo = false; render(); showError(err); });
  }

  function iniciarCaptura(alvo) {
    const f = inicio();
    f.captura = { alvo, rodando: true, segundos: 0, pacotes: 0, doAlvo: 0, eapol: 0, resultado: null, btCaiu: false };
    render();
    chamar('crack', 'capturar', alvo.ssid, alvo.bssid, alvo.canal)
      .catch((err) => { f.captura.rodando = false; render(); showError(err); });
  }

  async function pararCaptura() {
    const f = inicio();
    if (!f.captura) return;
    f.captura.rodando = false;
    render();
    try { await chamar('crack', 'parar'); } catch { /* já pode ter parado */ }
  }

  function init() {
    conexao.ouvir('crack', 'capturando', (d) => {
      // O ESP vai desligar o Bluetooth para capturar em RX máximo. Avisa e marca: a próxima queda de conexão é
      // esperada, não um erro.
      const c = inicio().captura;
      if (!c) return;
      c.btVaiCair = true; c.segMax = d.segundos || 60;
      atualizarCaptura();
    });
    conexao.ouvir('crack', 'redes', ({ redes }) => {
      const f = inicio();
      f.varrendo = false;
      f.redes = (redes || []).sort((a, b) => b.rssi - a.rssi);
      if (state.tab === 'ferramentas') render();
    });
    conexao.ouvir('crack', 'progresso', (d) => {
      const c = inicio().captura;
      if (!c || !c.rodando) return;
      c.segundos = d.segundos; c.pacotes = d.pacotes; c.doAlvo = d.doAlvo; c.eapol = d.eapol;
      atualizarCaptura();
    });
    conexao.ouvir('crack', 'resultado', (d) => {
      const f = inicio();
      // A captura pode ter terminado com o BLE caído (PS_NONE). Ao reconectar, o ESP reenvia o resultado: se já não
      // houver uma captura no estado (app reaberto), recria uma só para exibir, e abre a tela do ESPZcrack.
      let c = f.captura;
      if (!c) {
        c = f.captura = { alvo: { ssid: d.rede || '(rede)', canal: '?', oculta: !d.rede }, rodando: false };
        f.tela = 'espzcrack';
      }
      c.rodando = false; c.resultado = d;
      render();
      balloon(d.capturou ? `${rotuloCaptura(d.tipo)} Exporte o hc22000 e quebre no PC.` : `Nada capturado (${d.pacotes} pacotes).`,
        d.capturou ? 'ok' : 'info', 9000);
    });
  }

  function rotuloCaptura(tipo) {
    if (tipo === 'handshake') return 'Handshake capturado!';
    if (tipo === 'pmkid+handshake') return 'PMKID + handshake capturados!';
    return 'PMKID capturado!';
  }

  // ---- telas ----
  function draw(panel) {
    const f = inicio();
    if (f.tela === 'espzcrack') return drawCrack(panel, f);
    if (f.tela === 'pinos') return embutir(panel, drawPinos);  // drawPinos mora no app.js
    drawMenu(panel, f);
  }

  function embutir(panel, fn) {
    panel.append(el('div', { className: 'row' }, button('‹ Voltar', voltar, { cls: 'small' })));
    fn(panel);
  }

  // true quando a aba Ferramentas está aberta nesta tela (para os ouvintes do app.js saberem se devem redesenhar)
  const ativa = (tela) => state.tab === 'ferramentas' && state.ferr && state.ferr.tela === tela;

  function drawMenu(panel, f) {
    if (!catalogo) {
      carregarCatalogo();
      panel.append(el('p', { className: 'muted' }, 'Carregando as ferramentas do aparelho…'));
      return;
    }
    for (const cat of catalogo) {
      const grade = el('div', { className: 'ferr-grade' }, (cat.ferramentas || []).map((ferr) =>
        el('button', { type: 'button', className: 'ferr-cartao', onclick: () => { f.tela = ferr.id; f.alvo = null; f.redes = null; f.captura = null; render(); } },
          icon(ferr.icone || cat.icone, true), el('div', {}, el('b', {}, ferr.titulo), el('span', { className: 'muted' }, ferr.descricao)))));
      panel.append(fieldset(cat.nome, grade));
    }
    panel.append(note('info', 'As ferramentas rodam no ESP; o telefone só mostra a tela e guarda os dados. Use só em redes e aparelhos seus. Tudo aqui é para estudo.'));
  }

  function drawCrack(panel, f) {
    panel.append(el('div', { className: 'row' }, button('‹ Voltar', voltar, { cls: 'small', disabled: f.captura && f.captura.rodando })));
    panel.append(note('info', 'Capture só a SUA rede, para estudar a força da senha. Enquanto captura, o ESP sai do Wi-Fi de casa; por isso use pelo app (Bluetooth). A quebra do hc22000 é feita no PC (hashcat).'));
    if (f.captura) return drawCaptura(panel, f, f.captura);

    if (!NATIVO) {
      panel.append(note('error', 'A captura desliga o Wi-Fi do ESP e derrubaria esta página (que vem pela rede). Abra o ESPZ pelo app Android (Bluetooth).'));
    }

    // alvo
    const alvo = f.alvo;
    panel.append(fieldset('Rede alvo', alvo
      ? el('div', {}, el('p', {}, el('b', {}, alvo.oculta ? '(oculta)' : alvo.ssid), ` · ${alvo.seguranca} · canal ${alvo.canal}`),
        el('p', { className: 'muted' }, alvo.bssid),
        button('Escolher outra', varrer, { ico: 'update', cls: 'small' }))
      : el('div', {}, el('p', { className: 'muted' }, 'Nenhuma rede escolhida.'),
        button(f.varrendo ? 'Varrendo…' : 'Varrer redes', varrer, { ico: 'update', cls: 'primary', disabled: f.varrendo }))));

    // lista da varredura
    if (f.redes) drawLista(panel, f);

    // iniciar
    const pode = alvo && NATIVO;
    panel.append(el('div', { className: 'buttons' },
      button('Capturar PMKID', () => iniciarCaptura(alvo), { ico: 'play', cls: 'primary', disabled: !pode })),
      el('p', { className: 'muted' }, 'Depois de iniciar, CONECTE um aparelho à rede alvo (ou reconecte o seu): é a conexão que faz o roteador mandar o handshake com o PMKID.'));
  }

  function drawLista(panel, f) {
    if (!f.redes.length) { panel.append(el('p', { className: 'empty' }, 'Nenhuma rede encontrada.')); return; }
    const linha = (r) => el('tr', {},
      el('td', { className: 'name' }, r.oculta ? el('i', {}, '(oculta)') : r.ssid, el('br'), el('small', { className: 'muted' }, r.bssid)),
      el('td', { className: 'fit' }, el('span', { className: 'seg seg-' + (r.seguranca === 'aberta' ? 'aberta' : r.seguranca.startsWith('WEP') ? 'fraca' : 'ok') }, r.seguranca)),
      el('td', { className: 'fit' }, `ch ${r.canal}`),
      el('td', { className: 'fit' }, `${r.rssi} dBm`),
      el('td', { className: 'fit' }, r.seguranca === 'aberta' || r.oculta ? '' :
        button('Escolher', () => { f.alvo = r; render(); }, { cls: 'small' })));
    panel.append(fieldset(`Redes encontradas (${f.redes.length})`,
      el('table', { className: 'detailed list' }, el('tbody', {}, f.redes.map(linha)))));
  }

  function drawCaptura(panel, f, c) {
    const box = el('div', { id: 'ferr-captura' });
    panel.append(fieldset('Captura', box));
    panel.append(el('div', { className: 'buttons' },
      c.rodando ? button('Parar', pararCaptura, { ico: 'stop' })
        : button('Nova captura', () => { f.captura = null; render(); }, { ico: 'update', cls: 'primary' })));
    desenharCaptura(box, c);
  }

  function desenharCaptura(box, c) {
    const alvoNome = c.alvo.oculta ? '(oculta)' : c.alvo.ssid;
    const filhos = [el('p', {}, 'Rede: ', el('b', {}, alvoNome), ` · canal ${c.alvo.canal}`)];
    const r = c.resultado;
    if (r && r.capturou) {
      filhos.push(note('ok', [el('b', {}, rotuloCaptura(r.tipo)), ' Linha(s) hc22000 (formato do hashcat):']),
        el('pre', { id: 'hc', className: 'hc' }, r.hc22000),
        el('div', { className: 'buttons' },
          button('Salvar .hc22000', () => baixarTexto(`${c.alvo.ssid.replace(/[^\w-]+/g, '_') || 'rede'}.hc22000`, r.hc22000), { ico: 'disk' })),
        note('info', 'No PC, quebre com:  hashcat -m 22000 arquivo.hc22000 rockyou.txt   (RTX 3060: a rockyou inteira em ~30 s). Só na sua rede.'));
    } else if (r) {
      filhos.push(note('info', `Nada capturado em ${c.segundos}s (${c.pacotes} pacotes no canal, ${c.doAlvo || 0} da sua rede, ${c.eapol} EAPOL).`),
        dica(c));
    } else {
      filhos.push(note('ok', [el('b', {}, 'Captura em andamento no ESP.'),
        ` O Bluetooth foi desligado para escutar em RX máximo (uns ${c.segMax || 60}s).`]),
        el('ol', { className: 'passos' },
          el('li', {}, 'Agora ', el('b', {}, 'reconecte um aparelho'), ' na sua rede (desligue e ligue o Wi-Fi dele, na banda 2,4 GHz). É a reconexão que gera o handshake.'),
          el('li', {}, 'O app vai aparecer como ', el('b', {}, 'desconectado'), ' — é esperado.'),
          el('li', {}, 'Espere o tempo acabar e ', el('b', {}, 'reconecte o app'), ': o resultado aparece aqui.')));
    }
    box.replaceChildren(...filhos);
  }

  // Orientação conforme o que chegou: distingue "rede não aparece" (5 GHz / canal errado) de "falta o handshake".
  function dica(c) {
    if (!c.doAlvo) {
      return note('info', `Nenhum pacote da sua rede chegou no canal ${c.alvo.canal}. O ESPZ só escuta 2,4 GHz: ` +
        'se a sua rede estiver em 5 GHz (ou noutro canal), ele não vê o handshake. Conecte o aparelho na banda ' +
        '2,4 GHz da rede e confira se o canal bate com o da varredura.');
    }
    return note('info', 'A sua rede aparece, mas ainda sem handshake. Com a captura rodando, ESQUEÇA a rede no ' +
      'aparelho e conecte de novo (na banda 2,4 GHz): é a reconexão que faz o roteador mandar o handshake. ' +
      'Repita algumas vezes se precisar.');
  }

  function atualizarCaptura() {
    const box = document.getElementById('ferr-captura');
    const c = inicio().captura;
    if (!box || !c) { render(); return; }
    desenharCaptura(box, c);
  }

  return { init, draw, ativa };
})();
