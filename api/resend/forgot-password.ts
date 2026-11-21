/**
 * ============================================================================
 * INDUSTRIAL SAFETY MONITOR - API DEDICADA RESEND: /api/resend/forgot-password
 * ============================================================================
 * Serverless Function exclusiva para envio de e-mail transacional OTP via Resend
 * utilizando o domínio verificado mail.institutoicode.com.br.
 * Totalmente desacoplada da VITE_API_URL (que é dedicada ao túnel ngrok do ESP32).
 * ============================================================================
 */
import forgotPasswordHandler from "../auth/forgot-password";

export default forgotPasswordHandler;
