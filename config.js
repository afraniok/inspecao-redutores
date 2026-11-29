// ============================================================
//  CONFIGURAÇÃO DO APP — este é o único arquivo que você edita
// ============================================================
// Este arquivo não tem nenhum segredo: cada celular é autorizado
// uma vez pelo gestor, com o PIN, na primeira abertura do app.
// Deixe API_URL vazio para testar em MODO DEMONSTRAÇÃO
// (os dados ficam só no celular, nada é enviado).
var CONFIG = {
  // URL do Web App do Apps Script (termina em /exec)
  API_URL: 'https://script.google.com/macros/s/AKfycby1lme0dWOxyoK9mLlG-fgITX3jft3LrTiX9TmgvGPTwMXJAkUoz5aZoXxE680nJiZrEw/exec',

  // Texto gravado na etiqueta do crachá antes da matrícula.
  // Ex.: crachá do código 1042 recebe o texto  UAM-MEC:1042
  TAG_PREFIXO_MECANICO: 'UAM-MEC:',

  // Depois de quantos minutos parado o app volta a pedir o crachá
  MINUTOS_SESSAO: 30
};
