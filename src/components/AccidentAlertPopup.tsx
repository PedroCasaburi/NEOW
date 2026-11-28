import React, { useState, useEffect } from "react";
import {
  AlertTriangle,
  Volume2,
  VolumeX,
  CheckCircle2,
  MapPin,
  Mail,
  HardHat,
  User,
  Gauge,
  Zap,
  Radio,
  Clock,
  Phone,
  History,
  X,
  Send,
  Loader2,
  ExternalLink
} from "lucide-react";
import { AccidentEvent } from "../types";
import { motion, AnimatePresence } from "motion/react";

interface AccidentAlertPopupProps {
  accident: AccidentEvent | null;
  isSirenMuted: boolean;
  defaultRecipientEmail?: string;
  emailStatus?: { sending: boolean; sent: boolean; message: string };
  onToggleMuteSiren: () => void;
  onAcknowledge: (accident: AccidentEvent) => void;
  onDismissPopup: () => void;
  onNavigateToMap: (employeeId: string) => void;
  onOpenIncidentHistory: () => void;
  onSendEmailAlert: (accident: AccidentEvent, customEmail?: string) => Promise<void>;
}

export default function AccidentAlertPopup({
  accident,
  isSirenMuted,
  defaultRecipientEmail = "",
  emailStatus,
  onToggleMuteSiren,
  onAcknowledge,
  onDismissPopup,
  onNavigateToMap,
  onOpenIncidentHistory,
  onSendEmailAlert
}: AccidentAlertPopupProps) {
  const [customEmail, setCustomEmail] = useState(defaultRecipientEmail);
  const [showEmailInput, setShowEmailInput] = useState(false);

  useEffect(() => {
    if (defaultRecipientEmail && !customEmail) {
      setCustomEmail(defaultRecipientEmail);
    }
  }, [defaultRecipientEmail]);

  if (!accident) return null;

  const parsedTs = Number(accident.timestamp);
  const validDate = !isNaN(parsedTs) && parsedTs > 0 ? new Date(parsedTs) : new Date();
  const formattedTime = !isNaN(parsedTs) && parsedTs > 0
    ? validDate.toLocaleTimeString("pt-BR", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit"
      })
    : String(accident.timestamp || validDate.toLocaleString("pt-BR"));
  const formattedDate = !isNaN(parsedTs) && parsedTs > 0
    ? validDate.toLocaleDateString("pt-BR")
    : "";
  const isMaxScale = accident.pontuacao >= 100;

  return (
    <AnimatePresence>
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="accident-popup-title"
        className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/85 backdrop-blur-md overflow-y-auto"
      >
        {/* Borda externa vermelha pulsante de emergência */}
        <div className="fixed inset-0 pointer-events-none border-[6px] border-red-600/80 animate-pulse" />

        <motion.div
          initial={{ opacity: 0, scale: 0.9, y: 20 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.9, y: 20 }}
          className="relative w-full max-w-2xl bg-zinc-950 border-2 border-red-500 rounded-2xl shadow-[0_0_60px_rgba(239,68,68,0.45)] overflow-hidden text-white font-sans my-6"
        >
          {/* Cabeçalho de Emergência Crítica */}
          <div className="p-6 bg-gradient-to-r from-red-950 via-red-900/90 to-red-950 border-b border-red-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <div className="w-14 h-14 rounded-2xl bg-red-500/20 border-2 border-red-400 flex items-center justify-center shrink-0 animate-bounce">
                <AlertTriangle className="w-8 h-8 text-red-300" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-widest bg-red-500 text-white">
                    🚨 Alerta de Acidente em Tempo Real
                  </span>
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-black/40 text-red-200 border border-red-400/30">
                    Protocolo: {accident.id}
                  </span>
                </div>
                <h2 id="accident-popup-title" className="text-xl sm:text-2xl font-extrabold text-white mt-1 tracking-tight">
                  {isMaxScale
                    ? "IMPACTO CRÍTICO MÁXIMO DETECTADO (100/100)!"
                    : `IMPACTO ACIDENTAL DETECTADO (${accident.pontuacao}/100)!`}
                </h2>
                <p className="text-xs text-red-200 flex items-center gap-1.5 mt-0.5 font-mono">
                  <Clock className="w-3.5 h-3.5" />
                  Registrado {formattedDate ? `em ${formattedDate} às ` : "em "}<strong>{formattedTime}</strong>
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
              <button
                onClick={onToggleMuteSiren}
                className={`px-3 py-2 rounded-xl text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 border transition-all cursor-pointer ${
                  isSirenMuted
                    ? "bg-zinc-900/80 text-zinc-300 border-white/15 hover:bg-zinc-800"
                    : "bg-amber-500 text-black border-amber-300 animate-pulse hover:bg-amber-400"
                }`}
                title={isSirenMuted ? "Reativar alarme sonoro" : "Silenciar alarme sonoro"}
              >
                {isSirenMuted ? (
                  <>
                    <VolumeX className="w-4 h-4" />
                    <span>Som Mudo</span>
                  </>
                ) : (
                  <>
                    <Volume2 className="w-4 h-4" />
                    <span>Silenciar Sirene</span>
                  </>
                )}
              </button>

              <button
                onClick={onDismissPopup}
                className="p-2 rounded-xl bg-black/40 hover:bg-black/70 text-red-200 hover:text-white border border-red-400/30 transition-colors cursor-pointer"
                title="Minimizar Pop-up (mantém no histórico)"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Corpo do Pop-up */}
          <div className="p-6 space-y-5">
            {/* Barra de Escala de Severidade 0 - 100 */}
            <div className="bg-zinc-900/90 border border-red-500/30 rounded-xl p-4">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-bold uppercase tracking-wider text-red-400 flex items-center gap-1.5">
                  <Zap className="w-4 h-4" />
                  Escala de Severidade do Impacto (Fusão Multissensorial)
                </span>
                <span className="text-2xl font-extrabold font-mono text-red-400">
                  {accident.pontuacao}<span className="text-sm text-zinc-400">/100</span>
                </span>
              </div>
              <div className="w-full h-3 bg-zinc-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-amber-500 via-red-500 to-red-600 transition-all duration-300"
                  style={{ width: `${Math.min(100, Math.max(10, accident.pontuacao))}%` }}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between text-[11px] text-zinc-400 mt-2 font-mono">
                <span>Limite de Acidente: 60/100</span>
                {accident.pontosMPU !== undefined && (
                  <span>
                    MPU6050: {accident.pontosMPU} pts • SW-420: {accident.pontosVibracao ?? (accident.vibracao ? 20 : 0)} pts • FC-04: {accident.pontosSom ?? (accident.som ? 10 : 0)} pts
                  </span>
                )}
                <span className="text-red-400 font-bold">
                  {accident.pontuacao >= 100 ? "ESCALA 100 ATINGIDA (CRÍTICO)" : "ACIDENTE CONFIRMADO"}
                </span>
              </div>
            </div>

            {/* Identificação 1:1 do Operador e do Capacete / IP do ESP32 */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-zinc-900/70 border border-white/10 rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-widest text-blue-400 flex items-center gap-1.5">
                    <User className="w-3.5 h-3.5" />
                    Operador Acidentado (1:1)
                  </span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-blue-500/10 text-blue-300 border border-blue-500/20">
                    ID: {accident.employeeId}
                  </span>
                </div>
                <p className="text-base font-bold text-white">{accident.employeeName}</p>
                <div className="text-xs text-zinc-400 space-y-1">
                  <div>Setor: <strong className="text-zinc-200">{accident.department || "Operação em Campo"}</strong></div>
                  <div>Função: <strong className="text-zinc-200">{accident.roleFunction || "Operador Monitorado"}</strong></div>
                  {accident.emergencyContact && (
                    <div className="flex items-center gap-1.5 text-red-300 pt-1">
                      <Phone className="w-3.5 h-3.5 shrink-0" />
                      <span>Emergência: <strong>{accident.emergencyContact}</strong></span>
                    </div>
                  )}
                </div>
              </div>

              <div className="bg-zinc-900/70 border border-white/10 rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-widest text-yellow-400 flex items-center gap-1.5">
                    <HardHat className="w-3.5 h-3.5" />
                    Capacete & Origem ESP32 (1:1)
                  </span>
                  <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-yellow-500/10 text-yellow-300 border border-yellow-500/20">
                    IP: {accident.ip || "Ativo"}
                  </span>
                </div>
                <p className="text-base font-bold text-yellow-400 font-mono">
                  {accident.helmetId || "ESP32"} {accident.helmetSerial ? `(${accident.helmetSerial})` : ""}
                </p>
                <div className="text-xs text-zinc-400 space-y-1 font-mono">
                  <div>IP do ESP32: <strong className="text-zinc-200">{accident.ip || "Rede Local / Gateway"}</strong></div>
                  <div>MAC Físico: <strong className="text-zinc-200">{accident.macAddress || "Automático"}</strong></div>
                  <div>Coordenadas: <strong className="text-zinc-200">{accident.lat.toFixed(5)}, {accident.lng.toFixed(5)}</strong></div>
                </div>
              </div>
            </div>

            {/* Grid de Todas as Métricas dos Sensores no Momento do Acidente */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="bg-zinc-900/80 p-3.5 rounded-xl border border-white/10">
                <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider block">Força G Impacto</span>
                <div className="text-xl font-extrabold text-white font-mono mt-1">
                  {accident.aceleracaoG.toFixed(2)} <span className="text-xs text-yellow-500">G</span>
                </div>
                <span className="text-[10px] text-zinc-500 font-mono">MPU6050</span>
              </div>

              <div className="bg-zinc-900/80 p-3.5 rounded-xl border border-white/10">
                <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider block">Pico Máximo G</span>
                <div className="text-xl font-extrabold text-red-400 font-mono mt-1">
                  {accident.picoG.toFixed(2)} <span className="text-xs text-red-300">G</span>
                </div>
                <span className="text-[10px] text-zinc-500 font-mono">Pico Registrado</span>
              </div>

              <div className="bg-zinc-900/80 p-3.5 rounded-xl border border-white/10">
                <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider block">Vibração (SW-420)</span>
                <div className={`text-sm font-extrabold uppercase mt-2 ${accident.vibracao ? "text-red-400" : "text-zinc-400"}`}>
                  {accident.vibracao ? "DETECTADA" : "NÃO DETECTADA"}
                </div>
                <span className="text-[10px] text-zinc-500 font-mono">Choque Mecânico</span>
              </div>

              <div className="bg-zinc-900/80 p-3.5 rounded-xl border border-white/10">
                <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider block">Acústico (FC-04)</span>
                <div className={`text-sm font-extrabold uppercase mt-2 ${accident.som ? "text-blue-400" : "text-zinc-400"}`}>
                  {accident.som ? "SOM DE COLISÃO" : "NORMAL"}
                </div>
                <span className="text-[10px] text-zinc-500 font-mono">Impacto Sonoro</span>
              </div>
            </div>

            {/* Barra de Notificação por E-mail aos Administradores (Resend) */}
            <div className="bg-zinc-900/90 border border-white/10 rounded-xl p-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Mail className="w-4 h-4 text-yellow-500 shrink-0" />
                  <div className="text-xs">
                    <span className="font-bold text-zinc-200 block">
                      Notificação aos Administradores (Industrial Safety Monitor &lt;suporte@mail.institutoicode.com.br&gt;)
                    </span>
                    <span className="text-[11px] text-zinc-400">
                      {emailStatus?.sending
                        ? "Disparando laudo HTML completo do acidente para os Administradores via Resend..."
                        : emailStatus?.message || "Todos os Administradores ativos são notificados automaticamente (ou adicione um e-mail extra)."}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={emailStatus?.sending}
                    onClick={() => onSendEmailAlert(accident)}
                    className="px-3 py-1.5 rounded-lg bg-yellow-500 hover:bg-yellow-400 disabled:opacity-50 text-black text-[11px] font-bold uppercase tracking-wider transition-colors cursor-pointer"
                  >
                    Notificar Admins Agora
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowEmailInput(!showEmailInput)}
                    className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-yellow-400 text-[11px] font-bold uppercase tracking-wider border border-yellow-500/30 transition-colors cursor-pointer"
                  >
                    {showEmailInput ? "Ocultar E-mail" : "+ E-mail Extra"}
                  </button>
                </div>
              </div>

              {showEmailInput && (
                <div className="mt-3 pt-3 border-t border-white/10 flex flex-col sm:flex-row gap-2">
                  <input
                    type="email"
                    value={customEmail}
                    onChange={(e) => setCustomEmail(e.target.value)}
                    placeholder="Digite o e-mail para receber o laudo deste acidente..."
                    className="flex-1 px-3 py-2 bg-zinc-950 border border-white/15 rounded-xl text-xs text-white focus:outline-none focus:border-yellow-500"
                  />
                  <button
                    type="button"
                    disabled={emailStatus?.sending || !customEmail.trim()}
                    onClick={() => onSendEmailAlert(accident, customEmail.trim())}
                    className="px-4 py-2 rounded-xl bg-yellow-500 hover:bg-yellow-400 disabled:opacity-50 text-black text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    {emailStatus?.sending ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Enviando...</span>
                      </>
                    ) : (
                      <>
                        <Send className="w-3.5 h-3.5" />
                        <span>Disparar Alerta Resend</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>

            {/* Botões de Ação Imediata */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/10">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => onNavigateToMap(accident.employeeId)}
                  className="px-4 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 border border-white/10 transition-all cursor-pointer"
                >
                  <MapPin className="w-4 h-4 text-yellow-500" />
                  <span>Ver Operador no Mapa</span>
                </button>

                <button
                  type="button"
                  onClick={onOpenIncidentHistory}
                  className="px-4 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 border border-white/10 transition-all cursor-pointer"
                >
                  <History className="w-4 h-4 text-yellow-500" />
                  <span>Abrir Aba de Ocorrências</span>
                </button>

                <a
                  href={`https://www.google.com/maps?q=${accident.lat},${accident.lng}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3.5 py-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-300 text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 border border-white/10 transition-all"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-yellow-500" />
                  <span>Google Maps</span>
                </a>
              </div>

              <button
                type="button"
                onClick={() => onAcknowledge(accident)}
                className="w-full sm:w-auto px-6 py-3 rounded-xl bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-400 hover:to-emerald-500 text-black font-extrabold text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-green-950/50 transition-all cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>Reconhecer Acidente & Parar Alarme</span>
              </button>
            </div>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
