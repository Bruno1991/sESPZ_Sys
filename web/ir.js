'use strict';
// Infravermelho do ESPZ: protocolos e arquivos .ir no formato do Flipper Zero, escritos do zero.
// O aparelho só capta e envia tempos brutos (µs: marca, espaço, marca...). Aqui eles viram protocolo e endereço/comando
// e vice-versa. Funciona no navegador (window.IR) e no node (testes/ir.test.js).
(function (raiz) {
  // ---------- utilidades ----------
  const perto = (v, ref, tol = 0.35) => v !== undefined && Math.abs(v - ref) <= ref * tol;

  // Número em 4 bytes "07 00 00 00" (pouco significativo primeiro), como o Flipper grava endereço e comando.
  const paraBytes = (n) => [0, 8, 16, 24].map((s) => ((n >>> s) & 0xff).toString(16).toUpperCase().padStart(2, '0')).join(' ');
  function deBytes(txt) {
    const b = String(txt || '').trim().split(/\s+/).map((x) => parseInt(x, 16));
    if (!b.length || b.some((x) => Number.isNaN(x) || x < 0 || x > 255)) return null;
    return b.reduce((n, x, i) => (i < 4 ? n + x * 2 ** (8 * i) : n), 0);
  }

  // Bits LSB primeiro em bytes.
  function bytesDe(bits) {
    const out = [];
    for (let i = 0; i < bits.length; i += 8) out.push(bits.slice(i, i + 8).reduce((n, b, k) => n | (b << k), 0));
    return out;
  }
  const bitsDe = (n, qtd) => Array.from({ length: qtd }, (_, i) => (n >>> i) & 1);  // LSB primeiro

  // ---------- NEC, NECext e Samsung32: cabeçalho, 32 bits por distância entre marcas ----------
  function lerDistancia(t, inicio, n, marca, zero, um) {
    const bits = [];
    for (let i = 0; i < n; i++) {
      const m = t[inicio + 2 * i], s = t[inicio + 2 * i + 1];
      if (!perto(m, marca)) return null;
      if (perto(s, zero)) bits.push(0);
      else if (perto(s, um)) bits.push(1);
      else return null;
    }
    return bits;
  }

  function decNec(t) {
    if (t.length < 67 || !perto(t[0], 9000, 0.2) || !perto(t[1], 4500, 0.25)) return null;
    const bits = lerDistancia(t, 2, 32, 560, 560, 1690);
    if (!bits || !perto(t[66], 560)) return null;
    const [a, ai, c, ci] = bytesDe(bits);
    if (a === (~ai & 0xff) && c === (~ci & 0xff)) return { protocolo: 'NEC', endereco: a, comando: c };
    return { protocolo: 'NECext', endereco: a | (ai << 8), comando: c | (ci << 8) };
  }

  function decSamsung(t) {
    if (t.length < 67 || !perto(t[0], 4500, 0.2) || !perto(t[1], 4500, 0.2)) return null;
    const bits = lerDistancia(t, 2, 32, 560, 560, 1690);
    if (!bits || !perto(t[66], 560)) return null;
    const [a, a2, c, ci] = bytesDe(bits);
    if (a !== a2 || c !== (~ci & 0xff)) return null;
    return { protocolo: 'Samsung32', endereco: a, comando: c };
  }

  function codDistancia(cabeca, bytes) {
    const t = [...cabeca];
    for (const b of bytes) for (const bit of bitsDe(b, 8)) t.push(560, bit ? 1690 : 560);
    t.push(560);
    return t;
  }

  // ---------- SIRC (Sony): largura da marca, 12, 15 ou 20 bits ----------
  const SIRC = { 12: ['SIRC', 5], 15: ['SIRC15', 8], 20: ['SIRC20', 13] };

  // Quadro = até o primeiro espaço longo: a captura pode trazer as repetições (o intervalo da Sony fica abaixo dos
  // 12 ms que encerram uma captura).
  const quadro = (t) => { const i = t.findIndex((x, k) => k % 2 === 1 && x > 4000); return i < 0 ? t : t.slice(0, i); };

  function decSirc(tudo) {
    const t = quadro(tudo);
    if (!perto(t[0], 2400, 0.2) || !perto(t[1], 600)) return null;
    const n = (t.length - 1) / 2;
    if (!SIRC[n]) return null;
    let v = 0;
    for (let i = 0; i < n; i++) {
      const m = t[2 + 2 * i], s = t[3 + 2 * i];
      if (i < n - 1 && !perto(s, 600)) return null;
      if (perto(m, 1200, 0.25)) v |= 1 << i;
      else if (!perto(m, 600)) return null;
    }
    const [protocolo, bitsEnd] = SIRC[n];
    return { protocolo, comando: v & 0x7f, endereco: (v >>> 7) & ((1 << bitsEnd) - 1) };
  }

  function codSirc(protocolo, endereco, comando) {
    const n = { SIRC: 12, SIRC15: 15, SIRC20: 20 }[protocolo];
    const v = (comando & 0x7f) | (endereco << 7);
    const quadro = [2400];
    for (let i = 0; i < n; i++) quadro.push(600, (v >>> i) & 1 ? 1200 : 600);
    // A Sony repete o quadro 3 vezes, um a cada 45 ms.
    const dur = quadro.reduce((a, b) => a + b, 0);
    return [...quadro, 45000 - dur, ...quadro, 45000 - dur, ...quadro];
  }

  // ---------- RC5 e RC5X (Philips): Manchester, meio bit de 889 µs ----------
  const MEIO = 889;

  function decRc5(tudo) {
    const t = quadro(tudo);
    const meios = [0];  // o primeiro meio do bit de partida é silêncio
    for (let i = 0; i < t.length; i++) {
      const k = Math.round(t[i] / MEIO);
      if ((k !== 1 && k !== 2) || !perto(t[i], k * MEIO, 0.3)) return null;
      for (let j = 0; j < k; j++) meios.push(i % 2 === 0 ? 1 : 0);
    }
    if (meios.length === 27) meios.push(0);  // último bit 0: o meio final some no silêncio
    if (meios.length !== 28) return null;
    const bits = [];
    for (let i = 0; i < 28; i += 2) {
      if (meios[i] === 0 && meios[i + 1] === 1) bits.push(1);
      else if (meios[i] === 1 && meios[i + 1] === 0) bits.push(0);
      else return null;
    }
    if (bits[0] !== 1) return null;
    const num = (a, b) => bits.slice(a, b).reduce((n, x) => (n << 1) | x, 0);
    const endereco = num(3, 8), cmd = num(8, 14);
    if (bits[1] === 1) return { protocolo: 'RC5', endereco, comando: cmd };
    return { protocolo: 'RC5X', endereco, comando: cmd | 0x40 };
  }

  function codRc5(protocolo, endereco, comando) {
    const s2 = protocolo === 'RC5X' ? ((comando >> 6) & 1 ? 0 : 1) : 1;
    const bits = [1, s2, 0];
    for (let i = 4; i >= 0; i--) bits.push((endereco >> i) & 1);
    for (let i = 5; i >= 0; i--) bits.push((comando >> i) & 1);
    const meios = bits.flatMap((b) => (b ? [0, 1] : [1, 0]));
    while (meios[0] === 0) meios.shift();
    while (meios[meios.length - 1] === 0) meios.pop();
    const t = [];
    let nivel = -1;
    for (const m of meios) {
      if (m === nivel) t[t.length - 1] += MEIO;
      else { t.push(MEIO); nivel = m; }
    }
    return t;
  }

  // ---------- o que o app usa ----------
  const PROTOCOLOS = {
    NEC: { freq: 38000, endBits: 8, cmdBits: 8, cod: (a, c) => codDistancia([9000, 4500], [a & 0xff, ~a & 0xff, c & 0xff, ~c & 0xff]) },
    NECext: { freq: 38000, endBits: 16, cmdBits: 16, cod: (a, c) => codDistancia([9000, 4500], [a & 0xff, (a >> 8) & 0xff, c & 0xff, (c >> 8) & 0xff]) },
    Samsung32: { freq: 38000, endBits: 8, cmdBits: 8, cod: (a, c) => codDistancia([4500, 4500], [a & 0xff, a & 0xff, c & 0xff, ~c & 0xff]) },
    RC5: { freq: 36000, endBits: 5, cmdBits: 6, cod: (a, c) => codRc5('RC5', a, c) },
    RC5X: { freq: 36000, endBits: 5, cmdBits: 7, cod: (a, c) => codRc5('RC5X', a, c) },
    SIRC: { freq: 40000, endBits: 5, cmdBits: 7, cod: (a, c) => codSirc('SIRC', a, c) },
    SIRC15: { freq: 40000, endBits: 8, cmdBits: 7, cod: (a, c) => codSirc('SIRC15', a, c) },
    SIRC20: { freq: 40000, endBits: 13, cmdBits: 7, cod: (a, c) => codSirc('SIRC20', a, c) },
  };

  // Tempos captados -> {protocolo, endereco, comando} ou null (fica como sinal bruto).
  function decodificar(tempos) {
    const t = Array.from(tempos || [], Number);
    for (const dec of [decNec, decSamsung, decSirc, decRc5]) {
      const r = dec(t);
      if (r) return r;
    }
    return null;
  }

  // Botão salvo -> o que mandar para ir.enviar: {freq, duty (%), tempos}.
  function paraEnviar(b) {
    if (b.tipo === 'raw') return { freq: b.frequencia || 38000, duty: Math.round((b.ciclo ?? 0.33) * 100), tempos: b.dados };
    const p = PROTOCOLOS[b.protocolo];
    if (!p) throw new Error(`Protocolo ${b.protocolo} ainda não é suportado pelo ESPZ`);
    const lim = (v, bits) => v >>> 0 < 2 ** bits;
    if (!lim(b.endereco, p.endBits) || !lim(b.comando, p.cmdBits)) throw new Error(`Endereço ou comando grande demais para ${b.protocolo}`);
    return { freq: p.freq, duty: 33, tempos: p.cod(b.endereco, b.comando) };
  }

  // Captura -> botão (protocolo conhecido ou bruto).
  function botaoDe(nome, tempos, freq = 38000) {
    const d = decodificar(tempos);
    if (d) return { nome, tipo: 'parsed', ...d };
    return { nome, tipo: 'raw', frequencia: freq, ciclo: 0.33, dados: Array.from(tempos, Number) };
  }

  const descrever = (b) => (b.tipo === 'raw'
    ? `bruto, ${b.dados.length} tempos, ${b.frequencia / 1000} kHz`
    : `${b.protocolo} · end. ${b.endereco.toString(16).toUpperCase()} · cmd ${b.comando.toString(16).toUpperCase()}`);

  // ---------- arquivo .ir do Flipper ----------
  function lerArquivo(texto) {
    const linhas = String(texto).replace(/\r/g, '').split('\n');
    if (!/^Filetype:\s*IR (signals|library) file/i.test(linhas[0] || '')) throw new Error('Não é um arquivo .ir do Flipper');
    const botoes = [], erros = [];
    let atual = null;
    const fechar = () => {
      if (!atual) return;
      const b = atual;
      atual = null;
      if (!b.name) return;
      if (b.type === 'raw') {
        const dados = (b.data || '').trim().split(/\s+/).map(Number);
        if (!dados.length || dados.some((x) => !Number.isFinite(x) || x <= 0)) return erros.push(`${b.name}: dados inválidos`);
        botoes.push({ nome: b.name, tipo: 'raw', frequencia: Number(b.frequency) || 38000, ciclo: Number(b.duty_cycle) || 0.33, dados });
      } else if (b.type === 'parsed') {
        const endereco = deBytes(b.address), comando = deBytes(b.command);
        if (!b.protocol || endereco === null || comando === null) return erros.push(`${b.name}: protocolo, endereço ou comando faltando`);
        botoes.push({ nome: b.name, tipo: 'parsed', protocolo: b.protocol, endereco, comando });
      } else erros.push(`${b.name}: tipo ${b.type} desconhecido`);
    };
    for (const linha of linhas.slice(1)) {
      if (linha.startsWith('#')) { fechar(); continue; }
      const m = /^(\w+):\s*(.*)$/.exec(linha);
      if (!m) continue;
      const [, k, v] = m;
      if (k === 'name') { fechar(); atual = { name: v.trim() }; } else if (atual) atual[k] = k === 'data' && atual.data ? `${atual.data} ${v}` : v;
    }
    fechar();
    return { botoes, erros };
  }

  function gravarArquivo(botoes) {
    const out = ['Filetype: IR signals file', 'Version: 1'];
    for (const b of botoes) {
      out.push('# ', `name: ${b.nome}`);
      if (b.tipo === 'raw') {
        out.push('type: raw', `frequency: ${b.frequencia}`, `duty_cycle: ${(b.ciclo ?? 0.33).toFixed(6)}`, `data: ${b.dados.join(' ')}`);
      } else {
        out.push('type: parsed', `protocol: ${b.protocolo}`, `address: ${paraBytes(b.endereco)}`, `command: ${paraBytes(b.comando)}`);
      }
    }
    return out.join('\n') + '\n';
  }

  const IR = { decodificar, paraEnviar, botaoDe, descrever, lerArquivo, gravarArquivo, PROTOCOLOS, paraBytes, deBytes };
  if (typeof module === 'object' && module.exports) module.exports = IR;
  else raiz.IR = IR;
})(typeof window !== 'undefined' ? window : globalThis);
