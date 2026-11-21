/**
 * ============================================================================
 * INDUSTRIAL SAFETY MONITOR - API DEDICADA RESEND: /api/resend/reset-password
 * ============================================================================
 * Serverless Function exclusiva para validação de código OTP e redefinição de senha.
 * Totalmente desacoplada da VITE_API_URL (que é dedicada ao túnel ngrok do ESP32).
 * ============================================================================
 */
import resetPasswordHandler from "../auth/reset-password";

export default resetPasswordHandler;
