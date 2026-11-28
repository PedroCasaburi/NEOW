import { useEffect, useState, useRef, useCallback } from "react";
import { Employee, Helmet, WebSocketMessage, SystemStats, RecentActivity, UserProfile, UserRole, AccidentEvent } from "./types";
import Sidebar from "./components/Sidebar";
import Map from "./components/Map";
import VideoPlayer from "./components/VideoPlayer";
import Login from "./components/Login";
import Register from "./components/Register";
import Dashboard from "./components/Dashboard";
import HelmetManagementModal from "./components/HelmetManagementModal";
import EmployeeManagementModal from "./components/EmployeeManagementModal";
import UserManagementModal from "./components/UserManagementModal";
import SafetyAnalyticsModal from "./components/SafetyAnalyticsModal";
import CookieConsentBanner from "./components/CookieConsentBanner";
import PrivacyPolicyModal from "./components/PrivacyPolicyModal";
import ForgotPasswordModal from "./components/ForgotPasswordModal";
import AccidentAlertPopup from "./components/AccidentAlertPopup";
import {
  startAccidentSiren,
  stopAccidentSiren,
  triggerBrowserAccidentNotification
} from "./utils/alarmSound";
import {
  dataService,
  SESSION_STORAGE_KEY,
  SESSION_IDLE_TIMEOUT_MS,
  SESSION_WARNING_BEFORE_MS
} from "./services/dataService";
import {
  getEspApiBaseUrl,
  getEspWebSocketUrl,
  getResendApiBaseUrl
} from "./services/apiConfig";
import { Bell, ArrowLeft, Users as UsersIcon, ShieldAlert, Clock, RefreshCw } from "lucide-react";

function cn(...inputs: any[]) {
  return inputs.filter(Boolean).join(" ");
}

export default function App() {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [helmets, setHelmets] = useState<Helmet[]>([]);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string | null>(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isRestoringSession, setIsRestoringSession] = useState(true);
  const [authView, setAuthView] = useState<"LOGIN" | "REGISTER">("LOGIN");
  const [username, setUsername] = useState("");
  const [userRole, setUserRole] = useState<UserRole>("VIEWER");
  const [view, setView] = useState<"HOME" | "MAP">("HOME");
  const [loginError, setLoginError] = useState("");
  const [loginSuccessMessage, setLoginSuccessMessage] = useState("");
  const [userLocation, setUserLocation] = useState<[number, number] | null>(null);

  // Estado de monitoramento de inatividade da sessão (em segundos restantes quando em alerta)
  const [sessionRemainingSec, setSessionRemainingSec] = useState<number | null>(null);

  // Estados dos Modais do Sistema & LGPD
  const [showHelmetModal, setShowHelmetModal] = useState(false);
  const [showEmployeeModal, setShowEmployeeModal] = useState(false);
  const [showUserModal, setShowUserModal] = useState(false);
  const [showAnalyticsModal, setShowAnalyticsModal] = useState(false);
  const [showPrivacyPolicyModal, setShowPrivacyPolicyModal] = useState(false);
  const [showMobileSidebar, setShowMobileSidebar] = useState(false);
  const [showForgotPasswordModal, setShowForgotPasswordModal] = useState(false);

  const [stats, setStats] = useState<SystemStats>({
    signalsToday: 0,
    emergenciesToday: 0,
    activeHelmets: 0,
    disconnectedHelmets: 0,
    systemStatus: "NOMINAL"
  });

  const [activities, setActivities] = useState<RecentActivity[]>([]);

  // Estados de Ocorrências de Acidentes, Pop-up de Alerta Crítico, Sirene Sonora e E-mail Resend
  const [accidents, setAccidents] = useState<AccidentEvent[]>([]);
  const [activeAccidentPopup, setActiveAccidentPopup] = useState<AccidentEvent | null>(null);
  const [isSirenMuted, setIsSirenMuted] = useState(false);
  const [dashboardTab, setDashboardTab] = useState<"PAINEL" | "OCORRENCIAS">("PAINEL");
  const [accidentEmailStatus, setAccidentEmailStatus] = useState<{
    sending: boolean;
    sent: boolean;
    message: string;
  }>({ sending: false, sent: false, message: "" });

  // Cooldown por IP/dispositivo ESP32 para registrar uma ocorrência única por evento de impacto (evitando duplicatas a cada 1.2s de polling)
  const lastAccidentByDeviceRef = useRef<globalThis.Map<string, number>>(new globalThis.Map());
  const currentUserRef = useRef<UserProfile | null>(null);

  const [currentUser, setCurrentUser] = useState<UserProfile>({
    firstName: "",
    lastName: "",
    username: "",
    role: "VIEWER",
    cpf: "",
    position: "",
    department: "",
    email: "",
    phone: ""
  });

  const ws = useRef<WebSocket | null>(null);
  const lastActivityTouchRef = useRef<number>(0);

  // Registro autoritativo em tempo real dos ESP32 ativos, indexado estritamente pelo IP do ESP32.
  // Garante que: 0 ESPs = 0 ativos; 1 ESP (IP A) = 1 ativo; 2 ESPs (IP A e IP B) = 2 ativos (Esquerda = IP menor, Direita = IP maior).
  const activeEspByIpRef = useRef<globalThis.Map<string, { ipKey: string; dados: any; lastReceivedAt: number }>>(new globalThis.Map());
  const ipToEmployeeIdRef = useRef<globalThis.Map<string, string>>(new globalThis.Map());
  const baseEmployeesRef = useRef<Employee[]>([]);
  const helmetsRef = useRef<Helmet[]>([]);

  // Função auxiliar para encerrar sessão com motivo opcional de segurança/inatividade
  const forceLogoutWithReason = useCallback((reason?: string) => {
    stopAccidentSiren();
    setActiveAccidentPopup(null);
    dataService.clearSession(reason || "Logout do usuário");
    setIsAuthenticated(false);
    setUsername("");
    setUserRole("VIEWER");
    setView("HOME");
    setSelectedEmployeeId(null);
    setSessionRemainingSec(null);
    if (reason) {
      setLoginError(reason);
      setLoginSuccessMessage("");
    }
  }, []);

  useEffect(() => {
    currentUserRef.current = currentUser;
  }, [currentUser]);

  // Envia e-mail de notificação de acidente via canal dedicado Resend (/api/resend/accident-alert) para todos os Administradores + e-mail opcional do Pop-up
  const handleSendAccidentEmail = useCallback(async (accident: AccidentEvent, customEmail?: string) => {
    setAccidentEmailStatus({
      sending: true,
      sent: false,
      message: "Enviando laudo de emergência via Resend para os Administradores..."
    });

    const explicitEmail = (customEmail || "").trim();
    const res = await dataService.sendAccidentEmailAlert(
      accident,
      explicitEmail && explicitEmail.includes("@") ? [explicitEmail] : []
    );

    setAccidentEmailStatus({
      sending: false,
      sent: res.success,
      message: res.message
    });

    if (res.success) {
      setAccidents((prev) =>
        prev.map((a) => (a.id === accident.id ? { ...a, emailNotified: true } : a))
      );
      setActiveAccidentPopup((prev) =>
        prev && prev.id === accident.id ? { ...prev, emailNotified: true } : prev
      );
    }
  }, []);

  // Fluxo completo disparado imediatamente quando um acidente (escala 0-100 / impacto) é detectado
  const triggerAccidentWorkflow = useCallback(
    async (accident: AccidentEvent, autoSendEmail: boolean = true) => {
      // 1. Exibe o Pop-up de Acidente imediatamente e aciona a Sirene Sonora + Notificação do Navegador
      setActiveAccidentPopup(accident);
      setIsSirenMuted(false);
      setAccidentEmailStatus({ sending: false, sent: false, message: "" });
      startAccidentSiren();
      triggerBrowserAccidentNotification(accident);

      // 2. Atualiza lista de ocorrências em memória, estatísticas do painel e feed de atividades
      setAccidents((prev) => [accident, ...prev.filter((a) => a.id !== accident.id)]);
      setStats((prev) => ({
        ...prev,
        emergenciesToday: prev.emergenciesToday + 1,
        systemStatus: "EMERGENCY"
      }));
      setActivities((prev) => [
        {
          id: `acc-act-${accident.id}`,
          title:
            (accident.pontuacao ?? 100) >= 100
              ? "🚨 ACIDENTE CRÍTICO DETECTADO (100/100)"
              : `🚨 Alerta de Acidente (${accident.pontuacao}/100)`,
          description: `Operador: ${accident.employeeName} • Capacete: ${accident.helmetId || "N/A"} • Pico: ${accident.picoG.toFixed(2)}G`,
          timestamp: Date.now(),
          type: "EMERGENCY",
          employeeName: accident.employeeName,
          employeeId: accident.employeeId
        },
        ...prev.slice(0, 19)
      ]);

      // 3. Registra no Supabase + LocalStorage simultaneamente via dataService
      await dataService.recordAccident(accident);

      // 4. Dispara notificação automática via Resend para todos os usuários cadastrados como Administradores (MASTER e COMPANY_ADMIN)
      if (autoSendEmail) {
        const loggedAdminEmail =
          (currentUserRef.current?.role === "MASTER" || currentUserRef.current?.role === "COMPANY_ADMIN")
            ? currentUserRef.current?.email?.trim()
            : undefined;
        void handleSendAccidentEmail(accident, loggedAdminEmail);
      }
    },
    [handleSendAccidentEmail]
  );

  // 1. Restauração e Validação de Sessão Persistente ao Recarregar Página (Ctrl+R / F5)
  useEffect(() => {
    let mounted = true;
    const restoreSession = async () => {
      try {
        const result = await dataService.validateAndRestoreSession();
        if (!mounted) return;

        if (result.valid && result.session) {
          setIsAuthenticated(true);
          setUsername(result.session.username);
          setUserRole(result.session.role);
          setCurrentUser(result.session.user);
          setLoginError("");
        } else if (result.reason) {
          setIsAuthenticated(false);
          setLoginError(result.reason);
        }
      } catch (err) {
        console.error("[Sessão] Erro ao restaurar sessão:", err);
      } finally {
        if (mounted) {
          setIsRestoringSession(false);
        }
      }
    };
    restoreSession();
    return () => {
      mounted = false;
    };
  }, []);

  // 2. Metodologias Múltiplas de Inatividade, Segurança de Sessão e Sincronização Entre Abas
  useEffect(() => {
    if (!isAuthenticated) {
      setSessionRemainingSec(null);
      return;
    }

    // Metodologia A: Monitoramento de eventos de interação humana no DOM (throttled a cada 5s)
    const handleUserActivity = () => {
      const now = Date.now();
      if (now - lastActivityTouchRef.current >= 5000) {
        lastActivityTouchRef.current = now;
        void dataService.touchSessionActivity();
      }
      setSessionRemainingSec(null);
    };

    const activityEvents = ["mousemove", "mousedown", "keydown", "touchstart", "scroll", "click"];
    activityEvents.forEach((evt) => window.addEventListener(evt, handleUserActivity, { passive: true }));

    // Metodologia B: Verificação contínua de tempo ocioso (Idle Timeout) e limite absoluto de turno
    const idleCheckInterval = setInterval(() => {
      const session = dataService.getStoredSession();
      if (!session) {
        forceLogoutWithReason("Sua sessão foi encerrada ou removida.");
        return;
      }

      const now = Date.now();
      const idleElapsed = now - session.lastActivityAt;
      const remainingMs = SESSION_IDLE_TIMEOUT_MS - idleElapsed;

      if (remainingMs <= 0) {
        forceLogoutWithReason("Sessão encerrada automaticamente por inatividade (15 minutos sem interação).");
        return;
      }

      if (remainingMs <= SESSION_WARNING_BEFORE_MS) {
        setSessionRemainingSec(Math.max(1, Math.ceil(remainingMs / 1000)));
      } else {
        setSessionRemainingSec(null);
      }
    }, 1000);

    // Metodologia C: Revalidação Criptográfica (SHA-256) e Verificação RBAC / Token Version no Supabase a cada 15s
    const cloudValidationInterval = setInterval(async () => {
      const check = await dataService.validateAndRestoreSession();
      if (!check.valid) {
        forceLogoutWithReason(check.reason || "Sessão invalidada pelo controle de segurança RBAC.");
        return;
      }
      if (check.session) {
        if (check.session.role !== userRole) {
          setUserRole(check.session.role);
        }
        setCurrentUser(check.session.user);
      }
    }, 15000);

    // Metodologia D: Revalidação imediata ao retornar o foco para a aba/janela (Visibility & Focus)
    const handleVisibilityOrFocus = async () => {
      if (document.visibilityState === "visible") {
        const check = await dataService.validateAndRestoreSession();
        if (!check.valid) {
          forceLogoutWithReason(check.reason || "Sessão expirada durante ausência da aba.");
        } else if (check.session) {
          setUserRole(check.session.role);
          setCurrentUser(check.session.user);
        }
      }
    };
    window.addEventListener("focus", handleVisibilityOrFocus);
    document.addEventListener("visibilitychange", handleVisibilityOrFocus);

    // Metodologia E: Sincronização Multi-Abas via Storage Event (Logout ou atividade em outra aba)
    const handleStorageSync = (event: StorageEvent) => {
      if (event.key === SESSION_STORAGE_KEY) {
        if (!event.newValue) {
          setIsAuthenticated(false);
          setUsername("");
          setUserRole("VIEWER");
          setLoginError("Sessão encerrada em outra aba do navegador.");
        } else {
          try {
            const updatedSession = JSON.parse(event.newValue);
            if (updatedSession?.role && updatedSession.role !== userRole) {
              setUserRole(updatedSession.role);
            }
          } catch { }
        }
      }
    };
    window.addEventListener("storage", handleStorageSync);

    return () => {
      activityEvents.forEach((evt) => window.removeEventListener(evt, handleUserActivity));
      clearInterval(idleCheckInterval);
      clearInterval(cloudValidationInterval);
      window.removeEventListener("focus", handleVisibilityOrFocus);
      document.removeEventListener("visibilitychange", handleVisibilityOrFocus);
      window.removeEventListener("storage", handleStorageSync);
    };
  }, [isAuthenticated, userRole, forceLogoutWithReason]);

  // Compara dois endereços IPv4 numericamente para manter ordem fixa (Esquerda = IP #1, Direita = IP #2)
  const compareIpAddresses = useCallback((ipA: string, ipB: string): number => {
    const partsA = (ipA || "").split(".").map((n) => parseInt(n, 10));
    const partsB = (ipB || "").split(".").map((n) => parseInt(n, 10));
    if (partsA.length === 4 && partsB.length === 4 && partsA.every((n) => !isNaN(n)) && partsB.every((n) => !isNaN(n))) {
      for (let i = 0; i < 4; i++) {
        if (partsA[i] !== partsB[i]) return partsA[i] - partsB[i];
      }
      return 0;
    }
    return (ipA || "").localeCompare(ipB || "", undefined, { numeric: true });
  }, []);

  // Reconcilia a lista de funcionários do banco com os ESP32 que estão REALMENTE enviando pacotes agora (por IP)
  const syncActiveEspsToState = useCallback(() => {
    const now = Date.now();
    const ESP_TTL_MS = 15000; // 15 segundos sem pacotes = ESP32 desligado/desconectado

    // 1. Remove qualquer IP de ESP32 que parou de enviar pacotes há mais de 15 segundos
    for (const [ipKey, entry] of activeEspByIpRef.current.entries()) {
      if (now - entry.lastReceivedAt > ESP_TTL_MS) {
        activeEspByIpRef.current.delete(ipKey);
      }
    }

    // 2. Ordena todos os ESP32 ativos pelo endereço IP (ordem determinística: Esquerda = IP menor, Direita = IP maior)
    const activeEntries = Array.from(activeEspByIpRef.current.values()).sort((a, b) =>
      compareIpAddresses(a.ipKey, b.ipKey)
    );

    const currentHelmets = helmetsRef.current;
    const dbEmployees = baseEmployeesRef.current.map((emp) => {
      const linkedHelmet = currentHelmets.find(
        (h) => h.id === emp.assignedHelmetId || h.assignedEmployeeId === emp.id
      );
      return {
        ...emp,
        assignedHelmetId: emp.assignedHelmetId || linkedHelmet?.id || null,
        assignedHelmetSerial: emp.assignedHelmetSerial || linkedHelmet?.serialNumber || null,
        // Por padrão, todo operador começa OFFLINE e só fica ONLINE se o IP do seu ESP32 estiver transmitindo agora
        status: "OFFLINE" as Employee["status"],
        telemetry: undefined
      };
    });

    const usedEmployeeIds = new Set<string>();
    const activeResultEmployees: Employee[] = [];

    // Limpa vínculos de IPs que não estão mais ativos
    const activeIpSet = new Set(activeEntries.map((e) => e.ipKey));
    for (const [boundIp] of ipToEmployeeIdRef.current.entries()) {
      if (!activeIpSet.has(boundIp)) {
        ipToEmployeeIdRef.current.delete(boundIp);
      }
    }

    // Reserva previamente os funcionários que já possuem vínculo fixo com um IP ativo
    for (const entry of activeEntries) {
      const lockedEmpId = ipToEmployeeIdRef.current.get(entry.ipKey);
      if (lockedEmpId && dbEmployees.some((e) => e.id === lockedEmpId)) {
        usedEmployeeIds.add(lockedEmpId);
      }
    }

    // 3. Para cada ESP32 ativo (ordenado por IP), vincula ao funcionário/capacete correspondente ou cria caixa dedicada para aquele IP
    for (let idx = 0; idx < activeEntries.length; idx++) {
      const { ipKey, dados, lastReceivedAt } = activeEntries[idx];
      const payloadMac = (dados.macAddress || dados.mac || "").trim().toUpperCase();
      const payloadEmpId = (dados.employeeId || dados.operatorId || "").trim();
      const rawHelmetId = (dados.helmetId || dados.capaceteId || "").trim();
      const rawSerial = (dados.serialNumber || dados.helmetSerial || "").trim();
      const payloadHelmetId = rawHelmetId === "HELM-001" ? "" : rawHelmetId;
      const payloadSerial = rawSerial === "CAP-2026-ESP01" ? "" : rawSerial;

      let targetEmp: Employee | undefined;

      // A) Verifica se este IP já está travado em um funcionário específico
      const lockedEmpId = ipToEmployeeIdRef.current.get(ipKey);
      if (lockedEmpId) {
        targetEmp = dbEmployees.find((e) => e.id === lockedEmpId);
      }

      // B) Verifica pelo capacete cadastrado (MAC ou ID/Serial) se o funcionário 1:1 estiver livre
      const matchedHelmet = currentHelmets.find((h) => {
        if (payloadMac && (h.macAddress || "").trim().toUpperCase() === payloadMac) return true;
        if (payloadHelmetId && h.id.toLowerCase() === payloadHelmetId.toLowerCase()) return true;
        if (payloadSerial && h.serialNumber.toLowerCase() === payloadSerial.toLowerCase()) return true;
        return false;
      });

      if (!targetEmp && matchedHelmet) {
        const candidate = dbEmployees.find(
          (e) =>
            !usedEmployeeIds.has(e.id) &&
            (e.assignedHelmetId === matchedHelmet.id || e.id === matchedHelmet.assignedEmployeeId)
        );
        if (candidate) {
          targetEmp = candidate;
          usedEmployeeIds.add(candidate.id);
          ipToEmployeeIdRef.current.set(ipKey, candidate.id);
        }
      }

      // C) Verifica por employeeId explícito
      if (!targetEmp && payloadEmpId) {
        const candidate = dbEmployees.find(
          (e) => !usedEmployeeIds.has(e.id) && e.id.toLowerCase() === payloadEmpId.toLowerCase()
        );
        if (candidate) {
          targetEmp = candidate;
          usedEmployeeIds.add(candidate.id);
          ipToEmployeeIdRef.current.set(ipKey, candidate.id);
        }
      }

      // D) Aloca ao próximo funcionário real cadastrado que ainda não esteja vinculado a outro IP ativo
      if (!targetEmp) {
        const candidate = dbEmployees.find((e) => !usedEmployeeIds.has(e.id));
        if (candidate) {
          targetEmp = candidate;
          usedEmployeeIds.add(candidate.id);
          ipToEmployeeIdRef.current.set(ipKey, candidate.id);
        }
      }

      const isImpact =
        dados.impacto === true || dados.impacto === "true" || Number(dados.pontuacao) >= 60;
      const latVal =
        typeof dados.latitude === "number" ? dados.latitude : parseFloat(dados.latitude);
      const lngVal =
        typeof dados.longitude === "number" ? dados.longitude : parseFloat(dados.longitude);
      const hasValidGps =
        (dados.gpsValido === true || dados.gpsValido === "true") &&
        !isNaN(latVal) &&
        !isNaN(lngVal) &&
        (latVal !== 0 || lngVal !== 0);

      const empHelmet = targetEmp
        ? currentHelmets.find((h) => h.id === targetEmp!.assignedHelmetId || h.assignedEmployeeId === targetEmp!.id)
        : undefined;
      const effectiveHelmet = matchedHelmet || empHelmet;
      const ipLastOctet = ipKey.split(".").pop() || String(idx + 1);

      const resolvedHelmetId =
        effectiveHelmet?.id ||
        targetEmp?.assignedHelmetId ||
        payloadHelmetId ||
        `ESP-IP-${ipLastOctet}`;

      const resolvedHelmetSerial =
        effectiveHelmet?.serialNumber ||
        targetEmp?.assignedHelmetSerial ||
        payloadSerial ||
        `CAP-IP-${ipLastOctet}`;

      const resolvedMac = payloadMac || effectiveHelmet?.macAddress || "";

      const builtTelemetry = {
        aceleracao: Number(dados.aceleracao) || 0,
        aceleracaoG: Number(dados.aceleracaoG) || 0,
        picoAceleracaoG: Number(dados.picoAceleracaoG) || Number(dados.picoG) || 0,
        picoG: Number(dados.picoG) || Number(dados.picoAceleracaoG) || 0,
        giroscopioGraus: Number(dados.giroscopioGraus) || 0,
        pontuacao: Number(dados.pontuacao) || 0,
        pontosMPU: Number(dados.pontosMPU) || 0,
        pontosVibracao: Number(dados.pontosVibracao) || 0,
        pontosSom: Number(dados.pontosSom) || 0,
        vibracao: dados.vibracao === true || dados.vibracao === "true",
        som: dados.som === true || dados.som === "true",
        wifi: dados.wifi || "CONECTADO",
        ip: ipKey,
        macAddress: resolvedMac,
        helmetId: resolvedHelmetId,
        helmetSerial: resolvedHelmetSerial,
        deviceId: ipKey,
        satelites: Number(dados.satelites) || 0,
        altitude: Number(dados.altitude) || 0,
        hdop: Number(dados.hdop) || 0,
        gpsValido: dados.gpsValido === true || dados.gpsValido === "true",
        mapsUrl: dados.mapsUrl || ""
      };

      if (targetEmp) {
        const effectiveLat = hasValidGps ? latVal : targetEmp.lat || userLocation?.[0] || -23.5505;
        const effectiveLng = hasValidGps ? lngVal : targetEmp.lng || userLocation?.[1] || -46.6333;
        const finalHelmetId = targetEmp.assignedHelmetId || effectiveHelmet?.id || resolvedHelmetId;
        const finalHelmetSerial = targetEmp.assignedHelmetSerial || effectiveHelmet?.serialNumber || resolvedHelmetSerial;

        activeResultEmployees.push({
          ...targetEmp,
          assignedHelmetId: finalHelmetId,
          assignedHelmetSerial: finalHelmetSerial,
          status: isImpact ? "EMERGENCY" : "ONLINE",
          lat: effectiveLat,
          lng: effectiveLng,
          lastSeen: lastReceivedAt,
          battery: effectiveHelmet?.battery ?? targetEmp.battery ?? 100,
          telemetry: builtTelemetry
        });

        // Se o ESP32 reportou impacto / acidente (escala >= 60 ou 100/100), dispara Pop-up + Sirene + Registro no Histórico
        if (isImpact) {
          const lastAccTime = lastAccidentByDeviceRef.current.get(ipKey) || 0;
          if (now - lastAccTime > 15000) {
            lastAccidentByDeviceRef.current.set(ipKey, now);
            const rawScore = Number(dados.pontuacao) || 0;
            const computedScore = rawScore >= 60 ? Math.min(100, Math.round(rawScore)) : 100;
            const newAccident: AccidentEvent = {
              id: `ACC-${now}-${ipLastOctet}`,
              employeeId: targetEmp.id,
              employeeName: targetEmp.name,
              timestamp: new Date(now).toLocaleString("pt-BR"),
              aceleracaoG: builtTelemetry.aceleracaoG,
              picoG: Math.max(builtTelemetry.picoG, builtTelemetry.aceleracaoG),
              pontuacao: computedScore,
              pontosMPU: builtTelemetry.pontosMPU,
              pontosVibracao: builtTelemetry.pontosVibracao,
              pontosSom: builtTelemetry.pontosSom,
              giroscopioGraus: builtTelemetry.giroscopioGraus,
              vibracao: builtTelemetry.vibracao,
              som: builtTelemetry.som,
              lat: effectiveLat,
              lng: effectiveLng,
              acknowledged: false,
              helmetId: finalHelmetId,
              helmetSerial: finalHelmetSerial,
              ip: ipKey,
              macAddress: resolvedMac,
              department: targetEmp.department,
              roleFunction: targetEmp.roleFunction,
              emergencyContact: targetEmp.emergencyContact
            };
            void triggerAccidentWorkflow(newAccident, true);
          }
        }
      } else {
        // Cria uma caixa dedicada exclusiva atrelada ao IP deste ESP32 quando há mais ESP32 transmitindo do que funcionários cadastrados
        const dynamicId = `ESP-IP-${ipKey.replace(/[^a-zA-Z0-9]/g, "-")}`;
        const dynamicName = dados.employeeName || `Operador ESP32 #${idx + 1} (IP ${ipKey})`;
        const effectiveLat = hasValidGps ? latVal : userLocation?.[0] ?? -23.5505;
        const effectiveLng = hasValidGps ? lngVal : userLocation?.[1] ?? -46.6333;

        ipToEmployeeIdRef.current.set(ipKey, dynamicId);
        activeResultEmployees.push({
          id: dynamicId,
          name: dynamicName,
          roleFunction: "Operador Monitorado em Tempo Real (ESP32)",
          department: "Telemetria em Campo",
          status: isImpact ? "EMERGENCY" : "ONLINE",
          lat: effectiveLat,
          lng: effectiveLng,
          lastSeen: lastReceivedAt,
          battery: effectiveHelmet?.battery ?? 100,
          assignedHelmetId: resolvedHelmetId,
          assignedHelmetSerial: resolvedHelmetSerial,
          telemetry: builtTelemetry
        });

        if (isImpact) {
          const lastAccTime = lastAccidentByDeviceRef.current.get(ipKey) || 0;
          if (now - lastAccTime > 15000) {
            lastAccidentByDeviceRef.current.set(ipKey, now);
            const rawScore = Number(dados.pontuacao) || 0;
            const computedScore = rawScore >= 60 ? Math.min(100, Math.round(rawScore)) : 100;
            const newAccident: AccidentEvent = {
              id: `ACC-${now}-${ipLastOctet}`,
              employeeId: dynamicId,
              employeeName: dynamicName,
              timestamp: new Date(now).toLocaleString("pt-BR"),
              aceleracaoG: builtTelemetry.aceleracaoG,
              picoG: Math.max(builtTelemetry.picoG, builtTelemetry.aceleracaoG),
              pontuacao: computedScore,
              pontosMPU: builtTelemetry.pontosMPU,
              pontosVibracao: builtTelemetry.pontosVibracao,
              pontosSom: builtTelemetry.pontosSom,
              giroscopioGraus: builtTelemetry.giroscopioGraus,
              vibracao: builtTelemetry.vibracao,
              som: builtTelemetry.som,
              lat: effectiveLat,
              lng: effectiveLng,
              acknowledged: false,
              helmetId: resolvedHelmetId,
              helmetSerial: resolvedHelmetSerial,
              ip: ipKey,
              macAddress: resolvedMac,
              department: "Telemetria em Campo",
              roleFunction: "Operador Monitorado em Tempo Real (ESP32)"
            };
            void triggerAccidentWorkflow(newAccident, true);
          }
        }
      }
    }

    // 4. Adiciona os funcionários cadastrados que estão OFFLINE (sem ESP32 transmitindo para eles no momento)
    const activeIds = new Set(activeResultEmployees.map((e) => e.id));
    const offlineEmployees = dbEmployees.filter((e) => !activeIds.has(e.id));

    setEmployees([...activeResultEmployees, ...offlineEmployees]);
  }, [compareIpAddresses, userLocation, triggerAccidentWorkflow]);

  // Função para carregar funcionários, capacetes e histórico de ocorrências reais do Supabase (sem SEED DATA)
  const reloadEmployeesAndHelmets = useCallback(async () => {
    const [initialEmps, initialHelmets, initialAccidents] = await Promise.all([
      dataService.getEmployees(),
      dataService.getHelmets(),
      dataService.getAccidents()
    ]);

    helmetsRef.current = initialHelmets || [];
    baseEmployeesRef.current = initialEmps || [];
    setHelmets(initialHelmets || []);
    setAccidents(initialAccidents || []);
    syncActiveEspsToState();
  }, [syncActiveEspsToState]);

  // Carrega lista inicial de funcionários e capacetes do dataService (Supabase)
  useEffect(() => {
    reloadEmployeesAndHelmets();
  }, [reloadEmployeesAndHelmets]);

  // Atualiza contadores reais de capacetes ativos (0 = 0, 1 = 1, 2 = 2) baseados estritamente nos ESP32 transmitindo
  useEffect(() => {
    const activeCount = employees.filter((e) => e.status !== "OFFLINE").length;
    const disconnectedCount = Math.max(0, helmets.length - activeCount);
    const hasEmergency = employees.some((e) => e.status === "EMERGENCY");

    setStats((prev) => ({
      ...prev,
      activeHelmets: activeCount,
      disconnectedHelmets: disconnectedCount,
      systemStatus: hasEmergency ? "EMERGENCY" : "NOMINAL"
    }));

    if (employees.length > 0) {
      const firstOnline = employees.find((e) => e.status !== "OFFLINE");
      if (!selectedEmployeeId || !employees.some((e) => e.id === selectedEmployeeId)) {
        setSelectedEmployeeId((firstOnline || employees[0]).id);
      }
    }
  }, [employees, helmets, selectedEmployeeId]);

  // Sincronização Bidirecional em Tempo Real com Supabase
  useEffect(() => {
    const unsubscribe = dataService.subscribeToRealtime((table, event, record) => {
      console.log(`[Supabase Realtime Sync] Tabela: ${table}, Evento: ${event}`, record);

      if (table === "employees" || table === "helmets") {
        reloadEmployeesAndHelmets();
      } else if (table === "users") {
        // Se for atualização do usuário atual, sincronizar permissões RBAC, status ativo e dados de perfil ao vivo
        if (record && record.username?.toLowerCase() === username?.toLowerCase()) {
          if (record.active === false) {
            forceLogoutWithReason("Sua conta foi desativada pelo Administrador no banco de dados (RBAC).");
            return;
          }
          if (record.role && record.role !== userRole) {
            setUserRole(record.role);
          }
          setCurrentUser((prev) => ({
            ...prev,
            firstName: record.firstName !== undefined ? record.firstName : prev.firstName,
            lastName: record.lastName !== undefined ? record.lastName : prev.lastName,
            role: record.role || prev.role,
            cpf: record.cpf !== undefined ? record.cpf : prev.cpf,
            position: record.position !== undefined ? record.position : prev.position,
            department: record.department !== undefined ? record.department : prev.department,
            email: record.email !== undefined ? record.email : prev.email,
            phone: record.phone !== undefined ? record.phone : prev.phone
          }));
        }
      } else if (table === "accident_events") {
        dataService.getAccidents().then((updatedAccs) => setAccidents(updatedAccs));
        if (event === "INSERT" && record) {
          setStats((prev) => ({
            ...prev,
            emergenciesToday: prev.emergenciesToday + 1,
            systemStatus: "EMERGENCY"
          }));
          setActivities((prev) => [
            {
              id: `realtime-acc-${Date.now()}`,
              title: "Alerta de Impacto (Supabase Cloud)",
              description: `Impacto detectado em ${record.employeeName || "Operador"} (${record.aceleracaoG}g)`,
              timestamp: Date.now(),
              type: "EMERGENCY",
              employeeName: record.employeeName,
              employeeId: record.employeeId
            },
            ...prev.slice(0, 19)
          ]);
        }
      }
    });

    return () => {
      unsubscribe();
    };
  }, [username, userRole, reloadEmployeesAndHelmets, forceLogoutWithReason]);

  // Registra pacotes recebidos de 1, 2 ou +N ESP32 atrelando cada dispositivo ao seu endereço IP (dados.ip)
  const applyIncomingEspDevices = useCallback((rawDevices: any[]) => {
    if (!rawDevices || rawDevices.length === 0) return;
    const now = Date.now();
    let anyRegistered = false;

    for (let i = 0; i < rawDevices.length; i++) {
      const dados = rawDevices[i];
      if (!dados || (dados.aceleracaoG === undefined && !dados.wifi && !dados.ip && !dados.macAddress)) continue;

      const ipKey = (
        dados.ip ||
        dados.deviceKey ||
        dados.macAddress ||
        dados.mac ||
        `ESP-NODE-${i + 1}`
      )
        .toString()
        .trim();

      if (!ipKey) continue;

      const packetTime = typeof dados.timestampMs === "number" && now - dados.timestampMs < 15000
        ? dados.timestampMs
        : now;

      activeEspByIpRef.current.set(ipKey, {
        ipKey,
        dados: { ...dados, ip: ipKey },
        lastReceivedAt: packetTime
      });
      anyRegistered = true;
    }

    if (anyRegistered) {
      syncActiveEspsToState();
    }
  }, [syncActiveEspsToState]);

  useEffect(() => {
    if (!isAuthenticated) return;

    // Obter localização do usuário
    if ("geolocation" in navigator) {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          const { latitude, longitude } = position.coords;
          setUserLocation([latitude, longitude]);
          if (ws.current && ws.current.readyState === WebSocket.OPEN) {
            ws.current.send(JSON.stringify({ type: "SET_BASE_LOCATION", lat: latitude, lng: longitude }));
          }
        },
        (error) => {
          console.error("Error getting location:", error);
        }
      );
    }

    let isSubscribed = true;
    let reconnectTimeout: ReturnType<typeof setTimeout> | null = null;

    // API 1 — Canal dedicado EXCLUSIVAMENTE à Telemetria do ESP32 (túnel ngrok via VITE_API_URL / VITE_ESP_API_URL)
    // Totalmente isolado da API 2 (Resend / Recuperação de Senha)
    const espApiBaseUrl = getEspApiBaseUrl();
    const wsUrl = getEspWebSocketUrl();

    const connectWebSocket = () => {
      if (!isSubscribed) return;
      try {
        ws.current = new WebSocket(wsUrl);

        ws.current.onopen = () => {
          if (userLocation) {
            ws.current?.send(JSON.stringify({ type: "SET_BASE_LOCATION", lat: userLocation[0], lng: userLocation[1] }));
          }
        };

        ws.current.onmessage = (event) => {
          try {
            const message: WebSocketMessage = JSON.parse(event.data);
            if (message.type === "INITIAL_STATE" || message.type === "UPDATE") {
              if (Array.isArray(message.data) && message.data.length > 0) {
                // Extrai apenas dispositivos que estão ativamente transmitindo telemetria com IP real via WebSocket
                const livePayloads = message.data
                  .filter((inc) => inc.status !== "OFFLINE" && inc.telemetry && inc.telemetry.ip)
                  .map((inc) => ({
                    ...inc.telemetry,
                    employeeId: inc.id,
                    employeeName: inc.name,
                    helmetId: inc.assignedHelmetId,
                    serialNumber: inc.assignedHelmetSerial,
                    latitude: inc.lat,
                    longitude: inc.lng,
                    impacto: inc.status === "EMERGENCY"
                  }));
                if (livePayloads.length > 0) {
                  applyIncomingEspDevices(livePayloads);
                }
              }
              if (message.stats) {
                setStats((prev) => ({
                  ...prev,
                  signalsToday: Math.max(prev.signalsToday, message.stats!.signalsToday ?? 0),
                  emergenciesToday: Math.max(prev.emergenciesToday, message.stats!.emergenciesToday ?? 0)
                }));
              }
              if (message.activities && message.activities.length > 0) {
                setActivities(message.activities);
              }
            }
          } catch (err) {
            console.error("Erro ao processar mensagem do WebSocket", err);
          }
        };

        ws.current.onclose = () => {
          if (isSubscribed) {
            reconnectTimeout = setTimeout(connectWebSocket, 3000);
          }
        };

        ws.current.onerror = () => {
          ws.current?.close();
        };
      } catch {
        console.info("WebSocket não disponível no momento. Operando via polling HTTP contínuo.");
      }
    };

    connectWebSocket();

    // Polling HTTP dedicado ao canal do ESP32 (VITE_API_URL / ngrok) sem concorrência sobreposta
    let isPolling = false;
    const pollingInterval = setInterval(async () => {
      if (!isSubscribed || isPolling) return;
      isPolling = true;
      try {
        const targetUrl = espApiBaseUrl || "";
        const [dadosRes, statsRes] = await Promise.all([
          fetch(`${targetUrl}/api/dados`, {
            headers: { "ngrok-skip-browser-warning": "true" },
            signal: AbortSignal.timeout(4000)
          }).catch(() => null),
          fetch(`${targetUrl}/api/stats`, {
            headers: { "ngrok-skip-browser-warning": "true" },
            signal: AbortSignal.timeout(4000)
          }).catch(() => null)
        ]);

        if (dadosRes && dadosRes.ok) {
          const dados = await dadosRes.json();
          if (dados) {
            if (Array.isArray(dados.devices)) {
              if (dados.devices.length > 0) {
                applyIncomingEspDevices(dados.devices);
              } else {
                // Servidor informou explicitamente 0 dispositivos ativos
                activeEspByIpRef.current.clear();
                syncActiveEspsToState();
              }
            } else if (dados.aceleracaoG !== undefined || dados.wifi || dados.ip) {
              applyIncomingEspDevices([dados]);
            }
            if (typeof dados.signalsToday === "number") {
              setStats((prev) => ({ ...prev, signalsToday: Math.max(prev.signalsToday, dados.signalsToday) }));
            }
          }
        } else {
          // Mesmo se a resposta falhar ou der 404, verifica expiração (15s) dos IPs ativos
          syncActiveEspsToState();
        }

        if (statsRes && statsRes.ok) {
          const statsData = await statsRes.json();
          if (statsData && statsData.signalsToday !== undefined) {
            setStats((prev) => ({
              ...prev,
              signalsToday: Math.max(prev.signalsToday, statsData.signalsToday),
              emergenciesToday: Math.max(prev.emergenciesToday, statsData.emergenciesToday ?? 0)
            }));
          }
        }
      } catch {
        syncActiveEspsToState();
      } finally {
        isPolling = false;
      }
    }, 1200);

    return () => {
      isSubscribed = false;
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
      clearInterval(pollingInterval);
      ws.current?.close();
    };
  }, [isAuthenticated, applyIncomingEspDevices, userLocation]);

  const handleLogin = async (user: string, pass: string) => {
    // 1. Autenticação no serviço unificado (Supabase com RBAC + Sessão Assinada)
    const authRes = await dataService.authenticate(user, pass);
    if (authRes.success && authRes.user) {
      setIsAuthenticated(true);
      setUsername(authRes.user.username);
      setUserRole(authRes.role || "VIEWER");
      setCurrentUser(authRes.user);
      setLoginError("");
      setLoginSuccessMessage("");
      setShowForgotPasswordModal(false);
      return;
    }

    // 2. Fallback para API de Autenticação (nunca usa o túnel ngrok do ESP32)
    try {
      const authApiBase = getResendApiBaseUrl();
      const response = await fetch(`${authApiBase}/api/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: user, password: pass }),
      });
      const data = await response.json();
      if (data.success && data.user) {
        const loggedProfile: UserProfile = {
          id: data.user.id,
          firstName: data.user.firstName || data.user.username,
          lastName: data.user.lastName || "",
          username: data.user.username || user,
          role: data.user.role || "VIEWER",
          cpf: data.user.cpf || "",
          position: data.user.position || "",
          department: data.user.department || "",
          email: data.user.email || "",
          phone: data.user.phone || "",
          active: true,
          tokenVersion: data.user.tokenVersion || 1
        };
        const effectiveRole: UserRole = data.user.role || "VIEWER";
        await dataService.createSession(loggedProfile, effectiveRole, loggedProfile.tokenVersion || 1);
        setIsAuthenticated(true);
        setUsername(loggedProfile.username);
        setUserRole(effectiveRole);
        setCurrentUser(loggedProfile);
        setLoginError("");
        setLoginSuccessMessage("");
        setShowForgotPasswordModal(false);
        return;
      }
    } catch { }

    setLoginError(authRes.message || "Usuário ou senha incorretos.");
  };

  const handleUpdateUser = async (updated: UserProfile): Promise<{ success: boolean; message: string }> => {
    try {
      const res = await dataService.saveUser(updated, currentUser.username);
      if (res.success) {
        setCurrentUser(updated);
        setUsername(updated.username);
        await dataService.createSession(updated, updated.role || userRole, updated.tokenVersion || 1);
        return { success: true, message: res.message || "Perfil atualizado e sincronizado com o Supabase com sucesso!" };
      } else {
        return { success: false, message: res.message || "Erro ao atualizar perfil no Supabase." };
      }
    } catch (err: any) {
      return { success: false, message: err?.message || "Falha ao processar atualização do perfil." };
    }
  };

  const handleRegister = async (userData: any): Promise<{ success: boolean; message?: string }> => {
    try {
      const res = await dataService.saveUser({
        firstName: userData.firstName,
        lastName: userData.lastName,
        username: userData.username,
        password: userData.password,
        role: "VIEWER",
        cpf: userData.cpf,
        position: userData.position,
        department: userData.department,
        email: userData.email,
        phone: userData.phone,
        active: true
      }, "register");

      if (res.success) {
        setAuthView("LOGIN");
        setLoginError("");
        setLoginSuccessMessage("Cadastro realizado com sucesso no Supabase! Você já pode entrar.");
        return { success: true };
      } else {
        return { success: false, message: res.message || "Erro ao cadastrar usuário no Supabase." };
      }
    } catch (err: any) {
      return { success: false, message: err?.message || "Erro ao cadastrar usuário." };
    }
  };

  const handleLogout = () => {
    forceLogoutWithReason();
  };

  const ignoreEmergency = (employeeId: string) => {
    stopAccidentSiren();
    setIsSirenMuted(true);
    if (ws.current && ws.current.readyState === WebSocket.OPEN) {
      ws.current.send(JSON.stringify({ type: "IGNORE_EMERGENCY", employeeId }));
    }
    setEmployees((prev) =>
      prev.map((e) => (e.id === employeeId && e.status === "EMERGENCY" ? { ...e, status: "ONLINE" } : e))
    );
  };

  // Reconhece uma ocorrência de acidente específica, silencia a sirene e atualiza Supabase + LocalStorage
  const handleAcknowledgeAccident = useCallback(
    async (accident: AccidentEvent) => {
      stopAccidentSiren();
      setIsSirenMuted(true);
      await dataService.acknowledgeAccident(accident.id, username || currentUser.username || "operador");
      ignoreEmergency(accident.employeeId);
      setAccidents((prev) =>
        prev.map((a) =>
          a.id === accident.id
            ? { ...a, acknowledged: true, acknowledgedBy: username || currentUser.username || "operador" }
            : a
        )
      );
      setActiveAccidentPopup((prev) => (prev && prev.id === accident.id ? null : prev));
    },
    [username, currentUser.username]
  );

  // Reconhece todas as ocorrências pendentes de uma só vez
  const handleAcknowledgeAllAccidents = useCallback(async () => {
    stopAccidentSiren();
    setIsSirenMuted(true);
    const pending = accidents.filter((a) => !a.acknowledged);
    for (const acc of pending) {
      await dataService.acknowledgeAccident(acc.id, username || currentUser.username || "operador");
      ignoreEmergency(acc.employeeId);
    }
    setAccidents((prev) =>
      prev.map((a) => ({
        ...a,
        acknowledged: true,
        acknowledgedBy: a.acknowledgedBy || username || currentUser.username || "operador"
      }))
    );
    setActiveAccidentPopup(null);
  }, [accidents, username, currentUser.username]);

  // Exclui uma ocorrência do histórico (Admin Master / Admin Empresa)
  const handleDeleteAccident = useCallback(async (id: string) => {
    await dataService.deleteAccident(id);
    setAccidents((prev) => prev.filter((a) => a.id !== id));
    setActiveAccidentPopup((prev) => (prev && prev.id === id ? null : prev));
  }, []);

  // Simula/Testa um Acidente Crítico (Escala 100/100) com todas as métricas dos sensores para validação imediata do Pop-up, Sirene Sonora, Histórico e E-mail
  const handleSimulateCriticalAccident = useCallback(() => {
    const now = Date.now();
    const activeOnline = employees.find((e) => e.status !== "OFFLINE");
    const targetEmp = activeOnline || employees[0];
    const targetHelmet =
      helmets.find(
        (h) =>
          (targetEmp && h.id === targetEmp.assignedHelmetId) ||
          (targetEmp && h.assignedEmployeeId === targetEmp.id)
      ) || helmets[0];

    const simulatedAccident: AccidentEvent = {
      id: `ACC-${now}`,
      employeeId: targetEmp?.id || "ESP-OPERADOR-01",
      employeeName: targetEmp?.name || currentUser.firstName || username || "Operador Monitorado ESP32",
      timestamp: new Date(now).toLocaleString("pt-BR"),
      aceleracaoG: 4.82,
      picoG: 6.45,
      pontuacao: 100,
      pontosMPU: 50,
      pontosVibracao: 30,
      pontosSom: 20,
      giroscopioGraus: 142.8,
      vibracao: true,
      som: true,
      lat: targetEmp?.lat || userLocation?.[0] || -23.55052,
      lng: targetEmp?.lng || userLocation?.[1] || -46.633308,
      acknowledged: false,
      helmetId: targetHelmet?.id || targetEmp?.assignedHelmetId || "ESP-CAP-01",
      helmetSerial: targetHelmet?.serialNumber || targetEmp?.assignedHelmetSerial || "CAP-ESP32-ATIVO",
      ip: targetEmp?.telemetry?.ip || "192.168.0.101",
      macAddress: targetEmp?.telemetry?.macAddress || targetHelmet?.macAddress || "ESP32-WIFI",
      department: targetEmp?.department || currentUser.department || "Operações Industriais",
      roleFunction: targetEmp?.roleFunction || currentUser.position || "Operador de Campo",
      emergencyContact: targetEmp?.emergencyContact || currentUser.phone || ""
    };

    void triggerAccidentWorkflow(simulatedAccident, false);
  }, [employees, helmets, currentUser, username, userLocation, triggerAccidentWorkflow]);

  const reloadEmployees = async () => {
    await reloadEmployeesAndHelmets();
  };

  const selectedEmployee = employees.find((e) => e.id === selectedEmployeeId) || null;

  // Tela de carregamento rápida enquanto valida a sessão no F5 / Ctrl+R para não piscar a tela de Login
  if (isRestoringSession) {
    return (
      <div className="min-h-screen w-full bg-zinc-950 flex flex-col items-center justify-center p-6 text-white font-sans">
        <div className="w-12 h-12 rounded-2xl bg-yellow-500/10 border border-yellow-500/30 flex items-center justify-center mb-4">
          <RefreshCw className="w-6 h-6 text-yellow-500 animate-spin" />
        </div>
        <p className="text-sm font-bold uppercase tracking-widest text-zinc-300">
          Validando Sessão Segura & RBAC...
        </p>
        <p className="text-xs text-zinc-500 mt-1">
          Verificando assinatura criptográfica e permissões no Supabase
        </p>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <>
        {authView === "REGISTER" ? (
          <Register
            onRegister={handleRegister}
            onGoBack={() => {
              setAuthView("LOGIN");
              setLoginError("");
            }}
          />
        ) : (
          <Login
            onLogin={handleLogin}
            onGoToRegister={() => {
              setAuthView("REGISTER");
              setLoginError("");
              setLoginSuccessMessage("");
            }}
            onForgotPassword={() => {
              setLoginError("");
              setLoginSuccessMessage("");
              setShowForgotPasswordModal(true);
            }}
            error={loginError}
            successMessage={loginSuccessMessage}
          />
        )}

        {/* Modal de Recuperação de Senha com OTP - Exibido diretamente na tela de Login */}
        <ForgotPasswordModal
          isOpen={showForgotPasswordModal}
          onClose={() => setShowForgotPasswordModal(false)}
          onSuccess={() => {
            setShowForgotPasswordModal(false);
            setLoginError("");
            setLoginSuccessMessage("Senha redefinida com sucesso! Você já pode entrar com sua nova senha.");
          }}
        />

        {/* Modal de Política de Privacidade e Diretrizes LGPD */}
        <PrivacyPolicyModal
          isOpen={showPrivacyPolicyModal}
          onClose={() => setShowPrivacyPolicyModal(false)}
        />

        {/* Banner de Gestão de Cookies e Consentimento LGPD */}
        <CookieConsentBanner
          onOpenPrivacyPolicy={() => setShowPrivacyPolicyModal(true)}
        />
      </>
    );
  }

  return (
    <>
      {/* Banner de Alerta de Inatividade (2 minutos antes de derrubar a sessão) */}
      {sessionRemainingSec !== null && (
        <div
          role="alert"
          aria-live="assertive"
          className="fixed top-4 left-1/2 -translate-x-1/2 z-[2000] w-[92%] max-w-xl bg-amber-950/95 backdrop-blur-xl border border-amber-500/50 rounded-2xl p-4 shadow-2xl flex flex-col sm:flex-row items-center justify-between gap-3 text-white"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center shrink-0">
              <Clock className="w-5 h-5 text-amber-400 animate-pulse" />
            </div>
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5" />
                Alerta de Segurança por Inatividade
              </h4>
              <p className="text-xs text-zinc-300 mt-0.5">
                Sua sessão RBAC será encerrada em{" "}
                <strong className="text-amber-400 font-mono">
                  {Math.floor(sessionRemainingSec / 60)}m {String(sessionRemainingSec % 60).padStart(2, "0")}s
                </strong>{" "}
                por falta de interação.
              </p>
            </div>
          </div>
          <button
            onClick={() => {
              lastActivityTouchRef.current = Date.now();
              void dataService.touchSessionActivity();
              setSessionRemainingSec(null);
            }}
            className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-black font-bold text-xs uppercase tracking-wider shrink-0 transition-all cursor-pointer"
          >
            Manter Conectado
          </button>
        </div>
      )}

      {/* Pop-up Global de Alerta de Acidente em Tempo Real (com Sirene Sonora, Métricas 100/100 e Notificação Resend para Administradores) */}
      <AccidentAlertPopup
        accident={activeAccidentPopup}
        isSirenMuted={isSirenMuted}
        emailStatus={accidentEmailStatus}
        defaultRecipientEmail={currentUser.email || ""}
        onToggleMuteSiren={() => {
          if (isSirenMuted) {
            startAccidentSiren();
            setIsSirenMuted(false);
          } else {
            stopAccidentSiren();
            setIsSirenMuted(true);
          }
        }}
        onAcknowledge={(acc) => {
          void handleAcknowledgeAccident(acc);
        }}
        onDismissPopup={() => {
          stopAccidentSiren();
          setIsSirenMuted(true);
          setActiveAccidentPopup(null);
        }}
        onNavigateToMap={(empId) => {
          stopAccidentSiren();
          setIsSirenMuted(true);
          setActiveAccidentPopup(null);
          if (empId) setSelectedEmployeeId(empId);
          setView("MAP");
        }}
        onOpenIncidentHistory={() => {
          stopAccidentSiren();
          setIsSirenMuted(true);
          setActiveAccidentPopup(null);
          setView("HOME");
          setDashboardTab("OCORRENCIAS");
        }}
        onSendEmailAlert={async (acc, customEmail) => {
          await handleSendAccidentEmail(acc, customEmail);
        }}
      />

      {view === "HOME" ? (
        <Dashboard
          username={username}
          userRole={userRole}
          employees={employees}
          helmets={helmets}
          stats={stats}
          activities={activities}
          accidents={accidents}
          activeDashboardTab={dashboardTab}
          onChangeDashboardTab={setDashboardTab}
          onAcknowledgeAccident={handleAcknowledgeAccident}
          onAcknowledgeAllAccidents={handleAcknowledgeAllAccidents}
          onInspectAccidentPopup={(acc) => {
            setAccidentEmailStatus({
              sending: false,
              sent: Boolean(acc.emailNotified),
              message: acc.emailNotified ? "E-mail de alerta já enviado anteriormente para esta ocorrência." : ""
            });
            setIsSirenMuted(true);
            setActiveAccidentPopup(acc);
          }}
          onSendAccidentEmail={async (acc) => {
            await handleSendAccidentEmail(acc, currentUser.email);
          }}
          onSimulateCriticalAccident={handleSimulateCriticalAccident}
          onDeleteAccident={handleDeleteAccident}
          currentUser={currentUser}
          onNavigateToMap={(empId?: string) => {
            if (empId) setSelectedEmployeeId(empId);
            setView("MAP");
          }}
          onLogout={handleLogout}
          onUpdateUser={handleUpdateUser}
          onOpenHelmetModal={() => setShowHelmetModal(true)}
          onOpenEmployeeModal={() => setShowEmployeeModal(true)}
          onOpenUserModal={() => setShowUserModal(true)}
          onOpenAnalyticsModal={() => setShowAnalyticsModal(true)}
          onOpenPrivacyPolicy={() => setShowPrivacyPolicyModal(true)}
        />
      ) : (
        <div className="min-h-screen w-full bg-zinc-950 flex flex-col md:flex-row overflow-x-hidden font-sans">
          {/* Barra Lateral / Sidebar Responsiva */}
          <div className="flex flex-col md:w-80 shrink-0 border-b md:border-b-0 md:border-r border-zinc-800 bg-zinc-900">
            <div className="p-3 bg-zinc-900 flex items-center justify-between border-b border-zinc-800">
              <button
                onClick={() => setView("HOME")}
                className="text-zinc-400 hover:text-white flex items-center gap-2 transition-colors cursor-pointer text-xs font-bold uppercase tracking-widest p-2 rounded-xl hover:bg-zinc-800"
                aria-label="Voltar para o Painel Principal"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Painel Principal</span>
              </button>

              <button
                onClick={() => setShowMobileSidebar(!showMobileSidebar)}
                className="md:hidden flex items-center gap-1 px-3 py-1 rounded-lg bg-zinc-800 text-yellow-500 text-xs font-bold"
                aria-label="Alternar lista de operadores"
              >
                <UsersIcon className="w-3.5 h-3.5" />
                <span>Operadores</span>
              </button>
            </div>

            <div className={`md:block ${showMobileSidebar ? "block" : "hidden md:block"}`}>
              <Sidebar
                employees={employees}
                helmets={helmets}
                selectedEmployeeId={selectedEmployeeId}
                onSelectEmployee={(id) => {
                  setSelectedEmployeeId(id);
                  setShowMobileSidebar(false);
                }}
                onIgnoreEmergency={ignoreEmergency}
              />
            </div>
          </div>

          {/* Área Principal de Monitoramento (Mapa + Vídeo + Atividades) com Rolagem Natural */}
          <main className="flex-1 flex flex-col min-h-screen overflow-y-auto">
            {/* Mapa ao Vivo */}
            <div className="h-[50vh] min-h-[380px] lg:h-[60vh] relative border-b border-zinc-800 w-full">
              <Map
                employees={employees}
                helmets={helmets}
                selectedEmployeeId={selectedEmployeeId}
                onSelectEmployee={setSelectedEmployeeId}
                userLocation={userLocation}
                userRole={userRole}
              />

              {/* Map Overlay Controls */}
              <div className="absolute bottom-4 left-4 z-[1000] flex flex-col gap-2 pointer-events-auto">
                <div className="bg-zinc-900/90 backdrop-blur-md p-3 sm:p-4 rounded-2xl border border-zinc-800 shadow-2xl">
                  <div className="flex items-center gap-2.5 mb-2">
                    <div className="w-2 h-2 rounded-full bg-green-500 animate-pulse" />
                    <span className="text-[11px] font-bold text-zinc-300 uppercase tracking-wider">
                      {stats.systemStatus === "EMERGENCY" ? "Alerta de Emergência Ativo" : "Sistema Nominal"}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <div className="text-[9px] text-zinc-500 uppercase font-bold">Capacetes Ativos</div>
                      <div className="text-base font-bold text-zinc-100">{employees.filter(e => e.status !== "OFFLINE").length}</div>
                    </div>
                    <div>
                      <div className="text-[9px] text-zinc-500 uppercase font-bold">Emergências</div>
                      <div className="text-base font-bold text-red-500">{employees.filter(e => e.status === "EMERGENCY").length}</div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Painel Inferior Responsivo: Câmera/Vídeo & Atividades Críticas */}
            <div className="flex-1 flex flex-col lg:flex-row w-full bg-zinc-950">
              <div className="flex-1 p-4 bg-zinc-950 border-b lg:border-b-0 lg:border-r border-zinc-800">
                <VideoPlayer employee={selectedEmployee} />
              </div>

              <div className="w-full lg:w-96 bg-zinc-900 p-5 md:p-6 overflow-y-auto max-h-96 lg:max-h-none">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-xs font-bold uppercase tracking-widest text-zinc-400 flex items-center gap-2">
                    <Bell className="w-4 h-4 text-yellow-500" />
                    Atividades Críticas em Tempo Real
                  </h3>
                </div>
                <div className="space-y-3">
                  {employees.filter(e => e.status === "EMERGENCY" || e.status === "OFFLINE").length === 0 ? (
                    <div className="text-center py-6 text-zinc-600 text-xs italic">
                      Nenhuma atividade crítica registrada no momento.
                    </div>
                  ) : (
                    employees.filter(e => e.status === "EMERGENCY" || e.status === "OFFLINE").map(emp => (
                      <div key={emp.id} className="flex gap-3 items-start border-l-2 border-zinc-800 pl-3 py-1 group">
                        <div className={cn(
                          "w-2 h-2 rounded-full mt-1.5 shrink-0",
                          emp.status === "EMERGENCY" ? "bg-red-500 animate-pulse" : "bg-zinc-600"
                        )} />
                        <div className="flex-1 min-w-0">
                          <div className="flex justify-between items-start gap-1">
                            <p className="text-xs font-bold text-zinc-200 truncate">
                              {emp.status === "EMERGENCY" ? "Alerta de Impacto (ESP32)" : "Capacete Desconectado"}
                            </p>
                            {emp.status === "EMERGENCY" && (
                              <button
                                onClick={() => ignoreEmergency(emp.id)}
                                className="text-[9px] bg-zinc-800 hover:bg-zinc-700 text-zinc-300 px-2 py-0.5 rounded border border-zinc-700 transition-colors"
                              >
                                Reconhecer
                              </button>
                            )}
                          </div>
                          <p className="text-[10px] text-zinc-500 mt-0.5">
                            {emp.name} ({emp.id}) • Capacete: {emp.assignedHelmetId || "Não vinculado"} • {new Date().toLocaleTimeString('pt-BR')}
                          </p>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </main>
        </div>
      )}

      {/* Modais do Sistema */}
      <HelmetManagementModal
        isOpen={showHelmetModal}
        onClose={() => setShowHelmetModal(false)}
        userRole={userRole}
        employees={employees}
        onRefreshData={reloadEmployees}
      />

      <EmployeeManagementModal
        isOpen={showEmployeeModal}
        onClose={() => setShowEmployeeModal(false)}
        userRole={userRole}
        onRefreshData={reloadEmployees}
      />

      <UserManagementModal
        isOpen={showUserModal}
        onClose={() => setShowUserModal(false)}
        currentUserRole={userRole}
        currentUsername={username}
      />

      <SafetyAnalyticsModal
        isOpen={showAnalyticsModal}
        onClose={() => setShowAnalyticsModal(false)}
        employees={employees}
        userRole={userRole}
      />

      {/* Modal de Política de Privacidade e Diretrizes LGPD */}
      <PrivacyPolicyModal
        isOpen={showPrivacyPolicyModal}
        onClose={() => setShowPrivacyPolicyModal(false)}
      />

      {/* Banner de Gestão de Cookies e Consentimento LGPD */}
      <CookieConsentBanner
        onOpenPrivacyPolicy={() => setShowPrivacyPolicyModal(true)}
      />

      {/* Modal de Recuperação de Senha com OTP */}
      <ForgotPasswordModal
        isOpen={showForgotPasswordModal}
        onClose={() => setShowForgotPasswordModal(false)}
        onSuccess={() => setShowForgotPasswordModal(false)}
      />
    </>
  );
}
