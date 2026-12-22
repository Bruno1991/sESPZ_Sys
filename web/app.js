'use strict';
// App do ESPZ: a mesma página roda no navegador (WebSocket, pelo aparelho ou servidor PC) e no app Android
// (Bluetooth/OTG, pela ponte EspzNativo). Moldura e componentes do tema XP (xp.css). Contrato: docs/protocolo.md.
const $ = (id) => document.getElementById(id);
const NATIVO = window.EspzNativo || null;
const TABS = [['ferramentas', 'Ferramentas', 'tools'], ['aparelho', 'Aparelho', 'gear'], ['console', 'Console', 'terminal']];
const state = { estado: null, tab: 'ferramentas', notes: [], log: [], entrou: false, redes: null, ferr: null, crack: null };

// Pinos do ESP32 DevKit V1 no ESPZ sem display. Igual a docs/hardware.md: ao mudar um, mude o outro.
const PINOS = [
  [2, 'LED azul da placa · livre no módulo pino', 'livre'], [4, 'Livre', 'livre'], [13, 'Livre', 'livre'], [14, 'Livre', 'livre'],
  [17, 'Livre', 'livre'], [32, 'Livre · analógico', 'livre'], [33, 'Livre · analógico', 'livre'],
  [36, 'Livre · só entrada, analógico', 'livre'], [39, 'Livre · só entrada, analógico', 'livre'],
  [25, 'Não habilitado no módulo pino (era infravermelho)', 'ocupado'], [35, 'Não habilitado no módulo pino (era infravermelho)', 'ocupado'],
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
const meioConexao = () => (window.__ESPZ_PC__ ? 'USB (PC)' : (NATIVO ? 'Bluetooth' : 'Rede'));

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

// ---------- conexão: WebSocket no navegador, Bluetooth/OTG no app ----------
let piscarTimer = null;
function limparPiscar() {
  if (piscarTimer) { clearInterval(piscarTimer); piscarTimer = null; }
}

const conexao = {
  ws: null, aberta: false, entradaRespondida: false, ultimoId: 0, pendentes: new Map(), ouvintes: {},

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
    if (m.t === 'pong') return;
    if (m.t === 'entrou') return aoEntrar(m);
    if (m.t === 'resposta') {
      const p = this.pendentes.get(m.id);
      if (!p) return;
      this.pendentes.delete(m.id);
      clearTimeout(p.timer);
      return m.ok ? p.resolve(m.valor) : p.reject(new Error(m.erro || 'Falhou'));
    }
    if (m.t === 'estado') return onState(m);
    if (m.t === 'historico') { (m.linhas || []).forEach((l) => addLog(String(l))); return; }
    if (m.t === 'log') return addLog(m.linha);
    if (m.t === 'evento') for (const f of this.ouvintes[`${m.mod}/${m.nome}`] || []) f(m.dados || {});
  },

  aoAbrir() {
    this.aberta = true;
    const pin = localStorage.getItem('espz-pin');
    if (pin) return this.enviar({ t: 'entrar', pin });
    // Sem PIN guardado, pergunta ao aparelho se já tem dono. Só evita reenviar se a tela do PIN já recebeu
    // resposta e a pessoa pode estar digitando (ex.: após queda e reconexão).
    if ($('login').hidden || !this.entradaRespondida) {
      this.entradaRespondida = false;
      this.enviar({ t: 'entrar', pin: '' });
    }
  },

  aoFechar() {
    this.aberta = false;
    state.entrou = false;
    limparPiscar();
    for (const p of this.pendentes.values()) { clearTimeout(p.timer); p.reject(new Error('Conexão caiu')); }
    this.pendentes.clear();
    if (!this.entradaRespondida && !$('login').hidden && !NATIVO) {
      $('login-texto').textContent = 'Conexão perdida. Reconectando ao ESPZ…';
    }
  },
};
const chamar = (...a) => conexao.chamar(...a);

let wsBackoff = 1000;
let wsTimer = null;
function conectarWs() {
  if (wsTimer) { clearTimeout(wsTimer); wsTimer = null; }
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  conexao.ws = ws;
  ws.onopen = () => { wsBackoff = 1000; conexao.aoAbrir(); };
  ws.onmessage = (event) => conexao.receber(event.data);
  ws.onclose = () => {
    if (conexao.ws !== ws) return;
    conexao.ws = null;
    const estava = state.entrou;
    conexao.aoFechar();
    if (estava) setStatus('Sem conexão: tentando de novo…');
    const espera = wsBackoff;
    wsBackoff = Math.min(wsBackoff * 2, 8000);
    wsTimer = setTimeout(conectarWs, espera);
  };
}

let bleBackoff = 1000;
let bleReconTimer = null;
function limparBleRecon() {
  if (bleReconTimer) { clearTimeout(bleReconTimer); bleReconTimer = null; }
}

// App Android: a ponte chama window.espzNativo.receber(json) e .status(s).
window.espzNativo = {
  receber: (json) => conexao.receber(json),
  status(s) {
    const txt = { procurando: 'Procurando o ESPZ…', conectando: 'Conectando…', conectado: 'Conectado. Entrando…', desconectado: 'Desconectado.' }[s]
      || (s.startsWith('erro:') ? s.slice(5) : s);
    $('conectar-status').textContent = txt;
    $('conectar-botao').disabled = s === 'procurando' || s === 'conectando' || s === 'conectado';
    if (s === 'conectado') {
      bleBackoff = 1000;
      limparBleRecon();
      return conexao.aoAbrir();
    }
    if (s === 'desconectado' || s.startsWith('erro:')) {
      const estava = state.entrou;
      const cap = state.crack?.captura;
      const quedaEsperada = s === 'desconectado' && cap?.rodando && cap?.btVaiCair;
      conexao.aoFechar();
      if (quedaEsperada) {
        limparTimersCaptura();
        mostrar('conectar');
        $('conectar-status').textContent = 'Bluetooth pausado durante a captura (~60s). Reconecte ao terminar.';
        return;
      }
      // Caiu enquanto a pessoa digitava o PIN: reconecta com backoff exponencial (1s -> 8s) sem sair da tela.
      if (s === 'desconectado' && !estava && !$('login').hidden) {
        limparBleRecon();
        const espera = bleBackoff;
        bleBackoff = Math.min(bleBackoff * 2, 8000);
        bleReconTimer = setTimeout(() => {
          bleReconTimer = null;
          if (!$('login').hidden && !state.entrou) NATIVO.conectar();
        }, espera);
        return;
      }
      mostrar('conectar');
      if (estava) balloon('Bluetooth desconectado.', 'error');
    }
  },
};

// ---------- telas de entrada ----------
function mostrar(qual) {
  for (const id of ['conectar', 'login', 'app']) $(id).hidden = id !== qual;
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
  conexao.entradaRespondida = true;
  if (m.ok) {
    state.entrou = true;
    bleBackoff = 1000;
    limparBleRecon();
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
  conexao.entradaRespondida = true;
  limparPiscar();
  limparTimersCaptura();
  limparTimerHc();
  limparBleRecon();
  bleBackoff = 1000;
  if (NATIVO) { NATIVO.desconectar(); mostrar('conectar'); return; }
  if (conexao.ws) { conexao.ws.close(); }
  mostrarLogin();
}

$('conectar-botao').addEventListener('click', () => {
  limparBleRecon();
  bleBackoff = 1000;
  NATIVO?.conectar();
});

// ---------- estado ----------
function onState(e) {
  state.estado = e;
  drawFrame();
  if (state.tab === 'aparelho') drawInfo();
}

function setStatus(texto) { const s = $('status-conexao'); if (s) s.textContent = texto; }

// ---------- moldura: tarefas, abas e barra de status ----------
function drawFrame(force) {
  const e = state.estado || {};
  const k = JSON.stringify([state.tab, e.versao, e.ip, e.wifi, e.rede, e.ble, e.bateria]);
  if (!force && k === drawFrame.key) return updateStatus();
  drawFrame.key = k;
  const link = (label, ico, onclick, current) => el('button', { type: 'button', className: 'link', 'aria-current': String(!!current), onclick }, icon(ico), label);
  const group = (title, cls, ...children) => el('section', { className: 'group ' + cls }, el('h2', {}, title), el('div', {}, ...children));
  const tabLink = (id) => { const [, label, ico] = TABS.find(([t]) => t === id); return link(label, ico, () => go(id), state.tab === id); };
  const groups = [
    group('Ferramentas', 'servers', tabLink('ferramentas')),
    group('Aparelho', 'tasks', tabLink('aparelho'), tabLink('console')),
    group('Detalhes', 'details', el('dl', {},
      el('dt', {}, 'Conexão'), el('dd', {}, meioConexao()),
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
  setStatus(`ESPZ ${e.versao} · ${meioConexao()}${e.wifi ? ` · ${e.rede} · ${e.ip}` : ' · sem Wi-Fi'}`);
}

const go = (tab) => { state.tab = tab; drawFrame(true); drawPanel(); };

$('tabs').addEventListener('keydown', (event) => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!step) return;
  const i = TABS.findIndex(([id]) => id === state.tab);
  go(TABS[(i + step + TABS.length) % TABS.length][0]);
});

function drawPanel() {
  limparPiscar();
  const panel = $('panel');
  panel.replaceChildren();
  ({ ferramentas: Ferramentas.draw, aparelho: drawAparelho, console: drawConsole })[state.tab](panel);
}

// ---------- salvar arquivo (download no navegador; Downloads/ESPZ pelo app Android) ----------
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

// Salva um arquivo binário a partir de base64 (ex.: .pcap). No app Android usa a ponte (salvarBase64); no navegador
// decodifica para bytes e baixa.
function baixarBinarioB64(nome, b64) {
  if (!b64) return;
  if (NATIVO?.salvarBase64) {
    const r = NATIVO.salvarBase64(nome, b64);
    return r === false || r === 'false' ? showError(new Error(`Não deu para gravar ${nome}`)) : balloon(`Salvo em Downloads/ESPZ/${nome}`);
  }
  let bytes;
  try {
    const bin = atob(b64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } catch { return showError(new Error('pcap inválido')); }
  const a = el('a', { href: URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.tcpdump.pcap' })), download: nome });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const nomeArquivoRede = (ssid) => (ssid || 'rede').replace(/[^\w-]+/g, '_') || 'rede';

// ---------- ESPZcrack (Hub de Ferramentas) ----------
let monitorTimer = null;
let secTimer = null;
let hcPollTimer = null;

function limparTimersCaptura() {
  if (monitorTimer) { clearTimeout(monitorTimer); monitorTimer = null; }
  if (secTimer) { clearInterval(secTimer); secTimer = null; }
}

function limparTimerHc() {
  if (hcPollTimer) { clearInterval(hcPollTimer); hcPollTimer = null; }
}

const CRACK_LS = 'espz-crack-cap';  // último resultado de captura, p/ sobreviver ao recarregar a página
function salvarCapturaLocal(c) {
  try {
    if (c && c.resultado && c.resultado.capturou) {
      localStorage.setItem(CRACK_LS, JSON.stringify({ alvo: c.alvo, resultado: c.resultado }));
    }
  } catch { /* storage cheio ou indisponível */ }
}
function lerCapturaLocal() {
  try {
    const o = JSON.parse(localStorage.getItem(CRACK_LS) || 'null');
    if (o && o.resultado && o.resultado.capturou) return o;
  } catch { /* json inválido */ }
  return null;
}
function limparCapturaLocal() { try { localStorage.removeItem(CRACK_LS); } catch { /* ignora */ } }

const CAPTURAS_LS = 'espz-capturas';  // coleção de .hc22000 capturados, com o NOME DA REDE como id (um por rede)
function lerCapturas() {
  try {
    const o = JSON.parse(localStorage.getItem(CAPTURAS_LS) || '{}');
    return o && typeof o === 'object' ? o : {};
  } catch { return {}; }
}
function guardarCaptura(c) {
  const d = c && c.resultado;
  if (!d || !d.capturou || !d.hc22000) return;
  const id = d.rede || c.alvo?.ssid || c.alvo?.bssid || '(rede)';  // nome da rede = id; recaptura da mesma rede substitui
  const col = lerCapturas();
  col[id] = {
    ssid: d.rede || c.alvo?.ssid || '', bssid: c.alvo?.bssid || '', canal: c.alvo?.canal ?? null,
    tipo: d.tipo || '', hc22000: d.hc22000, pcap: d.pcap || '', quando: Date.now(),
    segundos: d.segundos ?? 0, pacotes: d.pacotes ?? 0, doAlvo: d.doAlvo ?? 0, eapol: d.eapol ?? 0,
  };
  try { localStorage.setItem(CAPTURAS_LS, JSON.stringify(col)); } catch { /* storage cheio */ }
}
function apagarCapturaSalva(id) {
  const col = lerCapturas();
  delete col[id];
  try { localStorage.setItem(CAPTURAS_LS, JSON.stringify(col)); } catch { /* ignora */ }
}
// Importa linhas de um .hc22000 para a coleção. O ESSID vem em hex no 6º campo (índice 5) e o BSSID no 4º (índice 3)
// do formato WPA*01*.../WPA*02*...; o nome da rede vira o id (uma entrada por rede, juntando PMKID + handshake).
function hexParaTexto(h) {
  try { return decodeURIComponent((h || '').replace(/(..)/g, '%$1')); } catch { return ''; }
}
function tipoDasLinhas(hc) {
  const tem01 = hc.includes('WPA*01'), tem02 = hc.includes('WPA*02');
  return tem01 && tem02 ? 'pmkid+handshake' : tem02 ? 'handshake' : 'pmkid';
}
function importarCapturasHc(texto) {
  const linhas = texto.split(/\r?\n/).map((s) => s.trim()).filter((s) => s.startsWith('WPA*'));
  const col = lerCapturas();
  let n = 0;
  for (const linha of linhas) {
    const p = linha.split('*');
    if (p[1] !== '01' && p[1] !== '02') continue;
    const bssid = (p[3] || '').match(/../g)?.join(':').toLowerCase() || '';
    const ssid = hexParaTexto(p[5]);
    const id = ssid || bssid || '(rede)';
    const ex = col[id];
    if (ex) {
      const atuais = (ex.hc22000 || '').split('\n').filter(Boolean);
      if (!atuais.includes(linha)) atuais.push(linha);
      ex.hc22000 = atuais.join('\n');
      ex.tipo = tipoDasLinhas(ex.hc22000);
      ex.importado = true;
    } else {
      col[id] = {
        ssid, bssid, canal: null, tipo: tipoDasLinhas(linha), hc22000: linha, pcap: '',
        quando: Date.now(), segundos: 0, pacotes: 0, doAlvo: 0, eapol: 0, importado: true,
      };
    }
    n++;
  }
  try { localStorage.setItem(CAPTURAS_LS, JSON.stringify(col)); } catch { /* storage cheio */ }
  return n;
}
async function escolherEImportarHc() {
  const inp = el('input', { type: 'file', accept: '.hc22000,.hc,.txt,text/plain', multiple: true });
  inp.onchange = async () => {
    const files = [...(inp.files || [])];
    if (!files.length) return;
    let total = 0;
    for (const f of files) {
      try { total += importarCapturasHc(await f.text()); } catch { /* arquivo ilegível */ }
    }
    drawPanel();
    balloon(total ? `${total} linha(s) .hc22000 importada(s) de ${files.length} arquivo(s).` : 'Nenhuma linha WPA*01/WPA*02 nos arquivos.');
  };
  inp.click();
}

function criarCrackState() {
  const base = { redes: null, varrendo: false, alvo: null, captura: null, hc: null, deauth: true, clone: false, vista: 'lista' };
  const sal = lerCapturaLocal();
  if (sal) {
    const r = sal.resultado;
    base.captura = {
      alvo: sal.alvo || { ssid: r.rede || '(rede)', canal: '?', oculta: !r.rede },
      rodando: false, emMonitor: true, segundos: r.segundos ?? 0, segMax: 60,
      pacotes: r.pacotes ?? 0, doAlvo: r.doAlvo ?? 0, eapol: r.eapol ?? 0, resultado: r, recuperada: true,
    };
  }
  return base;
}
const crackState = () => (state.crack ||= criarCrackState());
const renderSe = (id) => { if (Ferramentas.ativa(id)) drawPanel(); };
const renderCrack = () => renderSe('espzcrack');
const renderHashcatTool = () => renderSe('hashcat');
const renderWordlist = () => renderSe('wordlist');
// Cache das wordlists do servidor, compartilhado pelas ferramentas Crack e Gerador (nenhuma é dona do dado).
const wlCache = () => (state.wlc ||= { listas: null, carregando: false, temRegra: true });
// Estado da ferramenta Crack (hashcat): só a seleção (captura, wordlist escolhida e regra best64).
const crackToolState = () => {
  const f = crackState();
  f.ht ||= { capId: '', lista: '', regra: true, modo: 'lista', mascara: '?d?d?d?d?d?d?d?d' };
  return f.ht;
};
// Carga de cada placeholder de máscara do hashcat; espelha _MASK_CARGA do servidor.
const MASK_CARGA = { d: 10, l: 26, u: 26, s: 33, a: 95, b: 256, h: 16, H: 16 };
const MASK_TETO_KEYSPACE = 10000000000; // manter igual a MASK_CAP_KEYSPACE do servidor
// Calcula o nº de candidatos de uma máscara (-a 3); devolve { ks } ou { erro }.
function keyspaceMascara(mascara) {
  const m = (mascara || '').trim();
  if (!m) return { erro: 'máscara vazia' };
  let ks = 1;
  let pos = 0;
  let i = 0;
  while (i < m.length) {
    const ch = m[i];
    if (ch === '?') {
      const t = m[i + 1];
      if (t === undefined) return { erro: "termina em '?'" };
      if (t !== '?') {
        if (!(t in MASK_CARGA)) return { erro: `?${t} inválido` };
        ks *= MASK_CARGA[t];
      }
      i += 2; pos += 1; continue;
    }
    const code = ch.charCodeAt(0);
    if (!(code > 32 && code < 127)) return { erro: 'caractere inválido' };
    i += 1; pos += 1;
  }
  if (!pos) return { erro: 'máscara vazia' };
  return { ks };
}
const fmtTempoCrack = (s) => (s < 90 ? `${Math.ceil(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
// Estado da ferramenta Gerador de wordlist (apenas o formulário).
const wordlistState = () => (state.wl ||= { nome: '', numeros: '', letras: '', especiais: '', min: 8, max: 8, gerando: false });
let hcReatado = false;  // só tenta reatar ao job do hashcat uma vez por carga da página

function rotuloCaptura(tipo) {
  if (tipo === 'handshake') return 'Handshake capturado!';
  if (tipo === 'pmkid+handshake') return 'PMKID + handshake capturados!';
  return 'PMKID capturado!';
}

function varrerRedesCrack() {
  const f = crackState();
  f.varrendo = true;
  f.redes = null;
  renderCrack();
  chamar('crack', 'scan').catch((err) => { f.varrendo = false; renderCrack(); showError(err); });
}

function iniciarCapturaCrack(alvo) {
  limparTimersCaptura();
  limparTimerHc();
  limparCapturaLocal();
  const f = crackState();
  f.hc = null;
  const clone = crackState().clone === true;
  const deauth = clone || crackState().deauth !== false;  // o Evil Twin depende do deauth
  const metodo = clone ? 'clone' : 'monitor';
  f.captura = { alvo, rodando: true, emMonitor: false, segundos: 0, segMax: 60, pacotes: 0, doAlvo: 0, eapol: 0, deauth, clone, resultado: null, btVaiCair: false };
  renderCrack();
  chamar('crack', 'capturar', alvo.ssid, alvo.bssid, alvo.canal, deauth, metodo)
    .catch((err) => { limparTimersCaptura(); f.captura.rodando = false; renderCrack(); showError(err); });
}

async function pararCapturaCrack() {
  limparTimersCaptura();
  const f = crackState();
  if (!f.captura) return;
  f.captura.rodando = false;
  renderCrack();
  try { await chamar('crack', 'parar'); } catch { /* já pode ter parado */ }
}

// Acompanha um job do hashcat pelo id, consultando o servidor. Usado tanto ao iniciar quanto ao reatar após recarregar.
function pollHashcat(jid) {
  const f = crackState();
  limparTimerHc();
  const consultar = async () => {
    if (!f.hc || f.hc.id !== jid) return limparTimerHc();
    try {
      const st = await (await fetch('/crack/status?id=' + encodeURIComponent(jid))).json();
      if (!f.hc || f.hc.id !== jid) return;
      f.hc.estado = st.estado || 'erro';
      f.hc.segundos = st.segundos ?? 0;
      f.hc.progresso = typeof st.progresso === 'number' ? st.progresso : null;
      f.hc.velocidade = st.velocidade || '';
      f.hc.restante = st.restante || '';
      f.hc.saida = Array.isArray(st.saida) ? st.saida : [];
      f.hc.achou = Array.isArray(st.achou) ? st.achou : [];
      const terminou = ['achou', 'nao', 'erro', 'parado', 'desconhecido'].includes(f.hc.estado);
      if (terminou) {
        limparTimerHc();
        renderHashcatTool();  // render cheio reabilita o formulário
        if ((f.hc.achou || []).length) salvarChaveDoCrack();  // achou senha -> guarda no Key DB (mesmo se estado 'parado')
      } else {
        atualizarProgressoHashcat();  // enquanto roda, troca só a caixa de progresso
      }
    } catch (err) {
      limparTimerHc();
      if (f.hc) {
        f.hc.estado = 'erro';
        f.hc.erro = err?.message || 'Falha ao consultar hashcat.';
        renderHashcatTool();
      }
    }
  };
  hcPollTimer = setInterval(consultar, 2000);
  consultar();
}

// Reata ao job do hashcat que ficou rodando no servidor (ou já terminou), quando a página é recarregada. O servidor
// guarda o último job e responde /crack/status sem id. Só no servidor PC (o hashcat é de lá).
async function reatarHashcat() {
  if (window.__ESPZ_PC__ !== true) return;
  const f = crackState();
  if (f.hc && (f.hc.estado === 'rodando' || f.hc.estado === 'iniciando')) return;  // já estou acompanhando
  try {
    const st = await (await fetch('/crack/status')).json();
    if (!st || !st.id || st.estado === 'desconhecido') return;
    f.hc = {
      id: st.id, estado: st.estado || 'erro', segundos: st.segundos ?? 0,
      progresso: typeof st.progresso === 'number' ? st.progresso : null,
      velocidade: st.velocidade || '', restante: st.restante || '',
      saida: Array.isArray(st.saida) ? st.saida : [], achou: Array.isArray(st.achou) ? st.achou : [],
      recuperado: true,
    };
    if (st.estado === 'rodando') pollHashcat(st.id);
    renderHashcatTool();
  } catch { /* servidor sem job ou fora do ar */ }
}

async function iniciarHashcat(hcTexto, wordlist, regra, mascara, meta) {
  limparTimerHc();
  const f = crackState();
  const rotulo = mascara ? `máscara ${mascara}` : wordlist;
  f.hc = { id: null, estado: 'iniciando', segundos: 0, saida: [], achou: [], erro: null, wordlist: rotulo, meta: meta || null, salvo: false };
  renderHashcatTool();
  try {
    const resp = await fetch('/crack/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hc: hcTexto, wordlist: wordlist || '', regra: regra !== false, mascara: mascara || '' }),
    });
    const j = await resp.json();
    if (!resp.ok || j.erro) {
      f.hc = { estado: 'erro', erro: j.erro || `Erro HTTP ${resp.status}`, saida: [], achou: [] };
      renderHashcatTool();
      return;
    }
    f.hc.id = j.id;
    f.hc.estado = 'rodando';
    pollHashcat(j.id);
  } catch (err) {
    f.hc = { estado: 'erro', erro: err?.message || 'Falha ao iniciar hashcat.', saida: [], achou: [] };
    renderHashcatTool();
  }
}

async function pararHashcat() {
  try { await fetch('/crack/parar', { method: 'POST' }); } catch { /* ignora erro de rede */ }
  const f = crackState();
  if (f.hc) { f.hc.estado = 'parado'; }
  limparTimerHc();
  renderHashcatTool();
}

conexao.ouvir('crack', 'capturando', (d) => {
  const c = crackState().captura;
  if (!c) return;
  c.btVaiCair = true;
  c.segMax = d.segundos || 60;
  c.deauth = d.deauth !== false;
  c.clone = d.metodo === 'clone';
  limparTimersCaptura();
  monitorTimer = setTimeout(() => {
    monitorTimer = null;
    if (c.rodando && !c.emMonitor) {
      c.emMonitor = true;
      atualizarCapturaCrack();
    }
  }, 1500);
  secTimer = setInterval(() => {
    if (!c.rodando) return limparTimersCaptura();
    if (c.emMonitor && c.segundos < (c.segMax || 60)) {
      c.segundos += 1;
      atualizarCapturaCrack();
    }
  }, 1000);
  atualizarCapturaCrack();
});

conexao.ouvir('crack', 'redes', ({ redes }) => {
  const f = crackState();
  f.varrendo = false;
  f.redes = (redes || []).sort((a, b) => b.rssi - a.rssi);
  renderCrack();
});

conexao.ouvir('crack', 'progresso', (d) => {
  const c = crackState().captura;
  if (!c || !c.rodando) return;
  if (monitorTimer) { clearTimeout(monitorTimer); monitorTimer = null; }
  c.emMonitor = true;
  c.segundos = d.segundos ?? c.segundos;
  c.pacotes = d.pacotes ?? c.pacotes ?? 0;
  c.doAlvo = d.doAlvo ?? c.doAlvo ?? 0;
  c.eapol = d.eapol ?? c.eapol ?? 0;
  c.deauthEnv = d.deauth ?? c.deauthEnv ?? 0;
  c.estacoes = d.estacoes ?? c.estacoes ?? 0;
  atualizarCapturaCrack();
});

conexao.ouvir('crack', 'resultado', (d) => {
  limparTimersCaptura();
  const f = crackState();
  let c = f.captura;
  if (!c) {
    c = f.captura = {
      alvo: { ssid: d.rede || '(rede)', canal: '?', oculta: !d.rede },
      rodando: false, emMonitor: true, segundos: 0, segMax: 60, pacotes: 0, doAlvo: 0, eapol: 0,
    };
  }
  c.rodando = false;
  c.emMonitor = true;
  c.resultado = d;
  salvarCapturaLocal(c);  // guarda p/ sobreviver ao recarregar a página (o app é a camada de armazenamento)
  guardarCaptura(c);      // entra na coleção do Key DB, com o nome da rede como id
  Ferramentas.abrir('espzcrack');
  balloon(d.capturou ? `${rotuloCaptura(d.tipo)} Exporte o hc22000 ou quebre no PC.` : `Nada capturado (${d.pacotes ?? 0} pacotes).`,
    d.capturou ? 'ok' : 'info', 9000);
});

function avisoTransporteCrack() {
  if (window.__ESPZ_PC__ === true) {
    return note('info', 'Conectado ao servidor PC via USB: a sessão permanece ativa durante toda a captura.');
  }
  if (NATIVO) {
    return note('info', 'No Android via Bluetooth, o rádio BLE pausa durante a captura (~60s) e reconecta ao final; via cabo OTG a sessão continua ativa.');
  }
  return note('info', 'Aviso: pela rede Wi-Fi do ESP, esta página perderá conexão durante a captura (~60s) e reconectará ao término para mostrar o resultado.');
}

function drawCrack(panel) {
  const f = crackState();
  panel.append(note('info', 'Capture só a SUA rede, para estudar a força da senha. Nenhum material de captura fica gravado no ESP.'));
  panel.append(avisoTransporteCrack());
  if (f.captura) return drawCapturaCrack(panel, f, f.captura);

  // Opções no topo da ferramenta: deauth e Evil Twin (valem para a próxima captura).
  panel.append(fieldset('Opções de captura',
    el('label', { className: 'crack-deauth' },
      el('input', { type: 'checkbox', checked: f.deauth !== false, disabled: f.clone === true, onchange: (e) => { f.deauth = e.target.checked; renderCrack(); } }),
      ' Forçar reconexão (deauth) — derruba os aparelhos da SUA rede para o handshake aparecer sozinho'),
    el('label', { className: 'crack-deauth' },
      el('input', { type: 'checkbox', checked: f.clone === true, onchange: (e) => { f.clone = e.target.checked; renderCrack(); } }),
      ' Evil Twin (clona o AP) — sobe um gêmeo da rede (mesmo nome/MAC) que ajuda a derrubar quem ignora deauth. Não vence PMF/WPA3.'),
    el('p', { className: 'muted' }, f.deauth !== false
      ? 'Com deauth ligado, o próprio ESPZ expulsa os aparelhos da rede e eles reconectam sozinhos — o handshake aparece sem você fazer nada. Deixe um aparelho ligado perto.'
      : 'Sem deauth (passivo): CONECTE um aparelho à rede (ou reconecte o seu na banda 2,4 GHz) para o roteador mandar o handshake com o PMKID.')));

  // Varredura + alternador de vista (lista/grade).
  const temRedes = Boolean(f.redes && f.redes.length);
  const topo = el('div', { className: 'row' },
    button(f.varrendo ? 'Varrendo…' : (f.redes ? 'Varrer de novo' : 'Varrer redes'), varrerRedesCrack,
      { ico: 'update', cls: f.redes ? 'small' : 'primary', disabled: f.varrendo }));
  if (temRedes) {
    const grade = f.vista === 'grade';
    topo.append(
      button('Lista', () => { f.vista = 'lista'; renderCrack(); }, { cls: 'small' + (grade ? '' : ' primary') }),
      button('Grade', () => { f.vista = 'grade'; renderCrack(); }, { cls: 'small' + (grade ? ' primary' : '') }));
  }
  panel.append(topo);
  if (f.varrendo) {
    panel.append(el('div', { className: 'crack-prog' },
      el('progress'),
      el('p', { className: 'muted crack-fase' }, 'Fase: Varredura de redes Wi-Fi (2,4 GHz)…')));
  }
  if (f.redes) drawListaCrack(panel, f);
}

// Intensidade do sinal (dBm) como barra de carregamento: −90 dBm ≈ 0%, −30 dBm ≈ 100%.
function nivelSinal(rssi) {
  if (typeof rssi !== 'number') return 0;
  return Math.max(0, Math.min(100, Math.round((rssi + 90) / 60 * 100)));
}
function barraSinal(rssi) {
  const pct = nivelSinal(rssi);
  const cls = pct >= 66 ? 'sinal-forte' : pct >= 33 ? 'sinal-media' : 'sinal-fraca';
  return el('div', { className: 'sinal', title: `${rssi} dBm` },
    el('div', { className: 'sinal-barra ' + cls, style: `width:${pct}%` }),
    el('span', { className: 'sinal-txt' }, `${rssi} dBm`));
}

function drawListaCrack(panel, f) {
  if (!f.redes.length) { panel.append(el('p', { className: 'empty' }, 'Nenhuma rede encontrada.')); return; }
  const capturavel = (r) => /^WPA/i.test(r.seguranca) && !r.oculta;  // só WPA/WPA2/WPA3 têm handshake; aberta/WEP não, oculta não tem SSID
  const segTag = (r) => el('span', { className: 'seg seg-' + (r.seguranca === 'aberta' ? 'aberta' : r.seguranca.startsWith('WEP') ? 'fraca' : 'ok') }, r.seguranca);
  const play = (r) => capturavel(r)
    ? button('', () => iniciarCapturaCrack(r), { ico: 'play', cls: 'primary small', title: 'Capturar PMKID / Handshake' })
    : el('span', { className: 'muted', title: 'Sem handshake WPA' }, '—');
  const titulo = `Redes encontradas (${f.redes.length})`;

  if (f.vista === 'grade') {
    const cartoes = f.redes.map((r) => el('div', { className: 'rede-cartao' },
      el('div', { className: 'rede-cab' }, el('b', {}, r.oculta ? '(oculta)' : r.ssid), play(r)),
      el('small', { className: 'muted' }, r.bssid),
      el('div', { className: 'rede-meta' }, segTag(r), el('span', { className: 'muted' }, `canal ${r.canal}`)),
      barraSinal(r.rssi)));
    panel.append(fieldset(titulo, el('div', { className: 'ferr-grade' }, ...cartoes)));
    return;
  }
  const linha = (r) => el('tr', {},
    el('td', { className: 'name' }, r.oculta ? el('i', {}, '(oculta)') : r.ssid, el('br'), el('small', { className: 'muted' }, r.bssid)),
    el('td', { className: 'fit' }, segTag(r)),
    el('td', { className: 'fit' }, `ch ${r.canal}`),
    el('td', { className: 'fit sinal-cel' }, barraSinal(r.rssi)),
    el('td', { className: 'fit' }, play(r)));
  panel.append(fieldset(titulo, el('table', { className: 'detailed list' }, el('tbody', {}, f.redes.map(linha)))));
}

function drawCapturaCrack(panel, f, c) {
  const box = el('div', { id: 'crack-captura' });
  panel.append(fieldset('Captura', box));
  panel.append(el('div', { className: 'buttons' },
    c.rodando
      ? button('Parar', pararCapturaCrack, { ico: 'stop' })
      : button('Nova captura', () => {
        limparTimersCaptura();
        limparTimerHc();
        limparCapturaLocal();
        f.hc = null;
        f.captura = null;
        renderCrack();
      }, { ico: 'update', cls: 'primary' })));
  desenharCaptura(box, c);
}

const tamArquivo = (b) => (b >= 1048576 ? `${fmt(b / 1048576)} MB` : b >= 1024 ? kb(b) : `${b} B`);
const WL_TETO_LINHAS = 10000000;  // só para o aviso do preview; manter igual a WL_CAP_LINHAS do servidor (a validação real é lá)

// Nós do progresso/resultado do job do hashcat (sem o botão de rodar; a ferramenta Crack monta o formulário).
function progressoHashcat() {
  const hc = crackState().hc;
  if (!hc) return [];
  const filhos = [];
  if (hc.recuperado) filhos.push(note('info', 'Quebra recuperada do servidor (a página havia sido fechada).'));
  if (hc.estado === 'iniciando' || hc.estado === 'rodando') {
    const barra = typeof hc.progresso === 'number'
      ? el('progress', { max: 100, value: Math.min(100, Math.max(0, hc.progresso)) })
      : el('progress');
    const partes = [`Fase: Hashcat${hc.wordlist ? ` (${hc.wordlist})` : ''}`];
    if (typeof hc.progresso === 'number') partes.push(`${fmt(hc.progresso)}%`);
    if (hc.velocidade) partes.push(hc.velocidade);
    if (hc.restante) partes.push(`restante: ${hc.restante}`);
    partes.push(`${hc.segundos ?? 0}s`);
    filhos.push(
      el('div', { className: 'crack-prog' }, barra, el('p', { className: 'muted crack-fase' }, partes.join(' · '))),
      el('div', { className: 'buttons' }, button('Parar hashcat', pararHashcat, { ico: 'stop' })));
  } else if ((hc.achou || []).length) {  // achou a senha vale como sucesso mesmo se o estado veio 'parado'
    filhos.push(
      el('div', { className: 'crack-prog' }, el('progress', { max: 100, value: 100 })),
      note('ok', 'Senha encontrada pelo hashcat:'),
      el('pre', { className: 'hc' }, (hc.achou || []).join('\n')));
    filhos.push(note('info', hc.salvo ? 'Guardada no Key DB.' : 'Guardando no Key DB…'));
  } else if (hc.estado === 'nao') {
    filhos.push(note('info', 'Senha não encontrada com esta wordlist.'));
  } else if (hc.estado === 'parado') {
    filhos.push(note('info', 'Hashcat interrompido.'));
  } else {
    filhos.push(note('error', hc.erro || 'Erro ao executar o hashcat.'));
  }
  if (hc.saida && hc.saida.length) filhos.push(el('pre', { className: 'hc-out' }, hc.saida.join('\n')));
  return filhos;
}

// Troca só a caixa de progresso do hashcat (usado no polling, para não reconstruir o formulário/dropdowns a cada 2 s).
function atualizarProgressoHashcat() {
  const box = $('hc-prog');
  if (!box) return renderHashcatTool();
  box.replaceChildren(...progressoHashcat());
}

// Abre a ferramenta Crack já com a captura escolhida (vinda da captura recém-feita).
function abrirCrackComCaptura(c) {
  const d = c.resultado || {};
  const id = d.rede || c.alvo?.ssid || c.alvo?.bssid || '(rede)';
  guardarCaptura(c);
  abrirNoCrack(id);
}

// Lista as wordlists do servidor (compartilhada entre as ferramentas Crack e Gerador).
async function carregarWordlists() {
  const c = wlCache();
  if (c.carregando) return;
  c.carregando = true;
  try {
    const j = await (await fetch('/crack/wordlists')).json();
    c.listas = Array.isArray(j.wordlists) ? j.wordlists : [];
    c.temRegra = j.temRegra !== false;
    const ht = crackToolState();
    if (!ht.lista || !c.listas.some((w) => w.nome === ht.lista)) {
      ht.lista = (j.rockyou && c.listas.some((w) => w.nome === j.rockyou)) ? j.rockyou : (c.listas[0]?.nome || '');
    }
  } catch { c.listas = c.listas || []; }
  c.carregando = false;
  renderHashcatTool();
  renderWordlist();
}

// ---------- ferramenta Crack (hashcat no PC) ----------
function drawHashcatTool(panel) {
  if (window.__ESPZ_PC__ !== true) {
    panel.append(note('info', 'A ferramenta Crack roda o hashcat no PC. Abra o app pelo servidor do PC (USB) para usá-la.'));
    return;
  }
  const f = crackState();
  const ht = crackToolState();
  const c = wlCache();
  if (!hcReatado) { hcReatado = true; reatarHashcat(); }
  if (c.listas === null) carregarWordlists();

  panel.append(note('info', 'Quebra de senha com hashcat no PC — só da SUA rede, estudo. Escolha a captura (.hc22000) e a wordlist.'));

  const campos = [];
  const col = lerCapturas();
  const ids = Object.keys(col).sort((a, b) => (col[b].quando || 0) - (col[a].quando || 0));
  if (ht.capId && !col[ht.capId]) ht.capId = '';
  if (!ht.capId && ids.length) ht.capId = ids[0];
  const capSel = ht.capId && col[ht.capId] ? col[ht.capId] : null;

  if (!ids.length) {
    campos.push(note('info', 'Nenhuma captura guardada. Capture um handshake (ferramenta Captura de handshake) ou importe um .hc22000 na ferramenta Key DB.'));
  } else {
    const opc = ids.map((id) => [id, `${col[id].ssid || id} · ${tipoCurto(col[id].tipo)}`]);
    const dd = dropdown({ 'aria-label': 'Captura a quebrar' }, opc, ht.capId);
    dd.select.addEventListener('change', () => { ht.capId = dd.select.value; renderHashcatTool(); });
    campos.push(el('div', { className: 'field' }, el('label', {}, 'Captura (.hc22000 / .pcap):'), dd.wrap));
    if (capSel) {
      campos.push(el('p', { className: 'muted' },
        `${capSel.bssid || '(sem BSSID)'} · ${tipoCurto(capSel.tipo)}${capSel.pcap ? ' · tem .pcap' : ''}`));
    }
  }

  // Modo de ataque: wordlist (-a 0) ou máscara (-a 3).
  const modo = ht.modo === 'mascara' ? 'mascara' : 'lista';
  const ddModo = dropdown({ 'aria-label': 'Modo de ataque' },
    [['lista', 'Wordlist (lista de senhas)'], ['mascara', 'Máscara (gera direto na GPU)']], modo);
  ddModo.select.addEventListener('change', () => { ht.modo = ddModo.select.value; renderHashcatTool(); });
  campos.push(el('div', { className: 'field' }, el('label', {}, 'Modo:'), ddModo.wrap));

  const listas = c.listas;
  let maskErro = null;
  if (modo === 'mascara') {
    const estMask = el('p', { className: 'muted' });
    const atualizarEstMask = () => {
      const r = keyspaceMascara(ht.mascara);
      if (r.erro) { estMask.textContent = `Máscara: ${r.erro}`; return; }
      const acima = r.ks > MASK_TETO_KEYSPACE;
      const ks = r.ks.toLocaleString('pt-BR');
      estMask.textContent = acima
        ? `${ks} candidatos — acima do teto (${MASK_TETO_KEYSPACE.toLocaleString('pt-BR')})`
        : `${ks} candidatos · ~${fmtTempoCrack(r.ks / 400000)} na GPU (ref. ~400 kH/s)`;
    };
    const calcMaskErro = () => { const r = keyspaceMascara(ht.mascara); return r.erro || (r.ks > MASK_TETO_KEYSPACE ? 'acima do teto' : null); };
    const inp = el('input', { type: 'text', value: ht.mascara || '', spellcheck: false, 'aria-label': 'Máscara',
      oninput: (e) => { ht.mascara = e.target.value; maskErro = calcMaskErro(); atualizarEstMask(); botaoQuebrar(); } });
    campos.push(el('div', { className: 'field' }, el('label', {}, 'Máscara:'), inp));
    campos.push(el('div', { className: 'buttons' },
      ...[6, 8, 10].map((n) => button(`${n} díg.`, () => { ht.mascara = '?d'.repeat(n); renderHashcatTool(); }, {}))));
    campos.push(estMask);
    campos.push(el('p', { className: 'muted' }, '?d número · ?l minúscula · ?u maiúscula · ?s símbolo · ?a tudo. Ex.: ?d?d?d?d?d?d?d?d = 8 dígitos.'));
    atualizarEstMask();
    maskErro = calcMaskErro();
  } else if (c.carregando && listas === null) {
    campos.push(el('p', { className: 'muted' }, 'Carregando wordlists…'));
  } else if (!(listas && listas.length)) {
    campos.push(note('info', 'Nenhuma wordlist no servidor. Gere uma no Gerador de wordlist (ou coloque rockyou.txt em servidor/wordlists/).'));
  } else {
    const opc = listas.map((w) => [w.nome, `${w.nome} (${tamArquivo(w.bytes)})`]);
    const dd = dropdown({ 'aria-label': 'Wordlist' }, opc, ht.lista);
    dd.select.addEventListener('change', () => { ht.lista = dd.select.value; });
    campos.push(el('div', { className: 'field' }, el('label', {}, 'Wordlist:'), dd.wrap));
    if (c.temRegra) {
      campos.push(el('label', { className: 'crack-deauth' },
        el('input', { type: 'checkbox', checked: ht.regra !== false, onchange: (e) => { ht.regra = e.target.checked; } }),
        ' Aplicar regra best64 (gera variações de cada palavra — mais lento, acha mais senhas)'));
    }
  }

  const hc = f.hc;
  const rodando = hc && (hc.estado === 'iniciando' || hc.estado === 'rodando');
  const hcTexto = capSel ? (capSel.hc22000 || '') : '';
  const meta = capSel ? { ssid: capSel.ssid || ht.capId || '', bssid: capSel.bssid || '', seguranca: capSel.seguranca || '' } : null;
  const botao = modo === 'mascara'
    ? button('Quebrar com máscara (hashcat)', () => iniciarHashcat(hcTexto, null, false, ht.mascara, meta),
      { ico: 'play', cls: 'primary', disabled: Boolean(rodando) || !hcTexto || Boolean(maskErro) })
    : button('Quebrar senha (hashcat)', () => iniciarHashcat(hcTexto, ht.lista, ht.regra, null, meta),
      { ico: 'play', cls: 'primary', disabled: Boolean(rodando) || !hcTexto || !(listas && listas.length) });
  // Reavalia o estado do botão enquanto o usuário digita a máscara (sem redesenhar o formulário).
  function botaoQuebrar() { botao.disabled = Boolean(rodando) || !hcTexto || Boolean(maskErro); }
  campos.push(el('div', { className: 'buttons' }, botao,
    button('Importar .hc22000', () => escolherEImportarHc(), { ico: 'disk' })));

  panel.append(fieldset('Quebrar captura', ...campos));
  if (f.hc) panel.append(fieldset('Hashcat', el('div', { id: 'hc-prog' }, ...progressoHashcat())));
}

// ---------- ferramenta Gerador de wordlist (no PC) ----------
function drawWordlist(panel) {
  if (window.__ESPZ_PC__ !== true) {
    panel.append(note('info', 'O Gerador de wordlist grava arquivos no PC. Abra o app pelo servidor do PC (USB) para usá-lo.'));
    return;
  }
  const w = wordlistState();
  panel.append(note('info', 'Gera uma wordlist combinando os caracteres que você informar (produto cartesiano), para mirar o padrão da SUA senha. Separe por vírgula.'));

  const estimativa = el('p', { className: 'muted' }, '');
  const tokensAtuais = () => {
    const vistos = [];
    for (const campoVal of [w.numeros, w.letras, w.especiais]) {
      for (const t of String(campoVal || '').split(',')) {
        const s = t.trim();
        if (s && !vistos.includes(s)) vistos.push(s);
      }
    }
    return vistos;
  };
  const atualizarEstimativa = () => {
    const tk = tokensAtuais();
    const mn = Math.max(1, Math.min(32, w.min | 0));
    const mx = Math.max(mn, Math.min(32, w.max | 0));
    if (!tk.length) { estimativa.textContent = 'Informe ao menos um caractere.'; return; }
    let linhas = 0, bytes = 0;
    const somaTok = tk.reduce((s, t) => s + t.length, 0);
    for (let L = mn; L <= mx; L++) {
      const comb = Math.pow(tk.length, L);
      linhas += comb;
      bytes += comb * L * (somaTok / tk.length) + comb;
    }
    estimativa.textContent = linhas > WL_TETO_LINHAS
      ? `${tk.length} caracteres · ${fmt(linhas)} senhas — acima do teto (10 milhões); reduza os caracteres ou o comprimento`
      : `${tk.length} caracteres · ${fmt(linhas)} senhas · ~${tamArquivo(bytes)}`;
  };

  const campo = (label, chave, ph) => el('div', { className: 'field' }, el('label', {}, label),
    el('input', { type: 'text', value: w[chave] || '', placeholder: ph, autocomplete: 'off', 'aria-label': label,
      oninput: (e) => { w[chave] = e.target.value; atualizarEstimativa(); } }));
  const nomeInp = el('input', { type: 'text', value: w.nome || '', maxLength: 48, placeholder: 'minha_rede', autocomplete: 'off', 'aria-label': 'Nome da wordlist',
    oninput: (e) => { w.nome = e.target.value; } });
  const numInp = (chave) => el('input', { type: 'number', min: 1, max: 32, value: w[chave], 'aria-label': chave === 'min' ? 'Comprimento mínimo' : 'Comprimento máximo',
    oninput: (e) => { w[chave] = Number(e.target.value) || 1; atualizarEstimativa(); } });

  atualizarEstimativa();
  panel.append(fieldset('Nova wordlist',
    el('div', { className: 'field' }, el('label', {}, 'Nome da wordlist:'), nomeInp),
    campo('Números:', 'numeros', '0,1,2,3,4,5,6'),
    campo('Letras:', 'letras', 'a,A,b,B'),
    campo('Especiais:', 'especiais', '@,!'),
    el('div', { className: 'row' },
      el('div', { className: 'field' }, el('label', {}, 'Comprimento mín.:'), numInp('min')),
      el('div', { className: 'field' }, el('label', {}, 'máx.:'), numInp('max'))),
    estimativa,
    el('div', { className: 'buttons' }, button(w.gerando ? 'Gerando…' : 'Gerar wordlist', gerarWordlist, { ico: 'play', cls: 'primary', disabled: w.gerando }))));

  const c = wlCache();
  if (c.listas === null) carregarWordlists();
  const listas = c.listas;
  const linhas = (listas || []).map((wl) => el('tr', {},
    el('td', { className: 'name' }, wl.nome),
    el('td', { className: 'fit' }, tamArquivo(wl.bytes)),
    el('td', { className: 'fit' }, /^rockyou\.txt$/i.test(wl.nome)
      ? el('small', { className: 'muted' }, 'base')
      : button('Apagar', () => apagarWordlist(wl.nome), { ico: 'trash', cls: 'small' }))));
  panel.append(fieldset('Wordlists no servidor',
    listas === null ? el('p', { className: 'muted' }, 'Carregando…')
      : listas.length ? el('table', { className: 'detailed list' }, el('tbody', {}, linhas))
        : el('p', { className: 'empty' }, 'Nenhuma ainda.')));
}

async function gerarWordlist() {
  const w = wordlistState();
  if (!w.nome.trim()) return message('Gerador de wordlist', 'Dê um nome para a wordlist.', 'error');
  w.gerando = true;
  renderWordlist();
  try {
    const resp = await fetch('/crack/wordlist/gerar', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nome: w.nome, numeros: w.numeros, letras: w.letras, especiais: w.especiais, min: w.min, max: w.max }),
    });
    const j = await resp.json();
    if (!resp.ok || j.erro) balloon(j.erro || `Erro HTTP ${resp.status}`, 'error', 9000);
    else { balloon(`Wordlist "${j.nome}" gerada: ${fmt(j.linhas)} senhas (${tamArquivo(j.bytes)}).`); w.nome = ''; }
  } catch (err) { balloon(err?.message || 'Falha ao gerar.', 'error', 9000); }
  w.gerando = false;
  wlCache().listas = null;
  await carregarWordlists();  // já re-renderiza a ferramenta
}

async function apagarWordlist(nome) {
  if (!await ask('Wordlists', `Apagar a wordlist "${nome}"?`, 'Apagar', 'kill')) return;
  try {
    await fetch('/crack/wordlist/apagar', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ nome }) });
  } catch { /* ignora erro de rede */ }
  wlCache().listas = null;
  await carregarWordlists();  // já re-renderiza a ferramenta
}

// ---------- ferramenta Key DB (galeria: capturas no aparelho + senhas quebradas no PC) ----------
const renderKeyDb = () => renderSe('keydb');
const keydbCache = () => (state.keydb ||= { chaves: null, carregando: false });

async function carregarChaves() {
  const c = keydbCache();
  if (c.carregando) return;
  c.carregando = true;
  try {
    const j = await (await fetch('/crack/chaves')).json();
    c.chaves = Array.isArray(j.chaves) ? j.chaves : [];
  } catch { c.chaves = c.chaves || []; }
  c.carregando = false;
  renderKeyDb();
}

// BSSID em aa:bb:cc:dd:ee:ff minúsculo (ou '' se não casar). Dá a identidade da rede na junção do Key DB.
function normalizarBssid(b) {
  return (String(b || '').toLowerCase().match(/[0-9a-f]{2}/g) || []).slice(0, 6).join(':');
}

// Junta as capturas (localStorage, por nome da rede) com as senhas quebradas (servidor) numa lista por rede.
// A chave de junção é o BSSID (quando houver) — assim redes de mesmo SSID e BSSID diferente não se misturam —
// senão o SSID.
function redeVaziaKeyDb(chave, nome) {
  return {
    chave, nome: nome || '', ssid: '', bssid: '', canal: null, tipo: '',
    hc22000: '', pcap: '', seguranca: '', senha: '', quando: 0, capId: '', keyId: '',
  };
}

function montarRedesKeyDb() {
  const mapa = {};
  const col = lerCapturas();
  for (const id of Object.keys(col)) {
    const e = col[id];
    const chave = normalizarBssid(e.bssid) || (e.ssid || id).toLowerCase();
    mapa[chave] = Object.assign(redeVaziaKeyDb(chave, e.ssid || id), {
      ssid: e.ssid || '', bssid: e.bssid || '', canal: e.canal ?? null,
      tipo: e.tipo || '', hc22000: e.hc22000 || '', pcap: e.pcap || '',
      quando: e.quando || 0, capId: id,
    });
  }
  for (const k of (keydbCache().chaves || [])) {
    const chave = normalizarBssid(k.bssid) || (k.ssid || '').toLowerCase();
    if (!chave) continue;
    const alvo = (mapa[chave] ||= redeVaziaKeyDb(chave, k.ssid || k.bssid));
    alvo.senha = k.senha || '';
    alvo.seguranca = k.seguranca || alvo.seguranca;
    alvo.keyId = k.id || '';
    if (!alvo.bssid) alvo.bssid = k.bssid || '';
    if (!alvo.nome) alvo.nome = k.ssid || k.bssid;
    alvo.quando = Math.max(alvo.quando || 0, k.quando || 0);
  }
  return Object.values(mapa).sort((a, b) => (b.quando || 0) - (a.quando || 0));
}

// Apaga uma rede da galeria: a senha (servidor) primeiro e, só se der certo, a captura (localStorage) —
// assim um servidor fora do ar não deixa a captura apagada e a senha para trás (meia-exclusão).
async function apagarRedeKeyDb(c) {
  if (!await ask('Key DB', `Apagar "${c.nome}" (captura e senha)?`, 'Apagar', 'kill')) return;
  if (c.keyId) {
    try {
      const j = await (await fetch('/crack/chaves/apagar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: c.keyId }),
      })).json();
      keydbCache().chaves = Array.isArray(j.chaves) ? j.chaves : (keydbCache().chaves || []).filter((k) => k.id !== c.keyId);
    } catch {
      return showError(new Error('Servidor fora do ar: nada foi apagado. Tente de novo com o servidor ligado.'));
    }
  }
  if (c.capId) apagarCapturaSalva(c.capId);
  renderKeyDb();
}

// Envia uma chave ao servidor (adiciona/atualiza) e guarda a lista devolvida no cache. Lança Error com a mensagem do servidor.
async function salvarChaveNoDb(dados) {
  const resp = await fetch('/crack/chaves/salvar', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dados),
  });
  const j = await resp.json();
  if (!resp.ok || j.erro) throw new Error(j.erro || `Erro HTTP ${resp.status}`);
  keydbCache().chaves = Array.isArray(j.chaves) ? j.chaves : keydbCache().chaves;
  return j;
}

// Guarda no Key DB a senha que o hashcat acabou de achar (chamado uma vez por job, ao entrar em 'achou').
async function salvarChaveDoCrack() {
  const hc = crackState().hc;
  if (!hc || hc.salvo || !hc.meta) return;
  const senha = (hc.achou || [])[0];
  if (!senha) return;
  hc.salvo = true;  // evita regravar nos próximos renders/polls
  try {
    await salvarChaveNoDb({ ssid: hc.meta.ssid || '', bssid: hc.meta.bssid || '', senha, seguranca: hc.meta.seguranca || '' });
    renderKeyDb();
    renderHashcatTool();  // mostra "Guardada no Key DB" no resultado
  } catch { hc.salvo = false; }  // deixa tentar de novo (ex. manualmente) se falhou
}

// Exporta as senhas quebradas (SSID | BSSID | segurança | senha) num .txt.
function exportarChaves(chaves) {
  const texto = (chaves || []).map((e) => [e.ssid || '(sem SSID)', e.bssid || '(sem BSSID)', e.seguranca || '', e.senha]
    .join(' | ')).join('\n') + '\n';
  baixarTexto('keydb.txt', texto);
}

// Texto do arquivo .txt de uma rede: SSID, BSSID e senha numa linha.
function txtRedeKeyDb(c) {
  return `${c.ssid || c.nome} | ${c.bssid || ''} | ${c.senha}\n`;
}

// Um "arquivo" da galeria: ícone de bloco de notas + nome, clicável para baixar.
function arquivoKeyDb(nome, onclick, titulo) {
  return el('button', { className: 'keydb-arquivo', title: titulo || nome, onclick },
    icon('notepad', true), el('span', {}, nome));
}

// Cartão da galeria: a rede e seus arquivos (.txt da senha, .hc22000, .pcap) com ícone de bloco de notas.
function cartaoKeyDb(c, pc) {
  const base = nomeArquivoRede(c.nome);
  const arquivos = [];
  if (c.senha) arquivos.push(arquivoKeyDb(`${base}.txt`, () => baixarTexto(`${base}.txt`, txtRedeKeyDb(c)), 'SSID + senha'));
  if (c.hc22000) arquivos.push(arquivoKeyDb(`${base}.hc22000`, () => baixarTexto(`${base}.hc22000`, c.hc22000)));
  if (c.pcap) arquivos.push(arquivoKeyDb(`${base}.pcap`, () => baixarBinarioB64(`${base}.pcap`, c.pcap)));
  const acoes = [
    c.hc22000 && pc ? button('Quebrar', () => abrirNoCrack(c.capId), { ico: 'key', cls: 'primary small' }) : null,
    button('Apagar', () => apagarRedeKeyDb(c), { ico: 'trash', cls: 'small' }),
  ];
  return el('div', { className: 'rede-cartao' },
    el('div', { className: 'rede-cab' }, el('b', {}, c.nome), c.senha ? icon('key') : null),
    el('small', { className: 'muted' }, c.bssid || '(sem BSSID)'),
    arquivos.length ? el('div', { className: 'keydb-arquivos' }, ...arquivos) : el('span', { className: 'muted' }, 'sem arquivos'),
    el('div', { className: 'buttons' }, ...acoes));
}

// Ficha da vista em lista: detalhe completo, senha e .hc22000 visíveis.
function fichaKeyDb(c, pc) {
  const base = nomeArquivoRede(c.nome);
  const quando = c.quando ? new Date(c.quando).toLocaleString('pt-BR') : '-';
  const detalhe = [c.bssid || '(sem BSSID)', c.seguranca || null, c.canal ? `canal ${c.canal}` : null,
    c.tipo ? tipoCurto(c.tipo) : null, quando].filter(Boolean).join(' · ');
  const corpo = [el('p', { className: 'muted' }, detalhe)];
  if (c.senha) corpo.push(note('ok', 'Senha:'), el('pre', { className: 'hc' }, c.senha));
  if (c.hc22000) corpo.push(el('p', { className: 'muted' }, '.hc22000:'), el('pre', { className: 'hc' }, c.hc22000));
  const acoes = [
    c.senha ? button('Salvar .txt', () => baixarTexto(`${base}.txt`, txtRedeKeyDb(c)), { ico: 'disk' }) : null,
    c.hc22000 ? button('Salvar .hc22000', () => baixarTexto(`${base}.hc22000`, c.hc22000), { ico: 'disk' }) : null,
    c.pcap ? button('Salvar .pcap', () => baixarBinarioB64(`${base}.pcap`, c.pcap), { ico: 'disk' }) : null,
    c.hc22000 && pc ? button('Quebrar', () => abrirNoCrack(c.capId), { ico: 'key', cls: 'primary' }) : null,
    button('Apagar', () => apagarRedeKeyDb(c), { ico: 'trash' }),
  ];
  return fieldset(c.nome, el('div', {}, ...corpo, el('div', { className: 'buttons' }, ...acoes)));
}

function drawKeyDb(panel) {
  const pc = window.__ESPZ_PC__ === true;
  if (pc && keydbCache().chaves === null) carregarChaves();  // senhas só existem no servidor do PC
  panel.append(note('info', pc
    ? 'Suas redes: o .hc22000 de cada captura e a senha recuperada pelo Crack (que grava aqui sozinho). Só das suas redes — é estudo.'
    : 'Suas capturas (.hc22000) guardadas no aparelho. As senhas quebradas aparecem quando você abre pelo servidor do PC. Só das suas redes — é estudo.'));

  const redes = montarRedesKeyDb();
  const cabecalho = [button('Importar .hc22000', () => escolherEImportarHc(), { ico: 'disk' })];
  if (pc && redes.some((c) => c.senha)) {
    cabecalho.push(button('Exportar senhas (.txt)', () => exportarChaves(keydbCache().chaves || []), { ico: 'disk' }));
  }
  panel.append(el('div', { className: 'buttons' }, ...cabecalho));

  if (pc && keydbCache().carregando && keydbCache().chaves === null) {
    panel.append(el('p', { className: 'muted' }, 'Carregando senhas do servidor…'));
  }
  if (!redes.length) {
    panel.append(el('p', { className: 'empty' }, 'Nenhuma rede ainda. Capture um handshake (ferramenta Captura de handshake) ou importe um .hc22000.'));
    return;
  }

  const galeria = keydbCache().vista !== 'lista';  // padrão: galeria (ícones de bloco de notas)
  panel.append(el('div', { className: 'row' },
    button('Galeria', () => { keydbCache().vista = 'galeria'; renderKeyDb(); }, { cls: 'small' + (galeria ? ' primary' : '') }),
    button('Lista', () => { keydbCache().vista = 'lista'; renderKeyDb(); }, { cls: 'small' + (galeria ? '' : ' primary') })));

  if (galeria) {
    panel.append(el('div', { className: 'ferr-grade' }, ...redes.map((c) => cartaoKeyDb(c, pc))));
    return;
  }
  for (const c of redes) panel.append(fichaKeyDb(c, pc));
}

function desenharCaptura(box, c) {
  const alvoNome = c.alvo.oculta ? '(oculta)' : c.alvo.ssid;
  const filhos = [el('p', {}, 'Rede: ', el('b', {}, alvoNome), ` · canal ${c.alvo.canal}`)];
  const r = c.resultado;
  const segMax = c.segMax || 60;
  const segs = r ? (r.segundos ?? c.segundos ?? 0) : Math.min(c.segundos ?? 0, segMax);
  const pkts = r ? (r.pacotes ?? c.pacotes ?? 0) : (c.pacotes ?? 0);
  const alvoPkts = r ? (r.doAlvo ?? c.doAlvo ?? 0) : (c.doAlvo ?? 0);
  const eapolPkts = r ? (r.eapol ?? c.eapol ?? 0) : (c.eapol ?? 0);

  if (r && r.capturou) {
    filhos.push(
      el('div', { className: 'crack-prog' },
        el('progress', { max: 100, value: 100 }),
        el('p', { className: 'muted crack-fase' }, `Fase: Captura concluída em ${segs}s · ${pkts} pacotes · ${alvoPkts} do alvo · ${eapolPkts} EAPOL`)),
      note('ok', [el('b', {}, rotuloCaptura(r.tipo)), ' Linha(s) hc22000 (formato do hashcat):']),
      el('pre', { id: 'hc', className: 'hc' }, r.hc22000 || ''),
      el('div', { className: 'buttons' },
        button('Salvar .hc22000', () => baixarTexto(`${nomeArquivoRede(c.alvo.ssid)}.hc22000`, r.hc22000 || ''), { ico: 'disk' }),
        ...(r.pcap ? [button('Salvar .pcap', () => baixarBinarioB64(`${nomeArquivoRede(c.alvo.ssid)}.pcap`, r.pcap), { ico: 'disk' })] : [])),
    );
    if (window.__ESPZ_PC__ === true) {
      filhos.push(el('div', { className: 'buttons' },
        button('Quebrar no Crack (hashcat)', () => abrirCrackComCaptura(c), { ico: 'key', cls: 'primary' })));
    } else {
      filhos.push(note('info', 'Guardado no Key DB. Para quebrar, abra o app pelo servidor do PC (ferramenta Crack) ou rode  hashcat -m 22000 arquivo.hc22000 rockyou.txt. Só na sua rede.'));
    }
  } else if (r) {
    filhos.push(
      el('div', { className: 'crack-prog' },
        el('progress', { max: segMax, value: Math.min(segs, segMax) })),
      note('info', `Nada capturado em ${segs}s (${pkts} pacotes no canal, ${alvoPkts} da sua rede, ${eapolPkts} EAPOL).`),
      dicaCrack(c, alvoPkts),
    );
    if (r.pcap) {
      filhos.push(
        note('info', `${eapolPkts} quadro(s) EAPOL foram vistos mas o handshake não fechou. Salve o .pcap e abra no Wireshark para ver o que faltou (M2?).`),
        el('div', { className: 'buttons' },
          button('Salvar .pcap', () => baixarBinarioB64(`${nomeArquivoRede(c.alvo.ssid)}.pcap`, r.pcap), { ico: 'disk' })),
      );
    }
  } else if (!c.rodando) {
    filhos.push(note('info', 'Captura interrompida.'));
  } else if (!c.emMonitor) {
    filhos.push(
      el('div', { className: 'crack-prog' },
        el('progress'),
        el('p', { className: 'muted crack-fase' }, 'Fase: Preparando modo monitor…')),
      passosCapturaCrack(segMax),
    );
  } else {
    const extra = (c.clone ? ' · Evil Twin' : '') + (c.deauth !== false ? ` · deauth ${c.deauthEnv ?? 0} (${c.estacoes ?? 0} estações)` : '');
    filhos.push(
      el('div', { className: 'crack-prog' },
        el('progress', { max: segMax, value: Math.min(segs, segMax) }),
        el('p', { className: 'muted crack-fase' }, `Fase: Captura PMKID / Handshake — ${segs}s / ${segMax}s · ${pkts} pacotes · ${alvoPkts} do alvo · ${eapolPkts} EAPOL${extra}`)),
      passosCapturaCrack(segMax),
    );
  }
  box.replaceChildren(...filhos);
}

function passosCapturaCrack(segMax) {
  const aviso = window.__ESPZ_PC__ === true
    ? `Captura em andamento no ESP (até ${segMax}s) pela USB.`
    : (NATIVO
      ? `Captura em andamento no ESP (até ${segMax}s). No Bluetooth o rádio é pausado para RX máximo; via OTG a sessão continua ativa.`
      : `Captura em andamento no ESP (até ${segMax}s). Pela rede Wi-Fi a página desconecta temporariamente e volta ao terminar.`);
  return el('div', {},
    note('ok', [el('b', {}, 'Captura ativa.'), ' ', aviso]),
    el('ol', { className: 'passos' },
      el('li', {}, 'Agora ', el('b', {}, 'reconecte um aparelho'), ' na sua rede (desligue e ligue o Wi-Fi dele, na banda 2,4 GHz). É a reconexão que gera o handshake.'),
      el('li', {}, 'Se estiver no Bluetooth ou no Wi-Fi direto do ESP, a desconexão temporária durante a captura é esperada.'),
      el('li', {}, 'Aguarde o fim do tempo (ou a captura automática) para ver o resultado e o arquivo ', el('code', {}, '.hc22000'), '.')));
}

function dicaCrack(c, alvoPkts) {
  if (!alvoPkts) {
    return note('info', `Nenhum pacote da sua rede chegou no canal ${c.alvo.canal}. O ESPZ só escuta 2,4 GHz: ` +
      'se a sua rede estiver em 5 GHz (ou noutro canal), ele não vê o handshake. Conecte o aparelho na banda ' +
      '2,4 GHz da rede e confira se o canal bate com o da varredura.');
  }
  return note('info', 'A sua rede aparece, mas ainda sem handshake. Com a captura rodando, ESQUEÇA a rede no ' +
    'aparelho e conecte de novo (na banda 2,4 GHz): é a reconexão que faz o roteador mandar o handshake. ' +
    'Repita algumas vezes se precisar.');
}

function atualizarCapturaCrack() {
  const box = $('crack-captura');
  const c = crackState().captura;
  if (!box || !c) { renderCrack(); return; }
  desenharCaptura(box, c);
}

// ---------- Pinos ----------
function drawPinos(panel) {
  const livres = { saida: [2, 4, 13, 14, 17, 32, 33], entrada: [2, 4, 13, 14, 17, 32, 33, 36, 39], analogico: [32, 33, 36, 39] };
  const led = (v) => chamar('pino', 'escrever', 2, v).then(() => balloon(v ? 'LED ligado.' : 'LED desligado.', 'ok', 2000)).catch(showError);
  const piscar = button('Piscar', () => {
    if (piscarTimer) { limparPiscar(); piscar.lastChild.textContent = 'Piscar'; return led(0); }
    let v = 0;
    piscarTimer = setInterval(() => {
      if (!Ferramentas.ativa('pinos') || !state.entrou) { limparPiscar(); return; }
      v ^= 1;
      chamar('pino', 'escrever', 2, v).catch(() => {});
    }, 500);
    piscar.lastChild.textContent = 'Parar';
  });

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

// ---------- Capturas (os .hc22000 guardados, por nome da rede) ----------
const tipoCurto = (t) => t === 'handshake' ? 'handshake' : t === 'pmkid+handshake' ? 'PMKID+handshake' : 'PMKID';

// Abre a ferramenta Crack (hashcat) já com a captura guardada escolhida, pelo id (nome da rede).
function abrirNoCrack(id) {
  const ht = crackToolState();
  ht.capId = id;
  Ferramentas.abrir('hashcat');
}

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
    ['Conexão', window.__ESPZ_PC__ ? 'USB (PC / WebSocket)' : (NATIVO ? 'Bluetooth' : 'Rede (WebSocket)')],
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
  const atual = v[0].trim();
  const novo = v[1].trim();
  const rep = v[2].trim();
  if (!/^\d{6}$/.test(atual) || !/^\d{6}$/.test(novo)) return message('Trocar PIN', 'O PIN tem 6 números.', 'error');
  if (novo !== rep) return message('Trocar PIN', 'Os dois PINs novos não são iguais.', 'error');
  try {
    await chamar('sistema', 'trocar_pin', atual, novo);
    if (localStorage.getItem('espz-pin')) localStorage.setItem('espz-pin', novo);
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
  log.append(document.createTextNode(linha + '\n'));
  while (log.childNodes.length > 300) log.firstChild.remove();
  if (fim) log.scrollTop = log.scrollHeight;
}

function drawConsole(panel) {
  const log = el('pre', { id: 'log', tabIndex: 0, 'aria-label': 'Histórico do aparelho' },
    state.log.map((l) => document.createTextNode(l + '\n')));
  panel.append(el('div', { className: 'console' }, log, el('div', { className: 'row' }, button('Limpar', () => { state.log = []; log.textContent = ''; }))));
  log.scrollTop = log.scrollHeight;
}

// ---------- partida ----------
if (NATIVO) {
  mostrar('conectar');
  NATIVO.conectar();  // tenta logo o último ESPZ; se não achar, o botão procura de novo
} else {
  mostrar('login');
  $('login-texto').textContent = 'Conectando ao ESPZ…';
  conectarWs();
}
