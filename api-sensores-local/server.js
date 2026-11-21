const express = require('express');
const cors = require('cors');

const app = express();

// Porta da API. Pode ser alterada pela variável de ambiente PORT.
const PORT = process.env.PORT || 3000;

// Permite que o site do AI Studio/Vercel consulte a API.
app.use(cors());

// Recebe JSON enviado pelo ESP32.
app.use(express.json({ limit: '1mb' }));

// ============================================================
// ESTADO ATUAL DOS DISPOSITIVOS ESP32 (MULTI-ESP32 ATRELADO AO IP)
// ============================================================
let dadosESP32 = null;
let ultimaAtualizacao = null;
let sinaisRecebidosHoje = 0;
let emergenciasHoje = 0;
const dispositivosESP32 = new Map();
const EXPIRACAO_ESP_MS = 15000; // 15 segundos sem enviar pacotes = desconectado

// Prioriza o IP real enviado pelo ESP32 no JSON (WiFi.localIP()) para distinguir cada placa
function ResolverChaveDispositivo(body, reqIp) {
  const ip = (body?.ip || '').trim();
  const mac = (body?.macAddress || body?.mac || '').trim().toUpperCase();
  const fallbackIp = (reqIp || '').replace(/^::ffff:/, '').trim();
  return ip || mac || fallbackIp || 'ESP32-DEFAULT';
}

function LimparDispositivosExpirados() {
  const agora = Date.now();
  for (const [chave, disp] of dispositivosESP32.entries()) {
    if (agora - (disp.timestampMs || 0) > EXPIRACAO_ESP_MS) {
      dispositivosESP32.delete(chave);
    }
  }
}

function ObterListaOrdenadaPorIp() {
  LimparDispositivosExpirados();
  return Array.from(dispositivosESP32.values()).sort((a, b) =>
    String(a.ip || a.deviceKey || '').localeCompare(String(b.ip || b.deviceKey || ''), undefined, { numeric: true })
  );
}

// ============================================================
// ROTA RAIZ
// ============================================================
app.get('/', (req, res) => {
  const ativos = ObterListaOrdenadaPorIp();
  res.json({
    status: 'API ESP32 funcionando (Suporte Multi-ESP32 por IP)',
    endpointRecebimento: 'POST /api/dados',
    endpointConsulta: 'GET /api/dados',
    endpointStats: 'GET /api/stats',
    endpointStatus: 'GET /api/status',
    dispositivosAtivos: ativos.length,
    ultimaAtualizacao
  });
});

// ============================================================
// RECEBER DADOS DO ESP32 (ROTA EXCLUSIVA DE SENSORES /api/dados e /api/esp/dados)
// ============================================================
app.post(['/api/dados', '/api/esp/dados'], (req, res) => {
  const agoraMs = Date.now();
  const agoraIso = new Date(agoraMs).toISOString();
  const chaveIp = ResolverChaveDispositivo(req.body, req.ip);
  const payloadComMetadados = {
    ...req.body,
    ip: (req.body?.ip || chaveIp).trim(),
    deviceKey: chaveIp,
    receivedAt: agoraIso,
    timestampMs: agoraMs
  };

  sinaisRecebidosHoje++;
  if (req.body?.impacto === true || req.body?.impacto === 'true' || Number(req.body?.pontuacao) >= 60) {
    emergenciasHoje++;
  }

  dadosESP32 = payloadComMetadados;
  ultimaAtualizacao = agoraIso;
  dispositivosESP32.set(chaveIp, payloadComMetadados);
  const ativos = ObterListaOrdenadaPorIp();

  console.log('\n========================================');
  console.log(`DADOS RECEBIDOS DO ESP32 [IP: ${chaveIp}] (${ativos.length} ativo(s))`);
  console.log('========================================');
  console.log(JSON.stringify(payloadComMetadados, null, 2));
  console.log('========================================\n');

  res.status(200).json({
    sucesso: true,
    dispositivo: chaveIp,
    dispositivosAtivos: ativos.length,
    mensagem: 'Dados recebidos com sucesso.'
  });
});

// ============================================================
// CONSULTAR DADOS DOS ESP32 (ROTA EXCLUSIVA DE SENSORES)
// ============================================================
app.get(['/api/dados', '/api/esp/dados'], (req, res) => {
  const devicesList = ObterListaOrdenadaPorIp();
  if (devicesList.length === 0) {
    return res.status(200).json({
      sucesso: true,
      devices: [],
      activeDevicesCount: 0,
      signalsToday: sinaisRecebidosHoje,
      mensagem: 'Nenhum ESP32 transmitindo no momento.'
    });
  }

  res.json({
    ...devicesList[devicesList.length - 1],
    devices: devicesList,
    activeDevicesCount: devicesList.length,
    signalsToday: sinaisRecebidosHoje
  });
});

// ============================================================
// ESTATÍSTICAS DOS SENSORES (/api/stats)
// ============================================================
app.get('/api/stats', (req, res) => {
  const devicesList = ObterListaOrdenadaPorIp();
  const emEmergencia = devicesList.some(
    d => d.impacto === true || d.impacto === 'true' || Number(d.pontuacao) >= 60
  );
  res.json({
    signalsToday: sinaisRecebidosHoje,
    emergenciesToday: emergenciasHoje,
    activeHelmets: devicesList.length,
    disconnectedHelmets: 0,
    systemStatus: emEmergencia ? 'EMERGENCY' : 'NOMINAL'
  });
});

// ============================================================
// STATUS DA API
// ============================================================
app.get('/api/status', (req, res) => {
  res.json({
    api: 'online',
    esp32Conectado: dadosESP32 !== null,
    ultimaAtualizacao
  });
});

// ============================================================
// TRATAMENTO DE JSON INVÁLIDO
// ============================================================
app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      sucesso: false,
      mensagem: 'JSON inválido.'
    });
  }

  next(err);
});

// ============================================================
// INICIAR SERVIDOR
// ============================================================
app.listen(PORT, '0.0.0.0', () => {
  console.log('========================================');
  console.log('API DE SENSORES INICIADA');
  console.log('========================================');
  console.log(`Porta: ${PORT}`);
  console.log(`Local: http://localhost:${PORT}`);
  console.log(`Dados: http://localhost:${PORT}/api/dados`);
  console.log(`Status: http://localhost:${PORT}/api/status`);
  console.log('========================================');
});
