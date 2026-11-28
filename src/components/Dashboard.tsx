import React, { useState, useEffect } from "react";
import {
  AlertTriangle,
  Bell,
  Settings,
  User,
  Wifi,
  Plug,
  Map as MapIcon,
  HardHat,
  Monitor,
  LogOut,
  Activity,
  Radio,
  MapPin,
  Volume2,
  Zap,
  Gauge,
  Users,
  Shield,
  FileCheck2,
  Crown,
  Building2,
  Eye,
  Database,
  Menu,
  X as MenuCloseIcon,
  Cookie,
  ShieldCheck,
  HelpCircle,
  ExternalLink,
  Cpu,
  BatteryCharging,
  History,
  Siren,
  LayoutDashboard
} from "lucide-react";
import { Employee, Helmet, SystemStats, RecentActivity, UserProfile, UserRole, AccidentEvent } from "../types";
import { isSupabaseConfigured } from "../services/supabaseClient";
import { dataService } from "../services/dataService";
import { motion, AnimatePresence } from "motion/react";
import ProfileModal from "./ProfileModal";
import IncidentHistoryView from "./IncidentHistoryView";

interface DashboardProps {
  username: string;
  userRole: UserRole;
  employees: Employee[];
  helmets?: Helmet[];
  stats: SystemStats;
  activities: RecentActivity[];
  accidents?: AccidentEvent[];
  activeDashboardTab?: "PAINEL" | "OCORRENCIAS";
  onChangeDashboardTab?: (tab: "PAINEL" | "OCORRENCIAS") => void;
  onAcknowledgeAccident?: (accident: AccidentEvent) => Promise<void>;
  onAcknowledgeAllAccidents?: () => Promise<void>;
  onInspectAccidentPopup?: (accident: AccidentEvent) => void;
  onSendAccidentEmail?: (accident: AccidentEvent) => Promise<void>;
  onSimulateCriticalAccident?: () => void;
  onDeleteAccident?: (id: string) => Promise<void>;
  currentUser: UserProfile;
  onNavigateToMap: (employeeId?: string) => void;
  onLogout: () => void;
  onUpdateUser: (updated: UserProfile) => Promise<boolean | { success: boolean; message?: string }>;
  onOpenHelmetModal: () => void;
  onOpenEmployeeModal: () => void;
  onOpenUserModal: () => void;
  onOpenAnalyticsModal: () => void;
  onOpenPrivacyPolicy?: () => void;
}

export default function Dashboard({
  username,
  userRole,
  employees,
  helmets = [],
  stats,
  activities,
  accidents = [],
  activeDashboardTab = "PAINEL",
  onChangeDashboardTab,
  onAcknowledgeAccident,
  onAcknowledgeAllAccidents,
  onInspectAccidentPopup,
  onSendAccidentEmail,
  onSimulateCriticalAccident,
  onDeleteAccident,
  currentUser,
  onNavigateToMap,
  onLogout,
  onUpdateUser,
  onOpenHelmetModal,
  onOpenEmployeeModal,
  onOpenUserModal,
  onOpenAnalyticsModal,
  onOpenPrivacyPolicy
}: DashboardProps) {
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);
  const [showMobileMenu, setShowMobileMenu] = useState(false);
  const [faqFormsUrl, setFaqFormsUrl] = useState<string>("");
  const [localTab, setLocalTab] = useState<"PAINEL" | "OCORRENCIAS">("PAINEL");

  const currentTab = onChangeDashboardTab ? activeDashboardTab : localTab;
  const switchTab = (tab: "PAINEL" | "OCORRENCIAS") => {
    if (onChangeDashboardTab) {
      onChangeDashboardTab(tab);
    } else {
      setLocalTab(tab);
    }
  };
  const pendingAccidentsCount = accidents.filter((a) => !a.acknowledged).length;

  useEffect(() => {
    // Carrega a URL inicial do formulário de FAQ
    dataService.getAppSetting("faq_forms_url").then((url) => {
      if (url) setFaqFormsUrl(url);
    });

    // Escuta atualizações bidirecionais em tempo real (Supabase Realtime)
    const unsubscribe = dataService.subscribeToRealtime((table, _event, record) => {
      if (table === "app_settings" && record?.key === "faq_forms_url") {
        setFaqFormsUrl(record.value || "");
      }
    });

    return () => unsubscribe();
  }, []);

  // Lista de todos os dispositivos ESP32 transmitindo ativamente, ordenada de forma fixa pelo IP do ESP32
  // (Caixa #1 à Esquerda = menor IP; Caixa #2 à Direita = próximo IP)
  const activeEspStreams = employees
    .filter((e) => e.status !== "OFFLINE")
    .sort((a, b) =>
      String(a.telemetry?.ip || a.id).localeCompare(String(b.telemetry?.ip || b.id), undefined, { numeric: true })
    );

  // Função inteligente para resolver o capacete correspondente de cada operador
  const resolveHelmetForOperator = (emp: Employee): Helmet | undefined => {
    return helmets.find(
      (h) =>
        (emp.assignedHelmetId && h.id.toLowerCase() === emp.assignedHelmetId.toLowerCase()) ||
        (emp.telemetry?.helmetId && h.id.toLowerCase() === emp.telemetry.helmetId.toLowerCase()) ||
        (emp.assignedHelmetSerial && h.serialNumber.toLowerCase() === emp.assignedHelmetSerial.toLowerCase()) ||
        (emp.telemetry?.helmetSerial && h.serialNumber.toLowerCase() === emp.telemetry.helmetSerial.toLowerCase()) ||
        (emp.telemetry?.macAddress && (h.macAddress || "").toUpperCase() === emp.telemetry.macAddress.toUpperCase()) ||
        h.assignedEmployeeId === emp.id
    );
  };

  const isSupabase = isSupabaseConfigured();
  const effectiveRole = currentUser.role || userRole;

  const formatDate = () => {
    const now = new Date();
    const options: Intl.DateTimeFormatOptions = {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric'
    };
    return now.toLocaleDateString('pt-BR', options).toUpperCase();
  };

  const isEmergency = stats.systemStatus === "EMERGENCY" || stats.emergenciesToday > 0;

  const getRoleBadge = () => {
    switch (effectiveRole) {
      case "MASTER":
        return (
          <span className="hidden sm:flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider bg-yellow-500/10 text-yellow-400 border border-yellow-500/30">
            <Crown className="w-3.5 h-3.5 text-yellow-500" />
            Admin Master
          </span>
        );
      case "COMPANY_ADMIN":
        return (
          <span className="hidden sm:flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider bg-blue-500/10 text-blue-400 border border-blue-500/30">
            <Building2 className="w-3.5 h-3.5 text-blue-400" />
            Admin Empresa
          </span>
        );
      case "VIEWER":
      default:
        return (
          <span className="hidden sm:flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider bg-zinc-800 text-zinc-400 border border-zinc-700">
            <Eye className="w-3.5 h-3.5 text-zinc-400" />
            Visualizador
          </span>
        );
    }
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-white flex flex-col font-sans">
      {/* Top Header */}
      <header className="h-16 px-6 flex items-center justify-between border-b border-white/5 bg-zinc-950/80 backdrop-blur-md sticky top-0 z-50">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 cursor-pointer" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}>
            <AlertTriangle className="w-6 h-6 text-yellow-500" />
            <span className="text-lg font-bold tracking-tight">Safety Monitor</span>
          </div>

          {/* Role Badge */}
          {getRoleBadge()}

          {/* Supabase Status Indicator (Exclusivo para Admin Master) */}
          {effectiveRole === "MASTER" && (
            <span
              className={`hidden lg:flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-mono font-semibold border ${isSupabase
                  ? "bg-green-500/10 text-green-400 border-green-500/30"
                  : "bg-amber-500/10 text-amber-400 border-amber-500/30"
                }`}
              title={isSupabase ? "Conectado ao Supabase PostgreSQL Cloud" : "Operando em modo de Armazenamento Local Inteligente (LocalStorage)"}
            >
              <Database className="w-3 h-3" />
              {isSupabase ? "Supabase Nuvem" : "Modo Local Resiliente"}
            </span>
          )}
        </div>

        {/* Central Navigation Action Shortcuts - Desktop */}
        <nav aria-label="Navegação Principal" className="hidden md:flex items-center gap-1.5">
          {/* Aba 1: Painel Principal */}
          <button
            onClick={() => switchTab("PAINEL")}
            className={`px-3 py-1.5 rounded-xl border text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer ${currentTab === "PAINEL"
                ? "bg-yellow-500/15 border-yellow-500/40 text-yellow-400"
                : "bg-zinc-900 hover:bg-zinc-800 border-white/5 hover:border-yellow-500/30 text-zinc-300 hover:text-white"
              }`}
            aria-label="Aba Visão Geral do Painel"
          >
            <LayoutDashboard className="w-3.5 h-3.5 text-yellow-500" />
            <span>Painel</span>
          </button>

          {/* Aba 2: Histórico de Ocorrências do Sistema */}
          <button
            onClick={() => switchTab("OCORRENCIAS")}
            className={`px-3 py-1.5 rounded-xl border text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer ${currentTab === "OCORRENCIAS"
                ? "bg-red-600/20 border-red-500/50 text-red-300 shadow-lg shadow-red-900/20"
                : pendingAccidentsCount > 0
                  ? "bg-red-950/60 hover:bg-red-900/50 border-red-500/40 text-red-300"
                  : "bg-zinc-900 hover:bg-zinc-800 border-white/5 hover:border-red-500/30 text-zinc-300 hover:text-white"
              }`}
            aria-label="Abrir aba de Histórico de Ocorrências do Sistema"
          >
            <History className={`w-3.5 h-3.5 ${pendingAccidentsCount > 0 ? "text-red-400 animate-pulse" : "text-red-400"}`} />
            <span>Ocorrências</span>
            <span
              className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono font-black ${pendingAccidentsCount > 0
                  ? "bg-red-600 text-white animate-pulse"
                  : "bg-zinc-800 text-zinc-400"
                }`}
            >
              {accidents.length}
            </span>
          </button>

          <button
            onClick={onOpenHelmetModal}
            className="px-3 py-1.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/5 hover:border-yellow-500/30 text-zinc-300 hover:text-white text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer"
            aria-label="Abrir gestão de capacetes"
          >
            <HardHat className="w-3.5 h-3.5 text-yellow-500" />
            <span>Capacetes</span>
          </button>

          <button
            onClick={onOpenEmployeeModal}
            className="px-3 py-1.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/5 hover:border-yellow-500/30 text-zinc-300 hover:text-white text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer"
            aria-label="Abrir gestão de funcionários"
          >
            <Users className="w-3.5 h-3.5 text-yellow-500" />
            <span>Funcionários</span>
          </button>

          {effectiveRole !== "VIEWER" && (
            <button
              onClick={onOpenUserModal}
              className="px-3 py-1.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/5 hover:border-yellow-500/30 text-zinc-300 hover:text-white text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer"
              aria-label="Abrir controle de usuários RBAC"
            >
              <Shield className="w-3.5 h-3.5 text-yellow-500" />
              <span>Usuários RBAC</span>
            </button>
          )}

          <button
            onClick={onOpenAnalyticsModal}
            className="px-3 py-1.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/5 hover:border-yellow-500/30 text-zinc-300 hover:text-white text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer"
            aria-label="Abrir normas regulamentadoras e laudos"
          >
            <FileCheck2 className="w-3.5 h-3.5 text-yellow-500" />
            <span>Normas & Laudos</span>
          </button>

          <button
            onClick={() => onNavigateToMap()}
            className="px-3.5 py-1.5 rounded-xl bg-yellow-500 hover:bg-yellow-400 text-black text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all shadow-md cursor-pointer"
            aria-label="Navegar para o mapa de operações ao vivo"
          >
            <MapIcon className="w-3.5 h-3.5" />
            <span>Mapa ao Vivo</span>
          </button>
        </nav>

        <div className="flex items-center gap-3 md:gap-5">
          {/* Botão de Menu Mobile */}
          <button
            onClick={() => setShowMobileMenu(!showMobileMenu)}
            className="flex md:hidden p-2 rounded-xl bg-zinc-900 border border-white/10 text-zinc-300 hover:text-white"
            aria-label="Abrir menu de navegação móvel"
            aria-expanded={showMobileMenu}
          >
            {showMobileMenu ? <MenuCloseIcon className="w-5 h-5 text-yellow-500" /> : <Menu className="w-5 h-5" />}
          </button>

          <div
            className="relative cursor-pointer p-1"
            onClick={() => switchTab("OCORRENCIAS")}
            title="Abrir Histórico de Ocorrências e Alertas de Acidente"
            aria-label="Histórico de ocorrências e emergências do dia"
            role="button"
            tabIndex={0}
          >
            <Bell className="w-5 h-5 text-zinc-400 hover:text-white transition-colors" />
            {(pendingAccidentsCount > 0 || stats.emergenciesToday > 0) && (
              <span
                role="alert"
                aria-live="assertive"
                className="absolute -top-1 -right-1 w-4 h-4 bg-red-600 text-[10px] flex items-center justify-center rounded-full font-bold animate-pulse"
              >
                {pendingAccidentsCount || stats.emergenciesToday}
              </span>
            )}
          </div>

          <div className="relative">
            <button
              onClick={() => setShowDropdown(!showDropdown)}
              className="flex items-center gap-2 cursor-pointer group"
              aria-label="Menu do usuário"
              aria-expanded={showDropdown}
            >
              <div className="w-8 h-8 rounded-full border-2 border-yellow-500/50 flex items-center justify-center bg-zinc-900 text-yellow-500 font-bold text-sm group-hover:border-yellow-500 transition-all">
                {(currentUser.firstName || username).charAt(0).toUpperCase()}
              </div>
            </button>

            <AnimatePresence>
              {showDropdown && (
                <>
                  <div
                    className="fixed inset-0 z-10"
                    onClick={() => setShowDropdown(false)}
                  />
                  <motion.div
                    initial={{ opacity: 0, y: 10, scale: 0.95 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 10, scale: 0.95 }}
                    className="absolute right-0 mt-2 w-64 bg-zinc-900 border border-white/10 rounded-2xl shadow-2xl z-20 overflow-hidden"
                  >
                    <div className="p-4 border-b border-white/5 bg-zinc-950/40">
                      <div className="flex items-center justify-between mb-1">
                        <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest">Sessão Ativa</p>
                        {getRoleBadge()}
                      </div>
                      <p className="text-sm font-bold text-white truncate">{currentUser.firstName} {currentUser.lastName}</p>
                      <p className="text-xs text-zinc-400 font-mono">@{currentUser.username}</p>
                    </div>

                    <div className="p-2 space-y-1">
                      <button
                        onClick={() => {
                          setShowDropdown(false);
                          setShowProfileModal(true);
                        }}
                        className="w-full flex items-center gap-3 p-2.5 rounded-xl text-xs text-zinc-300 hover:text-white hover:bg-white/5 transition-colors text-left"
                      >
                        <User className="w-4 h-4 text-yellow-500" />
                        <span className="font-bold uppercase tracking-wider text-[10px]">Meu Perfil</span>
                      </button>

                      <button
                        onClick={() => {
                          setShowDropdown(false);
                          onOpenHelmetModal();
                        }}
                        className="w-full flex items-center gap-3 p-2.5 rounded-xl text-xs text-zinc-300 hover:text-white hover:bg-white/5 transition-colors text-left"
                      >
                        <HardHat className="w-4 h-4 text-yellow-500" />
                        <span className="font-bold uppercase tracking-wider text-[10px]">Gestão de Capacetes</span>
                      </button>

                      <button
                        onClick={() => {
                          setShowDropdown(false);
                          onOpenEmployeeModal();
                        }}
                        className="w-full flex items-center gap-3 p-2.5 rounded-xl text-xs text-zinc-300 hover:text-white hover:bg-white/5 transition-colors text-left"
                      >
                        <Users className="w-4 h-4 text-yellow-500" />
                        <span className="font-bold uppercase tracking-wider text-[10px]">Gestão de Operadores</span>
                      </button>

                      {effectiveRole !== "VIEWER" && (
                        <button
                          onClick={() => {
                            setShowDropdown(false);
                            onOpenUserModal();
                          }}
                          className="w-full flex items-center gap-3 p-2.5 rounded-xl text-xs text-zinc-300 hover:text-white hover:bg-white/5 transition-colors text-left"
                        >
                          <Shield className="w-4 h-4 text-yellow-500" />
                          <span className="font-bold uppercase tracking-wider text-[10px]">Controle de Usuários</span>
                        </button>
                      )}

                      <button
                        onClick={() => {
                          setShowDropdown(false);
                          onOpenAnalyticsModal();
                        }}
                        className="w-full flex items-center gap-3 p-2.5 rounded-xl text-xs text-zinc-300 hover:text-white hover:bg-white/5 transition-colors text-left"
                      >
                        <FileCheck2 className="w-4 h-4 text-yellow-500" />
                        <span className="font-bold uppercase tracking-wider text-[10px]">
                          {effectiveRole === "MASTER" ? "Normas & Laudos TCC" : "Normas & Laudos Técnicos"}
                        </span>
                      </button>
                    </div>

                    <div className="p-2 border-t border-white/5">
                      <button
                        onClick={onLogout}
                        className="w-full flex items-center gap-3 p-2.5 rounded-xl text-xs text-red-400 hover:bg-red-500/10 transition-colors text-left"
                      >
                        <LogOut className="w-4 h-4" />
                        <span className="font-bold uppercase tracking-wider text-[10px]">Desconectar</span>
                      </button>
                    </div>
                  </motion.div>
                </>
              )}
            </AnimatePresence>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 flex flex-col">
        {currentTab === "OCORRENCIAS" ? (
          <IncidentHistoryView
            accidents={accidents}
            userRole={effectiveRole}
            currentUsername={username}
            onAcknowledgeAccident={async (acc) => {
              if (onAcknowledgeAccident) await onAcknowledgeAccident(acc);
            }}
            onAcknowledgeAll={async () => {
              if (onAcknowledgeAllAccidents) await onAcknowledgeAllAccidents();
            }}
            onInspectAccidentPopup={(acc) => {
              if (onInspectAccidentPopup) onInspectAccidentPopup(acc);
            }}
            onNavigateToMap={onNavigateToMap}
            onSendAccidentEmail={async (acc) => {
              if (onSendAccidentEmail) await onSendAccidentEmail(acc);
            }}
            onSimulateCriticalAccident={() => {
              if (onSimulateCriticalAccident) onSimulateCriticalAccident();
            }}
            onDeleteAccident={
              onDeleteAccident
                ? async (id) => {
                  await onDeleteAccident(id);
                }
                : undefined
            }
          />
        ) : (
          <>
            {/* Welcome Banner */}
            <div className="relative h-[260px] flex flex-col justify-end p-8 overflow-hidden">
              <div
                className="absolute inset-0 bg-cover bg-center"
                style={{
                  backgroundImage: `url('https://images.unsplash.com/photo-1516937941344-00b4e0337589?q=80&w=2070&auto=format&fit=crop')`,
                  filter: 'brightness(0.35)'
                }}
              />
              <div className="absolute inset-0 bg-gradient-to-t from-zinc-950 via-transparent to-transparent" />

              <div className="relative z-10 flex flex-col md:flex-row justify-between md:items-end gap-4">
                <div>
                  <div className="flex items-center gap-2 mb-1">
                    <p className="text-zinc-400 text-xs font-bold uppercase tracking-widest">Painel de Operações •</p>
                    <span className="text-yellow-500 text-xs font-bold uppercase tracking-widest">
                      {effectiveRole === "MASTER" ? "👑 Admin Master" : effectiveRole === "COMPANY_ADMIN" ? "🏢 Admin Empresa" : "👁️ Modo Visualizador"}
                    </span>
                  </div>
                  <h1 className="text-4xl md:text-5xl font-bold text-yellow-500 mb-2">
                    {currentUser.firstName ? `${currentUser.firstName} (${username})` : username}
                  </h1>
                  <p className="text-zinc-500 text-xs font-bold tracking-[0.2em]">{formatDate()}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {onSimulateCriticalAccident && (
                    <button
                      onClick={onSimulateCriticalAccident}
                      className="flex items-center gap-2 px-4 py-2 rounded-xl bg-red-600/20 hover:bg-red-600/30 border border-red-500/40 text-xs font-bold uppercase tracking-wider text-red-200 hover:text-white transition-all backdrop-blur-md cursor-pointer"
                      title="Testar Pop-up de Acidente 100/100 + Sirene Sonora + Registro de Ocorrência"
                    >
                      <Siren className="w-4 h-4 text-red-400 animate-pulse" />
                      <span>Simular Acidente (100/100)</span>
                    </button>
                  )}
                  <button
                    onClick={() => switchTab("OCORRENCIAS")}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl bg-zinc-900/80 hover:bg-zinc-800 border border-red-500/30 text-xs font-bold uppercase tracking-wider text-red-300 hover:text-white transition-all backdrop-blur-md cursor-pointer"
                  >
                    <History className="w-4 h-4 text-red-400" />
                    <span>Histórico de Ocorrências ({accidents.length})</span>
                  </button>
                  <button
                    onClick={onOpenAnalyticsModal}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl bg-zinc-900/80 hover:bg-zinc-800 border border-white/10 text-xs font-bold uppercase tracking-wider text-zinc-300 hover:text-white transition-all backdrop-blur-md cursor-pointer"
                  >
                    <FileCheck2 className="w-4 h-4 text-yellow-500" />
                    <span>Normas NR-06 & NR-12</span>
                  </button>
                  <button
                    onClick={() => setShowProfileModal(true)}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl bg-zinc-900/80 hover:bg-zinc-800 border border-white/10 text-xs font-bold uppercase tracking-wider text-zinc-300 hover:text-white transition-all backdrop-blur-md cursor-pointer"
                  >
                    <User className="w-4 h-4 text-yellow-500" />
                    <span>Meu Perfil</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Stats Grid - DADOS REAIS */}
            <div className="p-8 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 -mt-10 relative z-20">
              {/* Active Helmets */}
              <div
                onClick={onOpenHelmetModal}
                className="bg-zinc-900/90 backdrop-blur-xl p-6 rounded-2xl border border-white/5 flex justify-between items-center shadow-lg hover:border-white/20 transition-all cursor-pointer group"
              >
                <div>
                  <div className="flex items-center gap-2 mb-2">
                    <div className={`w-2 h-2 rounded-full ${isEmergency ? "bg-red-500 animate-pulse" : "bg-green-500"}`} />
                    <span className={`text-[10px] font-bold uppercase tracking-widest ${isEmergency ? "text-red-400" : "text-yellow-500"}`}>
                      {isEmergency ? "Alerta Ativo" : "Sistema Nominal"}
                    </span>
                  </div>
                  <h3 className="text-sm font-bold text-zinc-400 uppercase tracking-wider group-hover:text-white transition-colors">
                    Capacetes Ativos
                  </h3>
                  <span className="text-[10px] text-zinc-500 font-mono">
                    {activeEspStreams.length === 0
                      ? "Nenhum ESP32 enviando"
                      : activeEspStreams.length === 1
                        ? "1 ESP32 transmitindo"
                        : `${activeEspStreams.length} ESP32s simultâneos`}
                  </span>
                </div>
                <div className={`text-4xl font-bold font-mono ${activeEspStreams.length > 0 ? "text-green-400" : "text-zinc-500"}`}>
                  {activeEspStreams.length}
                </div>
              </div>

              {/* Emergencies */}
              <div
                onClick={() => switchTab("OCORRENCIAS")}
                className="bg-zinc-900/90 backdrop-blur-xl p-6 rounded-2xl border border-white/5 flex justify-between items-center shadow-lg hover:border-red-500/40 transition-all cursor-pointer group"
              >
                <div>
                  <span className="text-[10px] font-bold text-red-500 uppercase tracking-widest">Emergências & Ocorrências</span>
                  <div className="mt-3 w-10 h-10 rounded-xl bg-red-500/10 border border-red-500/20 flex items-center justify-center">
                    <AlertTriangle className="w-5 h-5 text-red-500" />
                  </div>
                </div>
                <div className="text-right">
                  <div className={`text-4xl font-bold ${(pendingAccidentsCount > 0 || stats.emergenciesToday > 0) ? "text-red-500 animate-pulse" : "text-white"}`}>
                    {Math.max(stats.emergenciesToday, accidents.length)}
                  </div>
                  <span className="text-[8px] font-bold text-zinc-500 uppercase tracking-widest group-hover:text-red-400 transition-colors">
                    Ver Histórico →
                  </span>
                </div>
              </div>

              {/* Signals Received Today - CONTADOR REAL */}
              <div className="bg-zinc-900/90 backdrop-blur-xl p-6 rounded-2xl border border-white/5 flex justify-between items-center shadow-lg">
                <div>
                  <span className="text-[10px] font-bold text-yellow-500 uppercase tracking-widest">Sinais Recebidos Hoje</span>
                  <div className="mt-3">
                    <Wifi className="w-8 h-8 text-yellow-500" />
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-4xl font-bold text-white font-mono">{stats.signalsToday}</div>
                  <span className="text-[8px] font-bold text-green-400 uppercase tracking-widest flex items-center justify-end gap-1 mt-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
                    Pacotes API
                  </span>
                </div>
              </div>

              {/* Disconnected Helmets */}
              <div
                onClick={onOpenHelmetModal}
                className="bg-zinc-900/90 backdrop-blur-xl p-6 rounded-2xl border border-white/5 flex justify-between items-center shadow-lg hover:border-white/20 transition-all cursor-pointer group"
              >
                <div>
                  <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest">Capacetes em Espera</span>
                  <div className="mt-3">
                    <Plug className="w-8 h-8 text-red-500" />
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-4xl font-bold text-white font-mono">{stats.disconnectedHelmets}</div>
                  <span className="text-[8px] font-bold text-zinc-500 uppercase tracking-widest">Almoxarifado</span>
                </div>
              </div>
            </div>

            {/* Telemetria ao Vivo de Múltiplos Dispositivos ESP32 na Tela Principal */}
            <div className="px-8 pb-8 space-y-5">
              {/* Cabeçalho Inteligente Multi-ESP32 */}
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-zinc-900/50 border border-white/10 rounded-2xl p-5 backdrop-blur-md">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-yellow-500/10 border border-yellow-500/30 flex items-center justify-center shrink-0">
                    <Activity className="w-5 h-5 text-yellow-500" />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-bold text-white tracking-wide">
                        Caixas de Telemetria Multi-ESP32 em Tempo Real (Vínculo Fiel 1:1 Funcionário ↔ Capacete)
                      </h2>
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-yellow-500/15 text-yellow-400 border border-yellow-500/30">
                        {activeEspStreams.length} {activeEspStreams.length === 1 ? "Caixa ESP32 Ativa" : "Caixas ESP32 Simultâneas"}
                      </span>
                      {activeEspStreams.length >= 2 && (
                        <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-green-500/15 text-green-400 border border-green-500/30 animate-pulse">
                          Modo Multi-ESP32 (+{activeEspStreams.length} Simultâneos)
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-zinc-400 mt-0.5">
                      Cada ESP32 transmitindo gera automaticamente sua própria caixa individual com dados de envio (IP, MAC, Wi-Fi), correlação exclusiva 1:1 (1 Funcionário ↔ 1 Capacete) e sensores ao vivo.
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider border ${activeEspStreams.length > 0
                      ? "bg-green-500/10 text-green-400 border-green-500/20"
                      : "bg-zinc-800 text-zinc-400 border-zinc-700"
                    }`}>
                    <span className={`w-2 h-2 rounded-full ${activeEspStreams.length > 0 ? "bg-green-500 animate-pulse" : "bg-zinc-500"}`} />
                    {activeEspStreams.length > 0 ? "Recepção Multi-ESP32 (1 Hz)" : "Aguardando Sinal ESP32"}
                  </span>
                  <button
                    onClick={() => onNavigateToMap()}
                    className="px-4 py-1.5 rounded-xl bg-yellow-500 hover:bg-yellow-400 text-black text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all shadow-md cursor-pointer"
                  >
                    <MapIcon className="w-3.5 h-3.5" />
                    Ver Mapa Geral
                  </button>
                </div>
              </div>

              {/* Caixas Dedicadas por ESP32 — Uma caixa exclusiva para cada ESP32 enviando sinal simultaneamente (+1, +2, +3...) */}
              {activeEspStreams.length > 0 ? (
                <div className={`grid grid-cols-1 ${activeEspStreams.length >= 2 ? "xl:grid-cols-2" : ""} gap-6`}>
                  {activeEspStreams.map((emp, streamIndex) => {
                    const matchedHelmet = resolveHelmetForOperator(emp);
                    const telemetry = emp.telemetry;
                    const helmetIdBadge =
                      matchedHelmet?.id ||
                      emp.assignedHelmetId ||
                      telemetry?.helmetId ||
                      `ESP32-#${streamIndex + 1}`;
                    const helmetSerialBadge =
                      matchedHelmet?.serialNumber ||
                      emp.assignedHelmetSerial ||
                      telemetry?.helmetSerial ||
                      "Não cadastrado";
                    const helmetMacBadge =
                      telemetry?.macAddress ||
                      matchedHelmet?.macAddress ||
                      "Não informado";
                    const helmetFirmware = matchedHelmet?.firmwareVersion || "Padrão ESP32";
                    const batteryLevel = Math.round(emp.battery ?? matchedHelmet?.battery ?? 100);
                    const isNodeEmergency = emp.status === "EMERGENCY" || (telemetry?.pontuacao ?? 0) >= 60;
                    const lastPacketTime = emp.lastSeen > 0
                      ? new Date(emp.lastSeen).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
                      : "Agora";

                    return (
                      <div
                        key={emp.id}
                        className={`bg-zinc-900/80 border-2 rounded-2xl p-6 shadow-2xl backdrop-blur-md transition-all flex flex-col justify-between ${isNodeEmergency
                            ? "border-red-500/70 shadow-red-950/30"
                            : "border-yellow-500/25 hover:border-yellow-500/50"
                          }`}
                      >
                        {/* Topo da Caixa do ESP32 */}
                        <div>
                          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 mb-4 border-b border-white/10">
                            <div className="flex items-center gap-3">
                              <div className={`px-3 py-2 rounded-xl border flex items-center gap-2 shrink-0 ${isNodeEmergency
                                  ? "bg-red-500/20 border-red-500/50 text-red-300"
                                  : "bg-yellow-500/15 border-yellow-500/40 text-yellow-400"
                                }`}>
                                <Cpu className="w-5 h-5" />
                                <div className="leading-tight">
                                  <span className="text-[9px] font-mono uppercase tracking-widest block text-zinc-400">
                                    {activeEspStreams.length >= 2
                                      ? streamIndex % 2 === 0
                                        ? "Painel Esquerdo • IP Fixo"
                                        : "Painel Direito • IP Fixo"
                                      : "Dispositivo Ativo • IP Fixo"}
                                  </span>
                                  <span className="text-xs font-mono font-extrabold">
                                    CAIXA ESP32 #{streamIndex + 1} • IP: {telemetry?.ip || "Direto"}
                                  </span>
                                </div>
                              </div>

                              <div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-base font-bold text-white">
                                    {emp.name}
                                  </span>
                                  <span className="px-2 py-0.5 rounded-md bg-green-500/10 border border-green-500/30 text-[10px] font-mono font-bold text-green-400">
                                    Vínculo 1:1 Verificado
                                  </span>
                                  {isNodeEmergency && (
                                    <span className="px-2.5 py-0.5 rounded-full bg-red-500/20 border border-red-500/40 text-[10px] font-bold uppercase text-red-400 animate-pulse">
                                      Impacto Crítico!
                                    </span>
                                  )}
                                </div>
                                <p className="text-[11px] text-zinc-400 mt-0.5 font-mono">
                                  Último pacote recebido às <strong className="text-zinc-200">{lastPacketTime}</strong> • Status:{" "}
                                  <strong className={isNodeEmergency ? "text-red-400" : "text-green-400"}>{emp.status}</strong>
                                </p>
                              </div>
                            </div>

                            <button
                              onClick={() => onNavigateToMap(emp.id)}
                              className="px-3.5 py-2 rounded-xl bg-zinc-800 hover:bg-yellow-500 text-zinc-200 hover:text-black border border-white/10 text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer shrink-0"
                            >
                              <MapPin className="w-3.5 h-3.5" />
                              Focar no Mapa
                            </button>
                          </div>

                          {/* Painel 1: Informações de Envio do ESP32 e Correlação 1:1 (Funcionário <-> Capacete) */}
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 mb-4">
                            {/* Caixa Interna A: Dados de Envio / Rede do ESP32 */}
                            <div className="bg-zinc-950/80 p-3.5 rounded-xl border border-white/10">
                              <div className="flex items-center justify-between mb-2">
                                <span className="text-[10px] font-bold text-yellow-500 uppercase tracking-widest flex items-center gap-1.5">
                                  <Wifi className="w-3.5 h-3.5" />
                                  Dados de Envio ESP32
                                </span>
                                <span className="w-2 h-2 rounded-full bg-green-500 animate-ping" />
                              </div>
                              <div className="space-y-1 text-[11px]">
                                <div className="flex justify-between text-zinc-400">
                                  <span>IP de Origem:</span>
                                  <strong className="font-mono text-zinc-200">{telemetry?.ip || "Via Gateway"}</strong>
                                </div>
                                <div className="flex justify-between text-zinc-400">
                                  <span>MAC Físico:</span>
                                  <strong className="font-mono text-zinc-200">{helmetMacBadge}</strong>
                                </div>
                                <div className="flex justify-between text-zinc-400">
                                  <span>Rede Wi-Fi:</span>
                                  <strong className="text-green-400 font-mono">{telemetry?.wifi || "CONECTADO"}</strong>
                                </div>
                                <div className="flex justify-between text-zinc-400">
                                  <span>Recepção:</span>
                                  <strong className="font-mono text-zinc-300">{lastPacketTime}</strong>
                                </div>
                              </div>
                            </div>

                            {/* Caixa Interna B: Funcionário Vinculado (1:1) */}
                            <div className="bg-zinc-950/80 p-3.5 rounded-xl border border-white/10">
                              <div className="flex items-center justify-between mb-2">
                                <span className="text-[10px] font-bold text-blue-400 uppercase tracking-widest flex items-center gap-1.5">
                                  <User className="w-3.5 h-3.5" />
                                  Funcionário (1:1)
                                </span>
                                <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-300 border border-blue-500/20">
                                  1 Operador
                                </span>
                              </div>
                              <div className="space-y-1 text-[11px]">
                                <div className="flex justify-between text-zinc-400">
                                  <span>Nome:</span>
                                  <strong className="text-white truncate max-w-[140px]">{emp.name}</strong>
                                </div>
                                <div className="flex justify-between text-zinc-400">
                                  <span>ID / Matrícula:</span>
                                  <strong className="font-mono text-zinc-200">{emp.matricula || emp.id}</strong>
                                </div>
                                <div className="flex justify-between text-zinc-400">
                                  <span>Cargo:</span>
                                  <strong className="text-zinc-300 truncate max-w-[140px]">{emp.roleFunction || "Não informado"}</strong>
                                </div>
                                <div className="flex justify-between text-zinc-400">
                                  <span>Setor:</span>
                                  <strong className="text-zinc-300 truncate max-w-[140px]">{emp.department || "Não informado"}</strong>
                                </div>
                              </div>
                            </div>

                            {/* Caixa Interna C: Capacete Vinculado (1:1) */}
                            <div className="bg-zinc-950/80 p-3.5 rounded-xl border border-white/10">
                              <div className="flex items-center justify-between mb-2">
                                <span className="text-[10px] font-bold text-yellow-400 uppercase tracking-widest flex items-center gap-1.5">
                                  <HardHat className="w-3.5 h-3.5" />
                                  Capacete EPI (1:1)
                                </span>
                                <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-yellow-500/10 text-yellow-300 border border-yellow-500/20">
                                  1 Capacete
                                </span>
                              </div>
                              <div className="space-y-1 text-[11px]">
                                <div className="flex justify-between text-zinc-400">
                                  <span>Código EPI:</span>
                                  <strong className="font-mono text-yellow-400">{helmetIdBadge}</strong>
                                </div>
                                <div className="flex justify-between text-zinc-400">
                                  <span>Nº de Série:</span>
                                  <strong className="font-mono text-zinc-200">{helmetSerialBadge}</strong>
                                </div>
                                <div className="flex justify-between text-zinc-400">
                                  <span>Bateria:</span>
                                  <strong className="text-green-400 font-mono flex items-center gap-1">
                                    <BatteryCharging className="w-3 h-3" />
                                    {batteryLevel}%
                                  </strong>
                                </div>
                                <div className="flex justify-between text-zinc-400">
                                  <span>Firmware:</span>
                                  <strong className="font-mono text-zinc-300">{helmetFirmware}</strong>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>

                        {/* Painel 2: Sensores desta Caixa ESP32 */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                          {/* Força G Atual */}
                          <div className="bg-zinc-950/70 p-3.5 rounded-xl border border-white/5">
                            <div className="flex justify-between items-start mb-1.5">
                              <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest">
                                {effectiveRole === "MASTER" ? "Aceleração (MPU6050)" : "Aceleração Cinemática"}
                              </span>
                              <Gauge className="w-4 h-4 text-yellow-500" />
                            </div>
                            <div className="text-2xl font-bold text-white font-mono">
                              {telemetry?.aceleracaoG !== undefined ? telemetry.aceleracaoG.toFixed(2) : "0.00"}{" "}
                              <span className="text-xs font-bold text-yellow-500 font-sans">G</span>
                            </div>
                            <p className="text-[10px] text-zinc-500 mt-1.5">
                              Pico Máximo:{" "}
                              <strong className="text-zinc-300">
                                {telemetry?.picoAceleracaoG !== undefined && telemetry.picoAceleracaoG > 0
                                  ? telemetry.picoAceleracaoG.toFixed(2)
                                  : telemetry?.picoG !== undefined && telemetry.picoG > 0
                                    ? telemetry.picoG.toFixed(2)
                                    : telemetry?.aceleracaoG !== undefined
                                      ? telemetry.aceleracaoG.toFixed(2)
                                      : "0.00"}{" "}
                                G
                              </strong>
                            </p>
                          </div>

                          {/* Pontuação de Risco / Impacto */}
                          <div className="bg-zinc-950/70 p-3.5 rounded-xl border border-white/5">
                            <div className="flex justify-between items-start mb-1.5">
                              <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest">
                                Pontuação Impacto
                              </span>
                              <Zap className="w-4 h-4 text-red-400" />
                            </div>
                            <div className="flex items-baseline gap-1">
                              <span
                                className={`text-2xl font-bold font-mono ${(telemetry?.pontuacao ?? 0) >= 60 ? "text-red-500" : "text-green-400"
                                  }`}
                              >
                                {telemetry?.pontuacao ?? 0}
                              </span>
                              <span className="text-xs font-bold text-zinc-500 font-mono">/100</span>
                            </div>
                            <div className="w-full bg-zinc-800 h-1.5 rounded-full overflow-hidden mt-2.5">
                              <div
                                className={`h-full transition-all duration-300 ${(telemetry?.pontuacao ?? 0) >= 60 ? "bg-red-500" : "bg-green-500"
                                  }`}
                                style={{ width: `${Math.min(Math.max(telemetry?.pontuacao ?? 0, 4), 100)}%` }}
                              />
                            </div>
                          </div>

                          {/* Sensores SW-420 e FC-04 */}
                          <div className="bg-zinc-950/70 p-3.5 rounded-xl border border-white/5 space-y-2">
                            <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest block">
                              {effectiveRole === "MASTER" ? "Sensores Digitais" : "Sensores de Proteção"}
                            </span>
                            <div className="flex justify-between items-center text-[11px]">
                              <span className="text-zinc-400">
                                {effectiveRole === "MASTER" ? "SW-420 (Vibração):" : "Vibração:"}
                              </span>
                              <span
                                className={`font-bold px-2 py-0.5 rounded text-[9px] uppercase ${telemetry?.vibracao
                                    ? "bg-red-500/20 text-red-400 border border-red-500/30"
                                    : "bg-zinc-800 text-zinc-400"
                                  }`}
                              >
                                {telemetry?.vibracao ? "Detectada" : "Estável"}
                              </span>
                            </div>
                            <div className="flex justify-between items-center text-[11px]">
                              <span className="text-zinc-400">
                                {effectiveRole === "MASTER" ? "FC-04 (Ruído/Som):" : "Acústico:"}
                              </span>
                              <span
                                className={`font-bold px-2 py-0.5 rounded text-[9px] uppercase ${telemetry?.som
                                    ? "bg-blue-500/20 text-blue-400 border border-blue-500/30"
                                    : "bg-zinc-800 text-zinc-400"
                                  }`}
                              >
                                {telemetry?.som ? "Som Ativo" : "Normal"}
                              </span>
                            </div>
                          </div>

                          {/* GPS NEO-6M & Satélites */}
                          <div className="bg-zinc-950/70 p-3.5 rounded-xl border border-white/5">
                            <div className="flex justify-between items-start mb-1.5">
                              <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-widest">
                                {effectiveRole === "MASTER" ? "GPS (NEO-6M)" : "Geolocalização"}
                              </span>
                              <MapPin className="w-4 h-4 text-yellow-500" />
                            </div>
                            <div className="text-[11px] space-y-1">
                              <div className="flex justify-between text-zinc-400">
                                <span>Sinal:</span>
                                <strong className={telemetry?.gpsValido ? "text-green-400" : "text-yellow-500"}>
                                  {telemetry?.gpsValido ? "Válido" : "Sem Fix"}
                                </strong>
                              </div>
                              <div className="flex justify-between text-zinc-400">
                                <span>Lat/Lng:</span>
                                <span className="font-mono text-[10px] text-zinc-200">
                                  {emp.lat.toFixed(4)}, {emp.lng.toFixed(4)}
                                </span>
                              </div>
                              <div className="flex justify-between text-zinc-400">
                                <span>Altitude:</span>
                                <span className="text-zinc-200">{telemetry?.altitude ?? 0} m</span>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                /* Estado Real quando nenhum ESP32 está enviando pacotes no momento (Sem dados falsos/seed) */
                <div className="bg-zinc-900/60 border border-white/10 rounded-2xl p-6 text-center">
                  <div className="w-12 h-12 rounded-2xl bg-zinc-800 border border-white/10 flex items-center justify-center mx-auto mb-3">
                    <Radio className="w-6 h-6 text-zinc-400" />
                  </div>
                  <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                    Nenhum Capacete ESP32 Transmitindo Pacotes no Momento
                  </h3>
                  <p className="text-xs text-zinc-400 max-w-xl mx-auto mt-1">
                    Assim que 1, 2 ou mais microcontroladores ESP32 enviarem dados simultaneamente para <code className="text-yellow-400 font-mono">/api/dados</code>, uma <strong>Caixa ESP32</strong> dedicada será aberta para cada dispositivo com seus dados de envio e correlação fiel 1:1 (Funcionário ↔ Capacete).
                  </p>

                  {employees.length > 0 && (
                    <div className="mt-5 pt-4 border-t border-white/5">
                      <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest mb-3">
                        Tabela de Correlação 1:1 Cadastrada no Supabase ({employees.length})
                      </p>
                      <div className="flex flex-wrap justify-center gap-2">
                        {employees.map((emp) => {
                          const h = resolveHelmetForOperator(emp);
                          return (
                            <div
                              key={emp.id}
                              className="px-3 py-1.5 rounded-xl bg-zinc-950 border border-white/5 text-xs flex items-center gap-2 text-zinc-300"
                            >
                              <HardHat className="w-3.5 h-3.5 text-yellow-500" />
                              <span className="font-semibold">{emp.name}</span>
                              <span className="text-[10px] font-mono text-zinc-500">({emp.matricula || emp.id})</span>
                              <span className="text-[10px] font-mono text-yellow-400">
                                ↔ {h ? `${h.id} [${h.serialNumber}]` : emp.assignedHelmetId || "Sem Capacete (Livre 1:1)"}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Bottom Sections: Atividades & Atalhos de Controle */}
            <div className="px-8 pb-8 grid grid-cols-1 lg:grid-cols-2 gap-8">
              {/* Atividades Recentes */}
              <section>
                <div className="flex items-center gap-2 mb-6">
                  <Bell className="w-4 h-4 text-zinc-500" />
                  <h2 className="text-xs font-bold text-zinc-400 uppercase tracking-widest">Atividades & Histórico</h2>
                </div>
                <div className="space-y-3">
                  {activities.length > 0 ? activities.slice(0, 5).map(act => (
                    <div key={act.id} className="bg-zinc-900/40 p-4 rounded-xl border border-white/5 flex items-start gap-4">
                      <div className={`w-2.5 h-2.5 rounded-full mt-1 ${act.type === "EMERGENCY" ? "bg-red-500 animate-pulse" :
                          act.type === "CONNECT" ? "bg-green-500" : "bg-yellow-500"
                        }`} />
                      <div className="flex-1">
                        <div className="flex justify-between items-start">
                          <h4 className="text-sm font-bold text-zinc-200">{act.title}</h4>
                          <span className="text-[10px] text-zinc-500">
                            {new Date(act.timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                          </span>
                        </div>
                        <p className="text-xs text-zinc-400 mt-1">{act.description}</p>
                        {act.employeeName && (
                          <p className="text-[10px] text-yellow-500/80 mt-1">{act.employeeName}</p>
                        )}
                      </div>
                    </div>
                  )) : (
                    <div className="text-zinc-600 text-xs italic p-4 bg-zinc-900/20 rounded-xl">
                      Nenhuma atividade crítica recente.
                    </div>
                  )}
                </div>
              </section>

              {/* Módulos do Sistema */}
              <section>
                <div className="flex items-center gap-2 mb-6">
                  <Monitor className="w-4 h-4 text-zinc-500" />
                  <h2 className="text-xs font-bold text-zinc-400 uppercase tracking-widest">Módulos Administrativos</h2>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {/* Capacetes */}
                  <button
                    onClick={onOpenHelmetModal}
                    className="bg-zinc-900/40 hover:bg-zinc-800/60 p-4 rounded-xl border border-white/5 flex items-center gap-4 transition-all text-left group"
                  >
                    <div className="w-10 h-10 rounded-xl bg-yellow-500/10 border border-yellow-500/20 flex items-center justify-center shrink-0">
                      <HardHat className="w-5 h-5 text-yellow-500" />
                    </div>
                    <div>
                      <span className="text-xs font-bold text-white uppercase tracking-wider block group-hover:text-yellow-400 transition-colors">
                        Capacetes
                      </span>
                      <span className="text-[10px] text-zinc-500">Firmware & Inspeção</span>
                    </div>
                  </button>

                  {/* Funcionários */}
                  <button
                    onClick={onOpenEmployeeModal}
                    className="bg-zinc-900/40 hover:bg-zinc-800/60 p-4 rounded-xl border border-white/5 flex items-center gap-4 transition-all text-left group"
                  >
                    <div className="w-10 h-10 rounded-xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center shrink-0">
                      <Users className="w-5 h-5 text-blue-400" />
                    </div>
                    <div>
                      <span className="text-xs font-bold text-white uppercase tracking-wider block group-hover:text-blue-300 transition-colors">
                        Operadores
                      </span>
                      <span className="text-[10px] text-zinc-500">RH & Turnos</span>
                    </div>
                  </button>

                  {/* Usuários RBAC */}
                  {effectiveRole !== "VIEWER" && (
                    <button
                      onClick={onOpenUserModal}
                      className="bg-zinc-900/40 hover:bg-zinc-800/60 p-4 rounded-xl border border-white/5 flex items-center gap-4 transition-all text-left group"
                    >
                      <div className="w-10 h-10 rounded-xl bg-purple-500/10 border border-purple-500/20 flex items-center justify-center shrink-0">
                        <Shield className="w-5 h-5 text-purple-400" />
                      </div>
                      <div>
                        <span className="text-xs font-bold text-white uppercase tracking-wider block group-hover:text-purple-300 transition-colors">
                          Acessos RBAC
                        </span>
                        <span className="text-[10px] text-zinc-500">Master & Permissões</span>
                      </div>
                    </button>
                  )}

                  {/* Normas & Laudos */}
                  <button
                    onClick={onOpenAnalyticsModal}
                    className="bg-zinc-900/40 hover:bg-zinc-800/60 p-4 rounded-xl border border-white/5 flex items-center gap-4 transition-all text-left group"
                  >
                    <div className="w-10 h-10 rounded-xl bg-green-500/10 border border-green-500/20 flex items-center justify-center shrink-0">
                      <FileCheck2 className="w-5 h-5 text-green-400" />
                    </div>
                    <div>
                      <span className="text-xs font-bold text-white uppercase tracking-wider block group-hover:text-green-300 transition-colors">
                        Normas & Laudos
                      </span>
                      <span className="text-[10px] text-zinc-500">
                        {effectiveRole === "MASTER" ? "NR-06, NR-12 & TCC" : "NR-06 & NR-12"}
                      </span>
                    </div>
                  </button>
                  {/* Histórico de Ocorrências */}
                  <button
                    onClick={() => switchTab("OCORRENCIAS")}
                    className="bg-zinc-900/40 hover:bg-zinc-800/60 p-4 rounded-xl border border-red-500/20 flex items-center gap-4 transition-all text-left group cursor-pointer"
                  >
                    <div className="w-10 h-10 rounded-xl bg-red-500/10 border border-red-500/20 flex items-center justify-center shrink-0">
                      <History className="w-5 h-5 text-red-400" />
                    </div>
                    <div>
                      <span className="text-xs font-bold text-white uppercase tracking-wider block group-hover:text-red-300 transition-colors">
                        Ocorrências ({accidents.length})
                      </span>
                      <span className="text-[10px] text-zinc-500">Histórico & Alertas 100/100</span>
                    </div>
                  </button>
                </div>
              </section>
            </div>
          </>
        )}

        {/* Footer com Políticas LGPD, Cookies e Acessibilidade */}
        <footer className="p-8 border-t border-white/5 mt-auto bg-zinc-950/60">
          <div className="max-w-7xl mx-auto flex flex-col md:flex-row items-center justify-between gap-4 text-center md:text-left">
            <div>
              <p className="text-xs font-semibold text-zinc-300">
                Industrial Safety Monitor • Sistema de Monitoramento IoT com ESP32
              </p>
              <p className="text-[10px] text-zinc-500 mt-0.5">
                Em conformidade com NR-06 (EPI), NR-12 (Segurança em Máquinas) e LGPD (Lei nº 13.709/2018)
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-4 text-[11px] text-zinc-400">
              {onOpenPrivacyPolicy && (
                <button
                  onClick={onOpenPrivacyPolicy}
                  className="hover:text-yellow-400 underline underline-offset-4 transition-colors flex items-center gap-1"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-yellow-500" />
                  <span>Política de Privacidade (LGPD)</span>
                </button>
              )}
              <button
                onClick={onOpenAnalyticsModal}
                className="hover:text-yellow-400 underline underline-offset-4 transition-colors flex items-center gap-1"
              >
                <FileCheck2 className="w-3.5 h-3.5 text-green-400" />
                <span>Normas NR-06 & NR-12</span>
              </button>

              {faqFormsUrl ? (
                <a
                  href={faqFormsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hover:text-yellow-400 underline underline-offset-4 transition-colors flex items-center gap-1 text-zinc-300 hover:text-white"
                  title="Central de Ajuda e Formulário de FAQ"
                >
                  <HelpCircle className="w-3.5 h-3.5 text-yellow-400" />
                  <span>Ajuda / FAQ</span>
                  <ExternalLink className="w-3 h-3 text-zinc-400" />
                </a>
              ) : effectiveRole === "MASTER" ? (
                <button
                  onClick={onOpenUserModal}
                  className="hover:text-yellow-400 underline underline-offset-4 transition-colors flex items-center gap-1 text-amber-400/90 group"
                  title="Configure a URL do Google Forms nas configurações do sistema"
                >
                  <HelpCircle className="w-3.5 h-3.5 text-amber-400" />
                  <span>Ajuda / FAQ</span>
                  <Settings className="w-3 h-3 text-amber-400/70 group-hover:rotate-45 transition-transform" />
                </button>
              ) : null}
            </div>
          </div>
        </footer>
      </main>

      {/* Menu Mobile Drawer */}
      <AnimatePresence>
        {showMobileMenu && (
          <>
            <div
              className="fixed inset-0 bg-black/70 z-40 md:hidden backdrop-blur-sm"
              onClick={() => setShowMobileMenu(false)}
            />
            <motion.div
              initial={{ opacity: 0, y: -20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
              className="fixed top-16 left-0 right-0 z-50 bg-zinc-900 border-b border-white/10 p-4 space-y-2 shadow-2xl md:hidden"
            >
              <p className="text-[10px] font-bold text-zinc-500 uppercase tracking-widest px-2 mb-1">Menu Rápido Mobile</p>

              <button
                onClick={() => { setShowMobileMenu(false); switchTab("PAINEL"); }}
                className={`w-full flex items-center gap-3 p-3 rounded-xl border text-xs font-semibold ${currentTab === "PAINEL"
                    ? "bg-yellow-500/15 border-yellow-500/40 text-yellow-400"
                    : "bg-zinc-950 border-white/5 text-white"
                  }`}
              >
                <LayoutDashboard className="w-4 h-4 text-yellow-500" />
                <span>Painel de Operações</span>
              </button>

              <button
                onClick={() => { setShowMobileMenu(false); switchTab("OCORRENCIAS"); }}
                className={`w-full flex items-center justify-between p-3 rounded-xl border text-xs font-semibold ${currentTab === "OCORRENCIAS"
                    ? "bg-red-600/20 border-red-500/50 text-red-300"
                    : "bg-zinc-950 border-white/5 text-white"
                  }`}
              >
                <div className="flex items-center gap-3">
                  <History className="w-4 h-4 text-red-400" />
                  <span>Histórico de Ocorrências</span>
                </div>
                <span className="px-2 py-0.5 rounded-full bg-red-600 text-white text-[10px] font-mono font-bold">
                  {accidents.length}
                </span>
              </button>

              <button
                onClick={() => { setShowMobileMenu(false); onOpenHelmetModal(); }}
                className="w-full flex items-center gap-3 p-3 rounded-xl bg-zinc-950 border border-white/5 text-xs text-white font-semibold"
              >
                <HardHat className="w-4 h-4 text-yellow-500" />
                <span>Capacetes Inteligentes</span>
              </button>

              <button
                onClick={() => { setShowMobileMenu(false); onOpenEmployeeModal(); }}
                className="w-full flex items-center gap-3 p-3 rounded-xl bg-zinc-950 border border-white/5 text-xs text-white font-semibold"
              >
                <Users className="w-4 h-4 text-yellow-500" />
                <span>Operadores de Campo</span>
              </button>

              {effectiveRole !== "VIEWER" && (
                <button
                  onClick={() => { setShowMobileMenu(false); onOpenUserModal(); }}
                  className="w-full flex items-center gap-3 p-3 rounded-xl bg-zinc-950 border border-white/5 text-xs text-white font-semibold"
                >
                  <Shield className="w-4 h-4 text-yellow-500" />
                  <span>Controle de Usuários RBAC</span>
                </button>
              )}

              <button
                onClick={() => { setShowMobileMenu(false); onOpenAnalyticsModal(); }}
                className="w-full flex items-center gap-3 p-3 rounded-xl bg-zinc-950 border border-white/5 text-xs text-white font-semibold"
              >
                <FileCheck2 className="w-4 h-4 text-yellow-500" />
                <span>Normas NR-06 & NR-12</span>
              </button>

              {faqFormsUrl ? (
                <a
                  href={faqFormsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => setShowMobileMenu(false)}
                  className="w-full flex items-center justify-between p-3 rounded-xl bg-zinc-950 border border-white/5 text-xs text-white font-semibold"
                >
                  <div className="flex items-center gap-3">
                    <HelpCircle className="w-4 h-4 text-yellow-500" />
                    <span>Ajuda / FAQ</span>
                  </div>
                  <ExternalLink className="w-3.5 h-3.5 text-zinc-400" />
                </a>
              ) : effectiveRole === "MASTER" ? (
                <button
                  onClick={() => { setShowMobileMenu(false); onOpenUserModal(); }}
                  className="w-full flex items-center justify-between p-3 rounded-xl bg-zinc-950 border border-white/5 text-xs text-amber-400 font-semibold"
                >
                  <div className="flex items-center gap-3">
                    <HelpCircle className="w-4 h-4 text-amber-400" />
                    <span>Ajuda / FAQ (Configurar URL)</span>
                  </div>
                  <Settings className="w-3.5 h-3.5 text-amber-400" />
                </button>
              ) : null}

              <button
                onClick={() => { setShowMobileMenu(false); onNavigateToMap(); }}
                className="w-full flex items-center gap-3 p-3 rounded-xl bg-yellow-500 text-black text-xs font-bold uppercase tracking-wider"
              >
                <MapIcon className="w-4 h-4" />
                <span>Ver Mapa ao Vivo</span>
              </button>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* Modal de Perfil do Usuário */}
      <ProfileModal
        isOpen={showProfileModal}
        onClose={() => setShowProfileModal(false)}
        user={currentUser}
        onUpdateUser={onUpdateUser}
      />
    </div>
  );
}
