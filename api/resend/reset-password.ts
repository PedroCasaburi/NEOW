/**
 * ============================================================================
 * INDUSTRIAL SAFETY MONITOR - API DEDICADA RESEND: /api/resend/reset-password
 * ============================================================================
 * Serverless Function exclusiva para validação de código OTP e redefinição de senha.
 * Totalmente desacoplada da VITE_API_URL (que é dedicada ao túnel ngrok do ESP32)
 * e 100% autossuficiente para compilação NodeNext/ESM no Vercel.
 * ============================================================================
 */
import type { IncomingMessage, ServerResponse } from "http";
import { createClient } from "@supabase/supabase-js";
import crypto from "crypto";

type VercelRequest = IncomingMessage & { body?: any; query?: Record<string, string | string[]> };
type VercelResponse = ServerResponse & {
  json: (data: any) => void;
  status: (code: number) => VercelResponse;
  end: () => void;
};

const DEFAULT_SUPABASE_URL = "https://bnvamkncugxbmfuacwlb.supabase.co";
const DEFAULT_SUPABASE_ANON_KEY = "sb_publishable_k0gaEkOsxLxS5JBIxHeDtg_fF4fr9gZ";

function cleanEnvValue(val?: string): string {
  return (val || "").replace(/^["']|["']$/g, "").trim();
}

function getSupabaseClient() {
  const url =
    cleanEnvValue(process.env.VITE_SUPABASE_URL) ||
    cleanEnvValue(process.env.SUPABASE_URL) ||
    cleanEnvValue(process.env.NEXT_PUBLIC_SUPABASE_URL) ||
    DEFAULT_SUPABASE_URL;
  const key =
    cleanEnvValue(process.env.SUPABASE_SERVICE_ROLE_KEY) ||
    cleanEnvValue(process.env.VITE_SUPABASE_ANON_KEY) ||
    cleanEnvValue(process.env.SUPABASE_ANON_KEY) ||
    cleanEnvValue(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) ||
    DEFAULT_SUPABASE_ANON_KEY;
  return url && key ? createClient(url, key) : null;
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

const OTP_SALT = process.env.OTP_SALT || "ISM_SAFETY_SALT_2026_SECURE_#";

function hashOtp(code: string, email: string): string {
  return crypto
    .createHash("sha256")
    .update(`${OTP_SALT}:${email.toLowerCase()}:${code}:${OTP_SALT}`)
    .digest("hex");
}

function verifySignedResetToken(resetToken: string, email: string, code: string): { valid: boolean; expired?: boolean } {
  try {
    const decoded = Buffer.from(resetToken, "base64url").toString("utf8");
    const parts = decoded.split("|");
    if (parts.length !== 4) return { valid: false };
    const [tokenEmail, tokenCodeHash, expiresAtStr, tokenSig] = parts;
    const expiresAtMs = Number(expiresAtStr);
    if (!tokenEmail || !tokenCodeHash || isNaN(expiresAtMs) || !tokenSig) return { valid: false };
    if (tokenEmail.toLowerCase() !== email.toLowerCase()) return { valid: false };

    const payload = `${tokenEmail}|${tokenCodeHash}|${expiresAtStr}`;
    const expectedSig = crypto.createHmac("sha256", OTP_SALT).update(payload).digest("hex");
    const sigBufA = Buffer.from(tokenSig, "hex");
    const sigBufB = Buffer.from(expectedSig, "hex");
    if (sigBufA.length !== sigBufB.length || !crypto.timingSafeEqual(sigBufA, sigBufB)) {
      return { valid: false };
    }
    if (Date.now() > expiresAtMs) {
      return { valid: false, expired: true };
    }
    const inputCodeHash = hashOtp(code, email);
    const hashBufA = Buffer.from(tokenCodeHash, "hex");
    const hashBufB = Buffer.from(inputCodeHash, "hex");
    if (hashBufA.length !== hashBufB.length || !crypto.timingSafeEqual(hashBufA, hashBufB)) {
      return { valid: false };
    }
    return { valid: true };
  } catch {
    return { valid: false };
  }
}

function hashPasswordServer(plainText: string): string {
  if (plainText.startsWith("$ism_sha256$")) return plainText;
  const hex = crypto
    .createHash("sha256")
    .update(OTP_SALT + plainText + OTP_SALT)
    .digest("hex");
  return `$ism_sha256$${hex}`;
}

const BLOCK_DURATION_MS = 15 * 60 * 1000;
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();

function extractClientIp(req: VercelRequest): string {
  const candidates = [
    req.headers["x-vercel-forwarded-for"],
    req.headers["cf-connecting-ip"],
    req.headers["x-real-ip"],
    req.headers["x-forwarded-for"],
    req.headers["x-client-ip"],
    req.socket?.remoteAddress
  ];

  for (const raw of candidates) {
    if (!raw) continue;
    const val = Array.isArray(raw) ? raw[0] : String(raw);
    const firstIp = val.split(",")[0].trim().replace(/^::ffff:/, "");
    if (firstIp && firstIp !== "unknown") {
      return firstIp;
    }
  }
  return "0.0.0.0";
}

function buildClientRateKey(req: VercelRequest, targetEmail: string): string {
  const ip = extractClientIp(req);
  const ua = String(req.headers["user-agent"] || "unknown-ua").slice(0, 120);
  const uaHash = crypto.createHash("sha256").update(ua).digest("hex").slice(0, 10);
  return `${ip}:${uaHash}:${targetEmail.toLowerCase()}`;
}

function checkRateLimit(key: string): { blocked: boolean; remainingMinutes: number } {
  const now = Date.now();
  const entry = rateLimitMap.get(key);
  if (!entry || now > entry.resetAt) {
    rateLimitMap.set(key, { count: 1, resetAt: now + BLOCK_DURATION_MS });
    return { blocked: false, remainingMinutes: 15 };
  }
  if (entry.count >= 10) {
    const remainingMinutes = Math.max(1, Math.ceil((entry.resetAt - now) / 60000));
    return { blocked: true, remainingMinutes };
  }
  entry.count++;
  return { blocked: false, remainingMinutes: 15 };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST")
    return res.status(405).json({ success: false, message: "Método não permitido." });

  const clientIp = extractClientIp(req);
  const body = await parseRequestBody(req);
  const { email, code, newPassword, resetToken } = body || {};

  if (!email || !code || !newPassword) {
    return res.status(400).json({
      success: false,
      message: "E-mail, código e nova senha são obrigatórios."
    });
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const rateKey = buildClientRateKey(req, normalizedEmail);
  const rateStatus = checkRateLimit(rateKey);
  if (rateStatus.blocked) {
    return res.status(429).json({
      success: false,
      message: `Muitas tentativas para este dispositivo/conta. Aguarde ${rateStatus.remainingMinutes} minuto(s) (bloqueio de 15 minutos).`
    });
  }
  const cleanCode = String(code).trim();

  if (!/^\d{6}$/.test(cleanCode)) {
    return res.status(400).json({
      success: false,
      message: "O código deve conter exatamente 6 dígitos numéricos."
    });
  }

  if (typeof newPassword !== "string" || newPassword.length < 4) {
    return res.status(400).json({
      success: false,
      message: "A nova senha deve ter ao menos 4 caracteres."
    });
  }

  const supabase = getSupabaseClient();

  try {
    let isValid = false;
    let activeReset: any = null;

    if (supabase) {
      try {
        const { data: resets, error: fetchErr } = await supabase
          .from("password_resets")
          .select("*")
          .eq("email", normalizedEmail)
          .eq("used", false)
          .gt("expires_at", new Date().toISOString())
          .order("created_at", { ascending: false })
          .limit(1);

        if (!fetchErr && resets && resets.length > 0) {
          activeReset = resets[0];
        }
      } catch {}
    }

    if (activeReset) {
      if (activeReset.attempts >= 5) {
        if (supabase) {
          await supabase.from("password_resets").update({ used: true }).eq("id", activeReset.id);
        }
        return res.status(400).json({
          success: false,
          message: "Limite de tentativas excedido. Solicite um novo código."
        });
      }

      const inputHash = hashOtp(cleanCode, normalizedEmail);
      const storedHash = activeReset.code_hash;

      try {
        const bufStored = Buffer.from(storedHash, "hex");
        const bufInput = Buffer.from(inputHash, "hex");
        isValid = bufStored.length === bufInput.length && crypto.timingSafeEqual(bufStored, bufInput);
      } catch {
        isValid = false;
      }

      if (!isValid && supabase) {
        const nextAttempts = (activeReset.attempts || 0) + 1;
        await supabase
          .from("password_resets")
          .update({ attempts: nextAttempts, used: nextAttempts >= 5 })
          .eq("id", activeReset.id);
      } else if (isValid && supabase) {
        await supabase.from("password_resets").update({ used: true }).eq("id", activeReset.id);
      }
    }

    if (!isValid && typeof resetToken === "string" && resetToken.trim() !== "") {
      const tokenCheck = verifySignedResetToken(resetToken.trim(), normalizedEmail, cleanCode);
      if (tokenCheck.expired) {
        return res.status(400).json({
          success: false,
          message: "Código expirado. Solicite um novo código de verificação."
        });
      }
      isValid = tokenCheck.valid;
    }

    if (!isValid) {
      return res.status(400).json({
        success: false,
        message: "Código de verificação incorreto ou expirado. Verifique os 6 dígitos enviados ao seu e-mail."
      });
    }

    const hashedPassword = hashPasswordServer(newPassword);
    const nowIso = new Date().toISOString();

    if (supabase) {
      try {
        const { data: dbUsers } = await supabase
          .from("users")
          .select("id, email, token_version");

        const matchedUsers = (dbUsers || []).filter(
          (u) => (u.email || "").trim().toLowerCase() === normalizedEmail
        );

        for (const u of matchedUsers) {
          const currentTokenVersion = u.token_version || 1;
          await supabase
            .from("users")
            .update({
              password: hashedPassword,
              token_version: currentTokenVersion + 1,
              last_password_change: nowIso
            })
            .eq("id", u.id);
        }
      } catch {}

      try {
        await supabase.from("security_audit_logs").insert({
          timestamp: Date.now(),
          action: "PASSWORD_RESET",
          actor_username: normalizedEmail,
          target: normalizedEmail,
          details: "Senha redefinida com sucesso via OTP Vercel Serverless",
          ip: clientIp
        });
      } catch {}
    }

    return res.status(200).json({
      success: true,
      message: "Senha redefinida com sucesso! Você já pode realizar o login com suas novas credenciais."
    });
  } catch (err: any) {
    console.error("[resend/reset-password] Erro interno:", err);
    return res.status(500).json({
      success: false,
      message: "Erro interno ao processar a redefinição de senha."
    });
  }
}
