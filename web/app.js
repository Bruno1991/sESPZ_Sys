'use strict';
// App do ESPZ: a mesma página roda no navegador (WebSocket, servida pelo próprio aparelho) e no app Android
// (Bluetooth, pela ponte EspzNativo). Moldura e componentes do Craft Panel (tema XP). Contrato: docs/protocolo.md.
const $ = (id) => document.getElementById(id);
const NATIVO = window.EspzNativo || null;
const TABS = [['pet', 'Pet', 'creeper'], ['ir', 'Infravermelho', 'controle'], ['pinos', 'Pinos', 'chip'],
  ['aparelho', 'Aparelho', 'gear'], ['console', 'Console', 'terminal']];
const state = { estado: null, tab: 'pet', notes: [], log: [], entrou: false, pet: null, redes: null, ir: { ouvindo: false, ultimo: null, editar: false } };

// Pinos do ESP32 DevKit V1 no ESPZ sem display. Igual a docs/hardware.md: ao mudar um, mude o outro.
const PINOS = [
  [2, 'LED azul da placa · livre no módulo pino', 'livre'], [4, 'Livre', 'livre'], [13, 'Livre', 'livre'], [14, 'Livre', 'livre'],
  [17, 'Livre', 'livre'], [32, 'Livre · analógico', 'livre'], [33, 'Livre · analógico', 'livre'],
  [36, 'Livre · só entrada, analógico', 'livre'], [39, 'Livre · só entrada, analógico', 'livre'],
  [25, 'Infravermelho: emissor (por transistor)', 'ocupado'], [35, 'Infravermelho: receptor (VS1838/TSOP)', 'ocupado'],
  [34, 'Bateria (divisor 100k/100k)', 'ocupado'],
  [18, 'Reservado: CC1101 SCK (sub-GHz)', 'reserva'], [19, 'Reservado: CC1101 MISO', 'reserva'], [23, 'Reservado: CC1101 MOSI', 'reserva'],
  [5, 'Reservado: CC1101 CS', 'reserva'], [27, 'Reservado: CC1101 GDO0', 'reserva'], [26, 'Reservado: CC1101 GDO2', 'reserva'],
  [21, 'Reservado: I²C SDA (PN532, NFC)', 'reserva'], [22, 'Reservado: I²C SCL (PN532)', 'reserva'],
  [16, 'Reservado: RDM6300 (RFID 125 kHz)', 'reserva'],
  [12, 'Evitar: em nível alto no boot impede a partida', 'reserva'], [15, 'Evitar: pino de boot', 'reserva'],
  [0, 'Botão BOOT: segurar 5 s apaga PIN e Wi-Fi', 'ocupado'], [1, 'Serial USB TX', 'ocupado'], [3, 'Serial USB RX', 'ocupado'],
  ['6–11', 'Memória flash interna', 'ocupado']];

// ---------- construção de elementos ----------
// Todo texto entra por textContent: nomes de botões, redes e linhas do console não viram HTML.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== 'list') node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== ''));
  return node;
}

function icon(name, big) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'ico' + (big ? ' big' : ''));
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', 'icons.svg#' + name);
  svg.append(use);
  return svg;
}

const button = (label, onclick, { ico, cls = '', disabled = false, title } = {}) =>
  el('button', { type: 'button', className: cls, disabled, title, onclick }, ico ? icon(ico) : null, label);

function dropdown(props, options, value) {
  const list = options.map((o) => (Array.isArray(o) ? o : [o, o]));
  const select = el('select', props, list.map(([v, label]) => el('option', { value: v, selected: v === value }, label)));
  const wrap = el('div', { className: 'dropdown' }, select, el('div', { className: 'dropdown-button' }));
  return { wrap, select };
}

const fieldset = (title, ...children) => el('fieldset', {}, el('legend', {}, title), ...children);
const note = (ico, text, ...actions) => el('div', { className: 'note' }, icon(ico), el('div', {}, text), ...actions);
const fmt = (v) => (typeof v === 'number' ? v.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) : String(v ?? '-'));
const pairs = (rows) => el('dl', {}, rows.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, fmt(v))]));
const kb = (n) => `${fmt(n / 1024)} KB`;
const duracao = (s) => (s < 120 ? `${s} s` : s < 7200 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`);

// ---------- janelas de diálogo ----------
function openBox(title, build) {
  return new Promise((resolve) => {
    const box = el('dialog', { className: 'window active box', 'aria-label': title });
    const done = (value) => { box.close(); box.remove(); resolve(value); };
    box.append(el('div', { className: 'title-bar' }, el('div', { className: 'title-bar-text' }, title),
      el('div', { className: 'title-bar-buttons' }, el('button', { type: 'button', 'data-close': '', 'aria-label': 'Fechar', onclick: () => done(null) }))),
    el('div', { className: 'window-body' }, build(done)));
    box.addEventListener('cancel', (event) => { event.preventDefault(); done(null); });
    document.body.append(box);
    box.showModal();
    (box.querySelector('[data-focus]') || box.querySelector('.window-body button'))?.focus();
  });
}

const message = (title, text, ico) => openBox(title, (done) => [
  el('div', { className: 'ask' }, icon(ico, true), el('div', {}, text)),
  el('div', { className: 'buttons' }, button('OK', () => done(true), { cls: 'primary' }))]);
const showError = (err) => message('ESPZ', err.message || String(err), 'error');
const ask = (title, text, yes, ico = 'question') => openBox(title, (done) => [
  el('div', { className: 'ask' }, icon(ico, true), el('div', {}, text)),
  el('div', { className: 'buttons' }, button(yes, () => done(true), { cls: ico === 'kill' ? '' : 'primary' }),
    el('button', { type: 'button', 'data-focus': '', onclick: () => done(null) }, 'Cancelar'))]);

// Pede um ou mais campos de texto; devolve os valores ou null.
const askFields = (title, text, fields, yes = 'OK') => openBox(title, (done) => {
  const inputs = fields.map((f) => el('input', { type: f.type || 'text', value: f.value || '', maxLength: f.max || 64, inputMode: f.mode, autocomplete: 'off', 'aria-label': f.label }));
  inputs[0]?.setAttribute('data-focus', '');
  const form = el('form', { onsubmit: (event) => { event.preventDefault(); done(inputs.map((i) => i.value)); } },
    el('div', { className: 'ask' }, icon('question', true), el('div', {}, text,
      ...fields.map((f, i) => el('div', { className: 'field' }, el('label', {}, f.label), inputs[i])))),
    el('div', { className: 'buttons' }, el('button', { type: 'submit', className: 'primary' }, yes),
      el('button', { type: 'button', onclick: () => done(null) }, 'Cancelar')));
  return form;
});

// ---------- balões ----------
function balloon(text, ico = 'ok', ms = 6000) {
  const item = { text, ico };
  state.notes.push(item);
  drawBalloons();
  setTimeout(() => { state.notes = state.notes.filter((n) => n !== item); drawBalloons(); }, ms);
}

function drawBalloons() {
  const close = (n) => el('button', { type: 'button', 'aria-label': 'Fechar aviso', onclick: () => { state.notes = state.notes.filter((x) => x !== n); drawBalloons(); } }, '×');
  $('balloons').replaceChildren(...state.notes.map((n) => el('div', { className: 'balloon' }, icon(n.ico), el('div', {}, n.text), close(n))));
}

// ---------- conexão: WebSocket no navegador, Bluetooth no app ----------
const conexao = {
  ws: null, aberta: false, ultimoId: 0, pendentes: new Map(), ouvintes: {},

  enviar(msg) {
    const s = JSON.stringify(msg);
    if (NATIVO) return NATIVO.enviar(s);
    if (this.ws?.readyState === WebSocket.OPEN) return this.ws.send(s);
    throw new Error('Sem conexão com o ESPZ');
  },

  // Chama uma função de um módulo do aparelho: pino.escrever(2, 1) -> chamar('pino', 'escrever', 2, 1)
  chamar(mod, fn, ...args) {
    return new Promise((resolve, reject) => {
      if (!state.entrou) return reject(new Error('Sem conexão com o ESPZ'));
      const id = ++this.ultimoId;
      const timer = setTimeout(() => { this.pendentes.delete(id); reject(new Error(`${mod}.${fn}: o aparelho não respondeu`)); }, 15000);
      this.pendentes.set(id, { resolve, reject, timer });
      try { this.enviar({ t: 'chamar', id, mod, fn, args }); } catch (err) { clearTimeout(timer); this.pendentes.delete(id); reject(err); }
    });
  },

  ouvir(mod, nome, f) { (this.ouvintes[`${mod}/${nome}`] ||= []).push(f); },

  receber(texto) {
    let m;
    try { m = JSON.parse(texto); } catch { return; }
    if (m.t === 'entrou') return aoEntrar(m);
    if (m.t === 'resposta') {
      const p = this.pendentes.get(m.id);
      if (!p) return;
      this.pendentes.delete(m.id);
      clearTimeout(p.timer);
      return m.ok ? p.resolve(m.valor) : p.reject(new Error(m.erro || 'Falhou'));
    }
    if (m.t === 'estado') return onState(m);
    if (m.t === 'log') return addLog(m.linha);
    if (m.t === 'evento') for (const f of this.ouvintes[`${m.mod}/${m.nome}`] || []) f(m.dados || {});
  },

  aoAbrir() {
    this.aberta = true;
    const pin = localStorage.getItem('espz-pin');
    if (pin) return this.enviar({ t: 'entrar', pin });
    // Sem PIN guardado, a primeira resposta diz se o aparelho já tem dono. Se a tela do PIN já está aberta
    // (a conexão caiu e voltou), não apaga o que a pessoa está digitando.
    if ($('login').hidden || !this.perguntou) { this.perguntou = true; this.enviar({ t: 'entrar', pin: '' }); }
  },

  aoFechar() {
    this.aberta = false;
    state.entrou = false;
    for (const p of this.pendentes.values()) { clearTimeout(p.timer); p.reject(new Error('Conexão caiu')); }
    this.pendentes.clear();
  },
};
const chamar = (...a) => conexao.chamar(...a);

// Navegador: a página vem do próprio ESPZ e só conversa com ele (o PIN guardado nunca vai para outro endereço).
function conectarWs() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  conexao.ws = ws;
  ws.onopen = () => conexao.aoAbrir();
  ws.onmessage = (event) => conexao.receber(event.data);
  ws.onclose = () => {
    if (conexao.ws !== ws) return;
    conexao.ws = null;
    const estava = state.entrou;
    conexao.aoFechar();
    if (estava) setStatus('Sem conexão: tentando de novo…');
    setTimeout(conectarWs, 2000);
  };
}

// App Android: a ponte chama window.espzNativo.receber(json) e .status(s).
window.espzNativo = {
  receber: (json) => conexao.receber(json),
  status(s) {
    const txt = { procurando: 'Procurando o ESPZ…', conectando: 'Conectando…', conectado: 'Conectado. Entrando…', desconectado: 'Desconectado.' }[s]
      || (s.startsWith('erro:') ? s.slice(5) : s);
    $('conectar-status').textContent = txt;
    $('conectar-botao').disabled = s === 'procurando' || s === 'conectando' || s === 'conectado';
    if (s === 'conectado') return conexao.aoAbrir();
    if (s === 'desconectado' || s.startsWith('erro:')) {
      const estava = state.entrou;
      conexao.aoFechar();
      // Caiu enquanto a pessoa digitava o PIN (o aparelho derruba quem não entra em 1 minuto): reconecta sem sair da tela.
      if (s === 'desconectado' && !estava && !$('login').hidden) return NATIVO.conectar();
      mostrar('conectar');
      if (estava) balloon('Bluetooth desconectado.', 'error');
    }
  },
};

// ---------- telas de entrada ----------
function mostrar(qual) {
  for (const id of ['conectar', 'login', 'app']) $(id).hidden = id !== qual;
  if (qual === 'conectar') Pet.cabeca($('conectar-pet').getContext('2d'), state.pet?.humor ?? 70);
}

let criando = false;
function mostrarLogin(erro, criar = false) {
  criando = criar;
  mostrar('login');
  $('login-titulo').textContent = criar ? 'Criar o PIN do ESPZ' : 'Entrar no ESPZ';
  $('login-texto').textContent = criar
    ? 'Este ESPZ ainda não tem dono. Escolha um PIN de 6 números: ele vai ser pedido em toda conexão, pelo Bluetooth ou pela rede.'
    : 'Digite o PIN de 6 números. Esqueceu? Segure o botão BOOT da placa por 5 segundos: o PIN e o Wi-Fi são apagados.';
  $('login-repetir').hidden = !criar;
  $('login-pin2').required = criar;
  $('login-erro').hidden = !erro;
  $('login-erro').textContent = erro || '';
  $('login-pin').value = '';
  $('login-pin2').value = '';
  $('login-pin').focus();
}

$('login').addEventListener('submit', (event) => {
  event.preventDefault();
  const pin = $('login-pin').value.trim();
  if (!/^\d{6}$/.test(pin)) return mostrarLogin('O PIN tem 6 números.', criando);
  if (criando && pin !== $('login-pin2').value.trim()) return mostrarLogin('Os dois PINs não são iguais.', true);
  conexao.pinTentado = pin;
  try { conexao.enviar({ t: criando ? 'criar_pin' : 'entrar', pin }); } catch (err) { showError(err); }
});

function aoEntrar(m) {
  if (m.ok) {
    state.entrou = true;
    if (conexao.pinTentado) {
      if ($('login-lembrar').checked) localStorage.setItem('espz-pin', conexao.pinTentado);
      else localStorage.removeItem('espz-pin');
      conexao.pinTentado = null;
    }
    mostrar('app');
    drawFrame(true);
    drawPanel();
    return;
  }
  const tinhaGuardado = !conexao.pinTentado && localStorage.getItem('espz-pin');
  if (m.erro === 'pin' && tinhaGuardado) localStorage.removeItem('espz-pin');
  if (m.erro === 'sem_pin') return mostrarLogin('', true);
  mostrarLogin({ pin: conexao.pinTentado ? 'PIN errado.' : '', bloqueado: 'Muitas tentativas erradas: espere 1 minuto.',
    cheio: 'Já há 4 conexões abertas neste ESPZ.' }[m.erro] ?? 'Não entrou.');
  conexao.pinTentado = null;
}

function sair() {
  localStorage.removeItem('espz-pin');
  state.entrou = false;
  if (NATIVO) { NATIVO.desconectar(); mostrar('conectar'); return; }
  if (conexao.ws) { conexao.ws.close(); }
  mostrarLogin();
}

$('conectar-botao').addEventListener('click', () => NATIVO?.conectar());

// ---------- estado ----------
function onState(e) {
  state.estado = e;
  if (e.pet) state.pet = e.pet;
  drawFrame();
  if (state.tab === 'aparelho') drawInfo();
  if (state.tab === 'pet') drawPetStats();
}

function setStatus(texto) { const s = $('status-conexao'); if (s) s.textContent = texto; }

// ---------- moldura: tarefas, abas e barra de status ----------
function drawFrame(force) {
  const e = state.estado || {};
  const k = JSON.stringify([state.tab, e.versao, e.ip, e.wifi, e.ble, e.bateria === null]);
  if (!force && k === drawFrame.key) return updateStatus();
  drawFrame.key = k;
  const link = (label, ico, onclick, current) => el('button', { type: 'button', className: 'link', 'aria-current': String(!!current), onclick }, icon(ico), label);
  const group = (title, cls, ...children) => el('section', { className: 'group ' + cls }, el('h2', {}, title), el('div', {}, ...children));
  const tabLink = (id) => { const [, label, ico] = TABS.find(([t]) => t === id); return link(label, ico, () => go(id), state.tab === id); };
  const groups = [
    group('Programas', 'servers', tabLink('pet'), tabLink('ir'), tabLink('pinos')),
    group('Aparelho', 'tasks', tabLink('aparelho'), tabLink('console')),
    group('Detalhes', 'details', el('dl', {},
      el('dt', {}, 'Conexão'), el('dd', {}, NATIVO ? 'Bluetooth' : 'Rede'),
      el('dt', {}, 'Firmware'), el('dd', {}, e.versao || '-'),
      el('dt', {}, 'Wi-Fi'), el('dd', {}, e.wifi ? e.rede : 'Desligado'),
      el('dt', {}, 'Bateria'), el('dd', {}, e.bateria ? `${fmt(e.bateria / 1000)} V` : 'Sem bateria'))),
    group('Painel', 'panel', link(NATIVO ? 'Desconectar' : 'Sair', 'key', sair)),
  ];
  const focused = document.activeElement?.closest('#pane') ? document.activeElement.textContent : null;
  $('pane').replaceChildren(...groups);
  if (focused) [...$('pane').querySelectorAll('button')].find((b) => b.textContent === focused)?.focus();

  const tabFocus = document.activeElement?.closest('#tabs');
  $('tabs').replaceChildren(...TABS.map(([id, label, ico]) => el('button', { type: 'button', role: 'tab', id: 'tab-' + id, 'aria-controls': 'panel',
    'aria-selected': String(id === state.tab), tabIndex: id === state.tab ? 0 : -1, onclick: () => go(id) }, icon(ico), label)));
  if (tabFocus) $('tab-' + state.tab)?.focus();
  $('panel').setAttribute('aria-labelledby', 'tab-' + state.tab);
  $('status').replaceChildren(el('span', { id: 'status-mem' }), el('span', { className: 'fill', id: 'status-conexao' }),
    button(NATIVO ? 'Desconectar' : 'Sair', sair, { cls: 'small leave' }));
  updateStatus();
}

function updateStatus() {
  const e = state.estado;
  if (!e || !$('status-mem')) return;
  $('status-mem').textContent = `Memória livre: ${kb(e.memoria)}`;
  setStatus(`ESPZ ${e.versao} · ${NATIVO ? 'Bluetooth' : 'Rede'}${e.wifi ? ` · ${e.rede} · ${e.ip}` : ' · sem Wi-Fi'}`);
}

const go = (tab) => { state.tab = tab; drawFrame(true); drawPanel(); };

$('tabs').addEventListener('keydown', (event) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!step) return;
  const i = TABS.findIndex(([id]) => id === state.tab);
  go(TABS[(i + step + TABS.length) % TABS.length][0]);
});

function drawPanel() {
  const panel = $('panel');
  panel.replaceChildren();
  ({ pet: drawPet, ir: drawIr, pinos: drawPinos, aparelho: drawAparelho, console: drawConsole })[state.tab](panel);
}

// ---------- Pet ----------
const petAnim = { ctx: null, quadro: 0, piscarAte: 0 };

function drawPet(panel) {
  const p = state.pet || { nome: 'Creeper', nivel: 1, xp: 0, xpNivel: 0, xpProximo: 20, humor: 70, idadeDias: 0 };
  const canvas = el('canvas', { className: 'pet', width: Pet.LARGURA, height: Pet.ALTURA, role: 'img', 'aria-label': `${p.nome}, o creeper` });
  petAnim.ctx = canvas.getContext('2d');
  const palco = el('div', { className: 'pet-palco', id: 'pet-palco' }, canvas);
  panel.append(el('div', { className: 'pet-tela' }, palco,
    el('div', { className: 'pet-info' },
      el('h2', { id: 'pet-nome' }, p.nome),
      el('p', { className: 'muted', id: 'pet-idade' }),
      el('div', { className: 'field' }, el('label', { id: 'pet-nivel' }), el('progress', { id: 'pet-xp', max: 1, value: 0 })),
      el('div', { className: 'field' }, el('label', { id: 'pet-humor' }), el('progress', { id: 'pet-humor-barra', max: 100, value: 0 })),
      el('div', { className: 'buttons' },
        button('Fazer carinho', carinho, { ico: 'gift', cls: 'primary' }),
        button('Mudar nome', renomearPet, { ico: 'key' })),
      note('info', 'Ele vive dentro do ESPZ. Ganha experiência quando você usa o aparelho (infravermelho, pinos) e com carinho. Sem uso, o humor cai devagar.'))));
  drawPetStats();
  animarPet();
}

function drawPetStats() {
  const p = state.pet;
  if (!p || !$('pet-nome')) return;
  $('pet-nome').textContent = p.nome;
  $('pet-idade').textContent = p.idadeDias === 1 ? '1 dia de vida' : `${p.idadeDias} dias de vida`;
  $('pet-nivel').textContent = `Nível ${p.nivel} · ${p.xp - p.xpNivel} de ${p.xpProximo - p.xpNivel} XP`;
  $('pet-xp').max = p.xpProximo - p.xpNivel;
  $('pet-xp').value = p.xp - p.xpNivel;
  $('pet-humor').textContent = `Humor: ${Pet.humorTexto(p.humor)} (${p.humor}%)`;
  $('pet-humor-barra').value = p.humor;
}

function animarPet(t) {
  if (state.tab !== 'pet' || !petAnim.ctx?.canvas.isConnected) return;
  cancelAnimationFrame(petAnim.quadro);
  const agora = t || performance.now();
  if (!petAnim.piscarAte && Math.random() < 0.004) petAnim.piscarAte = agora + 160;
  const piscar = petAnim.piscarAte > agora;
  if (petAnim.piscarAte && !piscar) petAnim.piscarAte = 0;
  Pet.desenhar(petAnim.ctx, { humor: state.pet?.humor ?? 70, t: agora, piscar });
  petAnim.quadro = requestAnimationFrame(animarPet);
}

async function carinho() {
  try {
    state.pet = await chamar('pet', 'carinho');
    drawPetStats();
    const palco = $('pet-palco');
    for (let i = 0; i < 3; i++) {
      const c = el('span', { className: 'coracao', style: `left:${30 + Math.random() * 40}%;animation-delay:${i * 0.15}s` }, '♥');
      palco?.append(c);
      setTimeout(() => c.remove(), 1600);
    }
  } catch (err) { showError(err); }
}

async function renomearPet() {
  const r = await askFields('Nome do pet', 'Como ele vai se chamar?', [{ label: 'Nome:', value: state.pet?.nome, max: 16 }], 'Salvar');
  if (!r || !r[0].trim()) return;
  try { state.pet = await chamar('pet', 'nome', r[0].trim()); drawPetStats(); } catch (err) { showError(err); }
}

conexao.ouvir('pet', 'mudou', (p) => { state.pet = p; drawPetStats(); });

// ---------- Infravermelho: controles remotos guardados no app ----------
const controles = {
  lista() { try { return JSON.parse(localStorage.getItem('espz-controles')) || []; } catch { return []; } },
  salvar(l) { localStorage.setItem('espz-controles', JSON.stringify(l)); },
  atual() {
    const l = this.lista();
    if (!l.length) { l.push({ nome: 'Meu controle', botoes: [] }); this.salvar(l); }
    const i = Math.min(Number(localStorage.getItem('espz-controle') || 0), l.length - 1);
    return { l, i, c: l[i] };
  },
  escolher(i) { localStorage.setItem('espz-controle', String(i)); },
};

async function enviarIr(b) {
  try {
    const { freq, duty, tempos } = IR.paraEnviar(b);
    await chamar('ir', 'enviar', freq, duty, tempos);
    balloon(`Enviado: ${b.nome || IR.descrever(b)}`, 'controle', 2500);
  } catch (err) { showError(err); }
}

async function aprenderIr() {
  try {
    await chamar('ir', 'aprender', 10);
    state.ir.ouvindo = true;
    state.ir.ultimo = null;
    drawPanel();
  } catch (err) { showError(err); }
}

conexao.ouvir('ir', 'sinal', ({ tempos }) => {
  state.ir.ouvindo = false;
  state.ir.ultimo = IR.botaoDe('', tempos);
  if (state.tab === 'ir') drawPanel();
});
conexao.ouvir('ir', 'fim', () => {
  state.ir.ouvindo = false;
  balloon('Nenhum sinal recebido. Aponte o controle para o receptor e tente de novo.', 'info');
  if (state.tab === 'ir') drawPanel();
});

function baixarTexto(nome, texto) {
  if (NATIVO?.salvar) {
    const r = NATIVO.salvar(nome, texto);
    return r === false || r === 'false' ? showError(new Error(`Não deu para gravar ${nome}`)) : balloon(`Salvo em Downloads/ESPZ/${nome}`);
  }
  const a = el('a', { href: URL.createObjectURL(new Blob([texto], { type: 'text/plain' })), download: nome });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function importarIr() {
  const pick = el('input', { type: 'file', accept: '.ir,text/plain', hidden: true });
  pick.addEventListener('change', async () => {
    const f = pick.files[0];
    pick.remove();
    if (!f) return;
    try {
      const { botoes, erros } = IR.lerArquivo(await f.text());
      const { l } = controles.atual();
      l.push({ nome: f.name.replace(/\.ir$/i, '').slice(0, 40) || 'Importado', botoes });
      controles.salvar(l);
      controles.escolher(l.length - 1);
      balloon(`${botoes.length} botão(ões) importado(s) de ${f.name}.`);
      if (erros.length) message('Importar', `Alguns botões ficaram de fora:\n${erros.join('\n')}`, 'info');
      drawPanel();
    } catch (err) { showError(err); }
  });
  document.body.append(pick);
  pick.click();
}

function drawIr(panel) {
  const { l, i, c } = controles.atual();
  const salvarControle = () => { controles.salvar(l); drawPanel(); };

  // Aprender
  const aprender = fieldset('Aprender um botão');
  if (state.ir.ouvindo) {
    aprender.append(note('controle', 'Ouvindo por 10 segundos… aponte o controle para o receptor do ESPZ e aperte o botão uma vez.',
      button('Parar', async () => { state.ir.ouvindo = false; await chamar('ir', 'parar').catch(() => {}); drawPanel(); })));
  } else if (state.ir.ultimo) {
    const b = state.ir.ultimo;
    const nome = el('input', { type: 'text', maxLength: 40, placeholder: 'Ex.: Liga, Volume +', 'aria-label': 'Nome do botão' });
    aprender.append(el('p', {}, b.tipo === 'raw' ? 'Sinal recebido (protocolo desconhecido, fica gravado bruto): ' : 'Sinal reconhecido: ', el('b', {}, IR.descrever(b))),
      el('form', { className: 'row', onsubmit: (event) => {
        event.preventDefault();
        c.botoes.push({ ...b, nome: nome.value.trim() || `Botão ${c.botoes.length + 1}` });
        state.ir.ultimo = null;
        salvarControle();
      } }, el('div', { className: 'grow' }, nome), el('button', { type: 'submit', className: 'primary' }, 'Salvar no controle')),
      el('div', { className: 'buttons' }, button('Testar', () => enviarIr(b), { ico: 'play' }), button('Aprender de novo', aprenderIr), button('Descartar', () => { state.ir.ultimo = null; drawPanel(); })));
    setTimeout(() => nome.focus());
  } else {
    aprender.append(el('div', { className: 'row' }, button('Aprender sinal', aprenderIr, { ico: 'controle', cls: 'primary' }),
      el('span', { className: 'muted' }, 'Reconhece NEC, NECext, Samsung32, RC5, RC5X e Sony (SIRC); o resto fica gravado bruto.')));
  }

  // Controle atual
  const escolha = dropdown({ 'aria-label': 'Controle', onchange: (event) => { controles.escolher(Number(event.target.value)); drawPanel(); } },
    l.map((x, k) => [String(k), `${x.nome} (${x.botoes.length})`]), String(i));
  const ferramentas = el('div', { className: 'row' }, el('div', { className: 'grow' }, escolha.wrap),
    button('Novo', async () => {
      const r = await askFields('Novo controle', 'Nome do controle (TV da sala, ar-condicionado…):', [{ label: 'Nome:', max: 40 }], 'Criar');
      if (!r) return;
      l.push({ nome: r[0].trim() || 'Controle', botoes: [] });
      controles.escolher(l.length - 1);
      salvarControle();
    }, { ico: 'plus', cls: 'small' }),
    button(state.ir.editar ? 'Pronto' : 'Editar', () => { state.ir.editar = !state.ir.editar; drawPanel(); }, { cls: 'small' }));
  const grade = c.botoes.length
    ? el('div', { className: 'controle' }, c.botoes.map((b, k) => (state.ir.editar
      ? el('div', { className: 'controle-editar' }, el('span', {}, b.nome), el('small', { className: 'muted' }, IR.descrever(b)),
        el('div', { className: 'row' },
          button('Nome', async () => {
            const r = await askFields('Renomear botão', '', [{ label: 'Nome:', value: b.nome, max: 40 }], 'Salvar');
            if (r) { b.nome = r[0].trim() || b.nome; salvarControle(); }
          }, { cls: 'small' }),
          button('', () => { c.botoes.splice(k, 1); salvarControle(); }, { ico: 'trash', cls: 'small', title: `Apagar ${b.nome}` })))
      : button(b.nome, () => enviarIr(b), { cls: 'tecla', title: IR.descrever(b) }))))
    : el('p', { className: 'empty' }, 'Nenhum botão neste controle. Aprenda um sinal acima ou importe um arquivo .ir do Flipper.');
  const arquivo = el('div', { className: 'buttons' },
    button('Importar .ir', importarIr, { ico: 'up' }),
    button('Exportar .ir', () => baixarTexto(`${c.nome.replace(/[^\w-]+/g, '_')}.ir`, IR.gravarArquivo(c.botoes)), { ico: 'disk', disabled: !c.botoes.length }),
    state.ir.editar ? button('Renomear controle', async () => {
      const r = await askFields('Renomear controle', '', [{ label: 'Nome:', value: c.nome, max: 40 }], 'Salvar');
      if (r) { c.nome = r[0].trim() || c.nome; salvarControle(); }
    }) : null,
    state.ir.editar ? button('Apagar controle', async () => {
      if (!await ask('Apagar controle', `Apagar ${c.nome} com ${c.botoes.length} botão(ões)?`, 'Apagar', 'kill')) return;
      l.splice(i, 1);
      controles.escolher(0);
      salvarControle();
    }, { ico: 'trash' }) : null);
  panel.append(aprender, fieldset('Controle remoto', ferramentas, grade, arquivo),
    el('p', { className: 'muted' }, 'Os controles ficam guardados neste aparelho (celular ou navegador). Para levar para outro, exporte o .ir: é o mesmo formato do Flipper Zero.'));
}

// ---------- Pinos ----------
function drawPinos(panel) {
  const livres = { saida: [2, 4, 13, 14, 17, 32, 33], entrada: [2, 4, 13, 14, 17, 32, 33, 36, 39], analogico: [32, 33, 36, 39] };
  const led = (v) => chamar('pino', 'escrever', 2, v).then(() => balloon(v ? 'LED ligado.' : 'LED desligado.', 'ok', 2000)).catch(showError);
  let piscando = null;
  const piscar = button('Piscar', () => {
    if (piscando) { clearInterval(piscando); piscando = null; piscar.lastChild.textContent = 'Piscar'; return led(0); }
    let v = 0;
    piscando = setInterval(() => { if (state.tab !== 'pinos' || !state.entrou) { clearInterval(piscando); piscando = null; return; } v ^= 1; chamar('pino', 'escrever', 2, v).catch(() => {}); }, 500);
    piscar.lastChild.textContent = 'Parar';
  });
  piscar.replaceChildren(document.createTextNode('Piscar'));

  const linhas = livres.entrada.map((n) => {
    const saida = livres.saida.includes(n);
    const modos = [['entrada', 'Entrada'], ['pullup', 'Entrada com pull-up'], ['pulldown', 'Entrada com pull-down']];
    if (n >= 34) modos.splice(1);
    if (saida) modos.unshift(['saida', 'Saída'], ['pwm', 'PWM']);
    const leitura = el('span', { className: 'muted' }, '');
    const acoes = el('div', { className: 'row' });
    const modo = dropdown({ 'aria-label': `Modo do GPIO${n}` }, modos, 'entrada');
    const mostrarAcoes = () => {
      const m = modo.select.value;
      acoes.replaceChildren();
      leitura.textContent = '';
      if (m === 'saida') acoes.append(button('Liga', () => chamar('pino', 'escrever', n, 1).then(() => { leitura.textContent = '1'; }).catch(showError), { cls: 'small' }),
        button('Desliga', () => chamar('pino', 'escrever', n, 0).then(() => { leitura.textContent = '0'; }).catch(showError), { cls: 'small' }));
      else if (m === 'pwm') {
        const nivel = el('input', { type: 'range', min: 0, max: 255, value: 0, 'aria-label': `PWM do GPIO${n}` });
        nivel.addEventListener('change', () => chamar('pino', 'pwm', n, 1000, Number(nivel.value)).then(() => { leitura.textContent = `${Math.round(nivel.value / 2.55)}%`; }).catch(showError));
        acoes.append(nivel);
      } else {
        acoes.append(button('Ler', () => chamar('pino', 'ler', n).then((v) => { leitura.textContent = String(v); }).catch(showError), { cls: 'small' }));
        if (livres.analogico.includes(n)) acoes.append(button('mV', () => chamar('pino', 'analogico', n).then((v) => { leitura.textContent = `${v} mV`; }).catch(showError), { cls: 'small', title: 'Tensão no pino' }));
      }
    };
    modo.select.addEventListener('change', async () => {
      const m = modo.select.value;
      try { if (m !== 'pwm') await chamar('pino', 'modo', n, m); } catch (err) { showError(err); }
      mostrarAcoes();
    });
    mostrarAcoes();
    return el('tr', {}, el('td', { className: 'fit' }, `GPIO${n}`), el('td', { className: 'fit' }, modo.wrap),
      el('td', { className: 'name' }, acoes), el('td', { className: 'fit' }, leitura));
  });
  panel.append(
    fieldset('LED da placa (GPIO2)', el('div', { className: 'row' }, button('Ligar', () => led(1), { ico: 'play' }), button('Desligar', () => led(0), { ico: 'stop' }), piscar)),
    fieldset('Pinos livres',
      el('table', { className: 'detailed pinos-livres' }, el('thead', {}, el('tr', {}, el('th', { className: 'fit' }, 'Pino'), el('th', { className: 'fit' }, 'Modo'), el('th', {}, ''), el('th', { className: 'fit' }, 'Valor'))),
        el('tbody', {}, linhas)),
      el('p', { className: 'muted' }, 'O ESPZ só deixa mexer nestes. Quando o último app desconecta, todos voltam a ser entrada. Leitura em mV só no ADC1 (32, 33, 36, 39): o ADC2 não funciona com o Wi-Fi ligado.')),
    el('details', {}, el('summary', {}, 'Mapa de pinos do ESPZ'), mapaPinos()));
}

const mapaPinos = () => el('table', { className: 'detailed pinos' },
  el('thead', {}, el('tr', {}, el('th', { className: 'fit' }, 'GPIO'), el('th', {}, 'Uso'))),
  el('tbody', {}, PINOS.map(([n, uso, c]) => el('tr', {}, el('td', { className: 'fit' }, String(n)), el('td', { className: c }, uso)))));

// ---------- Aparelho ----------
function drawAparelho(panel) {
  const redes = el('div', { id: 'redes' });
  panel.append(
    el('div', { className: 'net' },
      fieldset('Informações', el('div', { id: 'info' })),
      fieldset('Wi-Fi',
        el('p', { className: 'muted' }, 'Na rede de casa o ESPZ também abre no navegador, em http://espz.local ou pelo IP.'),
        el('div', { className: 'row' }, button('Buscar redes', buscarRedes, { ico: 'update' }), button('Esquecer Wi-Fi', esquecerWifi, { ico: 'trash' })),
        redes),
      fieldset('Segurança',
        el('p', {}, 'O PIN protege o aparelho no Bluetooth e na rede.'),
        el('div', { className: 'row' }, button('Trocar PIN', trocarPin, { ico: 'key' }), button('Reiniciar ESPZ', reiniciar, { ico: 'restart' })),
        el('p', { className: 'muted' }, 'Esqueceu o PIN? Segure o botão BOOT da placa por 5 segundos: PIN e Wi-Fi são apagados e o próximo a conectar cria um PIN novo.'))),
    el('details', {}, el('summary', {}, 'Mapa de pinos do ESPZ'), mapaPinos()));
  drawInfo();
  drawRedes();
}

function drawInfo() {
  const e = state.estado;
  if (!e || !$('info')) return;
  $('info').replaceChildren(pairs([
    ['Firmware', `ESPZ ${e.versao}`],
    ['Conexão', NATIVO ? 'Bluetooth' : 'Rede (WebSocket)'],
    ['Wi-Fi', e.wifi ? `${e.rede} (${e.rssi} dBm)` : 'Desligado'],
    ['Endereço', e.wifi ? `http://${e.ip}` : '-'],
    ['Memória livre', `${kb(e.memoria)} (mínima ${kb(e.memoriaMin)})`],
    ['Ligado há', duracao(e.ligado)],
    ['Bateria', e.bateria ? `${fmt(e.bateria / 1000)} V` : 'Sem bateria'],
    ['Apps conectados', e.conectados],
  ]));
}

function buscarRedes() {
  state.redes = 'buscando';
  drawRedes();
  chamar('sistema', 'redes').catch((err) => { state.redes = null; drawRedes(); showError(err); });
}
conexao.ouvir('sistema', 'redes', ({ redes, erro }) => {
  state.redes = redes || [];
  if (erro) balloon(erro, 'error');
  drawRedes();
});
conexao.ouvir('sistema', 'wifi', ({ ok, ip }) => balloon(ok ? `Wi-Fi conectado: http://${ip}` : 'Não conectou. Confira a senha e se a rede é de 2,4 GHz.', ok ? 'ok' : 'error', 9000));

function drawRedes() {
  const box = $('redes');
  if (!box) return;
  if (state.redes === 'buscando') return box.replaceChildren(el('p', { className: 'muted' }, 'Buscando redes…'));
  if (!state.redes) return box.replaceChildren();
  if (!state.redes.length) return box.replaceChildren(el('p', { className: 'empty' }, 'Nenhuma rede encontrada.'));
  box.replaceChildren(el('table', { className: 'detailed list' }, el('tbody', {}, state.redes.map((r) => el('tr', {},
    el('td', { className: 'name' }, r.ssid), el('td', { className: 'fit' }, `${r.rssi} dBm${r.aberta ? ' · aberta' : ''}`),
    el('td', { className: 'fit' }, button('Conectar', () => conectarWifi(r), { cls: 'small' })))))));
}

async function conectarWifi(r) {
  let senha = '';
  if (!r.aberta) {
    const v = await askFields(`Wi-Fi ${r.ssid}`, 'Senha da rede:', [{ label: 'Senha:', type: 'password', max: 63 }], 'Conectar');
    if (!v) return;
    senha = v[0];
  }
  try {
    await chamar('sistema', 'wifi', r.ssid, senha);
    balloon(`Tentando conectar em ${r.ssid}…`, 'info');
  } catch (err) { showError(err); }
}

async function esquecerWifi() {
  if (!await ask('Esquecer Wi-Fi', 'O ESPZ sai da rede e só volta pelo Bluetooth ou pela serial. Continuar?', 'Esquecer', 'kill')) return;
  chamar('sistema', 'esquecer_wifi').then(() => balloon('Wi-Fi esquecido.')).catch(showError);
}

async function trocarPin() {
  const v = await askFields('Trocar PIN', '', [{ label: 'PIN atual:', type: 'password', mode: 'numeric', max: 6 },
    { label: 'PIN novo (6 números):', type: 'password', mode: 'numeric', max: 6 }, { label: 'Repita o PIN novo:', type: 'password', mode: 'numeric', max: 6 }], 'Trocar');
  if (!v) return;
  if (v[1] !== v[2]) return message('Trocar PIN', 'Os dois PINs novos não são iguais.', 'error');
  try {
    await chamar('sistema', 'trocar_pin', v[0], v[1]);
    if (localStorage.getItem('espz-pin')) localStorage.setItem('espz-pin', v[1]);
    balloon('PIN trocado.');
  } catch (err) { showError(err); }
}

async function reiniciar() {
  if (!await ask('Reiniciar', 'Reiniciar o ESPZ agora? A conexão cai e volta em alguns segundos.', 'Reiniciar')) return;
  chamar('sistema', 'reiniciar').catch(showError);
}

// ---------- Console ----------
function addLog(linha) {
  state.log.push(linha);
  if (state.log.length > 300) state.log.shift();
  const log = $('log');
  if (!log) return;
  const fim = log.scrollTop + log.clientHeight >= log.scrollHeight - 8;
  log.append(linha + '\n');
  if (fim) log.scrollTop = log.scrollHeight;
}

function drawConsole(panel) {
  const log = el('pre', { id: 'log', tabIndex: 0, 'aria-label': 'Histórico do aparelho' }, state.log.join('\n') + (state.log.length ? '\n' : ''));
  panel.append(el('div', { className: 'console' }, log, el('div', { className: 'row' }, button('Limpar', () => { state.log = []; log.textContent = ''; }))));
  log.scrollTop = log.scrollHeight;
}

// ---------- partida ----------
document.addEventListener('visibilitychange', () => { if (!document.hidden && state.tab === 'pet') animarPet(); });
if (NATIVO) {
  mostrar('conectar');
  NATIVO.conectar();  // tenta logo o último ESPZ; se não achar, o botão procura de novo
} else {
  mostrar('login');
  $('login-texto').textContent = 'Conectando ao ESPZ…';
  conectarWs();
}
