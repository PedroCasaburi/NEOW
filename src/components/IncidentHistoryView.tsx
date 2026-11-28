import React, { useState } from "react";
import {
  ShieldAlert,
  Search,
  Filter,
  CheckCircle2,
  AlertTriangle,
  Clock,
  MapPin,
  Mail,
  Download,
  Volume2,
  HardHat,
  User,
  Gauge,
  Zap,
  Eye,
  BellRing,
  ExternalLink,
  Trash2
} from "lucide-react";
import { AccidentEvent, UserRole } from "../types";

interface IncidentHistoryViewProps {
  accidents: AccidentEvent[];
  userRole: UserRole;
  currentUsername: string;
  onAcknowledgeAccident: (accident: AccidentEvent) => Promise<void>;
  onAcknowledgeAll: () => Promise<void>;
  onInspectAccidentPopup: (accident: AccidentEvent) => void;
  onSendAccidentEmail: (accident: AccidentEvent) => Promise<void>;
  onNavigateToMap: (employeeId: string) => void;
  onSimulateCriticalAccident: () => void;
  onDeleteAccident?: (id: string) => Promise<void>;
}

export default function IncidentHistoryView({
  accidents,
  userRole,
  currentUsername,
  onAcknowledgeAccident,
  onAcknowledgeAll,
  onInspectAccidentPopup,
  onSendAccidentEmail,
  onNavigateToMap,
  onSimulateCriticalAccident,
  onDeleteAccident
}: IncidentHistoryViewProps) {
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "PENDING" | "ACKNOWLEDGED">("ALL");
  const [severityFilter, setSeverityFilter] = useState<"ALL" | "SCALE_100" | "SCALE_60">("ALL");
  const [sendingEmailId, setSendingEmailId] = useState<string | null>(null);

  const pendingCount = accidents.filter((a) => !a.acknowledged).length;
  const acknowledgedCount = accidents.filter((a) => a.acknowledged).length;
  const maxPeakG = accidents.reduce((max, a) => Math.max(max, a.picoG || a.aceleracaoG || 0), 0);
  const scale100Count = accidents.filter((a) => a.pontuacao >= 100).length;

  const filteredAccidents = accidents.filter((acc) => {
    const matchesStatus =
      statusFilter === "ALL" ||
      (statusFilter === "PENDING" && !acc.acknowledged) ||
      (statusFilter === "ACKNOWLEDGED" && acc.acknowledged);

    const matchesSeverity =
      severityFilter === "ALL" ||
      (severityFilter === "SCALE_100" && acc.pontuacao >= 100) ||
      (severityFilter === "SCALE_60" && acc.pontuacao >= 60 && acc.pontuacao < 100);

    const q = searchTerm.trim().toLowerCase();
    const matchesSearch =
      !q ||
      acc.id.toLowerCase().includes(q) ||
      acc.employeeName.toLowerCase().includes(q) ||
      acc.employeeId.toLowerCase().includes(q) ||
      (acc.helmetId && acc.helmetId.toLowerCase().includes(q)) ||
      (acc.helmetSerial && acc.helmetSerial.toLowerCase().includes(q)) ||
      (acc.ip && acc.ip.toLowerCase().includes(q));

    return matchesStatus && matchesSeverity && matchesSearch;
  });

  const handleExportCsv = () => {
    const headers = [
      "Protocolo",
      "Data_Hora",
      "Operador_ID",
      "Operador_Nome",
      "Capacete_ID",
      "IP_ESP32",
      "Escala_Impacto_0_100",
      "Aceleracao_G",
      "Pico_G",
      "Vibracao_SW420",
      "Som_FC04",
      "Latitude",
      "Longitude",
      "Status_Atendimento",
      "Reconhecido_Por",
      "Reconhecido_Em"
    ];
    const rows = filteredAccidents.map((a) => [
      a.id,
      new Date(a.timestamp).toLocaleString("pt-BR"),
      a.employeeId,
      `"${(a.employeeName || "").replace(/"/g, '""')}"`,
      a.helmetId || "ESP32",
      a.ip || "N/D",
      `${a.pontuacao}/100`,
      a.aceleracaoG.toFixed(2),
      a.picoG.toFixed(2),
      a.vibracao ? "SIM" : "NAO",
      a.som ? "SIM" : "NAO",
      a.lat.toFixed(6),
      a.lng.toFixed(6),
      a.acknowledged ? "RECONHECIDO" : "PENDENTE",
      a.acknowledgedBy || "",
      a.acknowledgedAt ? new Date(a.acknowledgedAt).toLocaleString("pt-BR") : ""
    ]);

    const csvContent = "data:text/csv;charset=utf-8,\uFEFF" + [headers.join(";"), ...rows.map((r) => r.join(";"))].join("\n");
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", `Historico_Ocorrencias_SafetyMonitor_${new Date().toISOString().split("T")[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="p-6 md:p-8 space-y-6">
      {/* Cabeçalho da Aba de Histórico de Ocorrências */}
      <div className="bg-zinc-900/80 border border-white/10 rounded-2xl p-6 backdrop-blur-md flex flex-col lg:flex-row lg:items-center justify-between gap-4 shadow-xl">
        <div className="flex items-start sm:items-center gap-4">
          <div className="w-12 h-12 rounded-2xl bg-red-500/15 border border-red-500/40 flex items-center justify-center shrink-0">
            <ShieldAlert className="w-6 h-6 text-red-400" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl md:text-2xl font-bold text-white tracking-tight">
                Histórico de Ocorrências & Acidentes do Sistema
              </h1>
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-red-500/15 text-red-400 border border-red-500/30">
                Escala 0–100 • Auditoria em Tempo Real
              </span>
            </div>
            <p className="text-xs text-zinc-400 mt-1">
              Registro oficial de impactos severos detectados pelos capacetes ESP32 (MPU6050 + SW-420 + FC-04 + GPS NEO-6M), com alerta sonoro imediato, pop-up de emergência e notificação via Resend.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onSimulateCriticalAccident}
            className="px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold uppercase tracking-wider flex items-center gap-2 shadow-lg shadow-red-950/50 transition-all cursor-pointer"
            title="Dispara um acidente de teste na escala 100/100 para validar Pop-up, Som, Histórico e E-mail"
          >
            <BellRing className="w-4 h-4 animate-bounce" />
            <span>Testar Alerta de Acidente (100/100)</span>
          </button>

          {pendingCount > 0 && (
            <button
              type="button"
              onClick={onAcknowledgeAll}
              className="px-4 py-2.5 rounded-xl bg-green-500/15 hover:bg-green-500/25 text-green-400 border border-green-500/30 text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Reconhecer Todas ({pendingCount})</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredAccidents.length === 0}
            className="px-4 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200 border border-white/10 text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer"
          >
            <Download className="w-4 h-4 text-yellow-500" />
            <span>Exportar CSV</span>
          </button>
        </div>
      </div>

      {/* Cards de Indicadores (KPIs do Histórico) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-zinc-900/70 border border-white/10 rounded-2xl p-5 flex items-center justify-between">
          <div>
            <span className="text-[10px] font-bold uppercase tracking-widest text-zinc-400 block">
              Total de Ocorrências
            </span>
            <span className="text-3xl font-extrabold text-white font-mono mt-1 block">
              {accidents.length}
            </span>
            <span className="text-[11px] text-zinc-500">Sincronizadas no Supabase</span>
          </div>
          <div className="w-11 h-11 rounded-xl bg-zinc-800 border border-white/10 flex items-center justify-center">
            <ShieldAlert className="w-5 h-5 text-yellow-500" />
          </div>
        </div>

        <div className="bg-zinc-900/70 border border-red-500/25 rounded-2xl p-5 flex items-center justify-between">
          <div>
            <span className="text-[10px] font-bold uppercase tracking-widest text-red-400 block">
              Pendentes de Atendimento
            </span>
            <span className={`text-3xl font-extrabold font-mono mt-1 block ${pendingCount > 0 ? "text-red-500 animate-pulse" : "text-zinc-400"}`}>
              {pendingCount}
            </span>
            <span className="text-[11px] text-zinc-500">Exigem ação do supervisor</span>
          </div>
          <div className="w-11 h-11 rounded-xl bg-red-500/10 border border-red-500/30 flex items-center justify-center">
            <AlertTriangle className="w-5 h-5 text-red-500" />
          </div>
        </div>

        <div className="bg-zinc-900/70 border border-green-500/20 rounded-2xl p-5 flex items-center justify-between">
          <div>
            <span className="text-[10px] font-bold uppercase tracking-widest text-green-400 block">
              Ocorrências Atendidas
            </span>
            <span className="text-3xl font-extrabold text-green-400 font-mono mt-1 block">
              {acknowledgedCount}
            </span>
            <span className="text-[11px] text-zinc-500">Auditadas por @{currentUsername}</span>
          </div>
          <div className="w-11 h-11 rounded-xl bg-green-500/10 border border-green-500/30 flex items-center justify-center">
            <CheckCircle2 className="w-5 h-5 text-green-400" />
          </div>
        </div>

        <div className="bg-zinc-900/70 border border-yellow-500/20 rounded-2xl p-5 flex items-center justify-between">
          <div>
            <span className="text-[10px] font-bold uppercase tracking-widest text-yellow-400 block">
              Pico Máximo / Escala 100
            </span>
            <span className="text-3xl font-extrabold text-yellow-400 font-mono mt-1 block">
              {maxPeakG.toFixed(1)} <span className="text-sm">G</span>
            </span>
            <span className="text-[11px] text-zinc-500">{scale100Count} evento(s) em 100/100</span>
          </div>
          <div className="w-11 h-11 rounded-xl bg-yellow-500/10 border border-yellow-500/30 flex items-center justify-center">
            <Gauge className="w-5 h-5 text-yellow-500" />
          </div>
        </div>
      </div>

      {/* Barra de Filtros e Pesquisa */}
      <div className="bg-zinc-900/60 border border-white/10 rounded-2xl p-4 flex flex-col md:flex-row items-center justify-between gap-3">
        <div className="relative w-full md:w-96">
          <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Buscar por operador, protocolo, capacete ou IP do ESP32..."
            className="w-full pl-10 pr-4 py-2.5 bg-zinc-950 border border-white/10 rounded-xl text-xs text-white placeholder:text-zinc-500 focus:outline-none focus:border-yellow-500"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5 w-full md:w-auto">
          <div className="flex items-center gap-1.5 text-xs text-zinc-400">
            <Filter className="w-3.5 h-3.5 text-yellow-500" />
            <span className="text-[10px] font-bold uppercase tracking-wider">Filtros:</span>
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as any)}
            className="px-3 py-2 bg-zinc-950 border border-white/10 rounded-xl text-xs text-zinc-200 focus:outline-none focus:border-yellow-500"
          >
            <option value="ALL">Todos os Status ({accidents.length})</option>
            <option value="PENDING">🚨 Pendentes de Atendimento ({pendingCount})</option>
            <option value="ACKNOWLEDGED">✅ Reconhecidas / Atendidas ({acknowledgedCount})</option>
          </select>

          <select
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value as any)}
            className="px-3 py-2 bg-zinc-950 border border-white/10 rounded-xl text-xs text-zinc-200 focus:outline-none focus:border-yellow-500"
          >
            <option value="ALL">Toda a Escala de Acidente (60 a 100)</option>
            <option value="SCALE_100">🔥 Escala Máxima Atingida (100/100)</option>
            <option value="SCALE_60">⚠️ Impacto Confirmado (60 a 99/100)</option>
          </select>
        </div>
      </div>

      {/* Lista de Ocorrências */}
      {filteredAccidents.length === 0 ? (
        <div className="bg-zinc-900/50 border border-white/10 rounded-2xl p-12 text-center space-y-3">
          <div className="w-14 h-14 rounded-2xl bg-zinc-800 border border-white/10 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-7 h-7 text-zinc-500" />
          </div>
          <h3 className="text-base font-bold text-white uppercase tracking-wider">
            Nenhuma ocorrência registrada com os filtros selecionados
          </h3>
          <p className="text-xs text-zinc-400 max-w-lg mx-auto">
            Quando o sensor do capacete ESP32 detectar um impacto na escala de acidente (ou atingir 100/100), o Pop-up sonoro abrirá instantaneamente e o evento ficará gravado neste histórico.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredAccidents.map((acc) => {
            const isMax = acc.pontuacao >= 100;
            const dateStr = new Date(acc.timestamp).toLocaleDateString("pt-BR");
            const timeStr = new Date(acc.timestamp).toLocaleTimeString("pt-BR", {
              hour: "2-digit",
              minute: "2-digit",
              second: "2-digit"
            });

            return (
              <div
                key={acc.id}
                className={`bg-zinc-900/80 border-2 rounded-2xl p-5 shadow-xl transition-all ${
                  !acc.acknowledged
                    ? "border-red-500/60 shadow-red-950/20"
                    : "border-white/10 hover:border-white/20"
                }`}
              >
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 mb-4 border-b border-white/10">
                  <div className="flex flex-wrap items-center gap-3">
                    <div
                      className={`px-3 py-2 rounded-xl border flex items-center gap-2 ${
                        !acc.acknowledged
                          ? "bg-red-500/20 border-red-500/50 text-red-300"
                          : "bg-zinc-800 border-white/10 text-zinc-300"
                      }`}
                    >
                      <AlertTriangle className="w-5 h-5" />
                      <div className="leading-tight">
                        <span className="text-[9px] font-mono uppercase tracking-widest block text-zinc-400">
                          Protocolo
                        </span>
                        <span className="text-xs font-mono font-extrabold">{acc.id}</span>
                      </div>
                    </div>

                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-base font-bold text-white flex items-center gap-1.5">
                          <User className="w-4 h-4 text-blue-400" />
                          {acc.employeeName} ({acc.employeeId})
                        </span>
                        <span className="px-2.5 py-0.5 rounded-md bg-yellow-500/15 border border-yellow-500/30 text-[11px] font-mono font-bold text-yellow-400 flex items-center gap-1">
                          <HardHat className="w-3.5 h-3.5" />
                          {acc.helmetId || "ESP32"} {acc.helmetSerial ? `[${acc.helmetSerial}]` : ""}
                        </span>
                        {acc.ip && (
                          <span className="px-2 py-0.5 rounded-md bg-zinc-800 border border-white/10 text-[10px] font-mono text-zinc-300">
                            IP ESP32: {acc.ip}
                          </span>
                        )}
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider ${
                            isMax
                              ? "bg-red-600 text-white"
                              : "bg-red-500/20 text-red-300 border border-red-500/40"
                          }`}
                        >
                          Escala: {acc.pontuacao}/100 {isMax ? "(MÁXIMO)" : ""}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-400 mt-1 font-mono">
                        <span className="flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5 text-zinc-500" />
                          {dateStr} às <strong className="text-zinc-200">{timeStr}</strong>
                        </span>
                        <span>•</span>
                        <span>
                          GPS: <strong className="text-zinc-200">{acc.lat.toFixed(5)}, {acc.lng.toFixed(5)}</strong>
                        </span>
                        {acc.acknowledged && (
                          <>
                            <span>•</span>
                            <span className="text-green-400">
                              Atendido por <strong>@{acc.acknowledgedBy || "supervisor"}</strong>
                              {acc.acknowledgedAt ? ` em ${new Date(acc.acknowledgedAt).toLocaleTimeString("pt-BR")}` : ""}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Ações da Ocorrência */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onInspectAccidentPopup(acc)}
                      className="px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-white/10 text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer"
                      title="Abrir Pop-up completo com todas as métricas desta ocorrência"
                    >
                      <Eye className="w-3.5 h-3.5 text-yellow-500" />
                      <span>Ver Pop-up</span>
                    </button>

                    <button
                      type="button"
                      disabled={sendingEmailId === acc.id}
                      onClick={async () => {
                        setSendingEmailId(acc.id);
                        try {
                          await onSendAccidentEmail(acc);
                        } finally {
                          setSendingEmailId(null);
                        }
                      }}
                      className="px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 border border-white/10 text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer"
                      title="Notificar esta ocorrência por e-mail via Resend"
                    >
                      <Mail className="w-3.5 h-3.5 text-yellow-500" />
                      <span>{sendingEmailId === acc.id ? "Enviando..." : "Notificar E-mail"}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => onNavigateToMap(acc.employeeId)}
                      className="px-3 py-2 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-white/10 text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 transition-all cursor-pointer"
                    >
                      <MapPin className="w-3.5 h-3.5 text-yellow-500" />
                      <span>Mapa</span>
                    </button>

                    {!acc.acknowledged ? (
                      <button
                        type="button"
                        onClick={() => onAcknowledgeAccident(acc)}
                        className="px-4 py-2 rounded-xl bg-green-500 hover:bg-green-400 text-black text-xs font-extrabold uppercase tracking-wider flex items-center gap-1.5 shadow-md transition-all cursor-pointer"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>Reconhecer</span>
                      </button>
                    ) : (
                      <span className="px-3 py-2 rounded-xl bg-green-500/10 border border-green-500/30 text-green-400 text-xs font-bold uppercase tracking-wider flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Reconhecido</span>
                      </span>
                    )}

                    {userRole === "MASTER" && onDeleteAccident && (
                      <button
                        type="button"
                        onClick={() => onDeleteAccident(acc.id)}
                        className="p-2 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/20 transition-colors cursor-pointer"
                        title="Excluir ocorrência (Admin Master)"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Métricas Detalhadas da Ocorrência */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                  <div className="bg-zinc-950/70 p-3 rounded-xl border border-white/5">
                    <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider block">
                      Escala de Impacto
                    </span>
                    <div className="text-lg font-extrabold font-mono text-red-400 mt-0.5">
                      {acc.pontuacao} <span className="text-xs text-zinc-500">/ 100</span>
                    </div>
                    <div className="w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden mt-1.5">
                      <div
                        className="h-full bg-red-500"
                        style={{ width: `${Math.min(100, Math.max(10, acc.pontuacao))}%` }}
                      />
                    </div>
                  </div>

                  <div className="bg-zinc-950/70 p-3 rounded-xl border border-white/5">
                    <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider block">
                      Aceleração (MPU6050)
                    </span>
                    <div className="text-lg font-extrabold font-mono text-white mt-0.5">
                      {acc.aceleracaoG.toFixed(2)} <span className="text-xs text-yellow-500">G</span>
                    </div>
                    <span className="text-[10px] text-zinc-500 font-mono">Vetor Resultante</span>
                  </div>

                  <div className="bg-zinc-950/70 p-3 rounded-xl border border-white/5">
                    <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider block">
                      Pico de Força G
                    </span>
                    <div className="text-lg font-extrabold font-mono text-yellow-400 mt-0.5">
                      {acc.picoG.toFixed(2)} <span className="text-xs text-yellow-500">G</span>
                    </div>
                    <span className="text-[10px] text-zinc-500 font-mono">Desaceleração Máx.</span>
                  </div>

                  <div className="bg-zinc-950/70 p-3 rounded-xl border border-white/5">
                    <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider block">
                      Vibração (SW-420)
                    </span>
                    <div className={`text-xs font-extrabold uppercase mt-1.5 ${acc.vibracao ? "text-red-400" : "text-zinc-500"}`}>
                      {acc.vibracao ? "Vibração Confirmada" : "Sem Vibração"}
                    </div>
                    <span className="text-[10px] text-zinc-500 font-mono">Sensor Piezo</span>
                  </div>

                  <div className="bg-zinc-950/70 p-3 rounded-xl border border-white/5">
                    <span className="text-[10px] font-bold text-zinc-400 uppercase tracking-wider block">
                      Acústico (FC-04)
                    </span>
                    <div className={`text-xs font-extrabold uppercase mt-1.5 ${acc.som ? "text-blue-400" : "text-zinc-500"}`}>
                      {acc.som ? "Ruído de Colisão" : "Sem Estampido"}
                    </div>
                    <span className="text-[10px] text-zinc-500 font-mono">Sensor Acústico</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
