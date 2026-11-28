/**
 * ============================================================================
 * INDUSTRIAL SAFETY MONITOR — ARQUITETURA DE DUPLA API DESACOPLADA (DUAL-API)
 * ============================================================================
 * Separação estrita entre os dois canais de comunicação da aplicação:
 *
 * 1. API DE TELEMETRIA IoT / ESP32 (VITE_API_URL / VITE_ESP_API_URL):
 *    - Dedicada EXCLUSIVAMENTE ao túnel ngrok / gateway local do ESP32.
 *    - Rotas consumidas: GET /api/dados, GET /api/stats e WebSocket de sensores.
 *    - NUNCA é utilizada para envio de e-mails do Resend ou recuperação de senha.
 *
 * 2. API DE E-MAIL TRANSACIONAL RESEND & AUTENTICAÇÃO (VITE_RESEND_API_URL):
 *    - Dedicada EXCLUSIVAMENTE ao envio de e-mails OTP via Resend
 *      (domínio verificado: suporte@mail.institutoicode.com.br).
 *    - No Vercel, permanece vazia ("") por padrão para acionar diretamente
 *      as Serverless Functions nativas do próprio deploy (/api/resend/* e /api/auth/*),
 *      sem qualquer conflito mesmo quando VITE_API_URL contém o link do ngrok.
 * ============================================================================
 */

const rawEnv = (import.meta as any).env || {};

function cleanUrl(value?: string): string {
  return (value || "").replace(/^["']|["']$/g, "").trim().replace(/\/$/, "");
}

/**
 * Retorna a URL base dedicada EXCLUSIVAMENTE à comunicação com o ESP32 (túnel ngrok).
 * Configurada via `VITE_API_URL` (ou `VITE_ESP_API_URL`).
 */
export function getEspApiBaseUrl(): string {
  return cleanUrl(rawEnv.VITE_ESP_API_URL) || cleanUrl(rawEnv.VITE_API_URL);
}

/**
 * Constrói a URL de WebSocket dedicada ao gateway/túnel ngrok do ESP32.
 */
export function getEspWebSocketUrl(): string {
  const espBase = getEspApiBaseUrl();
  if (espBase) {
    const baseWs = espBase.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
    return baseWs.includes("ngrok")
      ? `${baseWs}?ngrok-skip-browser-warning=true`
      : baseWs;
  }
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const host = window.location.host;
  return `${protocol}//${host}`;
}

/**
 * Retorna a URL base dedicada EXCLUSIVAMENTE à API do Resend / Autenticação.
 * IMPORTANTE: Ignora totalmente `VITE_API_URL` (que pertence ao ngrok do ESP32).
 * Se `VITE_RESEND_API_URL` estiver vazia (padrão no Vercel), retorna `""` para
 * usar as Serverless Functions nativas da própria hospedagem Vercel.
 */
export function getResendApiBaseUrl(): string {
  const dedicatedResendUrl = cleanUrl(rawEnv.VITE_RESEND_API_URL) || cleanUrl(rawEnv.VITE_AUTH_API_URL);
  // Proteção extra: jamais permitir que um link de túnel ngrok do ESP32 seja usado para o Resend
  if (dedicatedResendUrl && dedicatedResendUrl.includes("ngrok")) {
    return "";
  }
  return dedicatedResendUrl;
}

/**
 * Retorna a lista ordenada de endpoints exclusivos para disparo de OTP via Resend.
 * Nunca inclui `VITE_API_URL` (ngrok do ESP32).
 */
export function getResendForgotPasswordEndpoints(): string[] {
  const base = getResendApiBaseUrl();
  const endpoints = [
    "/api/resend/forgot-password",
    "/api/auth/forgot-password"
  ];
  if (base) {
    return [
      `${base}/api/resend/forgot-password`,
      `${base}/api/auth/forgot-password`,
      ...endpoints
    ];
  }
  return endpoints;
}

/**
 * Retorna a lista ordenada de endpoints exclusivos para validação de OTP e troca de senha.
 * Nunca inclui `VITE_API_URL` (ngrok do ESP32).
 */
export function getResendResetPasswordEndpoints(): string[] {
  const base = getResendApiBaseUrl();
  const endpoints = [
    "/api/resend/reset-password",
    "/api/auth/reset-password"
  ];
  if (base) {
    return [
      `${base}/api/resend/reset-password`,
      `${base}/api/auth/reset-password`,
      ...endpoints
    ];
  }
  return endpoints;
}

/**
 * Retorna a lista ordenada de endpoints exclusivos para disparo de alerta de acidente via Resend.
 * Nunca inclui `VITE_API_URL` (ngrok do ESP32).
 */
export function getResendAccidentAlertEndpoints(): string[] {
  const base = getResendApiBaseUrl();
  const endpoints = ["/api/resend/accident-alert"];
  if (base) {
    return [`${base}/api/resend/accident-alert`, ...endpoints];
  }
  return endpoints;
}
