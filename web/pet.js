'use strict';
// O creeper do ESPZ em pixel art, desenhado num canvas. O estado (humor, nível) vem do aparelho.
(function (raiz) {
  // Tons de verde do creeper, sorteados por pixel com semente fixa (o mesmo desenho sempre).
  const VERDES = ['#4caf50', '#5fbf4f', '#3e9a3a', '#71c768', '#2f7d2c', '#87d17a'];
  const ROSTO = '#0c1a0b';

  function tom(x, y) {
    const h = Math.imul(x * 374761393 + y * 668265263, 1274126177) >>> 0;
    return VERDES[h % VERDES.length];
  }

  // Rosto 8x8 por humor: olhos 2x2 e a boca do creeper. Triste: boca mais longa; feliz: boca curta.
  function rosto(humor) {
    const p = [];
    const olhos = humor < 30 ? [[1, 2], [5, 2]] : [[1, 1], [5, 1]];
    for (const [x, y] of olhos) p.push([x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]);
    if (humor >= 70) p.push([3, 4], [4, 4], [2, 5], [3, 5], [4, 5], [5, 5], [2, 6], [5, 6]);
    else if (humor >= 30) p.push([3, 4], [4, 4], [2, 5], [3, 5], [4, 5], [5, 5], [2, 6], [3, 6], [4, 6], [5, 6], [2, 7], [5, 7]);
    else p.push([3, 5], [4, 5], [2, 6], [3, 6], [4, 6], [5, 6], [2, 7], [5, 7]);
    return p;
  }

  // Corpo inteiro: cabeça 8x8, tronco 4x8 no meio, quatro pés.
  function desenhar(ctx, { humor = 70, t = 0, piscar = false, escala = 1 } = {}) {
    const W = ctx.canvas.width, H = ctx.canvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    ctx.scale(escala, escala);
    const pulo = humor >= 70 ? Math.round(Math.abs(Math.sin(t / 300))) : 0;  // feliz: pula
    const dy = -pulo;
    const px = (x, y, cor) => { ctx.fillStyle = cor; ctx.fillRect(x, y, 1, 1); };
    const ox = 4, oy = 2 + dy;
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) px(ox + x, oy + y, tom(x, y));
    for (const [x, y] of rosto(humor)) {
      if (piscar && y <= 2 && humor >= 30) continue;
      px(ox + x, oy + y, ROSTO);
    }
    if (piscar && humor >= 30) for (const x of [1, 2, 5, 6]) px(ox + x, oy + 2, ROSTO);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 4; x++) px(ox + 2 + x, oy + 8 + y, tom(x + 9, y + 9));
    // Pés: andando, um de cada vez fica no ar (sem a última linha).
    const passo = humor >= 30 ? Math.sign(Math.round(Math.sin(t / 200))) : 0;
    for (const [x, noAr] of [[0, passo > 0], [4, passo < 0]]) {
      for (let y = 0; y < (noAr ? 2 : 3); y++) for (let k = 0; k < 4; k++) px(ox + x + k, oy + 16 + y, tom(k + x + 20, y + 20));
    }
    ctx.restore();
  }

  // Só a cabeça (ícone e tela de conectar).
  function cabeca(ctx, humor = 70) {
    ctx.clearRect(0, 0, 8, 8);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { ctx.fillStyle = tom(x, y); ctx.fillRect(x, y, 1, 1); }
    ctx.fillStyle = ROSTO;
    for (const [x, y] of rosto(humor)) ctx.fillRect(x, y, 1, 1);
  }

  const humorTexto = (h) => (h >= 85 ? 'Radiante' : h >= 70 ? 'Feliz' : h >= 45 ? 'De boa' : h >= 30 ? 'Entediado' : h >= 15 ? 'Triste' : 'Precisando de carinho');

  raiz.Pet = { desenhar, cabeca, humorTexto, LARGURA: 16, ALTURA: 21 };
})(window);
