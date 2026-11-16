// Teste direto do Resend API
import { Resend } from './node_modules/resend/dist/index.mjs';

import fs from 'fs';

let envKey = '';
let envFrom = '';
try {
  if (fs.existsSync('.env')) {
    const envLines = fs.readFileSync('.env', 'utf8').split('\n');
    for (const line of envLines) {
      if (line.startsWith('RESEND_API_KEY=')) envKey = line.replace('RESEND_API_KEY=', '').trim();
      if (line.startsWith('RESEND_FROM_EMAIL=')) envFrom = line.replace('RESEND_FROM_EMAIL=', '').trim();
    }
  }
} catch {}

const apiKey = process.env.RESEND_API_KEY || envKey;
const fromEmail = 'Industrial Safety Monitor <suporte@mail.institutoicode.com.br>';

console.log('\n========================================');
console.log('   TESTE DO RESEND API');
console.log('========================================');
console.log('API Key:', apiKey ? `${apiKey.slice(0, 8)}...${apiKey.slice(-4)}` : 'NÃO CONFIGURADA');
console.log('From Email:', fromEmail);
console.log('');

const resend = new Resend(apiKey);

async function testResend() {
  try {
    // 1. Verificar listagem de domínios (opcional — chaves Sending Access retornam 401 restricted_api_key, o que é esperado)
    const domains = await resend.domains.list();
    if (domains?.error) {
      if (domains.error.name === 'restricted_api_key') {
        console.log('ℹ️  Chave configurada em modo seguro "Sending Access" (restrita apenas para envio de e-mails).');
      } else {
        console.warn('⚠️  Aviso ao listar domínios:', JSON.stringify(domains.error));
      }
    } else {
      console.log('✅ API Key Full Access válida!');
      console.log('Domínios verificados:', JSON.stringify(domains?.data?.data?.map(d => d.name) || []));
    }

    // 2. Testar envio real com o domínio verificado oficial (mail.institutoicode.com.br)
    const targetEmail = process.argv[2] || 'pedrocasaburi@hotmail.com';
    const result = await resend.emails.send({
      from: 'Industrial Safety Monitor <suporte@mail.institutoicode.com.br>',
      to: [targetEmail],
      subject: '[TESTE] Industrial Safety Monitor - Conectividade Resend OK',
      html: `
        <h2>✅ Resend está funcionando com domínio verificado!</h2>
        <p>Este é um e-mail de confirmação da integração Resend do <strong>Industrial Safety Monitor</strong>.</p>
        <p><strong>Remetente:</strong> Industrial Safety Monitor &lt;suporte@mail.institutoicode.com.br&gt;</p>
        <p><strong>Destinatário:</strong> ${targetEmail}</p>
        <p><strong>Timestamp:</strong> ${new Date().toISOString()}</p>
      `
    });

    if (result.error) {
      console.error('❌ Erro ao enviar e-mail:', JSON.stringify(result.error));
      process.exit(1);
    } else {
      console.log(`✅ E-mail enviado com sucesso para ${targetEmail}! ID:`, result.data?.id);
    }
  } catch (err) {
    console.error('❌ Falha no Resend:', err.message || err);
    process.exit(1);
  }
}

testResend().catch(console.error);
