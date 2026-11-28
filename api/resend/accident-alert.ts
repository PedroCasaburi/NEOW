/**
 * ============================================================================
 * INDUSTRIAL SAFETY MONITOR - SERVERLESS FUNCTION: /api/resend/accident-alert
 * ============================================================================
 * Dispara notificação crítica de acidente por e-mail via Resend
 * utilizando o domínio oficial verificado: mail.institutoicode.com.br.
 * Totalmente isolada da VITE_API_URL (túnel ngrok do ESP32).
 * ============================================================================
 */
import type { IncomingMessage, ServerResponse } from "http";
import { createClient } from "@supabase/supabase-js";
import { Resend } from "resend";

type VercelRequest = IncomingMessage & { body?: any; query?: Record<string, string | string[]> };
type VercelResponse = ServerResponse & {
  json: (data: any) => void;
  status: (code: number) => VercelResponse;
  end: () => void;
};

const DEFAULT_SUPABASE_URL = "https://bnvamkncugxbmfuacwlb.supabase.co";
const DEFAULT_SUPABASE_ANON_KEY = "sb_publishable_k0gaEkOsxLxS5JBIxHeDtg_fF4fr9gZ";
const OFFICIAL_FROM_EMAIL = "Industrial Safety Monitor <suporte@mail.institutoicode.com.br>";

function cleanEnvValue(val?: string): string {
  return (val || "").replace(/^["']|["']$/g, "").trim();
}

function getSupabaseClient() {
  const url =
    cleanEnvValue(process.env.VITE_SUPABASE_URL) ||
    cleanEnvValue(process.env.SUPABASE_URL) ||
    DEFAULT_SUPABASE_URL;
  const key =
    cleanEnvValue(process.env.SUPABASE_SERVICE_ROLE_KEY) ||
    cleanEnvValue(process.env.VITE_SUPABASE_ANON_KEY) ||
    cleanEnvValue(process.env.SUPABASE_ANON_KEY) ||
    DEFAULT_SUPABASE_ANON_KEY;
  return url && key ? createClient(url, key) : null;
}

function getResendClient(): { client: Resend | null; fromEmail: string } {
  const apiKey =
    cleanEnvValue(process.env.RESEND_API_KEY) ||
    cleanEnvValue(process.env.VITE_RESEND_API_KEY);
  const envFrom = cleanEnvValue(process.env.RESEND_FROM_EMAIL);
  const fromEmail =
    envFrom && envFrom.includes("@mail.institutoicode.com.br")
      ? envFrom
      : OFFICIAL_FROM_EMAIL;
  return {
    client: apiKey ? new Resend(apiKey) : null,
    fromEmail
  };
}

async function parseRequestBody(req: VercelRequest): Promise<any> {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string" && req.body.trim() !== "") {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

function buildAccidentEmailHtml(acc: any): string {
  const parsedTime = Number(acc.timestamp);
  const dateStr = !isNaN(parsedTime) && parsedTime > 0
    ? new Date(parsedTime).toLocaleString("pt-BR")
    : String(acc.timestamp || new Date().toLocaleString("pt-BR"));
  const score = Number(acc.pontuacao) || 100;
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
      <table width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#18181b;border:2px solid #ef4444;border-radius:16px;overflow:hidden;box-shadow:0 20px 30px rgba(239,68,68,0.25);">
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
                ${acc.emergencyContact ? `<tr><td style="padding:4px 0;color:#a1a1aa;">Contato Emergência:</td><td style="padding:4px 0;color:#fca5a5;font-weight:700;">${acc.emergencyContact}</td></tr>` : ""}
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
        <tr>
          <td style="background-color:#121215;border-top:1px solid rgba(255,255,255,0.06);padding:16px 28px;text-align:center;">
            <p style="color:#71717a;font-size:11px;margin:0;text-transform:uppercase;letter-spacing:1px;">
              © 2026 Industrial Safety Monitor • Conformidade NR-06 & NR-12 • Resend Transactional Alert
            </p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") {
    return res.status(405).json({ success: false, message: "Método não permitido." });
  }

  const body = await parseRequestBody(req);
  const { accident, recipients } = body || {};

  if (!accident || typeof accident !== "object") {
    return res.status(400).json({ success: false, message: "Dados do acidente são obrigatórios." });
  }

  const supabase = getSupabaseClient();
  const { client: resend, fromEmail } = getResendClient();

  try {
    const emailSet = new Set<string>();
    const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

    if (Array.isArray(recipients)) {
      for (const r of recipients) {
        const clean = String(r || "").trim().toLowerCase();
        if (emailRegex.test(clean) && !clean.endsWith("@industrial.com")) {
          emailSet.add(clean);
        }
      }
    }

    // SEMPRE busca e inclui todos os e-mails reais dos Administradores ativos (MASTER e COMPANY_ADMIN) cadastrados no Supabase
    if (supabase) {
      try {
        const { data: dbUsers } = await supabase
          .from("users")
          .select("email, role, active");
        if (Array.isArray(dbUsers)) {
          for (const u of dbUsers) {
            const clean = String(u.email || "").trim().toLowerCase();
            if (
              u.active !== false &&
              (u.role === "MASTER" || u.role === "COMPANY_ADMIN") &&
              emailRegex.test(clean) &&
              !clean.endsWith("@industrial.com")
            ) {
              emailSet.add(clean);
            }
          }
        }
      } catch {}
    }

    const toList = Array.from(emailSet);
    if (toList.length === 0) {
      return res.status(200).json({
        success: true,
        emailSent: false,
        message: "Ocorrência registrada. Nenhum e-mail destinatário externo informado para notificação."
      });
    }

    if (!resend) {
      return res.status(502).json({
        success: false,
        emailSent: false,
        message: "Chave RESEND_API_KEY não configurada no servidor."
      });
    }

    const score = Number(accident.pontuacao) || 100;
    const sendResult = await resend.emails.send({
      from: fromEmail,
      to: toList,
      subject: `🚨 [ALERTA DE ACIDENTE ${score}/100] Operador ${accident.employeeName || accident.employeeId} - Industrial Safety Monitor`,
      html: buildAccidentEmailHtml(accident)
    });

    if (sendResult.error) {
      return res.status(502).json({
        success: false,
        emailSent: false,
        message: `Erro Resend: ${sendResult.error.message || JSON.stringify(sendResult.error)}`
      });
    }

    return res.status(200).json({
      success: true,
      emailSent: true,
      recipients: toList,
      id: sendResult.data?.id,
      message: `Alerta de acidente enviado por e-mail para ${toList.join(", ")}!`
    });
  } catch (err: any) {
    console.error("[accident-alert] Erro ao enviar alerta por e-mail:", err);
    return res.status(500).json({
      success: false,
      emailSent: false,
      message: err?.message || "Erro interno ao enviar e-mail de alerta."
    });
  }
}
