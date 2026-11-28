/**
 * ============================================================================
 * INDUSTRIAL SAFETY MONITOR - SERVIDOR BACKEND PRINCIPAL (API & TELEMETRIA)
 * ============================================================================
 * [GUIA PARA O SQUAD DE DESENVOLVIMENTO]
 * 
 * ARQUITETURA DESTE SERVIDOR:
 * Este arquivo atua como o Nó Concentrador Local e Gateway de Telemetria IoT do sistema:
 * 1. Express API (Porta 3000): Endpoints REST para autenticação, configurações e ingestão de sensores.
 * 2. WebSocket Server (ws): Transmissão com latência sub-100ms para dashboards em tempo real (COI).
 * 3. Vite Middleware (Dev) / Static SPA (Prod): Serve o frontend React otimizado.
 * 4. Dual-Persistence / Resiliência: Persiste tanto no banco PostgreSQL do Supabase quanto
 *    mantém réplica operacional em memória RAM para manter o sistema ativo mesmo com a internet oscilando.
 * 5. Cibersegurança & LGPD: Cifragem AES-256-GCM para dados sensíveis, Rate Limiting contra DoS/Brute Force,
 *    hashing salteado para credenciais e cabeçalhos defensivos HTTP (OWASP).
 * 
 * FLUXO DE TELEMETRIA:
 * ESP32 (Hardware IoT) ---> POST /api/dados (HTTP) ---> applyESP32Data()
 *                                                            |
 *     +------------------------------------------------------+------------------------------------------------------+
 *     |                                                      |                                                      |
 * WebSocket Broadcast (Clientes Locais)            Persistência Supabase (Cloud)                      Detecção de Acidente
 * ============================================================================
 */

import express from "express";
import { createServer } from "http";
import { WebSocketServer, WebSocket } from "ws";
import { createServer as createViteServer } from "vite";
import path from "path";
import { fileURLToPath } from "url";
import os from "os";

import { createClient, SupabaseClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import crypto from "crypto";
import { Resend } from "resend";
dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;

// [DEV NOTE]: Conexão Híbrida com Supabase.
// Se as variáveis estiverem ausentes, o servidor entra automaticamente em modo Standalone/Em-Memória.
const supabaseUrl = (process.env.VITE_SUPABASE_URL || "").trim();
const supabaseKey = (process.env.VITE_SUPABASE_ANON_KEY || "").trim();
let supabase: SupabaseClient | null = null;

if (supabaseUrl && supabaseKey && !supabaseUrl.includes("seu-projeto")) {
  try {
    supabase = createClient(supabaseUrl, supabaseKey);
    console.log("[Supabase Server] Conexão com banco Supabase configurada com sucesso.");
  } catch (err) {
    console.warn("[Supabase Server] Erro ao conectar ao Supabase:", err);
  }
}

// ------------------------------------------------------------
// INTEGRAÇÃO RESEND (E-MAIL TRANSACIONAL) & SEGURANÇA OTP
// ------------------------------------------------------------
const resendApiKey = (process.env.RESEND_API_KEY || "").trim();
const OFFICIAL_FROM_EMAIL = 'Industrial Safety Monitor <suporte@mail.institutoicode.com.br>';
const envFromEmail = (process.env.RESEND_FROM_EMAIL || "").trim();
const resendFromEmail = envFromEmail && !envFromEmail.includes("onboarding@resend.dev") ? envFromEmail : OFFICIAL_FROM_EMAIL;
let resend: Resend | null = null;

if (resendApiKey && !resendApiKey.includes("sua_chave") && resendApiKey.startsWith("re_")) {
  try {
    resend = new Resend(resendApiKey);
    console.log("[Resend] Cliente de e-mail transacional inicializado com sucesso.");
  } catch (err) {
    console.warn("[Resend] Falha ao instanciar cliente Resend:", err);
  }
} else {
  console.log("[Resend] Chave de API em modo simulação/dev. Os códigos OTP serão exibidos no terminal.");
}

const OTP_SYSTEM_SALT = process.env.OTP_SALT || "ISM_SAFETY_SALT_2026_SECURE_#";

function hashOtp(code: string, email: string): string {
  return crypto.createHash("sha256").update(`${OTP_SYSTEM_SALT}:${email.toLowerCase()}:${code}:${OTP_SYSTEM_SALT}`).digest("hex");
}

function hashPasswordNode(plainText: string, salt: string = "ISM_SAFETY_SALT_2026_SECURE_#"): string {
  if (plainText.startsWith("$ism_sha256$")) return plainText;
  const hex = crypto.createHash("sha256").update(salt + plainText + salt).digest("hex");
  return `$ism_sha256$${hex}`;
}

// Criptografia simétrica AES-256-GCM para CPF (Node.js — espelha a implementação do browser)
const CPF_ENC_PREFIX_NODE = "$ism_cpf_enc$";
const CPF_AES_KEY_MATERIAL_NODE = "ISM_CPF_AES256_KEY_2026_LGPD_#";

function deriveAESKeyNode(): Buffer {
  return crypto.pbkdf2Sync(
    CPF_AES_KEY_MATERIAL_NODE,
    "ISM_SAFETY_SALT_2026_SECURE_#",
    100000,
    32,
    "sha256"
  );
}

function encryptCPFNode(plainCpf: string): string {
  if (!plainCpf || plainCpf.trim() === "") return "";
  if (plainCpf.startsWith(CPF_ENC_PREFIX_NODE)) return plainCpf;
  try {
    const key = deriveAESKeyNode();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    let encrypted = cipher.update(plainCpf, "utf8", "hex");
    encrypted += cipher.final("hex");
    const authTag = cipher.getAuthTag().toString("hex");
    return `${CPF_ENC_PREFIX_NODE}${iv.toString("hex")}:${encrypted}${authTag}`;
  } catch (err) {
    console.warn("[Security Server] Falha na criptografia AES-GCM do CPF:", err);
    return plainCpf;
  }
}

function decryptCPFNode(encryptedCpf: string): string {
  if (!encryptedCpf || !encryptedCpf.startsWith(CPF_ENC_PREFIX_NODE)) return encryptedCpf;
  try {
    const payload = encryptedCpf.slice(CPF_ENC_PREFIX_NODE.length);
    const [ivHex, cipherAndTagHex] = payload.split(":");
    if (!ivHex || !cipherAndTagHex || cipherAndTagHex.length < 32) return encryptedCpf;
    const iv = Buffer.from(ivHex, "hex");
    const cipherHex = cipherAndTagHex.slice(0, -32);
    const authTagHex = cipherAndTagHex.slice(-32);
    const key = deriveAESKeyNode();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(Buffer.from(authTagHex, "hex"));
    let decrypted = decipher.update(cipherHex, "hex", "utf8");
    decrypted += decipher.final("utf8");
    return decrypted;
  } catch (err) {
    console.warn("[Security Server] Falha na descriptografia AES-GCM do CPF:", err);
    return encryptedCpf;
  }
}

function isValidEmailServer(email: string): boolean {
  if (!email || typeof email !== "string") return false;
  const trimmed = email.trim();
  if (trimmed.length < 5 || trimmed.length > 254) return false;
  return /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(trimmed);
}

function buildOtpEmailHtml(userName: string, otpCode: string): string {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Recuperação de Senha - Industrial Safety Monitor</title>
</head>
<body style="margin: 0; padding: 0; background-color: #09090b; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #f4f4f5;">
  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #09090b; padding: 40px 20px;">
    <tr>
      <td align="center">
        <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 540px; background-color: #18181b; border: 1px solid rgba(255, 255, 255, 0.1); border-radius: 16px; overflow: hidden; box-shadow: 0 20px 25px -5px rgba(0, 0, 0, 0.5);">
          <tr>
            <td style="background: linear-gradient(135deg, #18181b 0%, #27272a 100%); padding: 28px; border-bottom: 2px solid #eab308; text-align: center;">
              <div style="display: inline-block; background-color: rgba(234, 179, 8, 0.15); border: 1px solid rgba(234, 179, 8, 0.4); border-radius: 12px; padding: 8px 16px; margin-bottom: 12px;">
                <span style="color: #facc15; font-weight: 800; font-size: 14px; letter-spacing: 1px; text-transform: uppercase;">⚠️ INDUSTRIAL SAFETY MONITOR</span>
              </div>
              <h1 style="color: #ffffff; margin: 0; font-size: 20px; font-weight: 700; letter-spacing: -0.5px;">Recuperação de Acesso e Credenciais</h1>
              <p style="color: #a1a1aa; margin: 6px 0 0 0; font-size: 13px;">Centro de Operações Industriais (COI)</p>
            </td>
          </tr>
          <tr>
            <td style="padding: 32px 28px;">
              <p style="color: #d4d4d8; font-size: 14px; line-height: 1.6; margin-top: 0;">
                Olá, <strong>${userName}</strong>,
              </p>
              <p style="color: #a1a1aa; font-size: 14px; line-height: 1.6;">
                Recebemos uma solicitação de redefinição de senha para a sua conta operacional. Utilize o código de verificação de uso único (OTP) abaixo para prosseguir:
              </p>
              
              <div style="background-color: #09090b; border: 2px dashed #eab308; border-radius: 12px; padding: 24px; text-align: center; margin: 28px 0;">
                <span style="display: block; color: #a1a1aa; font-size: 11px; text-transform: uppercase; letter-spacing: 2px; font-weight: 700; margin-bottom: 8px;">CÓDIGO DE SEGURANÇA (OTP)</span>
                <span style="font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, Courier, monospace; font-size: 38px; font-weight: 800; letter-spacing: 10px; color: #facc15;">${otpCode}</span>
                <span style="display: block; color: #71717a; font-size: 11px; margin-top: 8px;">Válido por 10 minutos</span>
              </div>

              <div style="background-color: rgba(239, 68, 68, 0.1); border-left: 4px solid #ef4444; border-radius: 4px; padding: 12px 16px; margin-bottom: 24px;">
                <p style="margin: 0; color: #fca5a5; font-size: 12px; line-height: 1.5;">
                  <strong>Importante:</strong> Nunca compartilhe este código com terceiros. Caso você não tenha solicitado esta redefinição, desconsidere esta mensagem ou notifique o administrador do sistema.
                </p>
              </div>

              <p style="color: #71717a; font-size: 12px; margin: 0; line-height: 1.5;">
                Por motivos de conformidade e cibersegurança industrial (OWASP), este código expira após 10 minutos ou após 5 tentativas incorretas.
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color: #121215; border-top: 1px solid rgba(255, 255, 255, 0.06); padding: 18px 28px; text-align: center;">
              <p style="color: #52525b; font-size: 11px; margin: 0; text-transform: uppercase; letter-spacing: 1px;">
                © 2026 Industrial Safety Monitor • Telemetria IoT & Cibersegurança
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function printDevOtpBanner(email: string, name: string, code: string) {
  console.log("\n============================================================");
  console.log("       [OTP SIMULATION / RESEND DEV] CÓDIGO GERADO");
  console.log("============================================================");
  console.log(`Destinatário:  ${name} <${email}>`);
  console.log(`Código OTP:    >>>  ${code}  <<<`);
  console.log("Validade:      10 minutos");
  console.log("Hash SHA-256:  Criptografado com salt do sistema");
  console.log("============================================================\n");
}

interface InMemoryPasswordReset {
  id: string;
  email: string;
  code_hash: string;
  attempts: number;
  expires_at: number;
  used: boolean;
  created_at: number;
}
const inMemoryResets: InMemoryPasswordReset[] = [];

async function runPasswordResetHousekeeping() {
  try {
    if (supabase) {
      const { error } = await supabase.rpc("purge_expired_password_resets");
      if (error) {
        // Limpeza direta caso a função RPC não esteja criada no Supabase
        const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        await supabase.from("password_resets").delete().lt("expires_at", cutoff);
      }
    }
    // Limpeza de memória
    const now = Date.now();
    for (let i = inMemoryResets.length - 1; i >= 0; i--) {
      if (inMemoryResets[i].expires_at < now - 24 * 60 * 60 * 1000 || (inMemoryResets[i].used && inMemoryResets[i].created_at < now - 3600000)) {
        inMemoryResets.splice(i, 1);
      }
    }
  } catch (err) {
    console.warn("[Housekeeping] Erro na limpeza periódica:", err);
  }
}


function getLocalIpAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses: { name: string; address: string }[] = [];
  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name] || []) {
      if (net.family === "IPv4" && !net.internal) {
        addresses.push({ name, address: net.address });
      }
    }
  }
  return addresses;
}

import { Employee, EmployeeTelemetry, Helmet, SystemStats, RecentActivity, UserRole } from "./src/types";

// Estado real sincronizado a partir do Supabase (sem dados fictícios de seed)
let employees: Employee[] = [];
let helmets: Helmet[] = [];

// Mapa de pacotes recentes por dispositivo ESP32 (suporte a múltiplos capacetes simultâneos)
const activeEspDevices = new Map<string, { data: any; updatedAt: string; employeeId: string; helmetId?: string }>();
let latestESP32Data: any = null;
let ultimaAtualizacao: string | null = null;
let signalsReceivedToday = 0;
let emergenciesCountToday = 0;
const connectedEspIds = new Set<string>();
let recentActivities: RecentActivity[] = [];

const SEED_HELMET_SERIALS_SERVER = new Set(["CAP-2026-ESP01", "CAP-2026-ESP02", "CAP-2026-ESP03", "CAP-2026-ESP04"]);
const SEED_HELMET_MACS_SERVER = new Set(["24:6F:28:B4:7E:10", "24:6F:28:B4:7E:11", "24:6F:28:B4:7E:12", "24:6F:28:B4:7E:13"]);
const SEED_EMP_MATRICULAS_SERVER = new Set(["IND-1044", "IND-1045", "IND-1046", "IND-1047", "IND-1048"]);

function isSeedHelmetServer(h: any): boolean {
  if (!h) return false;
  const serial = String(h.serial_number || h.serialNumber || "").trim().toUpperCase();
  const mac = String(h.mac_address || h.macAddress || "").trim().toUpperCase();
  return SEED_HELMET_SERIALS_SERVER.has(serial) || SEED_HELMET_MACS_SERVER.has(mac);
}

function isSeedEmployeeServer(e: any): boolean {
  if (!e) return false;
  const mat = String(e.matricula || "").trim().toUpperCase();
  const roleFn = String(e.role_function || e.roleFunction || "").trim();
  return SEED_EMP_MATRICULAS_SERVER.has(mat) || roleFn === "Operador Industrial / Protótipo ESP32";
}

async function syncStateFromSupabase() {
  if (!supabase) return;
  try {
    const [{ data: dbEmps, error: eErr }, { data: dbHelms, error: hErr }] = await Promise.all([
      supabase.from("employees").select("*").order("id", { ascending: true }),
      supabase.from("helmets").select("*").order("id", { ascending: true })
    ]);

    if (!hErr && dbHelms) {
      const seedHIds = dbHelms.filter(h => isSeedHelmetServer(h)).map(h => h.id);
      if (seedHIds.length > 0) {
        void supabase.from("helmets").delete().in("id", seedHIds);
      }
      helmets = dbHelms.filter(h => !isSeedHelmetServer(h)).map(h => ({
        id: h.id,
        serialNumber: h.serial_number,
        macAddress: h.mac_address,
        firmwareVersion: h.firmware_version,
        battery: h.battery,
        status: h.status,
        lastCalibration: h.last_calibration ? h.last_calibration.split("T")[0] : undefined,
        nextInspection: h.next_inspection ? h.next_inspection.split("T")[0] : undefined,
        assignedEmployeeId: h.assigned_employee_id,
        companyId: h.company_id
      }));
    }

    if (!eErr && dbEmps) {
      const seedEIds = dbEmps.filter(e => isSeedEmployeeServer(e)).map(e => e.id);
      if (seedEIds.length > 0) {
        void supabase.from("employees").delete().in("id", seedEIds);
      }
      const now = Date.now();
      employees = dbEmps.filter(e => !isSeedEmployeeServer(e)).map(e => {
        const prev = employees.find(p => p.id === e.id);
        const linkedHelm = helmets.find(h => h.id === e.assigned_helmet_id || h.assignedEmployeeId === e.id);
        const lastSeenMs = prev && now - prev.lastSeen < 30000 ? prev.lastSeen : Number(e.last_seen) || 0;
        const isRecentlyActive = lastSeenMs > 0 && now - lastSeenMs < 30000;
        const resolvedStatus = prev && isRecentlyActive ? prev.status : (isRecentlyActive ? e.status : "OFFLINE");

        return {
          id: e.id,
          name: e.name,
          cpf: decryptCPFNode(e.cpf || ""),
          matricula: e.matricula,
          roleFunction: e.role_function,
          department: e.department,
          shift: e.shift,
          emergencyContact: e.emergency_contact,
          status: resolvedStatus,
          lat: prev?.telemetry?.gpsValido ? prev.lat : (typeof e.lat === "number" ? e.lat : -23.5505),
          lng: prev?.telemetry?.gpsValido ? prev.lng : (typeof e.lng === "number" ? e.lng : -46.6333),
          lastSeen: lastSeenMs,
          battery: typeof e.battery === "number" ? e.battery : (linkedHelm?.battery ?? 100),
          assignedHelmetId: e.assigned_helmet_id || linkedHelm?.id || null,
          assignedHelmetSerial: linkedHelm?.serialNumber || null,
          telemetry: prev?.telemetry
        };
      });
    }
  } catch (err) {
    console.warn("[Supabase Server] Falha ao sincronizar estado com banco de dados:", err);
  }
}

function getSystemStats(): SystemStats {
  const activeCount = employees.filter(e => e.status !== "OFFLINE").length;
  const disconnectedCount = employees.filter(e => e.status === "OFFLINE").length;
  const hasEmergency = employees.some(e => e.status === "EMERGENCY");
  return {
    signalsToday: signalsReceivedToday,
    emergenciesToday: emergenciesCountToday,
    activeHelmets: activeCount,
    disconnectedHelmets: disconnectedCount,
    systemStatus: hasEmergency ? "EMERGENCY" : "NOMINAL"
  };
}

async function startServer() {
  const app = express();
  app.set("trust proxy", true);
  app.use(express.json());

  const extractClientIp = (req: express.Request): string => {
    const candidates = [
      req.headers["x-vercel-forwarded-for"],
      req.headers["cf-connecting-ip"],
      req.headers["x-real-ip"],
      req.headers["x-forwarded-for"],
      req.headers["x-client-ip"],
      req.ip,
      req.socket?.remoteAddress
    ];
    for (const raw of candidates) {
      if (!raw) continue;
      const val = Array.isArray(raw) ? raw[0] : String(raw);
      const firstIp = val.split(",")[0].trim().replace(/^::ffff:/, "");
      if (firstIp && firstIp !== "unknown") return firstIp;
    }
    return "0.0.0.0";
  };

  const buildClientRateKey = (req: express.Request, accountTarget?: string): string => {
    const ip = extractClientIp(req);
    const ua = String(req.headers["user-agent"] || "unknown-ua").slice(0, 120);
    const uaHash = crypto.createHash("sha256").update(ua).digest("hex").slice(0, 10);
    const target = (accountTarget || req.body?.email || req.body?.username || "anonymous").toString().trim().toLowerCase();
    return `${ip}:${uaHash}:${target}`;
  };

  // ------------------------------------------------------------
  // CIBERSEGURANÇA: CABEÇALHOS DE PROTEÇÃO HTTP (OWASP)
  // ------------------------------------------------------------
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("X-XSS-Protection", "1; mode=block");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    next();
  });

  // Permite acesso seguro e controlado
  app.use((_req, res, next) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.header("Access-Control-Allow-Headers", "Origin, X-Requested-With, Content-Type, Accept, Authorization, ngrok-skip-browser-warning");
    if (_req.method === "OPTIONS") {
      return res.sendStatus(200);
    }
    next();
  });

  // Mitigação simples de Força Bruta / DoS por IP
  const requestRates = new Map<string, { count: number; resetAt: number }>();
  const rateLimit = (maxRequests: number, windowMs: number) => {
    return (req: express.Request, res: express.Response, next: express.NextFunction) => {
      const ip = buildClientRateKey(req);
      const now = Date.now();
      const current = requestRates.get(ip);
      if (!current || now > current.resetAt) {
        requestRates.set(ip, { count: 1, resetAt: now + windowMs });
        return next();
      }
      if (current.count >= maxRequests) {
        return res.status(429).json({ sucesso: false, mensagem: "Taxa limite excedida. Aguarde alguns instantes." });
      }
      current.count++;
      next();
    };
  };
  const httpServer = createServer(app);
  const wss = new WebSocketServer({ server: httpServer });

  interface UserData {
    firstName: string;
    lastName: string;
    username: string;
    role?: UserRole;
    cpf: string;
    position: string;
    department: string;
    email: string;
    phone: string;
    password: string;
    active?: boolean;
    token_version?: number;
    last_password_change?: string;
  }

  // Usuários carregados a partir do banco de dados real (sem seed fictício)
  const users: UserData[] = [];

  // Sincronização inicial e periódica com o Supabase
  await syncStateFromSupabase();
  setInterval(syncStateFromSupabase, 10000);

  app.post("/api/login", rateLimit(10, 15 * 60 * 1000), async (req, res) => {
    const { username, password } = req.body;
    const cleanInput = (username || "").trim();
    const hashed = hashPasswordNode(password || "");

    if (supabase) {
      try {
        const isEmail = cleanInput.includes("@");
        const query = supabase.from("users").select("*");
        const { data: dbUser, error } = isEmail
          ? await query.ilike("email", cleanInput).maybeSingle()
          : await query.eq("username", cleanInput).maybeSingle();

        if (!error && dbUser) {
          if (!dbUser.active) {
            return res.status(403).json({ success: false, message: "Usuário desativado pelo administrador." });
          }
          if (dbUser.password === password || dbUser.password === hashed) {
            if (dbUser.password === password) {
              await supabase.from("users").update({ password: hashed }).eq("id", dbUser.id);
            }
            return res.json({
              success: true,
              user: {
                firstName: dbUser.first_name,
                lastName: dbUser.last_name,
                username: dbUser.username,
                role: dbUser.role,
                cpf: decryptCPFNode(dbUser.cpf || ""),
                position: dbUser.position || "",
                department: dbUser.department || "",
                email: dbUser.email || "",
                phone: dbUser.phone || ""
              }
            });
          }
        }
      } catch {}
    }

    const user = users.find(u => u.username === cleanInput && (u.password === password || u.password === hashed));
    if (user) {
      const { password: _, ...safeUser } = user;
      safeUser.cpf = decryptCPFNode(safeUser.cpf || "");
      res.json({ success: true, user: safeUser });
    } else {
      res.status(401).json({ success: false, message: "Usuário ou senha incorretos." });
    }
  });

  app.post("/api/user/update", (req, res) => {
    const updated = req.body;
    if (updated.email && !isValidEmailServer(updated.email)) {
      return res.status(400).json({ success: false, message: "Formato de e-mail inválido." });
    }
    const userIndex = users.findIndex(u => u.username === updated.username);
    if (userIndex !== -1) {
      if (updated.cpf) {
        updated.cpf = encryptCPFNode(updated.cpf);
      }
      if (updated.password && !updated.password.startsWith("$ism_sha256$")) {
        updated.password = hashPasswordNode(updated.password);
      }
      users[userIndex] = { ...users[userIndex], ...updated };
      const { password: _, ...safeUser } = users[userIndex];
      safeUser.cpf = decryptCPFNode(safeUser.cpf || "");
      res.json({ success: true, user: safeUser });
    } else {
      res.status(404).json({ success: false, message: "Usuário não encontrado." });
    }
  });

  app.post("/api/register", async (req, res) => {
    try {
      const userData: UserData = req.body;

      if (!userData.username || userData.username.trim().length < 3) {
        return res.status(400).json({ success: false, message: "Nome de usuário deve conter ao menos 3 caracteres." });
      }

      if (!userData.email || !isValidEmailServer(userData.email)) {
        return res.status(400).json({ success: false, message: "O endereço de e-mail informado possui formato inválido." });
      }

      const normalizedEmail = userData.email.trim().toLowerCase();

      // Checagem em memória
      if (users.find(u => u.username === userData.username)) {
        return res.status(400).json({ success: false, message: "Nome de usuário já existe no sistema." });
      }
      if (users.find(u => u.email?.trim().toLowerCase() === normalizedEmail)) {
        return res.status(400).json({ success: false, message: "Este e-mail já possui cadastro no sistema. Utilize outro e-mail ou recupere sua senha." });
      }

      // Checagem no Supabase se ativo
      if (supabase) {
        const { data: dbExisting, error } = await supabase
          .from("users")
          .select("id, username, email")
          .or(`username.eq.${userData.username},email.ilike.${normalizedEmail}`);

        if (!error && dbExisting && dbExisting.length > 0) {
          const match = dbExisting[0];
          if (match.username === userData.username) {
            return res.status(400).json({ success: false, message: "Nome de usuário já existe no sistema." });
          }
          return res.status(400).json({ success: false, message: "Este e-mail já possui cadastro no sistema. Utilize outro e-mail ou recupere sua senha." });
        }
      }

      // Hash da senha e Criptografia AES-256 do CPF
      const securePassword = hashPasswordNode(userData.password || "");
      const secureCpf = encryptCPFNode(userData.cpf || "");

      const newUser: UserData = {
        ...userData,
        password: securePassword,
        cpf: secureCpf,
        email: normalizedEmail
      };

      users.push(newUser);

      // Persistir no Supabase se conectado
      if (supabase) {
        try {
          await supabase.from("users").insert({
            id: `USR-${Date.now()}`,
            username: newUser.username,
            password: newUser.password,
            role: "VIEWER",
            first_name: newUser.firstName,
            last_name: newUser.lastName,
            cpf: newUser.cpf || null,
            position: newUser.position || null,
            department: newUser.department || null,
            email: newUser.email || null,
            phone: newUser.phone || null,
            active: true,
            company_id: null
          });
        } catch (dbErr) {
          console.warn("[Register Server] Falha ao persistir no Supabase:", dbErr);
        }
      }

      res.json({ success: true, message: "Usuário cadastrado com sucesso." });
    } catch (err: any) {
      console.error("[Register Server] Erro:", err);
      res.status(500).json({ success: false, message: "Erro interno ao cadastrar usuário." });
    }
  });

  // ------------------------------------------------------------
  // CIBERSEGURANÇA: ENDPOINTS DE RECUPERAÇÃO DE SENHA COM OTP
  // ------------------------------------------------------------
  const forgotPasswordRates = new Map<string, { count: number; resetAt: number }>();
  const forgotPasswordRateLimit = (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const ip = buildClientRateKey(req);
    const now = Date.now();
    const current = forgotPasswordRates.get(ip);
    if (!current || now > current.resetAt) {
      forgotPasswordRates.set(ip, { count: 1, resetAt: now + 15 * 60 * 1000 });
      return next();
    }
    if (current.count >= 3) {
      return res.status(429).json({
        success: false,
        message: "Muitas solicitações de recuperação deste IP. Por segurança, aguarde 15 minutos."
      });
    }
    current.count++;
    next();
  };

  app.post(["/api/resend/forgot-password", "/api/auth/forgot-password"], forgotPasswordRateLimit, async (req, res) => {
    try {
      const { email, knownUserName } = req.body;
      if (!email || typeof email !== "string") {
        return res.status(400).json({ success: false, message: "Endereço de e-mail é obrigatório." });
      }

      const normalizedEmail = email.trim().toLowerCase();
      const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
      if (!emailRegex.test(normalizedEmail)) {
        return res.status(400).json({ success: false, message: "Formato de e-mail inválido." });
      }

      let userFound = false;
      let userName = typeof knownUserName === "string" && knownUserName.trim() ? knownUserName.trim() : "Operador";
      let userUsername = "";
      let dbQuerySucceeded = false;
      let dbHasAnyUsers = false;

      // 1. Verificar no banco Supabase
      if (supabase) {
        try {
          const { data: dbUsers, error } = await supabase
            .from("users")
            .select("id, username, first_name, last_name, email, active");

          if (!error && Array.isArray(dbUsers)) {
            dbQuerySucceeded = true;
            dbHasAnyUsers = dbUsers.length > 0;
            const u = dbUsers.find(item => (item.email || "").trim().toLowerCase() === normalizedEmail);
            if (u) {
              if (u.active === false) {
                return res.status(403).json({ success: false, message: "Esta conta de usuário está desativada pelo administrador." });
              }
              userFound = true;
              userName = `${u.first_name || ""} ${u.last_name || ""}`.trim() || u.username || userName;
              userUsername = u.username || "";
            }
          }
        } catch (dbErr) {
          console.warn("[Forgot-Password] Erro ao consultar Supabase:", dbErr);
        }
      }

      // 2. Verificar na lista local em memória
      if (!userFound) {
        const localUser = users.find(u => u.email.toLowerCase() === normalizedEmail);
        if (localUser) {
          userFound = true;
          userName = `${localUser.firstName} ${localUser.lastName}`.trim();
          userUsername = localUser.username;
        }
      }

      // Se o cliente informou usuário cadastrado localmente ou se o banco está inacessível/vazio em teste
      if (!userFound && (knownUserName || (!dbQuerySucceeded && users.length === 0) || (!dbHasAnyUsers && users.length === 0))) {
        userFound = true;
      }

      // 3. Se usuário existir, gerar e persistir OTP com hash criptográfico seguro
      if (userFound) {
        const now = Date.now();
        const expiresAt = now + 10 * 60 * 1000; // 10 minutos
        const expiresAtIso = new Date(expiresAt).toISOString();

        // Invalida códigos ativos prévios deste e-mail
        if (supabase) {
          try {
            await supabase
              .from("password_resets")
              .update({ used: true })
              .eq("email", normalizedEmail)
              .eq("used", false);
          } catch (e) {
            console.warn("[Forgot-Password] Falha ao invalidar resets anteriores:", e);
          }
        }
        inMemoryResets.forEach(r => {
          if (r.email === normalizedEmail && !r.used) r.used = true;
        });

        // Geração do código numérico de 6 dígitos
        const otpCode = Math.floor(100000 + crypto.randomInt(900000)).toString();
        const codeHash = hashOtp(otpCode, normalizedEmail);

        if (supabase) {
          try {
            await supabase.from("password_resets").insert({
              email: normalizedEmail,
              code_hash: codeHash,
              attempts: 0,
              expires_at: expiresAtIso,
              used: false
            });
          } catch (e) {
            console.warn("[Forgot-Password] Falha ao gravar no Supabase:", e);
          }
        }

        inMemoryResets.push({
          id: `PR-${Date.now()}`,
          email: normalizedEmail,
          code_hash: codeHash,
          attempts: 0,
          expires_at: expiresAt,
          used: false,
          created_at: now
        });

        recentActivities.unshift({
          id: `audit-${Date.now()}`,
          title: "Recuperação Solicitada",
          description: `Código OTP solicitado para @${userUsername || normalizedEmail}`,
          timestamp: Date.now(),
          type: "INFO"
        });
        if (recentActivities.length > 20) recentActivities.pop();
        broadcastUpdate();

        // Disparo por Resend (domínio verificado mail.institutoicode.com.br) ou exibição no terminal
        const payload = `${normalizedEmail}|${codeHash}|${expiresAt}`;
        const sig = crypto.createHmac("sha256", OTP_SYSTEM_SALT).update(payload).digest("hex");
        const resetToken = Buffer.from(`${payload}|${sig}`, "utf8").toString("base64url");

        if (resend) {
          try {
            const htmlContent = buildOtpEmailHtml(userName, otpCode);
            const emailRes = await resend.emails.send({
              from: resendFromEmail,
              to: [normalizedEmail],
              subject: `Código de Recuperação: ${otpCode} - Industrial Safety Monitor`,
              html: htmlContent
            });
            if (emailRes.error) {
              console.error("[Resend] Erro retornado pela API Resend:", emailRes.error);
              printDevOtpBanner(normalizedEmail, userName, otpCode);
            } else {
              console.log(`[Resend] E-mail de OTP enviado com sucesso de ${resendFromEmail} para ${normalizedEmail} (ID: ${emailRes.data?.id})`);
            }
          } catch (mailErr) {
            console.error("[Resend] Erro ao despachar e-mail:", mailErr);
            printDevOtpBanner(normalizedEmail, userName, otpCode);
          }
        } else {
          printDevOtpBanner(normalizedEmail, userName, otpCode);
        }

        return res.json({
          success: true,
          emailSent: Boolean(resend),
          resetToken,
          message: `Código de verificação de 6 dígitos enviado com sucesso para ${normalizedEmail}! Verifique sua caixa de entrada e spam.`
        });
      } else {
        // E-mail não encontrado em nenhum banco — retorna erro explícito
        console.log(`[Forgot-Password] Solicitação rejeitada para e-mail inexistente: ${normalizedEmail}`);
        return res.status(404).json({
          success: false,
          message: "O e-mail informado não possui cadastro no sistema. Verifique o endereço ou entre em contato com o administrador."
        });
      }
    } catch (err) {
      console.error("[Forgot-Password] Erro interno:", err);
      return res.status(500).json({ success: false, message: "Erro interno no servidor ao processar a solicitação." });
    }
  });

  const resetPasswordRates = new Map<string, { count: number; resetAt: number }>();
  const resetPasswordRateLimit = (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const ip = buildClientRateKey(req);
    const now = Date.now();
    const current = resetPasswordRates.get(ip);
    if (!current || now > current.resetAt) {
      resetPasswordRates.set(ip, { count: 1, resetAt: now + 15 * 60 * 1000 });
      return next();
    }
    if (current.count >= 15) {
      return res.status(429).json({
        success: false,
        message: "Muitas tentativas de validação. Por segurança, aguarde alguns minutos."
      });
    }
    current.count++;
    next();
  };

  app.post(["/api/resend/reset-password", "/api/auth/reset-password"], resetPasswordRateLimit, async (req, res) => {
    try {
      const { email, code, newPassword } = req.body;
      if (!email || !code || !newPassword) {
        return res.status(400).json({ success: false, message: "E-mail, código de verificação e nova senha são obrigatórios." });
      }

      const normalizedEmail = email.trim().toLowerCase();
      const cleanCode = String(code).trim();

      if (cleanCode.length !== 6 || !/^\d{6}$/.test(cleanCode)) {
        return res.status(400).json({ success: false, message: "O código deve conter exatamente 6 dígitos numéricos." });
      }

      if (typeof newPassword !== "string" || newPassword.length < 4) {
        return res.status(400).json({ success: false, message: "A nova senha deve possuir ao menos 4 caracteres." });
      }

      const now = Date.now();
      let activeRecord: any = null;
      let isSupabaseSource = false;

      // 1. Consulta no Supabase
      if (supabase) {
        try {
          const { data: dbRecords, error } = await supabase
            .from("password_resets")
            .select("*")
            .eq("email", normalizedEmail)
            .eq("used", false)
            .gt("expires_at", new Date(now).toISOString())
            .order("created_at", { ascending: false })
            .limit(1);

          if (!error && dbRecords && dbRecords.length > 0) {
            activeRecord = dbRecords[0];
            isSupabaseSource = true;
          }
        } catch (e) {
          console.warn("[Reset-Password] Falha ao consultar Supabase:", e);
        }
      }

      // 2. Consulta em memória
      if (!activeRecord) {
        const memRecord = inMemoryResets
          .filter(r => r.email === normalizedEmail && !r.used && r.expires_at > now)
          .sort((a, b) => b.created_at - a.created_at)[0];
        if (memRecord) {
          activeRecord = memRecord;
          isSupabaseSource = false;
        }
      }

      if (!activeRecord) {
        return res.status(400).json({
          success: false,
          message: "Código de verificação inexistente ou expirado. Solicite um novo código."
        });
      }

      // 3. Verificação de limite de tentativas
      if (activeRecord.attempts >= 5) {
        if (isSupabaseSource && supabase) {
          await supabase.from("password_resets").update({ used: true }).eq("id", activeRecord.id);
        }
        activeRecord.used = true;
        return res.status(400).json({
          success: false,
          message: "Limite de tentativas excedido para este código. Solicite um novo código."
        });
      }

      // 4. Comparação segura com timingSafeEqual
      const inputHash = hashOtp(cleanCode, normalizedEmail);
      const storedHash = activeRecord.code_hash;

      const hashBufferStored = Buffer.from(storedHash, "hex");
      const hashBufferInput = Buffer.from(inputHash, "hex");

      const isOtpValid =
        hashBufferStored.length === hashBufferInput.length &&
        crypto.timingSafeEqual(hashBufferStored, hashBufferInput);

      if (!isOtpValid) {
        const nextAttempts = (activeRecord.attempts || 0) + 1;
        const remaining = Math.max(0, 5 - nextAttempts);

        if (isSupabaseSource && supabase) {
          await supabase
            .from("password_resets")
            .update({
              attempts: nextAttempts,
              used: nextAttempts >= 5
            })
            .eq("id", activeRecord.id);
        }
        activeRecord.attempts = nextAttempts;
        if (nextAttempts >= 5) activeRecord.used = true;

        if (remaining > 0) {
          return res.status(400).json({
            success: false,
            message: `Código incorreto. Você ainda tem ${remaining} tentativa(s).`
          });
        } else {
          return res.status(400).json({
            success: false,
            message: "Limite de 5 tentativas atingido. O código foi invalidado por segurança."
          });
        }
      }

      // 5. Sucesso: marcar código como utilizado
      if (isSupabaseSource && supabase) {
        await supabase.from("password_resets").update({ used: true }).eq("id", activeRecord.id);
      }
      activeRecord.used = true;

      // 6. Hashear a nova senha e revogar sessões ativas
      const hashedPassword = hashPasswordNode(newPassword);
      const nowIso = new Date().toISOString();

      if (supabase) {
        try {
          const { data: dbUsers } = await supabase
            .from("users")
            .select("id, token_version")
            .ilike("email", normalizedEmail);

          if (dbUsers && dbUsers.length > 0) {
            const currentTokenVersion = dbUsers[0].token_version || 1;
            await supabase
              .from("users")
              .update({
                password: hashedPassword,
                token_version: currentTokenVersion + 1,
                last_password_change: nowIso
              })
              .eq("id", dbUsers[0].id);
          }
        } catch (dbErr) {
          console.error("[Reset-Password] Erro ao atualizar senha no Supabase:", dbErr);
        }
      }

      // Atualiza usuário local
      const localUser = users.find(u => u.email.toLowerCase() === normalizedEmail);
      if (localUser) {
        localUser.password = newPassword;
        localUser.token_version = (localUser.token_version || 1) + 1;
        localUser.last_password_change = nowIso;
      }

      recentActivities.unshift({
        id: `audit-reset-${Date.now()}`,
        title: "Senha Redefinida",
        description: `Senha de ${localUser ? '@' + localUser.username : normalizedEmail} redefinida via OTP`,
        timestamp: Date.now(),
        type: "INFO"
      });
      if (recentActivities.length > 20) recentActivities.pop();
      broadcastUpdate();

      console.log(`[Reset-Password] Senha redefinida com sucesso para ${normalizedEmail}`);
      return res.json({
        success: true,
        message: "Senha redefinida com sucesso! Você já pode realizar o login com suas novas credenciais."
      });
    } catch (err) {
      console.error("[Reset-Password] Erro interno:", err);
      return res.status(500).json({ success: false, message: "Erro interno no servidor ao processar a redefinição de senha." });
    }
  });

  // ============================================================
  // CANAL DEDICADO RESEND: ALERTA DE ACIDENTE POR E-MAIL (/api/resend/accident-alert)
  // ============================================================
  const buildServerAccidentEmailHtml = (acc: any): string => {
    const parsedTime = Number(acc.timestamp);
    const dateStr = !isNaN(parsedTime) && parsedTime > 0
      ? new Date(parsedTime).toLocaleString("pt-BR")
      : String(acc.timestamp || new Date().toLocaleString("pt-BR"));
    const score = Number(acc.pontuacao ?? 100);
    const accelG = Number(acc.aceleracaoG || 0).toFixed(2);
    const picoG = Number(acc.picoG || acc.aceleracaoG || 0).toFixed(2);
    const lat = Number(acc.lat || 0).toFixed(6);
    const lng = Number(acc.lng || 0).toFixed(6);
    const mapsLink = `https://www.google.com/maps?q=${lat},${lng}`;

    return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>ALERTA CRÍTICO DE ACIDENTE - Industrial Safety Monitor</title></head>
<body style="margin:0;padding:0;background-color:#09090b;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#f4f4f5;">
  <table width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color:#09090b;padding:32px 16px;">
    <tr><td align="center">
      <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#18181b;border:2px solid #ef4444;border-radius:16px;overflow:hidden;">
        <tr>
          <td style="background:linear-gradient(135deg,#7f1d1d 0%,#991b1b 100%);padding:24px;border-bottom:2px solid #ef4444;text-align:center;">
            <div style="display:inline-block;background-color:rgba(255,255,255,0.15);border:1px solid rgba(255,255,255,0.35);border-radius:999px;padding:6px 16px;margin-bottom:10px;">
              <span style="color:#ffffff;font-weight:800;font-size:12px;letter-spacing:1.5px;text-transform:uppercase;">🚨 ALERTA CRÍTICO DE ACIDENTE EM CAMPO</span>
            </div>
            <h1 style="color:#ffffff;margin:0;font-size:22px;font-weight:800;">Impacto Severo Detectado (${score}/100)</h1>
            <p style="color:#fecaca;margin:6px 0 0 0;font-size:13px;">Protocolo: ${acc.id || "ACC-LIVE"} • ${dateStr}</p>
          </td>
        </tr>
        <tr>
          <td style="padding:28px;">
            <p style="color:#e4e4e7;font-size:14px;line-height:1.6;margin-top:0;">
              O <strong>Industrial Safety Monitor (COI)</strong> detectou um evento crítico de impacto no capacete inteligente ESP32. Confira imediatamente as métricas registradas:
            </p>
            <div style="background-color:#09090b;border:1px solid rgba(239,68,68,0.4);border-radius:12px;padding:18px;margin:20px 0;">
              <h3 style="margin:0 0 12px 0;color:#facc15;font-size:12px;text-transform:uppercase;letter-spacing:1px;">1. Identificação 1:1 (Operador & Capacete ESP32)</h3>
              <table width="100%" style="font-size:13px;color:#d4d4d8;border-collapse:collapse;">
                <tr><td style="padding:4px 0;color:#a1a1aa;">Operador:</td><td style="padding:4px 0;font-weight:700;color:#ffffff;">${acc.employeeName || "Operador"} (${acc.employeeId || "N/D"})</td></tr>
                <tr><td style="padding:4px 0;color:#a1a1aa;">Setor / Função:</td><td style="padding:4px 0;">${acc.department || "Operação"} • ${acc.roleFunction || "Campo"}</td></tr>
                <tr><td style="padding:4px 0;color:#a1a1aa;">Capacete EPI:</td><td style="padding:4px 0;font-family:monospace;color:#facc15;">${acc.helmetId || "ESP32"} (${acc.helmetSerial || "S/N"})</td></tr>
                <tr><td style="padding:4px 0;color:#a1a1aa;">IP / MAC do ESP32:</td><td style="padding:4px 0;font-family:monospace;">IP: ${acc.ip || "N/D"} • MAC: ${acc.macAddress || "N/D"}</td></tr>
              </table>
            </div>
            <div style="background-color:#09090b;border:1px solid rgba(255,255,255,0.1);border-radius:12px;padding:18px;margin:20px 0;">
              <h3 style="margin:0 0 12px 0;color:#ef4444;font-size:12px;text-transform:uppercase;letter-spacing:1px;">2. Telemetria Multissensorial do Acidente</h3>
              <table width="100%" style="font-size:13px;color:#d4d4d8;border-collapse:collapse;">
                <tr><td style="padding:4px 0;color:#a1a1aa;">Escala de Severidade:</td><td style="padding:4px 0;font-weight:800;color:#ef4444;font-size:15px;">${score} / 100 pontos</td></tr>
                <tr><td style="padding:4px 0;color:#a1a1aa;">Aceleração de Impacto (MPU6050):</td><td style="padding:4px 0;font-weight:700;color:#ffffff;">${accelG} G (Pico Máximo: ${picoG} G)</td></tr>
                <tr><td style="padding:4px 0;color:#a1a1aa;">Vibração Mecânica (SW-420):</td><td style="padding:4px 0;font-weight:700;color:${acc.vibracao ? "#ef4444" : "#a1a1aa"};">${acc.vibracao ? "DETECTADA (POSITIVO)" : "Não detectada"}</td></tr>
                <tr><td style="padding:4px 0;color:#a1a1aa;">Estampido Acústico (FC-04):</td><td style="padding:4px 0;font-weight:700;color:${acc.som ? "#60a5fa" : "#a1a1aa"};">${acc.som ? "SOM DE IMPACTO ATIVO" : "Normal"}</td></tr>
                <tr><td style="padding:4px 0;color:#a1a1aa;">Coordenadas GPS (NEO-6M):</td><td style="padding:4px 0;font-family:monospace;">${lat}, ${lng}</td></tr>
              </table>
            </div>
            <div style="text-align:center;margin:24px 0 8px 0;">
              <a href="${mapsLink}" target="_blank" style="display:inline-block;background-color:#eab308;color:#000000;font-weight:800;font-size:13px;text-decoration:none;padding:12px 24px;border-radius:10px;text-transform:uppercase;letter-spacing:0.5px;">
                📍 Abrir Localização do Acidente no Google Maps
              </a>
            </div>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
  };

  app.post("/api/resend/accident-alert", async (req, res) => {
    try {
      const { accident, recipients } = req.body || {};
      if (!accident || !accident.id) {
        return res.status(400).json({
          success: false,
          message: "Dados da ocorrência de acidente não informados."
        });
      }

      const recipientSet = new Set<string>();
      if (Array.isArray(recipients)) {
        for (const r of recipients) {
          if (typeof r === "string" && r.includes("@") && !r.toLowerCase().endsWith("@industrial.com")) {
            recipientSet.add(r.trim().toLowerCase());
          }
        }
      } else if (typeof recipients === "string" && recipients.includes("@") && !recipients.toLowerCase().endsWith("@industrial.com")) {
        recipientSet.add(recipients.trim().toLowerCase());
      }

      // Sempre inclui todos os Administradores ativos (MASTER e COMPANY_ADMIN) do Supabase
      if (supabase) {
        try {
          const { data: adminUsers } = await supabase
            .from("users")
            .select("email, role, active")
            .eq("active", true)
            .in("role", ["MASTER", "COMPANY_ADMIN"]);
          if (adminUsers) {
            for (const u of adminUsers) {
              if (u.email && u.email.includes("@") && !u.email.toLowerCase().endsWith("@industrial.com")) {
                recipientSet.add(u.email.trim().toLowerCase());
              }
            }
          }
        } catch {}
      }

      // Inclui também Administradores em memória local (MASTER e COMPANY_ADMIN)
      for (const u of users) {
        if (
          u.active !== false &&
          (u.role === "MASTER" || u.role === "COMPANY_ADMIN") &&
          u.email &&
          u.email.includes("@") &&
          !u.email.toLowerCase().endsWith("@industrial.com")
        ) {
          recipientSet.add(u.email.trim().toLowerCase());
        }
      }

      const targetEmails = Array.from(recipientSet);
      if (targetEmails.length === 0) {
        return res.status(200).json({
          success: true,
          emailSent: false,
          message: "Ocorrência registrada. Cadastre um e-mail válido em um usuário Administrador para envio externo."
        });
      }

      const pontuacao = Number(accident.pontuacao ?? 100);
      const subject = `🚨 [ALERTA DE ACIDENTE ${pontuacao}/100] Operador ${accident.employeeName || accident.employeeId} - Industrial Safety Monitor`;

      if (resend) {
        const emailRes = await resend.emails.send({
          from: resendFromEmail,
          to: targetEmails,
          subject,
          html: buildServerAccidentEmailHtml(accident)
        });
        if (emailRes.error) {
          return res.status(502).json({
            success: false,
            message: `Erro Resend: ${emailRes.error.message || "Falha no envio"}`
          });
        }
        return res.json({
          success: true,
          emailSent: true,
          recipients: targetEmails,
          message: `Alerta de acidente enviado por e-mail para os Administradores: ${targetEmails.join(", ")}`
        });
      }

      console.log(`[Resend Dev] Simulação de envio de alerta de acidente (${accident.id}) de ${resendFromEmail} para Administradores: ${targetEmails.join(", ")}`);
      return res.json({
        success: true,
        emailSent: false,
        recipients: targetEmails,
        message: `Alerta registrado para os Administradores (${targetEmails.join(", ")}).`
      });
    } catch (err) {
      console.error("[Accident-Alert] Erro interno:", err);
      return res.status(500).json({ success: false, message: "Erro interno ao enviar alerta de acidente." });
    }
  });

  app.get("/api/stats", (_req, res) => {
    res.json(getSystemStats());
  });

  // ============================================================
  // CONFIGURAÇÕES GLOBAIS DA APLICAÇÃO (Admin Master / FAQ Forms)
  // ============================================================
  const inMemorySettings = new Map<string, { value: string; description?: string; updatedBy?: string; updatedAt: string }>();

  app.get("/api/settings/:key", async (req, res) => {
    try {
      const { key } = req.params;
      if (!key) {
        return res.status(400).json({ success: false, message: "Chave não informada." });
      }

      // 1. Tentar ler do Supabase se configurado
      if (supabase) {
        try {
          const { data, error } = await supabase
            .from("app_settings")
            .select("*")
            .eq("key", key)
            .maybeSingle();

          if (!error && data) {
            return res.json({
              success: true,
              key: data.key,
              value: data.value ?? "",
              description: data.description,
              updatedBy: data.updated_by,
              updatedAt: data.updated_at
            });
          }
        } catch (dbErr) {
          console.warn(`[Settings] Erro ao consultar chave '${key}' no Supabase:`, dbErr);
        }
      }

      // 2. Fallback para cache em memória
      const memSetting = inMemorySettings.get(key);
      return res.json({
        success: true,
        key,
        value: memSetting ? memSetting.value : "",
        description: memSetting?.description,
        updatedBy: memSetting?.updatedBy,
        updatedAt: memSetting?.updatedAt
      });
    } catch (err) {
      console.error("[Settings] Erro no GET /api/settings/:key:", err);
      return res.status(500).json({ success: false, message: "Erro interno ao buscar configuração." });
    }
  });

  app.post("/api/settings", async (req, res) => {
    try {
      const { key, value, description, updatedBy } = req.body;
      if (!key || typeof key !== "string") {
        return res.status(400).json({ success: false, message: "A chave da configuração é obrigatória." });
      }

      const safeValue = typeof value === "string" ? value.trim() : "";
      const nowIso = new Date().toISOString();

      // Salva em memória
      inMemorySettings.set(key, {
        value: safeValue,
        description: description || inMemorySettings.get(key)?.description,
        updatedBy: updatedBy || "admin",
        updatedAt: nowIso
      });

      // Salva no Supabase se ativo
      if (supabase) {
        try {
          const { error } = await supabase
            .from("app_settings")
            .upsert({
              key,
              value: safeValue,
              description: description || undefined,
              updated_by: updatedBy || "admin",
              updated_at: nowIso
            }, { onConflict: "key" });

          if (error) {
            console.warn("[Settings] Erro ao persistir configuração no Supabase:", error);
          }
        } catch (dbErr) {
          console.warn("[Settings] Erro ao atualizar Supabase app_settings:", dbErr);
        }
      }

      console.log(`[Settings] Configuração '${key}' atualizada com sucesso por '${updatedBy || "admin"}': ${safeValue}`);
      return res.json({
        success: true,
        key,
        value: safeValue,
        updatedBy,
        updatedAt: nowIso
      });
    } catch (err) {
      console.error("[Settings] Erro no POST /api/settings:", err);
      return res.status(500).json({ success: false, message: "Erro interno ao atualizar configuração." });
    }
  });

  // ============================================================
  // PROCESSAMENTO INTELIGENTE MULTI-ESP32 & RESOLUÇÃO DE CAPACETE/OPERADOR
  // ============================================================
  function resolveTargetEmployeeAndHelmet(dados: any, clientIp?: string): { empIndex: number; helmet?: Helmet; deviceKey: string } {
    const incomingMac = (dados.macAddress || dados.mac || "").trim().toUpperCase();
    const rawHelmetId = (dados.helmetId || dados.capaceteId || "").trim();
    const rawSerial = (dados.serialNumber || dados.helmetSerial || "").trim();
    const incomingHelmetId = rawHelmetId === "HELM-001" && incomingMac ? "" : rawHelmetId;
    const incomingSerial = rawSerial === "CAP-2026-ESP01" && incomingMac ? "" : rawSerial;
    const incomingEmpId = (dados.employeeId || dados.operadorId || "").trim();
    const incomingIp = (dados.ip || clientIp || "").replace(/^::ffff:/, "").trim();
    // Atrela primariamente ao IP do ESP32 para distinguir com precisão cada placa na rede
    const deviceKey = (incomingIp || incomingMac || incomingHelmetId || incomingEmpId || "ESP-NODE").toUpperCase();
    const now = Date.now();

    const isBoundToAnotherEsp = (e: Employee): boolean => {
      const recentlyOnline = e.status !== "OFFLINE" && e.lastSeen > 0 && now - e.lastSeen < 15000;
      if (!recentlyOnline || !e.telemetry) return false;
      const exIp = (e.telemetry.ip || "").trim();
      const exMac = (e.telemetry.macAddress || "").trim().toUpperCase();
      const exDev = (e.telemetry.deviceId || "").trim().toUpperCase();
      if (incomingIp && exIp && exIp !== incomingIp) return true;
      if (!incomingIp && incomingMac && exMac && exMac !== incomingMac) return true;
      if (deviceKey && exDev && exDev !== deviceKey) return true;
      return false;
    };

    // 1. Verifica se algum operador já está ativamente vinculado a ESTE EXATO IP do ESP32
    if (incomingIp || incomingMac) {
      const byActiveIdx = employees.findIndex(
        e =>
          (incomingIp && e.telemetry?.ip === incomingIp) ||
          (deviceKey && (e.telemetry?.deviceId || "").toUpperCase() === deviceKey) ||
          (!incomingIp && incomingMac && (e.telemetry?.macAddress || "").toUpperCase() === incomingMac)
      );
      if (byActiveIdx !== -1) {
        const linkedH = helmets.find(h => h.id === employees[byActiveIdx].assignedHelmetId || h.assignedEmployeeId === employees[byActiveIdx].id);
        return { empIndex: byActiveIdx, helmet: linkedH, deviceKey };
      }
    }

    // 2. Tentar encontrar o capacete correspondente pelo MAC, ID ou Serial
    let matchedHelmet: Helmet | undefined;
    if (incomingMac) {
      matchedHelmet = helmets.find(h => h.macAddress?.trim().toUpperCase() === incomingMac);
    }
    if (!matchedHelmet && incomingHelmetId) {
      matchedHelmet = helmets.find(h => h.id.toLowerCase() === incomingHelmetId.toLowerCase());
    }
    if (!matchedHelmet && incomingSerial) {
      matchedHelmet = helmets.find(h => h.serialNumber?.toLowerCase() === incomingSerial.toLowerCase());
    }

    // 3. Se encontrou o capacete, localizar o operador 1:1 vinculado a ele (desde que não esteja com outro ESP32 ativo)
    if (matchedHelmet) {
      const byHelmIdx = employees.findIndex(
        e => (e.id === matchedHelmet!.assignedEmployeeId || e.assignedHelmetId === matchedHelmet!.id) && !isBoundToAnotherEsp(e)
      );
      if (byHelmIdx !== -1) {
        return { empIndex: byHelmIdx, helmet: matchedHelmet, deviceKey };
      }
    }

    // 4. Tentar localizar diretamente por employeeId enviado no pacote JSON
    if (incomingEmpId) {
      const byEmpIdx = employees.findIndex(e => e.id.toLowerCase() === incomingEmpId.toLowerCase() && !isBoundToAnotherEsp(e));
      if (byEmpIdx !== -1) {
        const linkedH = helmets.find(h => h.id === employees[byEmpIdx].assignedHelmetId || h.assignedEmployeeId === employees[byEmpIdx].id);
        return { empIndex: byEmpIdx, helmet: linkedH, deviceKey };
      }
    }

    // 5. Alocar ao primeiro operador disponível que não esteja ocupado por outro ESP32 ativo
    const nextAvailableWithHelmet = employees.findIndex(e => e.assignedHelmetId && !isBoundToAnotherEsp(e));
    if (nextAvailableWithHelmet !== -1) {
      const linkedH = helmets.find(h => h.id === employees[nextAvailableWithHelmet].assignedHelmetId || h.assignedEmployeeId === employees[nextAvailableWithHelmet].id);
      return { empIndex: nextAvailableWithHelmet, helmet: linkedH, deviceKey };
    }

    const nextAvailableIdx = employees.findIndex(e => !isBoundToAnotherEsp(e));
    if (nextAvailableIdx !== -1) {
      const linkedH = helmets.find(h => h.id === employees[nextAvailableIdx].assignedHelmetId || h.assignedEmployeeId === employees[nextAvailableIdx].id);
      return { empIndex: nextAvailableIdx, helmet: linkedH, deviceKey };
    }

    // 6. Se todos os operadores cadastrados já estão ocupados por outros ESP32 transmitindo simultaneamente (+2 ESP32),
    // cria um slot dinâmico dedicado para que este ESP32 tenha sua própria caixa exclusiva sem sobrescrever outro
    const shortTag = (incomingMac ? incomingMac.replace(/:/g, "").slice(-6) : incomingIp.split(".").pop() || `${employees.length + 1}`).toUpperCase();
    const dynamicHelmetId = matchedHelmet?.id || incomingHelmetId || `ESP-${shortTag}`;
    const dynamicHelmetSerial = matchedHelmet?.serialNumber || incomingSerial || `CAP-ESP-${shortTag}`;
    const dynamicEmpId = incomingEmpId || matchedHelmet?.assignedEmployeeId || `ESP-OP-${shortTag}`;
    const newIndex = employees.length;
    employees.push({
      id: dynamicEmpId,
      name: dados.employeeName || matchedHelmet?.assignedEmployeeName || `Operador ESP32 #${newIndex + 1} (${dynamicHelmetSerial})`,
      roleFunction: "Operador Monitorado em Tempo Real (ESP32)",
      department: "Telemetria em Campo",
      status: "ONLINE",
      lat: 0,
      lng: 0,
      lastSeen: now,
      battery: matchedHelmet?.battery ?? 100,
      assignedHelmetId: dynamicHelmetId,
      assignedHelmetSerial: dynamicHelmetSerial
    });

    return { empIndex: newIndex, helmet: matchedHelmet, deviceKey };
  }

  function applyESP32Data(dados: any, clientIp?: string) {
    if (!dados || typeof dados !== "object") return;
    latestESP32Data = dados;
    ultimaAtualizacao = new Date().toISOString();
    signalsReceivedToday++;

    const { empIndex, helmet: matchedHelmet, deviceKey } = resolveTargetEmployeeAndHelmet(dados, clientIp);

    console.log(`\n[ESP32] Pacote #${signalsReceivedToday} (${deviceKey}) recebido em ${ultimaAtualizacao}:`);
    console.log(`  Wifi: ${dados.wifi} | IP: ${dados.ip || clientIp || "N/A"} | MAC: ${dados.macAddress || "N/A"}`);
    console.log(`  Aceleração: ${dados.aceleracaoG}g | Pico: ${dados.picoG}g | Pontuação: ${dados.pontuacao}`);
    console.log(`  Impacto: ${dados.impacto} | GPS Válido: ${dados.gpsValido} (${dados.latitude}, ${dados.longitude})`);

    if (empIndex !== -1) {
      const currentEmp = employees[empIndex];
      const now = Date.now();
      const shortTag = deviceKey.replace(/[^A-Z0-9]/g, "").slice(-6) || "01";
      const resolvedHelmetId = matchedHelmet?.id || currentEmp.assignedHelmetId || (dados.helmetId && dados.helmetId !== "HELM-001" ? dados.helmetId : `ESP-${shortTag}`);
      const resolvedHelmetSerial = matchedHelmet?.serialNumber || currentEmp.assignedHelmetSerial || (dados.serialNumber && dados.serialNumber !== "CAP-2026-ESP01" ? dados.serialNumber : `CAP-ESP-${shortTag}`);

      if (!connectedEspIds.has(deviceKey)) {
        connectedEspIds.add(deviceKey);
        recentActivities.unshift({
          id: `conn-${Date.now()}-${deviceKey}`,
          title: `ESP32 Conectado (${resolvedHelmetId})`,
          description: `Capacete ${resolvedHelmetSerial} vinculado a ${currentEmp.name} online (${dados.ip || clientIp || "Rede Local"})`,
          timestamp: now,
          type: "CONNECT",
          employeeId: currentEmp.id,
          employeeName: currentEmp.name
        });
        if (recentActivities.length > 20) recentActivities.pop();
      }

      // GPS
      let newLat = currentEmp.lat;
      let newLng = currentEmp.lng;
      const latVal = typeof dados.latitude === "number" ? dados.latitude : parseFloat(dados.latitude);
      const lngVal = typeof dados.longitude === "number" ? dados.longitude : parseFloat(dados.longitude);

      if ((dados.gpsValido === true || dados.gpsValido === "true") && !isNaN(latVal) && !isNaN(lngVal) && (latVal !== 0 || lngVal !== 0)) {
        newLat = latVal;
        newLng = lngVal;
      }

      // Detecção de impacto real pelo firmware
      const isImpact = dados.impacto === true || dados.impacto === "true" || (Number(dados.pontuacao) >= 60);

      let newStatus = currentEmp.status;
      if (isImpact) {
        newStatus = "EMERGENCY";
        if (currentEmp.status !== "EMERGENCY") {
          emergenciesCountToday++;
          const impactAccId = `ACC-${Date.now()}`;
          recentActivities.unshift({
            id: `imp-${Date.now()}`,
            title: `Alerta de Impacto (${resolvedHelmetId})`,
            description: `Impacto em ${currentEmp.name} [${resolvedHelmetSerial}]: ${parseFloat(dados.aceleracaoG) || 0}g | Score: ${dados.pontuacao}/100`,
            timestamp: now,
            type: "EMERGENCY",
            employeeId: currentEmp.id,
            employeeName: currentEmp.name
          });
          if (recentActivities.length > 20) recentActivities.pop();

          // Sincroniza evento crítico de acidente no Supabase
          if (supabase) {
            supabase.from("accident_events").insert({
              id: impactAccId,
              timestamp: now,
              employee_id: currentEmp.id,
              employee_name: currentEmp.name,
              aceleracao_g: parseFloat(dados.aceleracaoG) || 0,
              pico_g: parseFloat(dados.picoG) || 0,
              pontuacao: Number(dados.pontuacao) || 0,
              lat: newLat,
              lng: newLng,
              vibracao: dados.vibracao === true || dados.vibracao === "true",
              som: dados.som === true || dados.som === "true",
              acknowledged: false
            }).then(({ error }) => {
              if (error) console.error("[Supabase] Falha ao registrar acidente:", error.message);
              else console.log("[Supabase] Incidente registrado com sucesso no banco de dados!");
            });
          }
        }
      } else if (currentEmp.status !== "EMERGENCY") {
        newStatus = "ONLINE";
      }

      const telemetryData: EmployeeTelemetry = {
        aceleracao: parseFloat(dados.aceleracao) || 0,
        aceleracaoG: parseFloat(dados.aceleracaoG) || 0,
        picoAceleracaoG: parseFloat(dados.picoAceleracaoG) || parseFloat(dados.picoG) || 0,
        picoG: parseFloat(dados.picoG) || 0,
        giroscopioGraus: parseFloat(dados.giroscopioGraus) || 0,
        pontuacao: Number(dados.pontuacao) || 0,
        pontosMPU: Number(dados.pontosMPU) || 0,
        pontosVibracao: Number(dados.pontosVibracao) || 0,
        pontosSom: Number(dados.pontosSom) || 0,
        vibracao: dados.vibracao === true || dados.vibracao === "true",
        som: dados.som === true || dados.som === "true",
        satelites: Number(dados.satelites) || 0,
        altitude: parseFloat(dados.altitude) || 0,
        hdop: parseFloat(dados.hdop) || 0,
        gpsValido: dados.gpsValido === true || dados.gpsValido === "true",
        mapsUrl: dados.mapsUrl || "",
        wifi: dados.wifi || "CONECTADO",
        ip: dados.ip || clientIp || "",
        macAddress: dados.macAddress || matchedHelmet?.macAddress || "",
        helmetId: resolvedHelmetId,
        helmetSerial: resolvedHelmetSerial,
        deviceId: deviceKey
      };

      employees[empIndex] = {
        ...currentEmp,
        lat: newLat,
        lng: newLng,
        status: newStatus,
        lastSeen: now,
        assignedHelmetId: resolvedHelmetId,
        assignedHelmetSerial: resolvedHelmetSerial,
        telemetry: telemetryData
      };

      activeEspDevices.set(deviceKey, {
        data: {
          ...dados,
          employeeId: currentEmp.id,
          employeeName: currentEmp.name,
          helmetId: resolvedHelmetId,
          helmetSerial: resolvedHelmetSerial,
          macAddress: telemetryData.macAddress,
          ip: telemetryData.ip
        },
        updatedAt: ultimaAtualizacao,
        employeeId: currentEmp.id,
        helmetId: resolvedHelmetId
      });

      // Sincroniza posição e status no Supabase a cada 10 pacotes ou em emergência
      if (supabase && (signalsReceivedToday % 10 === 0 || isImpact)) {
        supabase.from("employees").update({
          lat: newLat,
          lng: newLng,
          status: newStatus,
          last_seen: now,
          battery: currentEmp.battery
        }).eq("id", currentEmp.id).then(({ error }) => {
          if (error) console.error("[Supabase] Erro ao atualizar operador:", error.message);
        });
      }

      // Notifica todos os clientes conectados instantaneamente via WebSocket
      broadcastUpdate();
    }
  }

  // ============================================================
  // ROTAS EXCLUSIVAS DA API ESP32 (DADOS REAIS DOS SENSORES - MULTI-DISPOSITIVO)
  // Separadas da API de E-mail Transacional Resend (/api/resend/*)
  // ============================================================
  app.post(["/api/dados", "/api/esp/dados"], (req, res) => {
    applyESP32Data(req.body, req.ip);
    res.status(200).json({
      sucesso: true,
      mensagem: "Dados recebidos com sucesso pelo monitor."
    });
  });

  app.get(["/api/dados", "/api/esp/dados"], (_req, res) => {
    const now = Date.now();
    for (const [k, v] of activeEspDevices.entries()) {
      const updatedMs = new Date(v.updatedAt).getTime();
      if (isNaN(updatedMs) || now - updatedMs > 15000) {
        activeEspDevices.delete(k);
      }
    }
    const devicesList = Array.from(activeEspDevices.values())
      .map(d => d.data)
      .sort((a, b) => String(a.ip || "").localeCompare(String(b.ip || ""), undefined, { numeric: true }));

    if (devicesList.length === 0) {
      return res.status(200).json({
        sucesso: true,
        devices: [],
        activeDevicesCount: 0,
        signalsToday: signalsReceivedToday,
        mensagem: "Nenhum ESP32 transmitindo no momento."
      });
    }
    res.json({
      ...devicesList[devicesList.length - 1],
      devices: devicesList,
      activeDevicesCount: devicesList.length,
      signalsToday: signalsReceivedToday
    });
  });

  app.get("/api/employees", (_req, res) => {
    res.json(employees);
  });

  app.get("/api/status", (_req, res) => {
    res.json({
      api: "online",
      esp32Conectado: latestESP32Data !== null,
      ultimaAtualizacao
    });
  });

  app.get("/api/interfaces", (_req, res) => {
    res.json({
      interfaces: getLocalIpAddresses(),
      port: PORT,
      endpoint: "/api/dados"
    });
  });

  // ============================================================
  // SUPORTE A POLLING ESP32 (MODO BUSCA ATIVA)
  // ============================================================
  let pollingEsp32Ip = process.env.ESP32_IP || "";
  let pollingInterval: NodeJS.Timeout | null = null;

  function startEsp32Polling(targetIp: string) {
    if (pollingInterval) clearInterval(pollingInterval);
    pollingEsp32Ip = targetIp.trim();
    if (!pollingEsp32Ip) return;

    const authUser = process.env.ESP32_AUTH_USER || "Gbxm";
    const authPass = process.env.ESP32_AUTH_PASS || "Gbxm#1853";
    const authHeader = "Basic " + Buffer.from(`${authUser}:${authPass}`).toString("base64");
    console.log(`[ESP32 Polling] Iniciando busca periódica segura em http://${pollingEsp32Ip}/dados...`);

    pollingInterval = setInterval(async () => {
      try {
        const url = `http://${pollingEsp32Ip}/dados`;
        const resp = await fetch(url, {
          headers: { Authorization: authHeader },
          signal: AbortSignal.timeout(2000)
        });
        if (resp.ok) {
          const data = await resp.json();
          applyESP32Data(data, pollingEsp32Ip);
        }
      } catch {
        // Silencioso se o ESP32 estiver offline/desconectado momentaneamente
      }
    }, 2000);
  }

  if (pollingEsp32Ip) {
    startEsp32Polling(pollingEsp32Ip);
  }

  app.post("/api/esp32/polling", (req, res) => {
    const { ip } = req.body;
    if (ip) {
      startEsp32Polling(ip);
      res.json({ sucesso: true, mensagem: `Polling configurado para ${ip}` });
    } else {
      if (pollingInterval) clearInterval(pollingInterval);
      pollingEsp32Ip = "";
      res.json({ sucesso: true, mensagem: "Polling desativado." });
    }
  });

  app.get("/api/esp32/polling", (_req, res) => {
    res.json({
      ativo: Boolean(pollingEsp32Ip),
      ip: pollingEsp32Ip
    });
  });

  // Vite setup
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  // WebSocket logic
  wss.on("connection", (ws) => {
    console.log("Client connected");
    
    // Send initial state with real-time stats and recent activities
    ws.send(JSON.stringify({ 
      type: "INITIAL_STATE", 
      data: employees,
      stats: getSystemStats(),
      activities: recentActivities
    }));

    ws.on("message", (message) => {
      try {
        const parsed = JSON.parse(message.toString());
        if (parsed.type === "IGNORE_EMERGENCY") {
          const empId = parsed.employeeId;
          employees = employees.map(emp => 
            emp.id === empId && emp.status === "EMERGENCY" 
              ? { ...emp, status: "ONLINE", lastSeen: Date.now() } 
              : emp
          );
          recentActivities.unshift({
            id: `ign-${Date.now()}`,
            title: "Emergência Reconhecida",
            description: `Alerta do operador ${empId} desativado manualmente pelo usuário`,
            timestamp: Date.now(),
            type: "INFO",
            employeeId: empId
          });
          if (recentActivities.length > 20) recentActivities.pop();
          broadcastUpdate();
        } else if (parsed.type === "SET_BASE_LOCATION") {
          const { lat, lng } = parsed;
          employees = employees.map((emp) => {
            if (emp.telemetry?.gpsValido || (emp.lat !== 0 && emp.lng !== 0)) {
              return emp;
            }
            return {
              ...emp,
              lat,
              lng,
            };
          });
          broadcastUpdate();
        }
      } catch (e) {
        console.error("Error parsing message", e);
      }
    });

    ws.on("close", () => console.log("Client disconnected"));
  });

  function broadcastUpdate() {
    const updateMsg = JSON.stringify({ 
      type: "UPDATE", 
      data: employees,
      stats: getSystemStats(),
      activities: recentActivities
    });
    wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) {
        client.send(updateMsg);
      }
    });
  }

  // Heartbeat loop: apenas monitora perda de sinal (sem movimentação ou emergência aleatória)
  setInterval(() => {
    let changed = false;
    const now = Date.now();

    employees = employees.map((emp) => {
      const timeSinceLastSeen = now - emp.lastSeen;
      let newStatus = emp.status;

      // Se não estiver em emergência ativa, atualiza status por perda de conexão
      if (emp.status !== "EMERGENCY") {
        if (timeSinceLastSeen > 30000 && emp.status !== "OFFLINE") {
          newStatus = "OFFLINE";
          changed = true;
        } else if (timeSinceLastSeen > 15000 && emp.status !== "UNSTABLE" && emp.status !== "OFFLINE") {
          newStatus = "UNSTABLE";
          changed = true;
        }
      }

      return {
        ...emp,
        status: newStatus
      };
    });

    if (changed) {
      broadcastUpdate();
    }
  }, 3000);

  // Rotina de Housekeeping: limpeza periódica de tokens OTP expirados (a cada 30 minutos)
  runPasswordResetHousekeeping();
  setInterval(runPasswordResetHousekeeping, 30 * 60 * 1000);

  httpServer.listen(PORT, "0.0.0.0", () => {
    const ips = getLocalIpAddresses();
    console.log("\n============================================================");
    console.log("       INDUSTRIAL SAFETY MONITOR - SERVIDOR ATIVO");
    console.log("============================================================");
    console.log(`Porta: ${PORT}`);
    console.log(`Painel Web Local:       http://localhost:${PORT}`);
    if (ips.length > 0) {
      console.log("\nAcesso pelo Navegador na Rede:");
      ips.forEach(ip => {
        console.log(`  - [${ip.name}] http://${ip.address}:${PORT}`);
      });
      console.log("\n-> Configure no ESP32 (ESP_Melhorado.ino):");
      ips.forEach(ip => {
        console.log(`   const char* apiURL = "http://${ip.address}:${PORT}/api/dados";`);
      });
    }
    console.log(`\nStatus da API:          http://localhost:${PORT}/api/status`);
    console.log("============================================================\n");
  });
}

startServer();
