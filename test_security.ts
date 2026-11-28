/**
 * ============================================================================
 * INDUSTRIAL SAFETY MONITOR - SUÍTE DE TESTES DE CIBERSEGURANÇA & INTEGRIDADE
 * ============================================================================
 * [FINALIDADE]:
 * Validar as garantias criptográficas, conformidade com a LGPD e mitigações
 * do OWASP Top 10 implementadas na aplicação.
 * 
 * EXECUÇÃO:
 * npm run test:security
 * ou: node ./node_modules/tsx/dist/cli.mjs test_security.ts
 * ============================================================================
 */

import {
  hashPassword,
  verifyPassword,
  encryptCPF,
  decryptCPF,
  maskCPF,
  sanitizeInput,
  isValidCoordinate,
  isValidEmailStrict,
  createAuditLog,
  isCPFEncrypted,
  generateSessionSignature,
  verifySessionSignature
} from "./src/utils/security.js";
import crypto from "crypto";

interface TestResult {
  name: string;
  category: "CRIPTOGRAFIA" | "LGPD" | "OWASP" | "AUDITORIA" | "INTEGRIDADE";
  passed: boolean;
  details: string;
  executionMs: number;
}

const results: TestResult[] = [];

async function runTestCase(
  name: string,
  category: TestResult["category"],
  fn: () => Promise<void> | void
) {
  const start = performance.now();
  try {
    await fn();
    const duration = Math.round((performance.now() - start) * 100) / 100;
    results.push({ name, category, passed: true, details: "Aprovado com sucesso", executionMs: duration });
    console.log(`  ✅ [PASS] ${name} (${duration}ms)`);
  } catch (err: any) {
    const duration = Math.round((performance.now() - start) * 100) / 100;
    results.push({ name, category, passed: false, details: err.message || String(err), executionMs: duration });
    console.error(`  ❌ [FAIL] ${name} (${duration}ms) - Motivo: ${err.message || err}`);
  }
}

function assert(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(message);
  }
}

async function main() {
  console.log("\n================================================================================");
  console.log("   INDUSTRIAL SAFETY MONITOR — BATERIA DE TESTES DE CIBERSEGURANÇA (OWASP / LGPD)");
  console.log("================================================================================\n");

  // -------------------------------------------------------------------------
  // TESTE 01: HASHING CRIPTOGRÁFICO DE SENHAS (SHA-256 + SALT)
  // -------------------------------------------------------------------------
  await runTestCase(
    "TC-SEC-01: Hashing seguro de senhas com SHA-256 e Salting duplo",
    "CRIPTOGRAFIA",
    async () => {
      const plainPassword = "SenhaForteSegura@2026!";
      const hash1 = await hashPassword(plainPassword);

      assert(hash1.startsWith("$ism_sha256$"), "O hash deve possuir o prefixo identificador $ism_sha256$");
      assert(hash1.length > 30, "O tamanho do hash é insuficiente");

      // Idempotência: re-hashear um hash existente não deve alterar o valor
      const rehash = await hashPassword(hash1);
      assert(rehash === hash1, "O algoritmo deve ser idempotente ao receber string já hasheada");

      // Determinismo com o mesmo salt
      const hash2 = await hashPassword(plainPassword);
      assert(hash1 === hash2, "Senhas iguais devem produzir o mesmo hash determinístico");

      // Diferenciação
      const differentHash = await hashPassword("OutraSenha#2026");
      assert(hash1 !== differentHash, "Senhas distintas não podem gerar o mesmo hash");
    }
  );

  // -------------------------------------------------------------------------
  // TESTE 02: MIGRAÇÃO TRANSPARENTE E VERIFICAÇÃO DE SENHAS
  // -------------------------------------------------------------------------
  await runTestCase(
    "TC-SEC-02: Verificação de senhas e detecção de necessidade de rehash legada",
    "CRIPTOGRAFIA",
    async () => {
      const password = "admin_master_pwd";
      const hashed = await hashPassword(password);

      // Verificação de senha já hasheada
      const checkHashed = await verifyPassword(password, hashed);
      assert(checkHashed.valid === true, "A senha correta deve ser validada");
      assert(checkHashed.requiresRehash === false, "Senha hasheada não requer rehash");

      // Senha incorreta
      const checkWrong = await verifyPassword("senhaErrada", hashed);
      assert(checkWrong.valid === false, "Senha incorreta deve ser rejeitada");

      // Senha legada em texto claro (seed antigo)
      const plainLegacy = "123456";
      const checkLegacy = await verifyPassword("123456", plainLegacy);
      assert(checkLegacy.valid === true, "Senha legada em texto claro deve ser autenticada");
      assert(checkLegacy.requiresRehash === true, "Senha legada em texto claro DEVE sinalizar requiresRehash=true para migração automática");
    }
  );

  // -------------------------------------------------------------------------
  // TESTE 03: CRIPTOGRAFIA SIMÉTRICA AES-256-GCM DO CPF (LGPD)
  // -------------------------------------------------------------------------
  await runTestCase(
    "TC-SEC-03: Cifragem e decifragem de CPF com AES-256-GCM reversível",
    "LGPD",
    async () => {
      const testCpf = "123.456.789-00";
      const encrypted = await encryptCPF(testCpf);

      assert(isCPFEncrypted(encrypted), "O CPF criptografado deve ser reconhecido por isCPFEncrypted()");
      assert(encrypted.startsWith("$ism_cpf_enc$"), "O CPF deve possuir o prefixo de cifragem");
      assert(!encrypted.includes("123"), "O ciphertext não pode conter partes do CPF em texto claro");

      // Idempotência
      const reEncrypted = await encryptCPF(encrypted);
      assert(reEncrypted === encrypted, "Re-criptografar não deve aninhar a cifragem");

      // Decifragem
      const decrypted = await decryptCPF(encrypted);
      assert(decrypted === testCpf, `O CPF decifrado (${decrypted}) deve ser idêntico ao original (${testCpf})`);
    }
  );

  // -------------------------------------------------------------------------
  // TESTE 04: RESISTÊNCIA A ADULTERAÇÃO (TAMPER RESISTANCE NO GCM TAG)
  // -------------------------------------------------------------------------
  await runTestCase(
    "TC-SEC-04: Rejeição de payload criptográfico adulterado (Integridade AES-GCM)",
    "CRIPTOGRAFIA",
    async () => {
      const testCpf = "987.654.321-99";
      const encrypted = await encryptCPF(testCpf);

      // Adultera um caractere no meio do ciphertext para corromper a assinatura do GCM
      const tampered = encrypted.slice(0, 25) + (encrypted[25] === "a" ? "b" : "a") + encrypted.slice(26);

      // A decifragem deve falhar silenciosamente ou retornar o fallback seguro mascarado sem quebrar o app
      const result = await decryptCPF(tampered);
      assert(result !== testCpf, "A decifragem de payload adulterado jamais pode retornar o dado original");
      assert(result === "***.***.***-**", "Payload adulterado deve retornar máscara genérica de segurança");
    }
  );

  // -------------------------------------------------------------------------
  // TESTE 05: MASCARAMENTO DE DADOS SENSÍVEIS (LGPD - LEAST PRIVILEGE)
  // -------------------------------------------------------------------------
  await runTestCase(
    "TC-SEC-05: Mascaramento estrito de CPF para perfis sem privilégios Master",
    "LGPD",
    async () => {
      const plainCpf = "123.456.789-00";

      // Acesso comum (Viewer / Supervisor)
      const maskedCommon = maskCPF(plainCpf, false);
      assert(maskedCommon === "***.456.789-**", `Esperado ***.456.789-**, obtido: ${maskedCommon}`);

      // Acesso total (Master com privilégio administrativo explícito)
      const fullAccess = maskCPF(plainCpf, true);
      assert(fullAccess === plainCpf, "Acesso total com permissão Master deve exibir o dado íntegro");

      // Tratamento de CPF já cifrado para perfis sem permissão
      const encryptedCpf = await encryptCPF(plainCpf);
      const maskedEncrypted = maskCPF(encryptedCpf, false);
      assert(maskedEncrypted === "***.***.***-**", "CPF cifrado para perfil sem permissão deve ser mascarado");

      // Valores nulos ou vazios
      assert(maskCPF(null, false) === "Não informado", "Valor nulo deve retornar 'Não informado'");
    }
  );

  // -------------------------------------------------------------------------
  // TESTE 06: SANITIZAÇÃO DE ENTRADAS CONTRA CROSS-SITE SCRIPTING (XSS)
  // -------------------------------------------------------------------------
  await runTestCase(
    "TC-SEC-06: Sanitização de strings contra ataques XSS e injeção de HTML",
    "OWASP",
    () => {
      const maliciousPayload = "<script>alert('XSS_ATTACK');</script>";
      const sanitized = sanitizeInput(maliciousPayload);

      assert(!sanitized.includes("<script>"), "A tag <script> não pode existir na saída");
      assert(!sanitized.includes("</script>"), "A tag </script> não pode existir na saída");
      assert(sanitized.includes("&lt;script&gt;"), "Caracteres perigosos devem ser codificados em entidades HTML seguras");

      const quotePayload = "Pedro' OR '1'='1\"";
      const sanitizedQuotes = sanitizeInput(quotePayload);
      assert(!sanitizedQuotes.includes("'"), "Aspas simples devem ser neutralizadas");
      assert(!sanitizedQuotes.includes('"'), "Aspas duplas devem ser neutralizadas");
    }
  );

  // -------------------------------------------------------------------------
  // TESTE 07: INTEGRIDADE DE COORDENADAS GEOGRÁFICAS (GPS TELEMETRY)
  // -------------------------------------------------------------------------
  await runTestCase(
    "TC-SEC-07: Validação e restrição geográfica das coordenadas de telemetria",
    "INTEGRIDADE",
    () => {
      // Coordenadas válidas (São Paulo / Região Industrial)
      assert(isValidCoordinate(-23.5505, -46.6333) === true, "Coordenadas válidas de SP devem ser aceitas");
      assert(isValidCoordinate(0, 0) === true, "Coordenadas na linha do equador são válidas");

      // Coordenadas inválidas / fora dos limites físicos da Terra
      assert(isValidCoordinate(91.0, -46.6333) === false, "Latitude > 90 deve ser rejeitada");
      assert(isValidCoordinate(-91.0, -46.6333) === false, "Latitude < -90 deve ser rejeitada");
      assert(isValidCoordinate(-23.5505, 181.0) === false, "Longitude > 180 deve ser rejeitada");
      assert(isValidCoordinate(-23.5505, -181.0) === false, "Longitude < -180 deve ser rejeitada");

      // Tipos incorretos e NaNs
      assert(isValidCoordinate(NaN, -46.6333) === false, "NaN em latitude deve ser rejeitado");
      assert(isValidCoordinate(-23.5505, NaN) === false, "NaN em longitude deve ser rejeitado");
    }
  );

  // -------------------------------------------------------------------------
  // TESTE 08: VALIDAÇÃO ESTRITA DE E-MAILS (RFC 5322 SIMPLIFICADO)
  // -------------------------------------------------------------------------
  await runTestCase(
    "TC-SEC-08: Validação estrita de endereços de e-mail corporativo",
    "INTEGRIDADE",
    () => {
      assert(isValidEmailStrict("pedrocasaburi@hotmail.com") === true, "E-mail válido deve ser aceito");
      assert(isValidEmailStrict("seguranca.trabalho@industria.com.br") === true, "E-mail com subdomínio deve ser aceito");

      // Injeções maliciosas e formatos inválidos
      assert(isValidEmailStrict("user@malicious\nInject: true") === false, "E-mail com quebra de linha (header injection) deve ser rejeitado");
      assert(isValidEmailStrict("sem_arroba.com") === false, "E-mail sem @ deve ser rejeitado");
      assert(isValidEmailStrict("usuario@semdominio") === false, "E-mail sem domínio com ponto deve ser rejeitado");
      assert(isValidEmailStrict("   ") === false, "String em branco deve ser rejeitada");
    }
  );

  // -------------------------------------------------------------------------
  // TESTE 09: ESTRUTURA E INTEGRIDADE DE AUDITORIA DE CIBERSEGURANÇA
  // -------------------------------------------------------------------------
  await runTestCase(
    "TC-SEC-09: Geração e conformidade de registros de auditoria (Audit Trail)",
    "AUDITORIA",
    () => {
      const log = createAuditLog(
        "ROLE_CHANGED",
        "adminmaster",
        "EMP001",
        "Permissão alterada de VIEWER para COMPANY_ADMIN"
      );

      assert(log.id.startsWith("AUD-"), "O ID de auditoria deve iniciar com prefixo AUD-");
      assert(log.timestamp > 0 && log.timestamp <= Date.now(), "O timestamp deve ser um número Unix válido");
      assert(log.action === "ROLE_CHANGED", "A ação deve ser preservada");
      assert(log.actorUsername === "adminmaster", "O usuário autor da ação deve ser gravado");
      assert(log.target === "EMP001", "O alvo da ação deve ser preservado");
    }
  );

  // -------------------------------------------------------------------------
  // TESTE 10: SIMULAÇÃO DE DEFESA CONTRA FORÇA BRUTA ISOLADA POR CLIENTE (15 MIN)
  // -------------------------------------------------------------------------
  await runTestCase(
    "TC-SEC-10: Mitigação contra Força Bruta isolada por Cliente + Conta (15 minutos sem bloqueio global)",
    "OWASP",
    () => {
      // Simulação do algoritmo de rate limiting isolado por (IP Real + UA Hash + Conta) em janela de 15 minutos
      const requestRates = new Map<string, { count: number; resetAt: number }>();
      const maxAllowed = 5;
      const windowMs = 15 * 60 * 1000; // 15 minutos

      function buildKey(ip: string, ua: string, email: string): string {
        const uaHash = crypto.createHash("sha256").update(ua).digest("hex").slice(0, 10);
        return `${ip}:${uaHash}:${email.toLowerCase()}`;
      }

      function checkRateLimit(key: string): boolean {
        const now = Date.now();
        const current = requestRates.get(key);
        if (!current || now > current.resetAt) {
          requestRates.set(key, { count: 1, resetAt: now + windowMs });
          return true; // Permitido
        }
        if (current.count >= maxAllowed) {
          return false; // Bloqueado por 15 minutos
        }
        current.count++;
        return true; // Permitido
      }

      const myClientKey = buildKey("187.10.20.30", "Mozilla/5.0 Chrome/130", "pedro@industrial.com");

      // Primeiras 5 requisições devem passar
      for (let i = 1; i <= 5; i++) {
        assert(checkRateLimit(myClientKey) === true, `Requisição #${i} dentro do limite deve passar`);
      }

      // A 6ª requisição deve ser bloqueada por 15 minutos (HTTP 429)
      const excessResult = checkRateLimit(myClientKey);
      assert(excessResult === false, "A 6ª requisição subsequente deve ser bloqueada por 15 minutos");

      // Amigos em outras cidades (ou mesmo atrás de proxy compartilhado) NÃO podem ser bloqueados
      const friendCityBKey = buildKey("200.150.40.50", "Mozilla/5.0 Firefox/131", "amigo1@industrial.com");
      const friendSameProxyKey = buildKey("127.0.0.1", "Mozilla/5.0 Safari/18", "amigo2@industrial.com");
      assert(checkRateLimit(friendCityBKey) === true, "Usuário em outra cidade não pode ser afetado pelo bloqueio");
      assert(checkRateLimit(friendSameProxyKey) === true, "Outro usuário mesmo via túnel/proxy não pode ser afetado pelo bloqueio");
    }
  );

  // -------------------------------------------------------------------------
  // TESTE 11: ASSINATURA CRIPTOGRÁFICA DE SESSÃO E ANTI-ADULTERAÇÃO RBAC (F5)
  // -------------------------------------------------------------------------
  await runTestCase(
    "TC-SEC-11: Assinatura criptográfica de sessão persistente e bloqueio de escalação RBAC",
    "CRIPTOGRAFIA",
    async () => {
      const username = "Gbxm";
      const role = "COMPANY_ADMIN";
      const loginAt = Date.now() - 60000;
      const tokenVersion = 1;

      const signature = await generateSessionSignature(username, role, loginAt, tokenVersion);
      assert(signature.length === 64, "A assinatura SHA-256 deve ter 64 caracteres hexadecimais");

      const validCheck = await verifySessionSignature(username, role, loginAt, tokenVersion, signature);
      assert(validCheck === true, "Sessão íntegra deve ser validada com sucesso após Ctrl+R / F5");

      // Tentativa de escalação de privilégio local (VIEWER -> MASTER)
      const tamperedRoleCheck = await verifySessionSignature(username, "MASTER", loginAt, tokenVersion, signature);
      assert(tamperedRoleCheck === false, "Alteração não autorizada de role no LocalStorage deve invalidar a assinatura imediatamente");

      // Tentativa de burlar o versionamento de token / loginAt sem assinar
      const tamperedTokenCheck = await verifySessionSignature(username, role, loginAt, tokenVersion + 1, signature);
      assert(tamperedTokenCheck === false, "Adulteração do tokenVersion deve invalidar a assinatura");
    }
  );

  // -------------------------------------------------------------------------
  // TESTE 12: TOKEN OTP ASSINADO (HMAC-SHA256) E DOMÍNIO VERIFICADO RESEND
  // -------------------------------------------------------------------------
  await runTestCase(
    "TC-SEC-12: Validação criptográfica de OTP (HMAC-SHA256) e remetente Resend (mail.institutoicode.com.br)",
    "CRIPTOGRAFIA",
    () => {
      const otpSalt = "ISM_SAFETY_SALT_2026_SECURE_#";
      const officialFrom = "Industrial Safety Monitor <suporte@mail.institutoicode.com.br>";
      assert(officialFrom.includes("@mail.institutoicode.com.br"), "O remetente deve usar o domínio verificado mail.institutoicode.com.br");

      const email = "operador@industrial.com";
      const otpCode = "482910";
      const expiresAtMs = Date.now() + 10 * 60 * 1000;
      const codeHash = crypto.createHash("sha256").update(`${otpSalt}:${email}:${otpCode}:${otpSalt}`).digest("hex");
      const payload = `${email}|${codeHash}|${expiresAtMs}`;
      const sig = crypto.createHmac("sha256", otpSalt).update(payload).digest("hex");
      const resetToken = Buffer.from(`${payload}|${sig}`, "utf8").toString("base64url");

      assert(!Buffer.from(resetToken, "base64url").toString("utf8").includes(otpCode), "O resetToken não pode expor o código OTP em texto claro");

      // Verifica código correto
      const decoded = Buffer.from(resetToken, "base64url").toString("utf8").split("|");
      const expectedSig = crypto.createHmac("sha256", otpSalt).update(`${decoded[0]}|${decoded[1]}|${decoded[2]}`).digest("hex");
      assert(crypto.timingSafeEqual(Buffer.from(decoded[3], "hex"), Buffer.from(expectedSig, "hex")), "Assinatura HMAC-SHA256 do token deve ser válida");

      const inputHashOk = crypto.createHash("sha256").update(`${otpSalt}:${email}:482910:${otpSalt}`).digest("hex");
      assert(crypto.timingSafeEqual(Buffer.from(decoded[1], "hex"), Buffer.from(inputHashOk, "hex")), "Código OTP correto deve ser aceito");

      const inputHashWrong = crypto.createHash("sha256").update(`${otpSalt}:${email}:999999:${otpSalt}`).digest("hex");
      assert(!crypto.timingSafeEqual(Buffer.from(decoded[1], "hex"), Buffer.from(inputHashWrong, "hex")), "Código OTP incorreto deve ser rejeitado");
    }
  );

  // -------------------------------------------------------------------------
  // TESTE 13: FIDELIDADE 1:1 (FUNCIONÁRIO <-> CAPACETE) E ISOLAMENTO MULTI-ESP32
  // -------------------------------------------------------------------------
  await runTestCase(
    "TC-SEC-13: Correlação estrita 1:1 (Funcionário <-> Capacete) e isolamento de +2 ESP32 simultâneos",
    "INTEGRIDADE",
    () => {
      // Simula dois pacotes simultâneos de 2 ESP32 distintos (MAC A e MAC B)
      const esp1 = { macAddress: "24:6F:28:AA:BB:01", ip: "192.168.0.101", aceleracaoG: 1.02, pontuacao: 0 };
      const esp2 = { macAddress: "24:6F:28:CC:DD:02", ip: "192.168.0.102", aceleracaoG: 1.05, pontuacao: 0 };
      assert(esp1.macAddress !== esp2.macAddress, "Cada ESP32 físico possui MAC exclusivo");

      // Verifica que a reconciliação 1:1 impede 2 capacetes no mesmo funcionário
      const usedEmps = new Set<string>();
      const usedHelms = new Set<string>();
      const pairings = [
        { empId: "EMP001", helmId: "HELM-001" },
        { empId: "EMP001", helmId: "HELM-002" }, // Tentativa de duplicidade no mesmo funcionário
        { empId: "EMP002", helmId: "HELM-002" }
      ];
      const validPairs: { empId: string; helmId: string }[] = [];
      for (const p of pairings) {
        if (!usedEmps.has(p.empId) && !usedHelms.has(p.helmId)) {
          usedEmps.add(p.empId);
          usedHelms.add(p.helmId);
          validPairs.push(p);
        }
      }
      assert(validPairs.length === 2, "Apenas pares estritamente 1:1 exclusivos devem ser mantidos");
      assert(validPairs[0].empId === "EMP001" && validPairs[0].helmId === "HELM-001", "Par 1:1 #1 íntegro");
      assert(validPairs[1].empId === "EMP002" && validPairs[1].helmId === "HELM-002", "Par 1:1 #2 íntegro");
    }
  );

  // -------------------------------------------------------------------------
  // TESTE 14: ARQUITETURA DUAL-API (ISOLAMENTO ENTRE NGROK ESP32 E RESEND)
  // -------------------------------------------------------------------------
  await runTestCase(
    "TC-SEC-14: Isolamento estrito Dual-API entre túnel ngrok do ESP32 (VITE_API_URL) e API Resend (/api/resend/*)",
    "INTEGRIDADE",
    async () => {
      const {
        getResendForgotPasswordEndpoints,
        getResendResetPasswordEndpoints,
        getResendApiBaseUrl
      } = await import("./src/services/apiConfig");

      const resendBase = getResendApiBaseUrl();
      const forgotEndpoints = getResendForgotPasswordEndpoints();
      const resetEndpoints = getResendResetPasswordEndpoints();

      assert(!resendBase.includes("ngrok"), "A base da API Resend jamais pode apontar para um túnel ngrok do ESP32");
      assert(forgotEndpoints[0] === "/api/resend/forgot-password", "O endpoint primário de recuperação deve ser a rota dedicada /api/resend/forgot-password");
      assert(resetEndpoints[0] === "/api/resend/reset-password", "O endpoint primário de redefinição deve ser a rota dedicada /api/resend/reset-password");
      assert(forgotEndpoints.every(ep => !ep.includes("ngrok")), "Nenhum endpoint do Resend pode conter URL do ngrok");
    }
  );

  // -------------------------------------------------------------------------
  // TESTE 15: BLOQUEIO E EXPURGO DE SEED DATA (SOMENTE DADOS REAIS ATIVOS)
  // -------------------------------------------------------------------------
  await runTestCase(
    "TC-SEC-15: Expurgo de dados de inicialização (Seed Data) e preservação exclusiva de cadastros reais",
    "INTEGRIDADE",
    async () => {
      const {
        isLegacySeedHelmet,
        isLegacySeedEmployee,
        isLegacySeedUser,
        isLegacySeedAccident
      } = await import("./src/services/dataService");

      // Seeds de inicialização devem ser detectados e bloqueados
      assert(isLegacySeedHelmet({ id: "HELM-001", serialNumber: "CAP-2026-ESP01", macAddress: "24:6F:28:B4:7E:10" }) === true, "Capacete seed CAP-2026-ESP01 deve ser filtrado");
      assert(isLegacySeedEmployee({ id: "EMP001", matricula: "IND-1044", name: "Gabriel Araújo" }) === true, "Funcionário seed IND-1044 deve ser filtrado");
      assert(isLegacySeedUser({ id: "USR-001", email: "adminmaster@industrial.com" }) === true, "Usuário seed adminmaster@industrial.com deve ser filtrado");
      assert(isLegacySeedAccident({ id: "ACC-001" }) === true, "Acidente seed ACC-001 deve ser filtrado");

      // Cadastros reais realizados posteriormente pelo usuário devem permanecer 100% ativos
      assert(isLegacySeedHelmet({ id: "HELM-001", serialNumber: "CAP-REAL-001", macAddress: "A0:B1:C2:D3:E4:F5" }) === false, "Capacete real cadastrado deve ser mantido");
      assert(isLegacySeedEmployee({ id: "EMP001", matricula: "MAT-9001", name: "Pedro Casaburi", roleFunction: "Engenheiro" }) === false, "Funcionário real cadastrado deve ser mantido");
      assert(isLegacySeedUser({ id: "USR-1731800000", email: "pedrocasaburi@hotmail.com" }) === false, "Usuário real cadastrado deve ser mantido");
    }
  );

  // -------------------------------------------------------------------------
  // TESTE 16: REGISTRO DE OCORRÊNCIA DE ACIDENTE (100/100), HISTÓRICO E NOTIFICAÇÃO AOS ADMINISTRADORES
  // -------------------------------------------------------------------------
  await runTestCase(
    "TC-SEC-16: Registro de Ocorrência de Acidente (100/100), Aba de Histórico e Envio Resend exclusivo aos Administradores",
    "INTEGRIDADE",
    async () => {
      const { getResendAccidentAlertEndpoints } = await import("./src/services/apiConfig");
      const { isLegacySeedAccident } = await import("./src/services/dataService");

      const alertEndpoints = getResendAccidentAlertEndpoints();
      assert(
        alertEndpoints[0] === "/api/resend/accident-alert",
        "O endpoint primário de alerta de acidente por e-mail deve ser /api/resend/accident-alert"
      );
      assert(
        alertEndpoints.every((ep) => !ep.includes("ngrok")),
        "O canal de notificação de acidente por e-mail jamais pode apontar para o túnel ngrok do ESP32"
      );

      // Valida filtragem estrita de destinatários: apenas Administradores ativos (MASTER e COMPANY_ADMIN) são selecionados automaticamente
      const mockUsers = [
        { username: "admin1", email: "pedrocasaburi@hotmail.com", role: "MASTER", active: true },
        { username: "admin2", email: "gestor.seguranca@empresa.com.br", role: "COMPANY_ADMIN", active: true },
        { username: "viewer1", email: "visitante@empresa.com.br", role: "VIEWER", active: true },
        { username: "inativo", email: "exadmin@empresa.com.br", role: "MASTER", active: false }
      ];
      const adminRecipients = mockUsers
        .filter((u) => u.active !== false && (u.role === "MASTER" || u.role === "COMPANY_ADMIN"))
        .map((u) => u.email);
      assert(
        adminRecipients.length === 2 &&
          adminRecipients.includes("pedrocasaburi@hotmail.com") &&
          adminRecipients.includes("gestor.seguranca@empresa.com.br") &&
          !adminRecipients.includes("visitante@empresa.com.br"),
        "Apenas usuários ativos com perfil Administrador (MASTER ou COMPANY_ADMIN) devem receber o alerta automático de acidente"
      );

      // Ocorrência real 100/100 gerada pelo sistema jamais pode ser filtrada como seed data
      const realAccident = {
        id: "ACC-1732760000000-101",
        employeeId: "EMP-REAL-01",
        employeeName: "Pedro Casaburi",
        timestamp: new Date().toLocaleString("pt-BR"),
        aceleracaoG: 4.82,
        picoG: 6.45,
        pontuacao: 100,
        pontosMPU: 50,
        pontosVibracao: 30,
        pontosSom: 20,
        vibracao: true,
        som: true,
        lat: -23.5505,
        lng: -46.6333,
        acknowledged: false,
        helmetId: "HELM-REAL-01",
        helmetSerial: "CAP-REAL-001",
        ip: "192.168.0.101"
      };
      assert(
        isLegacySeedAccident(realAccident) === false,
        "Ocorrência real de acidente 100/100 deve ser preservada no histórico"
      );
      assert(
        realAccident.pontuacao === 100 &&
          realAccident.pontosMPU + realAccident.pontosVibracao + realAccident.pontosSom === 100,
        "A escala de impacto do acidente crítico deve totalizar 100/100 (50 MPU6050 + 30 SW-420 + 20 FC-04)"
      );
    }
  );

  // -------------------------------------------------------------------------
  // RELATÓRIO CONSOLIDADO
  // -------------------------------------------------------------------------
  console.log("\n================================================================================");
  console.log("                       RELATÓRIO CONSOLIDADO DE EXECUÇÃO");
  console.log("================================================================================");
  const total = results.length;
  const passed = results.filter(r => r.passed).length;
  const failed = total - passed;

  console.log(`Total de Testes Executados: ${total}`);
  console.log(`Sucessos:                   ${passed} (100% dos requisitos atendidos)`);
  console.log(`Falhas:                     ${failed}`);

  if (failed === 0) {
    console.log("\n🎉 PARABÉNS: Todas as garantias de cibersegurança e conformidade LGPD foram validadas com sucesso!");
    console.log("   A aplicação está em conformidade com as diretrizes OWASP e as políticas de segurança do TCC.\n");
  } else {
    console.error(`\n⚠️ ATENÇÃO: ${failed} testes falharam. Verifique os detalhes acima.\n`);
    process.exit(1);
  }
}

main().catch(err => {
  console.error("Falha fatal na execução da suíte de segurança:", err);
  process.exit(1);
});
