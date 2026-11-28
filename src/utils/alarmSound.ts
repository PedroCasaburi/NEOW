/**
 * ============================================================================
 * INDUSTRIAL SAFETY MONITOR — GERADOR DE ALARME SONORO (WEB AUDIO API)
 * ============================================================================
 * Sintetiza sirene industrial de emergência em tempo real diretamente no navegador
 * (sem depender de arquivos MP3 externos) e dispara Web Notification nativa
 * quando um acidente é detectado pelo capacete ESP32 (escala 0 a 100).
 * ============================================================================
 */
import { AccidentEvent } from "../types";

let audioCtx: AudioContext | null = null;
let sirenInterval: ReturnType<typeof setInterval> | null = null;
let isSirenPlaying = false;
let isMutedByUser = false;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextClass) return null;
    if (!audioCtx || audioCtx.state === "closed") {
      audioCtx = new AudioContextClass();
    }
    if (audioCtx.state === "suspended") {
      void audioCtx.resume();
    }
    return audioCtx;
  } catch {
    return null;
  }
}

/**
 * Toca um pulso duplo de sirene industrial de alta prioridade (880 Hz -> 660 Hz).
 */
function playSirenCycle() {
  if (isMutedByUser) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "sawtooth";
    // Modulação de frequência de sirene de emergência industrial
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.linearRampToValueAtTime(1180, now + 0.28);
    osc.frequency.setValueAtTime(660, now + 0.3);
    osc.frequency.linearRampToValueAtTime(980, now + 0.58);

    gain.gain.setValueAtTime(0.01, now);
    gain.gain.exponentialRampToValueAtTime(0.22, now + 0.04);
    gain.gain.setValueAtTime(0.22, now + 0.54);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.62);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + 0.64);
  } catch {
    // Ignora caso o navegador ainda bloqueie autoplay antes do primeiro clique
  }
}

/**
 * Inicia a sirene sonora contínua de acidente enquanto o Pop-up estiver ativo.
 */
export function startAccidentSiren(): void {
  isMutedByUser = false;
  if (isSirenPlaying) return;
  isSirenPlaying = true;

  playSirenCycle();
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
    try {
      navigator.vibrate([300, 120, 300, 120, 500]);
    } catch {}
  }

  if (sirenInterval) clearInterval(sirenInterval);
  sirenInterval = setInterval(() => {
    if (!isSirenPlaying || isMutedByUser) return;
    playSirenCycle();
  }, 850);
}

/**
 * Silencia e interrompe imediatamente a sirene sonora de acidente.
 */
export function stopAccidentSiren(): void {
  isSirenPlaying = false;
  isMutedByUser = true;
  if (sirenInterval) {
    clearInterval(sirenInterval);
    sirenInterval = null;
  }
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
    try {
      navigator.vibrate(0);
    } catch {}
  }
}

export function isAccidentSirenActive(): boolean {
  return isSirenPlaying && !isMutedByUser;
}

/**
 * Dispara notificação nativa do sistema operacional / navegador se permitido.
 */
export function triggerBrowserAccidentNotification(accident: AccidentEvent): void {
  if (typeof window === "undefined" || !("Notification" in window)) return;

  const fire = () => {
    try {
      new Notification(`🚨 ACIDENTE DETECTADO (${accident.pontuacao}/100) — ${accident.employeeName}`, {
        body: `Capacete: ${accident.helmetId || "ESP32"} (IP: ${accident.ip || "Ativo"}) | Força G: ${accident.aceleracaoG.toFixed(2)}G (Pico: ${accident.picoG.toFixed(2)}G)`,
        tag: `ism-accident-${accident.id}`,
        requireInteraction: true
      });
    } catch {}
  };

  if (Notification.permission === "granted") {
    fire();
  } else if (Notification.permission !== "denied") {
    Notification.requestPermission().then((perm) => {
      if (perm === "granted") fire();
    }).catch(() => {});
  }
}
