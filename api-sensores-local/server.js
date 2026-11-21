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
// ESTADO ATUAL DOS DISPOSITIVOS ESP32 (MULTI-ESP32 SIMULTÂNEOS)
// ============================================================
let dadosESP32 = null;
let ultimaAtualizacao = null;
const dispositivosESP32 = new Map();

function ResolverChaveDispositivo(body, reqIp) {
  const mac = (body?.macAddress || body?.mac || '').trim().toUpperCase();
  const ip = (body?.ip || reqIp || '').trim();
  const helmetId = (body?.helmetId || body?.serialNumber || '').trim();
  return mac || ip || helmetId || 'ESP32-DEFAULT';
}

// ============================================================
// ROTA RAIZ
// ============================================================
app.get('/', (req, res) => {
  res.json({
    status: 'API ESP32 funcionando (Suporte Multi-ESP32)',
    endpointRecebimento: 'POST /api/dados',
    endpointConsulta: 'GET /api/dados',
    endpointStatus: 'GET /api/status',
    dispositivosAtivos: dispositivosESP32.size,
    ultimaAtualizacao
  });
});

// ============================================================
// RECEBER DADOS DO ESP32 (ROTA EXCLUSIVA DE SENSORES /api/dados e /api/esp/dados)
// ============================================================
app.post(['/api/dados', '/api/esp/dados'], (req, res) => {
  const agoraIso = new Date().toISOString();
  const chave = ResolverChaveDispositivo(req.body, req.ip);
  const payloadComMetadados = {
    ...req.body,
    deviceKey: chave,
    receivedAt: agoraIso
  };

  dadosESP32 = payloadComMetadados;
  ultimaAtualizacao = agoraIso;
  dispositivosESP32.set(chave, payloadComMetadados);

  console.log('\n========================================');
  console.log(`DADOS RECEBIDOS DO ESP32 [${chave}] (${dispositivosESP32.size} ativo(s))`);
  console.log('========================================');
  console.log(JSON.stringify(payloadComMetadados, null, 2));
  console.log('========================================\n');

  res.status(200).json({
    sucesso: true,
    dispositivo: chave,
    dispositivosAtivos: dispositivosESP32.size,
    mensagem: 'Dados recebidos com sucesso.'
  });
});

// ============================================================
// CONSULTAR DADOS DOS ESP32 (ROTA EXCLUSIVA DE SENSORES)
// ============================================================
app.get(['/api/dados', '/api/esp/dados'], (req, res) => {
  if (dadosESP32 === null && dispositivosESP32.size === 0) {
    return res.status(404).json({
      sucesso: false,
      mensagem: 'Ainda não existem dados do ESP32.'
    });
  }

  const devicesList = Array.from(dispositivosESP32.values());
  res.json({
    ...dadosESP32,
    devices: devicesList,
    activeDevicesCount: devicesList.length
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
