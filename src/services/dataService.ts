/**
 * ============================================================================
 * INDUSTRIAL SAFETY MONITOR - DATA SERVICE (CORE DE DADOS HÍBRIDO)
 * ============================================================================
 * [GUIA PARA O SQUAD DE DESENVOLVIMENTO]
 * 
 * Este serviço é o ÚNICO ponto de entrada e saída de dados de toda a camada de
 * interface (React). Nenhum componente deve importar ou invocar o supabaseClient diretamente.
 * 
 * PADRÃO DE PERSISTÊNCIA DUAL & RESILIÊNCIA:
 * 1. Single Source of Truth (Cloud): Supabase PostgreSQL (PostgREST + Realtime CDC).
 * 2. Cache de Borda Offline-First (Local): LocalStorage estruturado.
 *    - Quando uma mutação ocorre, gravamos no LocalStorage E no Supabase de forma concorrente.
 *    - Se o Supabase estiver offline ou sem rede, a aplicação continua operando sem travar.
 * 3. Sincronização em Tempo Real (Realtime):
 *    - Inscrição via WebSocket no canal 'ism_realtime_channel'.
 *    - Heartbeat de background (a cada 5 segundos) que detecta inserts/updates remotos
 *      e atualiza a tela do usuário de forma reativa.
 * 4. Segurança & LGPD:
 *    - Senhas são sempre hasheadas com SHA-256 + salt antes da persistência.
 *    - CPFs são criptografados com AES-256-GCM em repouso.
 *    - Auditoria de segurança é gravada a cada alteração sensível.
 * ============================================================================
 */

import { supabase, isSupabaseConfigured } from "./supabaseClient";
import {
  getResendForgotPasswordEndpoints,
  getResendResetPasswordEndpoints,
  getResendAccidentAlertEndpoints,
  getResendApiBaseUrl
} from "./apiConfig";
import {
  Employee,
  Helmet,
  UserRecord,
  SafetyGuideline,
  AccidentEvent,
  UserProfile,
  UserRole,
  AppSetting,
  ActiveSession
} from "../types";
import {
  hashPassword,
  verifyPassword,
  createAuditLog,
  SecurityAuditRecord,
  maskCPF,
  sanitizeInput,
  encryptCPF,
  decryptCPF,
  isCPFEncrypted,
  isValidEmailStrict,
  generateSessionSignature,
  verifySessionSignature
} from "../utils/security";

// Tipos para comunicação bidirecional de eventos Supabase Realtime
export type RealtimeChangeType = "INSERT" | "UPDATE" | "DELETE";
export type RealtimeTableType = "users" | "employees" | "helmets" | "accident_events" | "safety_guidelines" | "app_settings";
export type RealtimeListener = (table: RealtimeTableType, event: RealtimeChangeType, record: any) => void;

export interface MutationResult<T = any> {
  success: boolean;
  message: string;
  data?: T;
}

export function safeIsoDate(val?: string | null): string | null {
  if (!val || typeof val !== "string" || val.trim() === "") return null;
  const trimmed = val.trim();
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(trimmed)) {
    const [d, m, y] = trimmed.split("/");
    const parsed = new Date(`${y}-${m}-${d}T00:00:00.000Z`);
    return isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const parsed = new Date(`${trimmed}T00:00:00.000Z`);
    return isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  const parsed = new Date(trimmed);
  return isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

// ============================================================
// INICIALIZAÇÃO DE CACHE LOCAL SEM SEED DATA FICTÍCIO
// Os dados reais vêm exclusivamente do banco Supabase (PostgreSQL)
// ============================================================

const EMPTY_USERS: UserRecord[] = [];
const EMPTY_HELMETS: Helmet[] = [];
const EMPTY_EMPLOYEES: Employee[] = [];
const EMPTY_GUIDELINES: SafetyGuideline[] = [];
const EMPTY_ACCIDENTS: AccidentEvent[] = [];

// Constantes de Sessão e Segurança de Acesso
export const SESSION_STORAGE_KEY = "ism_active_session";
export const SESSION_IDLE_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutos de inatividade máxima
export const SESSION_WARNING_BEFORE_MS = 2 * 60 * 1000; // Aviso faltando 2 minutos
export const SESSION_ABSOLUTE_MAX_MS = 8 * 60 * 60 * 1000; // Expiração absoluta de 8 horas (turno industrial)

// Funções utilitárias para armazenamento local
function getFromStorage<T>(key: string, defaultVal: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return defaultVal;
    return JSON.parse(raw);
  } catch {
    return defaultVal;
  }
}

function saveToStorage<T>(key: string, data: T) {
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch (err) {
    console.error(`Erro ao gravar ${key} no localStorage:`, err);
  }
}

// ============================================================
// DETECTOR E EXPURGO AUTOMÁTICO DE DADOS DE INICIALIZAÇÃO (SEED DATA)
// Garante que apenas dados cadastrados posteriormente aos seeds sejam ativados
// ============================================================
const LEGACY_SEED_HELMET_SERIALS = new Set([
  "CAP-2026-ESP01",
  "CAP-2026-ESP02",
  "CAP-2026-ESP03",
  "CAP-2026-ESP04"
]);

const LEGACY_SEED_HELMET_MACS = new Set([
  "24:6F:28:B4:7E:10",
  "24:6F:28:B4:7E:11",
  "24:6F:28:B4:7E:12",
  "24:6F:28:B4:7E:13"
]);

const LEGACY_SEED_EMPLOYEE_MATRICULAS = new Set([
  "IND-1044",
  "IND-1045",
  "IND-1046",
  "IND-1047",
  "IND-1048"
]);

const LEGACY_SEED_EMPLOYEE_CONTACTS = new Set([
  "(11) 98888-1111 (Esposa - Mariana)",
  "(11) 97777-2222 (Mãe - Cláudia)",
  "(11) 96666-3333 (Irmão - Roberto)",
  "(11) 95555-4444 (Esposa - Fernanda)",
  "(11) 94444-5555 (Esposa - Carla)"
]);

const LEGACY_SEED_USER_EMAILS = new Set([
  "adminmaster@industrial.com",
  "gbxm.seguranca@industrial.com",
  "visualizador@industrial.com"
]);

const LEGACY_SEED_USER_IDS = new Set([
  "USR-000",
  "USR-001",
  "USR-002",
  "USR-003"
]);

const LEGACY_SEED_ACCIDENT_IDS = new Set([
  "ACC-001",
  "ACC-2026-001"
]);

export function isLegacySeedHelmet(h: any): boolean {
  if (!h) return false;
  const serial = String(h.serial_number || h.serialNumber || "").trim().toUpperCase();
  const mac = String(h.mac_address || h.macAddress || "").trim().toUpperCase();
  const compId = String(h.company_id || h.companyId || "").trim().toUpperCase();
  if (LEGACY_SEED_HELMET_SERIALS.has(serial)) return true;
  if (LEGACY_SEED_HELMET_MACS.has(mac)) return true;
  if (compId === "COMP-001" && /^HELM-00[1-4]$/i.test(String(h.id || ""))) return true;
  return false;
}

export function isLegacySeedEmployee(e: any): boolean {
  if (!e) return false;
  const matricula = String(e.matricula || "").trim().toUpperCase();
  const contact = String(e.emergency_contact || e.emergencyContact || "").trim();
  const roleFn = String(e.role_function || e.roleFunction || "").trim();
  const compId = String(e.company_id || e.companyId || "").trim().toUpperCase();
  if (LEGACY_SEED_EMPLOYEE_MATRICULAS.has(matricula)) return true;
  if (LEGACY_SEED_EMPLOYEE_CONTACTS.has(contact)) return true;
  if (roleFn === "Operador Industrial / Protótipo ESP32") return true;
  if (compId === "COMP-001" && /^EMP00[1-5]$/i.test(String(e.id || ""))) return true;
  return false;
}

export function isLegacySeedUser(u: any): boolean {
  if (!u) return false;
  const email = String(u.email || "").trim().toLowerCase();
  const id = String(u.id || "").trim().toUpperCase();
  if (LEGACY_SEED_USER_EMAILS.has(email)) return true;
  if (LEGACY_SEED_USER_IDS.has(id) && email.endsWith("@industrial.com")) return true;
  return false;
}

export function isLegacySeedAccident(a: any): boolean {
  if (!a) return false;
  const id = String(a.id || "").trim().toUpperCase();
  return LEGACY_SEED_ACCIDENT_IDS.has(id);
}

// Remove registros de seed data do LocalStorage e do Supabase Cloud automaticamente
async function purgeAllLegacySeedData() {
  if (typeof window !== "undefined") {
    try {
      const localUsers = getFromStorage<UserRecord[]>("ism_users", EMPTY_USERS).filter(u => !isLegacySeedUser(u));
      const localHelmets = getFromStorage<Helmet[]>("ism_helmets", EMPTY_HELMETS).filter(h => !isLegacySeedHelmet(h));
      const localEmployees = getFromStorage<Employee[]>("ism_employees", EMPTY_EMPLOYEES).filter(e => !isLegacySeedEmployee(e));
      const localAccidents = getFromStorage<AccidentEvent[]>("ism_accidents", EMPTY_ACCIDENTS).filter(a => !isLegacySeedAccident(a));
      saveToStorage("ism_users", localUsers);
      saveToStorage("ism_helmets", localHelmets);
      saveToStorage("ism_employees", localEmployees);
      saveToStorage("ism_accidents", localAccidents);
      localStorage.removeItem("ism_guidelines");
      localStorage.setItem("ism_seed_purged_v4", "true");
    } catch { }
  }

  if (supabase) {
    try {
      await Promise.allSettled([
        supabase.from("accident_events").delete().in("id", ["ACC-001", "ACC-2026-001"]),
        supabase.from("helmets").delete().in("serial_number", ["CAP-2026-ESP01", "CAP-2026-ESP02", "CAP-2026-ESP03", "CAP-2026-ESP04"]),
        supabase.from("employees").delete().in("matricula", ["IND-1044", "IND-1045", "IND-1046", "IND-1047", "IND-1048"]),
        supabase.from("users").delete().in("email", ["adminmaster@industrial.com", "gbxm.seguranca@industrial.com", "visualizador@industrial.com"])
      ]);
    } catch { }
  }
}
void purgeAllLegacySeedData();

/**
 * Garante relação estrita e bijetora 1:1 entre Funcionários (employees) e Capacetes (helmets).
 * - Um Funcionário só pode ter no máximo 1 Capacete.
 * - Um Capacete só pode ter no máximo 1 Funcionário.
 */
function reconcileOneToOnePairings(
  rawEmployees: Employee[],
  rawHelmets: Helmet[]
): { employees: Employee[]; helmets: Helmet[] } {
  const usedHelmetIds = new Set<string>();
  const usedEmployeeIds = new Set<string>();

  const helmetById = new Map<string, Helmet>();
  rawHelmets.forEach((h) => helmetById.set(h.id, { ...h }));

  const empById = new Map<string, Employee>();
  rawEmployees.forEach((e) => empById.set(e.id, { ...e }));

  // 1. Prioriza vínculos explícitos válidos a partir dos funcionários (1:1 estrito)
  const reconciledEmployees: Employee[] = rawEmployees.map((emp) => {
    const copy: Employee = { ...emp };
    let candidateHelmetId =
      copy.assignedHelmetId && helmetById.has(copy.assignedHelmetId)
        ? copy.assignedHelmetId
        : null;

    if (!candidateHelmetId) {
      const helmPointingToEmp = rawHelmets.find(
        (h) => h.assignedEmployeeId === copy.id && !usedHelmetIds.has(h.id)
      );
      if (helmPointingToEmp) {
        candidateHelmetId = helmPointingToEmp.id;
      }
    }

    if (candidateHelmetId && !usedHelmetIds.has(candidateHelmetId)) {
      usedHelmetIds.add(candidateHelmetId);
      usedEmployeeIds.add(copy.id);
      const helmObj = helmetById.get(candidateHelmetId);
      copy.assignedHelmetId = candidateHelmetId;
      copy.assignedHelmetSerial = helmObj?.serialNumber || copy.assignedHelmetSerial || null;
    } else {
      copy.assignedHelmetId = null;
      copy.assignedHelmetSerial = null;
    }
    return copy;
  });

  // 2. Sincroniza capacetes para refletir exatamente os mesmos pares 1:1
  const reconciledHelmets: Helmet[] = rawHelmets.map((helm) => {
    const copy: Helmet = { ...helm };
    const matchedEmp = reconciledEmployees.find((e) => e.assignedHelmetId === copy.id);

    if (matchedEmp) {
      copy.assignedEmployeeId = matchedEmp.id;
      copy.assignedEmployeeName = matchedEmp.name;
      if (copy.status === "AVAILABLE") {
        copy.status = "IN_USE";
      }
    } else if (
      copy.assignedEmployeeId &&
      empById.has(copy.assignedEmployeeId) &&
      !usedEmployeeIds.has(copy.assignedEmployeeId) &&
      !usedHelmetIds.has(copy.id)
    ) {
      const targetEmp = reconciledEmployees.find((e) => e.id === copy.assignedEmployeeId);
      if (targetEmp) {
        usedHelmetIds.add(copy.id);
        usedEmployeeIds.add(targetEmp.id);
        targetEmp.assignedHelmetId = copy.id;
        targetEmp.assignedHelmetSerial = copy.serialNumber;
        copy.assignedEmployeeName = targetEmp.name;
        if (copy.status === "AVAILABLE") {
          copy.status = "IN_USE";
        }
      } else {
        copy.assignedEmployeeId = null;
        copy.assignedEmployeeName = null;
        if (copy.status === "IN_USE") copy.status = "AVAILABLE";
      }
    } else {
      copy.assignedEmployeeId = null;
      copy.assignedEmployeeName = null;
      if (copy.status === "IN_USE") {
        copy.status = "AVAILABLE";
      }
    }
    return copy;
  });

  return { employees: reconciledEmployees, helmets: reconciledHelmets };
}

// ============================================================
// CANAL DE SINCRONIZAÇÃO BIDIRECIONAL EM TEMPO REAL (SUPABASE REALTIME)
// ============================================================
const realtimeListeners: Set<RealtimeListener> = new Set();

function notifyRealtimeListeners(table: RealtimeTableType, event: RealtimeChangeType, record: any) {
  realtimeListeners.forEach((listener) => {
    try {
      listener(table, event, record);
    } catch (e) {
      console.error("[Realtime] Erro ao disparar ouvinte:", e);
    }
  });
}

// Inicializa canal WebSocket Realtime do Supabase se o cliente estiver ativo
if (supabase) {
  try {
    const channel = supabase.channel("ism_realtime_bidirectional_channel");

    channel
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "users" },
        (payload) => {
          console.log("[Supabase Realtime] Alteração na tabela users detectada na raiz:", payload);
          const localUsers = getFromStorage<UserRecord[]>("ism_users", EMPTY_USERS);

          if (payload.eventType === "INSERT") {
            const u = payload.new as any;
            const mapped: UserRecord = {
              id: u.id,
              firstName: u.first_name || "Usuário",
              lastName: u.last_name || "",
              username: u.username,
              role: (u.role as UserRole) || "VIEWER",
              password: u.password,
              cpf: u.cpf || "",
              position: u.position || "",
              department: u.department || "",
              email: u.email || "",
              phone: u.phone || "",
              active: u.active ?? true,
              companyId: u.company_id,
              createdAt: u.created_at
            };
            const existingIdx = localUsers.findIndex(x => x.username === mapped.username || (x.id && x.id === mapped.id));
            if (existingIdx >= 0) {
              localUsers[existingIdx] = mapped;
            } else {
              localUsers.unshift(mapped);
            }
            saveToStorage("ism_users", localUsers);
            notifyRealtimeListeners("users", "INSERT", mapped);
          } else if (payload.eventType === "UPDATE") {
            const u = payload.new as any;
            const idx = localUsers.findIndex(x => x.username === u.username || (x.id && x.id === u.id));
            if (idx >= 0) {
              localUsers[idx] = {
                ...localUsers[idx],
                firstName: u.first_name,
                lastName: u.last_name,
                role: u.role as UserRole,
                cpf: u.cpf || "",
                position: u.position || "",
                department: u.department || "",
                email: u.email || "",
                phone: u.phone || "",
                active: u.active ?? true
              };
              saveToStorage("ism_users", localUsers);
              notifyRealtimeListeners("users", "UPDATE", localUsers[idx]);
            }
          } else if (payload.eventType === "DELETE") {
            const old = payload.old as any;
            const filtered = localUsers.filter(x => x.id !== old.id && x.username !== old.username);
            saveToStorage("ism_users", filtered);
            notifyRealtimeListeners("users", "DELETE", old);
          }
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "employees" },
        (payload) => {
          console.log("[Supabase Realtime] Alteração na tabela employees detectada na raiz:", payload);
          const localEmps = getFromStorage<Employee[]>("ism_employees", EMPTY_EMPLOYEES);

          if (payload.eventType === "INSERT") {
            const e = payload.new as any;
            const mapped: Employee = {
              id: e.id,
              name: e.name,
              cpf: e.cpf,
              matricula: e.matricula,
              roleFunction: e.role_function,
              department: e.department,
              shift: e.shift,
              emergencyContact: e.emergency_contact,
              status: e.status,
              lat: typeof e.lat === "number" ? e.lat : -23.5505,
              lng: typeof e.lng === "number" ? e.lng : -46.6333,
              lastSeen: Number(e.last_seen) || Date.now(),
              battery: typeof e.battery === "number" ? e.battery : 100,
              assignedHelmetId: e.assigned_helmet_id
            };
            const existingIdx = localEmps.findIndex(x => x.id === mapped.id);
            if (existingIdx >= 0) {
              localEmps[existingIdx] = mapped;
            } else {
              localEmps.push(mapped);
            }
            saveToStorage("ism_employees", localEmps);
            notifyRealtimeListeners("employees", "INSERT", mapped);
          } else if (payload.eventType === "UPDATE") {
            const e = payload.new as any;
            const idx = localEmps.findIndex(x => x.id === e.id);
            if (idx >= 0) {
              localEmps[idx] = {
                ...localEmps[idx],
                name: e.name || localEmps[idx].name,
                cpf: e.cpf || localEmps[idx].cpf,
                matricula: e.matricula || localEmps[idx].matricula,
                roleFunction: e.role_function || localEmps[idx].roleFunction,
                department: e.department || localEmps[idx].department,
                shift: e.shift || localEmps[idx].shift,
                emergencyContact: e.emergency_contact || localEmps[idx].emergencyContact,
                status: e.status || localEmps[idx].status,
                lat: typeof e.lat === "number" ? e.lat : localEmps[idx].lat,
                lng: typeof e.lng === "number" ? e.lng : localEmps[idx].lng,
                battery: typeof e.battery === "number" ? e.battery : localEmps[idx].battery,
                lastSeen: Number(e.last_seen) || localEmps[idx].lastSeen,
                assignedHelmetId: e.assigned_helmet_id
              };
              saveToStorage("ism_employees", localEmps);
              notifyRealtimeListeners("employees", "UPDATE", localEmps[idx]);
            }
          } else if (payload.eventType === "DELETE") {
            const old = payload.old as any;
            const filtered = localEmps.filter(x => x.id !== old.id);
            saveToStorage("ism_employees", filtered);
            notifyRealtimeListeners("employees", "DELETE", old);
          }
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "helmets" },
        (payload) => {
          console.log("[Supabase Realtime] Alteração na tabela helmets detectada na raiz:", payload);
          const localHelms = getFromStorage<Helmet[]>("ism_helmets", EMPTY_HELMETS);

          if (payload.eventType === "INSERT") {
            const h = payload.new as any;
            const mapped: Helmet = {
              id: h.id,
              serialNumber: h.serial_number,
              macAddress: h.mac_address,
              firmwareVersion: h.firmware_version,
              battery: h.battery,
              status: h.status,
              lastCalibration: h.last_calibration ? h.last_calibration.split("T")[0] : undefined,
              nextInspection: h.next_inspection ? h.next_inspection.split("T")[0] : undefined,
              assignedEmployeeId: h.assigned_employee_id,
              companyId: h.company_id
            };
            const existingIdx = localHelms.findIndex(x => x.id === mapped.id);
            if (existingIdx >= 0) {
              localHelms[existingIdx] = mapped;
            } else {
              localHelms.push(mapped);
            }
            saveToStorage("ism_helmets", localHelms);
            notifyRealtimeListeners("helmets", "INSERT", mapped);
          } else if (payload.eventType === "UPDATE") {
            const h = payload.new as any;
            const idx = localHelms.findIndex(x => x.id === h.id);
            if (idx >= 0) {
              localHelms[idx] = {
                ...localHelms[idx],
                serialNumber: h.serial_number || localHelms[idx].serialNumber,
                battery: typeof h.battery === "number" ? h.battery : localHelms[idx].battery,
                status: h.status || localHelms[idx].status,
                assignedEmployeeId: h.assigned_employee_id
              };
              saveToStorage("ism_helmets", localHelms);
              notifyRealtimeListeners("helmets", "UPDATE", localHelms[idx]);
            }
          } else if (payload.eventType === "DELETE") {
            const old = payload.old as any;
            const filtered = localHelms.filter(x => x.id !== old.id);
            saveToStorage("ism_helmets", filtered);
            notifyRealtimeListeners("helmets", "DELETE", old);
          }
        }
      )
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "accident_events" },
        (payload) => {
          console.log("[Supabase Realtime] Novo alerta de impacto recebido da raiz:", payload);
          const localAcc = getFromStorage<AccidentEvent[]>("ism_accidents", EMPTY_ACCIDENTS);
          const a = payload.new as any;
          const mapped: AccidentEvent = {
            id: a.id,
            timestamp: Number(a.timestamp),
            employeeId: a.employee_id,
            employeeName: a.employee_name,
            aceleracaoG: a.aceleracao_g,
            picoG: a.pico_g,
            pontuacao: a.pontuacao,
            lat: a.lat,
            lng: a.lng,
            vibracao: a.vibracao,
            som: a.som,
            acknowledged: a.acknowledged
          };
          if (!localAcc.some(x => x.id === mapped.id)) {
            localAcc.unshift(mapped);
            saveToStorage("ism_accidents", localAcc.slice(0, 50));
          }
          notifyRealtimeListeners("accident_events", "INSERT", mapped);
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "app_settings" },
        (payload) => {
          console.log("[Supabase Realtime] Alteração na tabela app_settings detectada na raiz:", payload);
          const localSettings = getFromStorage<Record<string, string>>("ism_app_settings", { faq_forms_url: "" });

          if (payload.eventType === "INSERT" || payload.eventType === "UPDATE") {
            const item = payload.new as any;
            if (item && item.key) {
              localSettings[item.key] = item.value ?? "";
              saveToStorage("ism_app_settings", localSettings);
              notifyRealtimeListeners("app_settings", payload.eventType, {
                key: item.key,
                value: item.value ?? "",
                description: item.description,
                updatedBy: item.updated_by,
                updatedAt: item.updated_at
              });
            }
          } else if (payload.eventType === "DELETE") {
            const old = payload.old as any;
            if (old && old.key) {
              delete localSettings[old.key];
              saveToStorage("ism_app_settings", localSettings);
              notifyRealtimeListeners("app_settings", "DELETE", old);
            }
          }
        }
      )
      .subscribe((status) => {
        console.log(`[Supabase Realtime] Conexão bidirecional ativa: status = ${status}`);
      });
  } catch (err) {
    console.warn("[Supabase Realtime] Não foi possível assinar canal em tempo real:", err);
  }
}

// ============================================================
// CICLO DE SINCRONIZAÇÃO ATIVA BIDIRECIONAL (SMART HEARTBEAT SYNC)
// Detecta cadastros e edições feitas diretamente no Supabase (Table Editor / SQL)
// ============================================================
let isSyncRunning = false;

async function runBidirectionalHeartbeatSync() {
  if (!supabase || isSyncRunning) return;
  if (typeof document !== "undefined" && document.hidden) return;

  isSyncRunning = true;
  try {
    // 1. Sincronizar Usuários (ignorando qualquer registro de seed data)
    const { data: dbUsers, error: uErr } = await supabase.from("users").select("*");
    if (!uErr && dbUsers) {
      const realDbUsers = dbUsers.filter(u => !isLegacySeedUser(u));
      const currentLocalUsers = getFromStorage<UserRecord[]>("ism_users", EMPTY_USERS).filter(u => !isLegacySeedUser(u));
      let usersChanged = false;
      // Descriptografa CPF de cada usuário sincronizado (AES-GCM)
      const mapped: UserRecord[] = await Promise.all(realDbUsers.map(async u => ({
        id: u.id,
        firstName: u.first_name || "",
        lastName: u.last_name || "",
        username: u.username,
        role: (u.role as UserRole) || "VIEWER",
        cpf: await decryptCPF(u.cpf || ""),
        position: u.position || "",
        department: u.department || "",
        email: u.email || "",
        phone: u.phone || "",
        active: u.active ?? true,
        companyId: u.company_id,
        createdAt: u.created_at
      })));

      for (const m of mapped) {
        const found = currentLocalUsers.find(x => x.username === m.username || (x.id && x.id === m.id));
        if (!found) {
          usersChanged = true;
          notifyRealtimeListeners("users", "INSERT", m);
        } else if (
          found.firstName !== m.firstName ||
          found.lastName !== m.lastName ||
          found.role !== m.role ||
          found.email !== m.email ||
          found.phone !== m.phone ||
          found.department !== m.department ||
          found.position !== m.position ||
          found.active !== m.active
        ) {
          usersChanged = true;
          notifyRealtimeListeners("users", "UPDATE", m);
        }
      }
      for (const loc of currentLocalUsers) {
        if (!mapped.some(m => m.username === loc.username || (m.id && m.id === loc.id))) {
          usersChanged = true;
          notifyRealtimeListeners("users", "DELETE", loc);
        }
      }
      if (usersChanged) {
        saveToStorage("ism_users", mapped);
      }
    }

    // 2. Sincronizar Capacetes (ignorando qualquer registro de seed data)
    const { data: dbHelmets, error: hErr } = await supabase.from("helmets").select("*");
    if (!hErr && dbHelmets) {
      const realDbHelmets = dbHelmets.filter(h => !isLegacySeedHelmet(h));
      const currentLocalHelmets = getFromStorage<Helmet[]>("ism_helmets", EMPTY_HELMETS).filter(h => !isLegacySeedHelmet(h));
      let helmetsChanged = false;
      const mappedH: Helmet[] = realDbHelmets.map(h => ({
        id: h.id,
        serialNumber: h.serial_number,
        macAddress: h.mac_address,
        firmwareVersion: h.firmware_version,
        battery: h.battery,
        status: h.status,
        lastCalibration: h.last_calibration ? h.last_calibration.split("T")[0] : undefined,
        nextInspection: h.next_inspection ? h.next_inspection.split("T")[0] : undefined,
        assignedEmployeeId: h.assigned_employee_id,
        companyId: h.company_id
      }));

      for (const mh of mappedH) {
        const foundH = currentLocalHelmets.find(x => x.id === mh.id);
        if (!foundH) {
          helmetsChanged = true;
          notifyRealtimeListeners("helmets", "INSERT", mh);
        } else if (
          foundH.battery !== mh.battery ||
          foundH.status !== mh.status ||
          foundH.assignedEmployeeId !== mh.assignedEmployeeId ||
          foundH.serialNumber !== mh.serialNumber ||
          foundH.firmwareVersion !== mh.firmwareVersion ||
          foundH.macAddress !== mh.macAddress ||
          foundH.lastCalibration !== mh.lastCalibration ||
          foundH.nextInspection !== mh.nextInspection
        ) {
          helmetsChanged = true;
          notifyRealtimeListeners("helmets", "UPDATE", mh);
        }
      }
      for (const locH of currentLocalHelmets) {
        if (!mappedH.some(m => m.id === locH.id)) {
          helmetsChanged = true;
          notifyRealtimeListeners("helmets", "DELETE", locH);
        }
      }
      if (helmetsChanged) {
        saveToStorage("ism_helmets", mappedH);
      }
    }

    // 3. Sincronizar Funcionários (ignorando qualquer registro de seed data)
    const { data: dbEmps, error: eErr } = await supabase.from("employees").select("*");
    if (!eErr && dbEmps) {
      const realDbEmps = dbEmps.filter(e => !isLegacySeedEmployee(e));
      const currentLocalEmps = getFromStorage<Employee[]>("ism_employees", EMPTY_EMPLOYEES).filter(e => !isLegacySeedEmployee(e));
      let empsChanged = false;
      const mappedE: Employee[] = realDbEmps.map(e => ({
        id: e.id,
        name: e.name,
        cpf: e.cpf,
        matricula: e.matricula,
        roleFunction: e.role_function,
        department: e.department,
        shift: e.shift,
        emergencyContact: e.emergency_contact,
        status: e.status,
        lat: typeof e.lat === "number" ? e.lat : -23.5505,
        lng: typeof e.lng === "number" ? e.lng : -46.6333,
        lastSeen: Number(e.last_seen) || 0,
        battery: typeof e.battery === "number" ? e.battery : 100,
        assignedHelmetId: e.assigned_helmet_id
      }));

      for (const me of mappedE) {
        const foundE = currentLocalEmps.find(x => x.id === me.id);
        if (!foundE) {
          empsChanged = true;
          notifyRealtimeListeners("employees", "INSERT", me);
        } else if (
          foundE.status !== me.status ||
          foundE.name !== me.name ||
          foundE.assignedHelmetId !== me.assignedHelmetId ||
          foundE.battery !== me.battery ||
          foundE.department !== me.department ||
          foundE.shift !== me.shift ||
          foundE.roleFunction !== me.roleFunction
        ) {
          empsChanged = true;
          notifyRealtimeListeners("employees", "UPDATE", me);
        }
      }
      for (const locE of currentLocalEmps) {
        if (!mappedE.some(m => m.id === locE.id)) {
          empsChanged = true;
          notifyRealtimeListeners("employees", "DELETE", locE);
        }
      }
      if (empsChanged) {
        saveToStorage("ism_employees", mappedE);
      }
    }
  } catch (err) {
    console.warn("[dataService] Heartbeat sync falhou:", err);
  } finally {
    isSyncRunning = false;
  }
}

// Inicia batimento periódico e sincronização imediata ao reativar a aba
if (typeof window !== "undefined") {
  setInterval(runBidirectionalHeartbeatSync, 5000);
  window.addEventListener("focus", () => runBidirectionalHeartbeatSync());
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) runBidirectionalHeartbeatSync();
  });
}

// ============================================================
// SERVIÇO DE DADOS INTELIGENTE (SUPABASE + LOCAL RESILIENTE)
// ============================================================
export const dataService = {
  isOnline(): boolean {
    return isSupabaseConfigured();
  },

  // Força uma sincronização imediata bidirecional com o Supabase Cloud
  async syncNow(): Promise<void> {
    await runBidirectionalHeartbeatSync();
  },

  // ------------------------------------------------------------
  // USUÁRIOS & AUTENTICAÇÃO (RBAC)
  // ------------------------------------------------------------
  async getUsers(): Promise<UserRecord[]> {
    if (supabase) {
      try {
        const { data, error } = await supabase.from("users").select("*").order("created_at", { ascending: true });
        if (!error && data) {
          const seedUserIds = data.filter(u => isLegacySeedUser(u)).map(u => u.id);
          if (seedUserIds.length > 0) {
            void supabase.from("users").delete().in("id", seedUserIds);
          }
          const realData = data.filter(u => !isLegacySeedUser(u));
          // Descriptografa CPF de cada usuário em paralelo (AES-GCM)
          const mappedUsers: UserRecord[] = await Promise.all(realData.map(async u => ({
            id: u.id,
            firstName: u.first_name,
            lastName: u.last_name,
            username: u.username,
            role: u.role as UserRole,
            password: u.password,
            cpf: await decryptCPF(u.cpf || ""),
            position: u.position || "",
            department: u.department || "",
            email: u.email || "",
            phone: u.phone || "",
            active: u.active ?? true,
            companyId: u.company_id,
            createdAt: u.created_at
          })));
          saveToStorage("ism_users", mappedUsers);
          return mappedUsers;
        }
      } catch (err) {
        console.warn("[dataService] Falha ao buscar usuários do Supabase, utilizando cache local:", err);
      }
    }
    const localUsers = getFromStorage<UserRecord[]>("ism_users", EMPTY_USERS);
    return Promise.all(localUsers.map(async u => ({
      ...u,
      cpf: await decryptCPF(u.cpf || "")
    })));
  },

  // Ouvinte de eventos em tempo real para reatividade no React
  subscribeToRealtime(listener: RealtimeListener): () => void {
    realtimeListeners.add(listener);
    return () => realtimeListeners.delete(listener);
  },

  // Auditoria de Cibersegurança
  async getAuditLogs(): Promise<SecurityAuditRecord[]> {
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from("security_audit_logs")
          .select("*")
          .order("timestamp", { ascending: false })
          .limit(50);
        if (!error && data && data.length > 0) {
          return data.map(d => ({
            id: d.id,
            timestamp: Number(d.timestamp),
            action: d.action as SecurityAuditRecord["action"],
            actorUsername: d.actor_username,
            target: d.target,
            details: d.details,
            ip: d.ip
          }));
        }
      } catch { }
    }
    return getFromStorage<SecurityAuditRecord[]>("ism_audit_logs", []);
  },

  async recordAudit(action: SecurityAuditRecord["action"], actor: string, target?: string, details?: string) {
    const record = createAuditLog(action, actor, target, details);
    const localLogs = getFromStorage<SecurityAuditRecord[]>("ism_audit_logs", []);
    saveToStorage("ism_audit_logs", [record, ...localLogs.slice(0, 49)]);

    if (supabase) {
      try {
        await supabase.from("security_audit_logs").insert({
          id: record.id,
          timestamp: record.timestamp,
          action: record.action,
          actor_username: record.actorUsername,
          target: record.target,
          details: record.details
        });
      } catch { }
    }
  },

  // ------------------------------------------------------------
  // GESTÃO DE SESSÃO PERSISTENTE, INATIVIDADE E RBAC (SUPABASE)
  // ------------------------------------------------------------
  async createSession(user: UserProfile, role: UserRole, tokenVersion: number = 1): Promise<ActiveSession> {
    const now = Date.now();
    const signature = await generateSessionSignature(user.username, role, now, tokenVersion);
    const session: ActiveSession = {
      username: user.username,
      role,
      user,
      loginAt: now,
      lastActivityAt: now,
      tokenVersion,
      signature
    };
    saveToStorage(SESSION_STORAGE_KEY, session);
    return session;
  },

  getStoredSession(): ActiveSession | null {
    return getFromStorage<ActiveSession | null>(SESSION_STORAGE_KEY, null);
  },

  async touchSessionActivity(): Promise<void> {
    const session = this.getStoredSession();
    if (!session) return;
    session.lastActivityAt = Date.now();
    saveToStorage(SESSION_STORAGE_KEY, session);
  },

  async clearSession(reason?: string): Promise<void> {
    const session = this.getStoredSession();
    try {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch { }
    if (session && reason) {
      await this.recordAudit("SESSION_EXPIRED", session.username, undefined, reason);
    }
  },

  /**
   * Valida a sessão atual contra múltiplas metodologias de segurança:
   * 1. Integridade da assinatura criptográfica SHA-256 (anti-tampering de role no LocalStorage)
   * 2. Tempo máximo de inatividade (Idle Timeout: 15 minutos)
   * 3. Expiração absoluta de turno (Absolute Session Timeout: 8 horas)
   * 4. Validação ao vivo no Supabase: status `active`, `role` RBAC real e `token_version` (revogação de senha)
   */
  async validateAndRestoreSession(): Promise<{
    valid: boolean;
    session?: ActiveSession;
    reason?: string;
  }> {
    const session = this.getStoredSession();
    if (!session || !session.username || !session.signature) {
      return { valid: false };
    }

    const now = Date.now();

    // Metodologia 1: Expiração absoluta de turno (8h)
    if (now - session.loginAt > SESSION_ABSOLUTE_MAX_MS) {
      await this.clearSession("Sessão encerrada por atingir o limite máximo de 8 horas de turno.");
      return { valid: false, reason: "Sua sessão atingiu o limite máximo de 8 horas. Faça login novamente." };
    }

    // Metodologia 2: Expiração por inatividade (15 minutos sem interação)
    if (now - session.lastActivityAt > SESSION_IDLE_TIMEOUT_MS) {
      await this.clearSession("Sessão encerrada automaticamente por inatividade superior a 15 minutos.");
      return { valid: false, reason: "Sessão encerrada por inatividade (15 min). Faça login novamente para continuar." };
    }

    // Metodologia 3: Verificação de assinatura criptográfica SHA-256 contra adulteração local
    const isSigValid = await verifySessionSignature(
      session.username,
      session.role,
      session.loginAt,
      session.tokenVersion || 1,
      session.signature
    );
    if (!isSigValid) {
      await this.recordAudit("RBAC_VIOLATION", session.username, undefined, "Assinatura de sessão inválida ou adulterada no cliente");
      await this.clearSession();
      return { valid: false, reason: "Violação de integridade de sessão detectada. Autentique-se novamente." };
    }

    // Metodologia 4: Revalidação RBAC e Token Version ao vivo no Supabase Cloud
    if (supabase) {
      try {
        const { data: dbUser, error } = await supabase
          .from("users")
          .select("*")
          .eq("username", session.username)
          .maybeSingle();

        if (!error && dbUser) {
          if (dbUser.active === false) {
            await this.recordAudit("SESSION_REVOKED", session.username, undefined, "Conta desativada no Supabase durante sessão ativa");
            await this.clearSession();
            return { valid: false, reason: "Sua conta foi desativada pelo administrador." };
          }

          const dbTokenVersion = dbUser.token_version || 1;
          if (dbTokenVersion !== (session.tokenVersion || 1)) {
            await this.recordAudit("SESSION_REVOKED", session.username, undefined, "Token revogado por redefinição de credenciais");
            await this.clearSession();
            return { valid: false, reason: "Suas credenciais foram alteradas recentemente. Faça login novamente." };
          }

          // Atualiza perfil e role conforme o banco de dados oficial (RBAC estrito do DB)
          const authoritativeRole = (dbUser.role as UserRole) || "VIEWER";
          const updatedProfile: UserProfile = {
            firstName: dbUser.first_name || session.user.firstName,
            lastName: dbUser.last_name || session.user.lastName,
            username: dbUser.username,
            role: authoritativeRole,
            cpf: await decryptCPF(dbUser.cpf || ""),
            position: dbUser.position || "",
            department: dbUser.department || "",
            email: dbUser.email || "",
            phone: dbUser.phone || ""
          };

          const refreshedSig = await generateSessionSignature(
            dbUser.username,
            authoritativeRole,
            session.loginAt,
            dbTokenVersion
          );

          const refreshedSession: ActiveSession = {
            ...session,
            role: authoritativeRole,
            user: updatedProfile,
            lastActivityAt: now,
            tokenVersion: dbTokenVersion,
            signature: refreshedSig
          };
          saveToStorage(SESSION_STORAGE_KEY, refreshedSession);
          return { valid: true, session: refreshedSession };
        }
      } catch (err) {
        console.warn("[dataService] Falha transitória ao revalidar sessão no Supabase, mantendo sessão assinada local:", err);
      }
    }

    // Atualiza atividade e retorna sessão válida
    session.lastActivityAt = now;
    saveToStorage(SESSION_STORAGE_KEY, session);
    return { valid: true, session };
  },

  /**
   * Verifica permissão RBAC diretamente no banco Supabase antes de autorizar mutações críticas.
   */
  async verifyRbacPermission(actorUsername: string, allowedRoles: UserRole[]): Promise<{ allowed: boolean; currentRole?: UserRole; message?: string }> {
    const session = this.getStoredSession();
    const effectiveActor = actorUsername && actorUsername !== "system" ? actorUsername : session?.username || "";

    if (!effectiveActor) {
      return { allowed: false, message: "Sessão não identificada para executar esta operação protegida por RBAC." };
    }

    if (supabase) {
      try {
        const { data, error } = await supabase
          .from("users")
          .select("role, active")
          .eq("username", effectiveActor)
          .maybeSingle();

        if (!error && data) {
          if (!data.active) {
            return { allowed: false, message: "Conta de usuário inativa no Supabase." };
          }
          const dbRole = data.role as UserRole;
          if (!allowedRoles.includes(dbRole)) {
            await this.recordAudit(
              "RBAC_VIOLATION",
              effectiveActor,
              undefined,
              `Tentativa de operação restrita a [${allowedRoles.join(", ")}] com perfil ${dbRole}`
            );
            return {
              allowed: false,
              currentRole: dbRole,
              message: `Acesso negado pelo RBAC do Supabase: seu perfil (${dbRole}) não possui privilégio para esta operação.`
            };
          }
          return { allowed: true, currentRole: dbRole };
        }
      } catch { }
    }

    if (session && allowedRoles.includes(session.role)) {
      return { allowed: true, currentRole: session.role };
    }

    return { allowed: false, message: "Permissão RBAC insuficiente para realizar esta operação." };
  },

  async authenticate(username: string, pass: string): Promise<{ success: boolean; user?: UserProfile; role?: UserRole; message?: string }> {
    const cleanInput = username.trim();
    // 1. Tentar autenticação no Supabase se ativo (suporta username ou e-mail)
    if (supabase) {
      try {
        const isEmail = cleanInput.includes("@");
        const query = supabase.from("users").select("*");
        const { data, error } = isEmail
          ? await query.ilike("email", cleanInput).maybeSingle()
          : await query.eq("username", cleanInput).maybeSingle();

        if (!error && data) {
          if (!data.active) {
            await this.recordAudit("LOGIN_FAILED", cleanInput, undefined, "Tentativa em conta desativada");
            return { success: false, message: "Usuário desativado pelo administrador." };
          }

          // Verificação criptográfica com suporte à migração transparente de senhas em texto puro
          const { valid, requiresRehash } = await verifyPassword(pass, data.password);
          if (valid) {
            if (requiresRehash) {
              const secureHash = await hashPassword(pass);
              await supabase.from("users").update({ password: secureHash }).eq("id", data.id);
            }

            await this.recordAudit("LOGIN_SUCCESS", data.username, undefined, "Autenticado via Supabase Cloud");
            const userRole = (data.role as UserRole) || "VIEWER";
            const userProfile: UserProfile = {
              firstName: data.first_name,
              lastName: data.last_name,
              username: data.username,
              role: userRole,
              cpf: await decryptCPF(data.cpf || ""),
              position: data.position || "",
              department: data.department || "",
              email: data.email || "",
              phone: data.phone || ""
            };
            await this.createSession(userProfile, userRole, data.token_version || 1);
            return { success: true, user: userProfile, role: userRole };
          }
        }
      } catch (err) {
        console.warn("[dataService] Verificação online falhou, testando banco local:", err);
      }
    }

    // 2. Fallback local resiliente
    const localUsers = getFromStorage<UserRecord[]>("ism_users", EMPTY_USERS);
    const found = localUsers.find(
      u => u.username === cleanInput || (u.email && u.email.toLowerCase() === cleanInput.toLowerCase())
    );

    if (found) {
      if (!found.active) {
        await this.recordAudit("LOGIN_FAILED", cleanInput, undefined, "Tentativa local em conta desativada");
        return { success: false, message: "Usuário desativado pelo administrador." };
      }

      const { valid, requiresRehash } = await verifyPassword(pass, found.password || "");
      if (valid) {
        if (requiresRehash) {
          found.password = await hashPassword(pass);
          saveToStorage("ism_users", localUsers);
        }

        await this.recordAudit("LOGIN_SUCCESS", found.username, undefined, "Autenticado via Armazenamento Local");
        const userProfile: UserProfile = {
          firstName: found.firstName,
          lastName: found.lastName,
          username: found.username,
          role: found.role,
          cpf: found.cpf ? await decryptCPF(found.cpf) : "",
          position: found.position,
          department: found.department,
          email: found.email,
          phone: found.phone
        };
        await this.createSession(userProfile, found.role, 1);
        return {
          success: true,
          user: userProfile,
          role: found.role
        };
      }
    }

    await this.recordAudit("LOGIN_FAILED", cleanInput, undefined, "Credenciais inválidas");
    return { success: false, message: "Usuário ou senha incorretos." };
  },

  async saveUser(user: Partial<UserRecord>, actor: string = "system"): Promise<MutationResult<UserRecord>> {
    // Validação RBAC no Supabase para operações administrativas (exceto auto-cadastro público 'register' e atualização do próprio perfil)
    const activeSession = this.getStoredSession();
    const isSelfProfileUpdate = activeSession && activeSession.username === user.username && (!user.role || user.role === activeSession.role);
    if (actor !== "register" && !isSelfProfileUpdate) {
      const rbac = await this.verifyRbacPermission(actor, ["MASTER", "COMPANY_ADMIN"]);
      if (!rbac.allowed) {
        return { success: false, message: rbac.message || "Acesso negado pelo controle RBAC." };
      }
      if (user.role === "MASTER" && rbac.currentRole !== "MASTER") {
        return { success: false, message: "Apenas Administradores Master podem conceder ou editar perfis de nível MASTER." };
      }
    }

    const localUsers = getFromStorage<UserRecord[]>("ism_users", EMPTY_USERS);
    let updatedUsers: UserRecord[];

    // Garante hash criptográfico seguro na senha antes de salvar
    let securePassword = user.password;
    if (securePassword && !securePassword.startsWith("$ism_sha256$")) {
      securePassword = await hashPassword(securePassword);
    }

    // Criptografia AES-GCM do CPF antes de persistir (LGPD — proteção de dados pessoais sensíveis)
    let secureCpf = user.cpf;
    if (secureCpf && secureCpf.trim() !== "" && !isCPFEncrypted(secureCpf)) {
      secureCpf = await encryptCPF(secureCpf);
      console.log("[Security] CPF criptografado com AES-256-GCM antes do armazenamento");
    }

    // Validação rigorosa de e-mail no fluxo de cadastro público ou edição
    if (user.email && user.email.trim() !== "") {
      if (!isValidEmailStrict(user.email)) {
        return { success: false, message: "O endereço de e-mail informado possui formato inválido." };
      }
    } else if (actor === "register") {
      return { success: false, message: "O endereço de e-mail é obrigatório para realizar o cadastro." };
    }

    const existingIndex = localUsers.findIndex(u => (user.id && u.id === user.id) || u.username === user.username);
    let savedRecord: UserRecord;

    // Validação de unicidade para novo cadastro público
    if (actor === "register" && existingIndex >= 0) {
      return { success: false, message: "Este nome de usuário já está em uso localmente. Por favor, escolha outro." };
    }

    // Validação de duplicidade de e-mail no armazenamento local
    if (user.email && user.email.trim() !== "") {
      const normalizedNewEmail = user.email.trim().toLowerCase();
      const duplicateEmailUser = localUsers.find(
        u => u.email && u.email.trim().toLowerCase() === normalizedNewEmail &&
          (user.username ? u.username !== user.username : true) &&
          (user.id ? u.id !== user.id : true)
      );
      if (duplicateEmailUser && (actor === "register" || existingIndex < 0)) {
        return {
          success: false,
          message: "Este endereço de e-mail já está cadastrado no sistema. Utilize outro e-mail ou a recuperação de senha."
        };
      }
    }

    if (existingIndex >= 0) {
      savedRecord = {
        ...localUsers[existingIndex],
        ...user,
        password: securePassword || localUsers[existingIndex].password,
        cpf: secureCpf || localUsers[existingIndex].cpf
      } as UserRecord;
      updatedUsers = [...localUsers];
      updatedUsers[existingIndex] = savedRecord;
      await this.recordAudit("ROLE_CHANGED", actor, user.username, `Alterado perfil para ${user.role || savedRecord.role}`);
    } else {
      savedRecord = {
        id: user.id || `USR-${Date.now()}`,
        firstName: user.firstName || "",
        lastName: user.lastName || "",
        username: user.username || `user_${Date.now()}`,
        role: user.role || "VIEWER",
        password: securePassword || (await hashPassword(`tmp_${Date.now()}`)),
        cpf: secureCpf || "",
        position: user.position || "",
        department: user.department || "",
        email: user.email || "",
        phone: user.phone || "",
        active: user.active ?? true,
        companyId: user.companyId || undefined,
        createdAt: Date.now()
      };
      updatedUsers = [savedRecord, ...localUsers];
      await this.recordAudit("USER_CREATED", actor, savedRecord.username, `Novo usuário criado com papel ${savedRecord.role}`);
    }

    // Persistir no Supabase se disponível
    if (supabase) {
      try {
        const usernameToMatch = user.username || savedRecord.username;
        // 1. Verificar se o registro já existe no Supabase por username
        const { data: dbExisting, error: checkErr } = await supabase
          .from("users")
          .select("id, username")
          .eq("username", usernameToMatch)
          .maybeSingle();

        if (checkErr) {
          console.error("[dataService] Erro ao verificar usuário no Supabase:", checkErr);
          return { success: false, message: `Erro ao consultar Supabase: ${checkErr.message}` };
        }

        // Em fluxo de cadastro novo, rejeitar se o username já existir no Supabase
        if (dbExisting && actor === "register") {
          return { success: false, message: "Este nome de usuário já está em uso no Supabase. Por favor, escolha outro." };
        }

        // Verificar duplicidade de e-mail no Supabase para novos cadastros
        if (user.email && user.email.trim() !== "" && (actor === "register" || !dbExisting)) {
          const normalizedNewEmail = user.email.trim().toLowerCase();
          const { data: dbEmailMatch } = await supabase
            .from("users")
            .select("id, username, email")
            .ilike("email", normalizedNewEmail)
            .limit(1);

          if (dbEmailMatch && dbEmailMatch.length > 0 && dbEmailMatch[0].username !== usernameToMatch) {
            return {
              success: false,
              message: "Este endereço de e-mail já está cadastrado no sistema. Utilize outro e-mail ou a recuperação de senha."
            };
          }
        }

        if (dbExisting) {
          // Atualização de usuário existente: enviamos apenas campos alterados/válidos
          const updatePayload: any = {
            first_name: user.firstName !== undefined ? user.firstName : savedRecord.firstName,
            last_name: user.lastName !== undefined ? user.lastName : savedRecord.lastName,
            cpf: secureCpf !== undefined ? secureCpf : savedRecord.cpf,
            position: user.position !== undefined ? user.position : savedRecord.position,
            department: user.department !== undefined ? user.department : savedRecord.department,
            email: user.email !== undefined ? user.email : savedRecord.email,
            phone: user.phone !== undefined ? user.phone : savedRecord.phone,
            active: user.active !== undefined ? user.active : savedRecord.active
          };
          if (user.role) updatePayload.role = user.role;
          if (user.companyId) updatePayload.company_id = user.companyId;
          if (securePassword) {
            updatePayload.password = securePassword;
            updatePayload.last_password_change = new Date().toISOString();
          }

          const { error: updateErr } = await supabase
            .from("users")
            .update(updatePayload)
            .eq("username", usernameToMatch);

          if (updateErr) {
            console.error("[dataService] Falha ao atualizar usuário no Supabase:", updateErr);
            return { success: false, message: `Erro ao atualizar usuário no Supabase: ${updateErr.message}` };
          }
        } else {
          // Inserção de novo usuário no Supabase (sem company_id fictício de seed)
          const insertPayload: any = {
            id: savedRecord.id,
            username: savedRecord.username,
            password: savedRecord.password,
            role: savedRecord.role,
            first_name: savedRecord.firstName,
            last_name: savedRecord.lastName,
            cpf: secureCpf || savedRecord.cpf || null,
            position: savedRecord.position || null,
            department: savedRecord.department || null,
            email: savedRecord.email || null,
            phone: savedRecord.phone || null,
            active: savedRecord.active,
            company_id: savedRecord.companyId || null
          };

          const { error: insertErr } = await supabase
            .from("users")
            .insert(insertPayload);

          if (insertErr) {
            console.error("[dataService] Falha ao criar usuário no Supabase:", insertErr);
            const msg = insertErr.message?.includes("duplicate")
              ? "Nome de usuário já cadastrado no banco."
              : `Erro ao cadastrar usuário no Supabase: ${insertErr.message}`;
            return { success: false, message: msg };
          }
        }
      } catch (err: any) {
        console.error("[dataService] Exceção ao gravar usuário no Supabase:", err);
        return { success: false, message: `Falha de conexão com Supabase: ${err?.message || err}` };
      }
    }

    saveToStorage("ism_users", updatedUsers);
    notifyRealtimeListeners("users", existingIndex >= 0 ? "UPDATE" : "INSERT", savedRecord);

    return {
      success: true,
      message: existingIndex >= 0 ? "Usuário atualizado com sucesso no Supabase!" : "Novo usuário cadastrado com sucesso no Supabase!",
      data: savedRecord
    };
  },

  async toggleUserStatus(username: string, actor: string = "system"): Promise<MutationResult<boolean>> {
    const rbac = await this.verifyRbacPermission(actor, ["MASTER", "COMPANY_ADMIN"]);
    if (!rbac.allowed) {
      return { success: false, message: rbac.message || "Acesso negado pelo controle RBAC." };
    }
    const users = getFromStorage<UserRecord[]>("ism_users", EMPTY_USERS);
    const target = users.find(u => u.username === username);
    if (!target) return { success: false, message: "Usuário não encontrado." };
    target.active = !target.active;

    if (supabase) {
      try {
        const { error } = await supabase.from("users").update({ active: target.active }).eq("username", username);
        if (error) {
          console.error("[dataService] Erro ao atualizar status no Supabase:", error);
          return { success: false, message: `Erro ao atualizar status no Supabase: ${error.message}` };
        }
      } catch (e: any) {
        console.error("[dataService] Exceção ao atualizar status no Supabase:", e);
        return { success: false, message: `Falha de conexão ao atualizar status: ${e?.message || e}` };
      }
    }

    saveToStorage("ism_users", users);
    await this.recordAudit(
      target.active ? "ROLE_CHANGED" : "USER_DISABLED",
      actor,
      username,
      `Status do usuário alterado para ${target.active ? "ATIVO" : "INATIVO"}`
    );
    notifyRealtimeListeners("users", "UPDATE", target);
    return { success: true, message: `Status alterado para ${target.active ? "ATIVO" : "INATIVO"} com sucesso!`, data: target.active };
  },

  async deleteUser(username: string, actor: string = "system"): Promise<MutationResult<null>> {
    const rbac = await this.verifyRbacPermission(actor, ["MASTER", "COMPANY_ADMIN"]);
    if (!rbac.allowed) {
      return { success: false, message: rbac.message || "Acesso negado pelo controle RBAC." };
    }
    let users = getFromStorage<UserRecord[]>("ism_users", EMPTY_USERS);
    users = users.filter(u => u.username !== username);
    saveToStorage("ism_users", users);

    await this.recordAudit("USER_DISABLED", actor, username, "Usuário excluído do sistema");

    if (supabase) {
      try {
        const { error } = await supabase.from("users").delete().eq("username", username);
        if (error) {
          console.error("[dataService] Erro ao excluir usuário no Supabase:", error);
          return { success: false, message: `Erro ao excluir usuário no Supabase: ${error.message}` };
        }
      } catch (e: any) {
        console.error("[dataService] Exceção ao excluir usuário no Supabase:", e);
        return { success: false, message: `Falha de conexão ao excluir no Supabase: ${e?.message || e}` };
      }
    }
    notifyRealtimeListeners("users", "DELETE", { username });
    return { success: true, message: `Usuário @${username} excluído com sucesso do Supabase!` };
  },

  // ------------------------------------------------------------
  // CAPACETES INTELIGENTES (HELMETS) — RELAÇÃO ESTRITA 1:1 COM EMPLOYEES
  // ------------------------------------------------------------
  async getHelmets(): Promise<Helmet[]> {
    if (supabase) {
      try {
        const [{ data, error }, { data: empsData }] = await Promise.all([
          supabase.from("helmets").select("*").order("id", { ascending: true }),
          supabase.from("employees").select("id, name, assigned_helmet_id")
        ]);
        if (!error && data) {
          const seedHelmetIds = data.filter(h => isLegacySeedHelmet(h)).map(h => h.id);
          if (seedHelmetIds.length > 0) {
            void supabase.from("helmets").delete().in("id", seedHelmetIds);
          }
          const realHelmetsData = data.filter(h => !isLegacySeedHelmet(h));
          const empsList = (empsData || []).filter(e => !isLegacySeedEmployee(e));
          const usedEmpIds = new Set<string>();
          const mappedHelmets: Helmet[] = realHelmetsData.map(h => {
            const matchedEmp = empsList.find(
              e =>
                !usedEmpIds.has(e.id) &&
                (e.id === h.assigned_employee_id || e.assigned_helmet_id === h.id)
            );
            if (matchedEmp) {
              usedEmpIds.add(matchedEmp.id);
            }
            const resolvedEmpId = matchedEmp ? matchedEmp.id : null;
            const resolvedStatus = resolvedEmpId
              ? "IN_USE"
              : h.status === "IN_USE"
                ? "AVAILABLE"
                : h.status;
            return {
              id: h.id,
              serialNumber: h.serial_number,
              macAddress: h.mac_address || undefined,
              firmwareVersion: h.firmware_version || undefined,
              battery: typeof h.battery === "number" ? h.battery : 100,
              status: resolvedStatus,
              lastCalibration: h.last_calibration ? h.last_calibration.split("T")[0] : undefined,
              nextInspection: h.next_inspection ? h.next_inspection.split("T")[0] : undefined,
              assignedEmployeeId: resolvedEmpId,
              assignedEmployeeName: matchedEmp ? matchedEmp.name : null,
              companyId: h.company_id || undefined
            };
          });
          saveToStorage("ism_helmets", mappedHelmets);
          return mappedHelmets;
        }
      } catch (e) {
        console.warn("[dataService] Erro ao buscar capacetes do Supabase:", e);
      }
    }
    const localHelmets = getFromStorage<Helmet[]>("ism_helmets", EMPTY_HELMETS);
    const localEmployees = getFromStorage<Employee[]>("ism_employees", EMPTY_EMPLOYEES);
    return reconcileOneToOnePairings(localEmployees, localHelmets).helmets;
  },

  async saveHelmet(helmet: Helmet): Promise<MutationResult<Helmet>> {
    const rbac = await this.verifyRbacPermission("system", ["MASTER", "COMPANY_ADMIN"]);
    if (!rbac.allowed) {
      return { success: false, message: rbac.message || "Perfil Visualizador não possui permissão para alterar capacetes." };
    }
    const helmets = getFromStorage<Helmet[]>("ism_helmets", EMPTY_HELMETS);
    const employees = getFromStorage<Employee[]>("ism_employees", EMPTY_EMPLOYEES);
    const index = helmets.findIndex(h => h.id === helmet.id);
    const sanitizedAssignedEmp =
      helmet.assignedEmployeeId &&
        helmet.assignedEmployeeId !== "none" &&
        helmet.assignedEmployeeId.trim() !== ""
        ? helmet.assignedEmployeeId.trim()
        : null;

    // Regra 1:1 Estrita: se tiver funcionário vinculado, status é obrigatoriamente IN_USE;
    // se não tiver funcionário vinculado e status estava IN_USE, volta para AVAILABLE.
    const resolvedStatus = sanitizedAssignedEmp
      ? "IN_USE"
      : helmet.status === "IN_USE"
        ? "AVAILABLE"
        : helmet.status || "AVAILABLE";

    const targetEmpObj = sanitizedAssignedEmp
      ? employees.find(e => e.id === sanitizedAssignedEmp)
      : undefined;

    const cleanedHelmet: Helmet = {
      ...helmet,
      status: resolvedStatus,
      assignedEmployeeId: sanitizedAssignedEmp,
      assignedEmployeeName: targetEmpObj ? targetEmpObj.name : helmet.assignedEmployeeName || null,
      battery: Math.min(100, Math.max(0, Number(helmet.battery) || 0))
    };

    // Persistir no Supabase respeitando unicidade estrita 1:1
    if (supabase) {
      try {
        // 1. Se este capacete está sendo vinculado a um funcionário E1, liberar qualquer OUTRO capacete que estivesse vinculado a E1
        if (cleanedHelmet.assignedEmployeeId) {
          await supabase
            .from("helmets")
            .update({ assigned_employee_id: null, status: "AVAILABLE" })
            .eq("assigned_employee_id", cleanedHelmet.assignedEmployeeId)
            .neq("id", cleanedHelmet.id);
        }

        const payload = {
          id: cleanedHelmet.id,
          serial_number: cleanedHelmet.serialNumber.trim(),
          mac_address: cleanedHelmet.macAddress?.trim() || null,
          firmware_version: cleanedHelmet.firmwareVersion?.trim() || null,
          battery: cleanedHelmet.battery,
          status: cleanedHelmet.status,
          last_calibration: safeIsoDate(cleanedHelmet.lastCalibration),
          next_inspection: safeIsoDate(cleanedHelmet.nextInspection),
          assigned_employee_id: cleanedHelmet.assignedEmployeeId,
          company_id: cleanedHelmet.companyId || null
        };

        const { data: existingH, error: checkErr } = await supabase
          .from("helmets")
          .select("id")
          .eq("id", cleanedHelmet.id)
          .maybeSingle();

        if (checkErr) {
          console.error("[dataService] Erro ao consultar capacete no Supabase:", checkErr);
          return { success: false, message: `Erro ao consultar capacete no Supabase: ${checkErr.message}` };
        }

        if (existingH) {
          const { error: upErr } = await supabase
            .from("helmets")
            .update(payload)
            .eq("id", cleanedHelmet.id);

          if (upErr) {
            console.error("[dataService] Erro ao atualizar capacete no Supabase:", upErr);
            return { success: false, message: `Erro ao atualizar capacete no Supabase: ${upErr.message}` };
          }
        } else {
          const { error: insErr } = await supabase
            .from("helmets")
            .insert(payload);

          if (insErr) {
            console.error("[dataService] Erro ao inserir capacete no Supabase:", insErr);
            return { success: false, message: `Erro ao cadastrar capacete no Supabase: ${insErr.message}` };
          }
        }

        // 2. Sincronização Cruzada 1:1 na tabela employees:
        if (cleanedHelmet.assignedEmployeeId) {
          // Desvincula qualquer outro funcionário que anteriormente apontasse para este capacete
          await supabase
            .from("employees")
            .update({ assigned_helmet_id: null })
            .eq("assigned_helmet_id", cleanedHelmet.id)
            .neq("id", cleanedHelmet.assignedEmployeeId);

          // Vincula exclusivamente o funcionário escolhido a este capacete
          await supabase
            .from("employees")
            .update({ assigned_helmet_id: cleanedHelmet.id })
            .eq("id", cleanedHelmet.assignedEmployeeId);
        } else {
          await supabase
            .from("employees")
            .update({ assigned_helmet_id: null })
            .eq("assigned_helmet_id", cleanedHelmet.id);
        }
      } catch (err: any) {
        console.error("[dataService] Exceção ao salvar capacete no Supabase:", err);
        return { success: false, message: `Falha de conexão com Supabase: ${err?.message || err}` };
      }
    }

    // Atualiza LocalStorage aplicando a mesma regra bijetora 1:1 em ism_helmets e ism_employees
    let rawUpdatedHelmets: Helmet[];
    if (index >= 0) {
      rawUpdatedHelmets = [...helmets];
      rawUpdatedHelmets[index] = cleanedHelmet;
    } else {
      rawUpdatedHelmets = [...helmets, cleanedHelmet];
    }

    // Garante que nenhum outro capacete mantenha o mesmo funcionário
    rawUpdatedHelmets = rawUpdatedHelmets.map(h => {
      if (h.id !== cleanedHelmet.id && cleanedHelmet.assignedEmployeeId && h.assignedEmployeeId === cleanedHelmet.assignedEmployeeId) {
        return {
          ...h,
          assignedEmployeeId: null,
          assignedEmployeeName: null,
          status: h.status === "IN_USE" ? "AVAILABLE" : h.status
        };
      }
      return h;
    });

    // Atualiza a lista local de funcionários para manter 1:1
    const updatedEmployees = employees.map(e => {
      if (cleanedHelmet.assignedEmployeeId && e.id === cleanedHelmet.assignedEmployeeId) {
        return {
          ...e,
          assignedHelmetId: cleanedHelmet.id,
          assignedHelmetSerial: cleanedHelmet.serialNumber
        };
      }
      if (e.assignedHelmetId === cleanedHelmet.id && e.id !== cleanedHelmet.assignedEmployeeId) {
        return {
          ...e,
          assignedHelmetId: null,
          assignedHelmetSerial: null
        };
      }
      return e;
    });

    saveToStorage("ism_helmets", rawUpdatedHelmets);
    saveToStorage("ism_employees", updatedEmployees);
    notifyRealtimeListeners("helmets", index >= 0 ? "UPDATE" : "INSERT", cleanedHelmet);
    notifyRealtimeListeners("employees", "UPDATE", { helmetId: cleanedHelmet.id });

    return {
      success: true,
      message: index >= 0 ? "Capacete atualizado e vínculo 1:1 sincronizado no Supabase!" : "Capacete cadastrado e vínculo 1:1 sincronizado no Supabase!",
      data: cleanedHelmet
    };
  },

  async deleteHelmet(id: string): Promise<MutationResult<null>> {
    const rbac = await this.verifyRbacPermission("system", ["MASTER", "COMPANY_ADMIN"]);
    if (!rbac.allowed) {
      return { success: false, message: rbac.message || "Perfil Visualizador não possui permissão para excluir capacetes." };
    }
    let helmets = getFromStorage<Helmet[]>("ism_helmets", EMPTY_HELMETS);
    helmets = helmets.filter(h => h.id !== id);
    saveToStorage("ism_helmets", helmets);

    // Desvincula 1:1 no cache local de funcionários
    const employees = getFromStorage<Employee[]>("ism_employees", EMPTY_EMPLOYEES).map(e =>
      e.assignedHelmetId === id ? { ...e, assignedHelmetId: null, assignedHelmetSerial: null } : e
    );
    saveToStorage("ism_employees", employees);

    if (supabase) {
      try {
        await supabase.from("employees").update({ assigned_helmet_id: null }).eq("assigned_helmet_id", id);
        const { error } = await supabase.from("helmets").delete().eq("id", id);
        if (error) {
          console.error("[dataService] Erro ao excluir capacete no Supabase:", error);
          return { success: false, message: `Erro ao excluir capacete no Supabase: ${error.message}` };
        }
      } catch (e: any) {
        console.error("[dataService] Exceção ao excluir capacete no Supabase:", e);
        return { success: false, message: `Falha de conexão ao excluir capacete: ${e?.message || e}` };
      }
    }
    notifyRealtimeListeners("helmets", "DELETE", { id });
    notifyRealtimeListeners("employees", "UPDATE", { unlinkedHelmetId: id });
    return { success: true, message: "Capacete excluído e vínculo 1:1 liberado no Supabase!" };
  },

  // ------------------------------------------------------------
  // FUNCIONÁRIOS / OPERADORES (EMPLOYEES) — RELAÇÃO ESTRITA 1:1 COM HELMETS
  // ------------------------------------------------------------
  async getEmployees(): Promise<Employee[]> {
    if (supabase) {
      try {
        const [{ data, error }, { data: helmsData }] = await Promise.all([
          supabase.from("employees").select("*").order("id", { ascending: true }),
          supabase.from("helmets").select("id, serial_number, mac_address, assigned_employee_id")
        ]);
        if (!error && data) {
          const seedEmpIds = data.filter(e => isLegacySeedEmployee(e)).map(e => e.id);
          if (seedEmpIds.length > 0) {
            void supabase.from("employees").delete().in("id", seedEmpIds);
          }
          const realEmpsData = data.filter(e => !isLegacySeedEmployee(e));
          const helmsList = (helmsData || []).filter(h => !isLegacySeedHelmet(h));
          const usedHelmetIds = new Set<string>();
          const mappedEmployees: Employee[] = await Promise.all(realEmpsData.map(async e => {
            const linkedHelm = helmsList.find(
              h =>
                !usedHelmetIds.has(h.id) &&
                (h.id === e.assigned_helmet_id || h.assigned_employee_id === e.id)
            );
            if (linkedHelm) {
              usedHelmetIds.add(linkedHelm.id);
            }
            return {
              id: e.id,
              name: e.name,
              cpf: await decryptCPF(e.cpf || ""),
              matricula: e.matricula,
              roleFunction: e.role_function,
              department: e.department,
              shift: e.shift,
              emergencyContact: e.emergency_contact,
              status: e.status,
              lat: typeof e.lat === "number" ? e.lat : -23.5505,
              lng: typeof e.lng === "number" ? e.lng : -46.6333,
              lastSeen: Number(e.last_seen) || 0,
              battery: typeof e.battery === "number" ? e.battery : 100,
              assignedHelmetId: linkedHelm ? linkedHelm.id : null,
              assignedHelmetSerial: linkedHelm ? linkedHelm.serial_number : null
            };
          }));
          saveToStorage("ism_employees", mappedEmployees);
          return mappedEmployees;
        }
      } catch (e) {
        console.warn("[dataService] Erro ao carregar funcionários do Supabase:", e);
      }
    }
    const localEmployees = getFromStorage<Employee[]>("ism_employees", EMPTY_EMPLOYEES);
    const localHelmets = getFromStorage<Helmet[]>("ism_helmets", EMPTY_HELMETS);
    const reconciled = reconcileOneToOnePairings(localEmployees, localHelmets).employees;
    return Promise.all(reconciled.map(async e => ({
      ...e,
      cpf: await decryptCPF(e.cpf || "")
    })));
  },

  async saveEmployee(employee: Employee): Promise<MutationResult<Employee>> {
    const rbac = await this.verifyRbacPermission("system", ["MASTER", "COMPANY_ADMIN"]);
    if (!rbac.allowed) {
      return { success: false, message: rbac.message || "Perfil Visualizador não possui permissão para alterar operadores." };
    }
    const employees = getFromStorage<Employee[]>("ism_employees", EMPTY_EMPLOYEES);
    const helmets = getFromStorage<Helmet[]>("ism_helmets", EMPTY_HELMETS);
    const index = employees.findIndex(e => e.id === employee.id);
    const sanitizedHelmetId =
      employee.assignedHelmetId &&
        employee.assignedHelmetId !== "none" &&
        employee.assignedHelmetId.trim() !== ""
        ? employee.assignedHelmetId.trim()
        : null;

    let secureCpf = employee.cpf;
    if (secureCpf && secureCpf.trim() !== "" && !isCPFEncrypted(secureCpf)) {
      secureCpf = await encryptCPF(secureCpf);
    }

    const targetHelmObj = sanitizedHelmetId
      ? helmets.find(h => h.id === sanitizedHelmetId)
      : undefined;

    const cleanedEmployee: Employee = {
      ...employee,
      cpf: secureCpf || "",
      assignedHelmetId: sanitizedHelmetId,
      assignedHelmetSerial: targetHelmObj ? targetHelmObj.serialNumber : (sanitizedHelmetId ? employee.assignedHelmetSerial : null)
    };

    // Persistir no Supabase respeitando unicidade estrita 1:1
    if (supabase) {
      try {
        // 1. Se este funcionário está sendo vinculado a um capacete H1, desvincula qualquer OUTRO funcionário que apontasse para H1
        if (cleanedEmployee.assignedHelmetId) {
          await supabase
            .from("employees")
            .update({ assigned_helmet_id: null })
            .eq("assigned_helmet_id", cleanedEmployee.assignedHelmetId)
            .neq("id", cleanedEmployee.id);
        }

        const payload = {
          id: cleanedEmployee.id,
          name: cleanedEmployee.name.trim(),
          cpf: secureCpf || null,
          matricula: cleanedEmployee.matricula?.trim() || null,
          role_function: cleanedEmployee.roleFunction?.trim() || null,
          department: cleanedEmployee.department?.trim() || null,
          shift: cleanedEmployee.shift?.trim() || null,
          emergency_contact: cleanedEmployee.emergencyContact?.trim() || null,
          status: cleanedEmployee.status || "OFFLINE",
          lat: typeof cleanedEmployee.lat === "number" ? cleanedEmployee.lat : -23.5505,
          lng: typeof cleanedEmployee.lng === "number" ? cleanedEmployee.lng : -46.6333,
          last_seen: cleanedEmployee.lastSeen || 0,
          battery: typeof cleanedEmployee.battery === "number" ? cleanedEmployee.battery : 100,
          assigned_helmet_id: cleanedEmployee.assignedHelmetId,
          company_id: cleanedEmployee.companyId || null
        };

        const { data: existingE, error: checkErr } = await supabase
          .from("employees")
          .select("id")
          .eq("id", cleanedEmployee.id)
          .maybeSingle();

        if (checkErr) {
          console.error("[dataService] Erro ao consultar operador no Supabase:", checkErr);
          return { success: false, message: `Erro ao consultar operador no Supabase: ${checkErr.message}` };
        }

        if (existingE) {
          const { error: upErr } = await supabase
            .from("employees")
            .update(payload)
            .eq("id", cleanedEmployee.id);

          if (upErr) {
            console.error("[dataService] Erro ao atualizar operador no Supabase:", upErr);
            return { success: false, message: `Erro ao atualizar operador no Supabase: ${upErr.message}` };
          }
        } else {
          const { error: insErr } = await supabase
            .from("employees")
            .insert(payload);

          if (insErr) {
            console.error("[dataService] Erro ao cadastrar operador no Supabase:", insErr);
            return { success: false, message: `Erro ao cadastrar operador no Supabase: ${insErr.message}` };
          }
        }

        // 2. Sincronização Cruzada 1:1 na tabela helmets:
        if (cleanedEmployee.assignedHelmetId) {
          // Libera qualquer outro capacete que anteriormente apontasse para este funcionário
          await supabase
            .from("helmets")
            .update({ status: "AVAILABLE", assigned_employee_id: null })
            .eq("assigned_employee_id", cleanedEmployee.id)
            .neq("id", cleanedEmployee.assignedHelmetId);

          // Vincula exclusivamente o capacete escolhido a este funcionário
          await supabase
            .from("helmets")
            .update({ status: "IN_USE", assigned_employee_id: cleanedEmployee.id })
            .eq("id", cleanedEmployee.assignedHelmetId);
        } else {
          await supabase
            .from("helmets")
            .update({ status: "AVAILABLE", assigned_employee_id: null })
            .eq("assigned_employee_id", cleanedEmployee.id);
        }
      } catch (err: any) {
        console.error("[dataService] Exceção ao salvar operador no Supabase:", err);
        return { success: false, message: `Falha de conexão com Supabase: ${err?.message || err}` };
      }
    }

    // Atualiza LocalStorage mantendo integridade estrita 1:1 em ism_employees e ism_helmets
    let rawUpdatedEmployees: Employee[];
    if (index >= 0) {
      rawUpdatedEmployees = [...employees];
      rawUpdatedEmployees[index] = cleanedEmployee;
    } else {
      rawUpdatedEmployees = [...employees, cleanedEmployee];
    }

    rawUpdatedEmployees = rawUpdatedEmployees.map(e => {
      if (e.id !== cleanedEmployee.id && cleanedEmployee.assignedHelmetId && e.assignedHelmetId === cleanedEmployee.assignedHelmetId) {
        return {
          ...e,
          assignedHelmetId: null,
          assignedHelmetSerial: null
        };
      }
      return e;
    });

    const updatedHelmets = helmets.map(h => {
      if (cleanedEmployee.assignedHelmetId && h.id === cleanedEmployee.assignedHelmetId) {
        return {
          ...h,
          assignedEmployeeId: cleanedEmployee.id,
          assignedEmployeeName: cleanedEmployee.name,
          status: "IN_USE" as const
        };
      }
      if (h.assignedEmployeeId === cleanedEmployee.id && h.id !== cleanedEmployee.assignedHelmetId) {
        return {
          ...h,
          assignedEmployeeId: null,
          assignedEmployeeName: null,
          status: (h.status === "IN_USE" ? "AVAILABLE" : h.status) as Helmet["status"]
        };
      }
      return h;
    });

    saveToStorage("ism_employees", rawUpdatedEmployees);
    saveToStorage("ism_helmets", updatedHelmets);
    notifyRealtimeListeners("employees", index >= 0 ? "UPDATE" : "INSERT", cleanedEmployee);
    notifyRealtimeListeners("helmets", "UPDATE", { employeeId: cleanedEmployee.id });

    return {
      success: true,
      message: index >= 0 ? "Operador atualizado e vínculo 1:1 sincronizado no Supabase!" : "Operador cadastrado e vínculo 1:1 sincronizado no Supabase!",
      data: cleanedEmployee
    };
  },

  async deleteEmployee(id: string): Promise<MutationResult<null>> {
    const rbac = await this.verifyRbacPermission("system", ["MASTER", "COMPANY_ADMIN"]);
    if (!rbac.allowed) {
      return { success: false, message: rbac.message || "Perfil Visualizador não possui permissão para excluir operadores." };
    }
    let employees = getFromStorage<Employee[]>("ism_employees", EMPTY_EMPLOYEES);
    employees = employees.filter(e => e.id !== id);
    saveToStorage("ism_employees", employees);

    // Libera o capacete vinculado 1:1 no cache local
    const helmets = getFromStorage<Helmet[]>("ism_helmets", EMPTY_HELMETS).map(h =>
      h.assignedEmployeeId === id
        ? { ...h, assignedEmployeeId: null, assignedEmployeeName: null, status: (h.status === "IN_USE" ? "AVAILABLE" : h.status) as Helmet["status"] }
        : h
    );
    saveToStorage("ism_helmets", helmets);

    if (supabase) {
      try {
        await supabase.from("helmets").update({ status: "AVAILABLE", assigned_employee_id: null }).eq("assigned_employee_id", id);
        const { error } = await supabase.from("employees").delete().eq("id", id);
        if (error) {
          console.error("[dataService] Erro ao excluir funcionário no Supabase:", error);
          return { success: false, message: `Erro ao excluir funcionário no Supabase: ${error.message}` };
        }
      } catch (e: any) {
        console.error("[dataService] Exceção ao excluir funcionário no Supabase:", e);
        return { success: false, message: `Falha de conexão ao excluir funcionário: ${e?.message || e}` };
      }
    }
    notifyRealtimeListeners("employees", "DELETE", { id });
    notifyRealtimeListeners("helmets", "UPDATE", { unlinkedEmployeeId: id });
    return { success: true, message: "Funcionário excluído e capacete 1:1 liberado no Supabase!" };
  },

  // ------------------------------------------------------------
  // NORMAS REGULAMENTADORAS (NR-06 e NR-12)
  // ------------------------------------------------------------
  async getSafetyGuidelines(): Promise<SafetyGuideline[]> {
    if (supabase) {
      try {
        const { data, error } = await supabase.from("safety_guidelines").select("*").order("code", { ascending: true });
        if (!error && data && data.length > 0) {
          return data.map(g => ({
            id: g.id,
            code: g.code,
            title: g.title,
            description: g.description,
            category: g.category,
            complianceStatus: g.compliance_status,
            lastAudit: g.last_audit,
            details: g.details
          }));
        }
      } catch (e) {
        console.warn("[dataService] Erro ao buscar normas do Supabase:", e);
      }
    }
    return getFromStorage<SafetyGuideline[]>("ism_guidelines", EMPTY_GUIDELINES);
  },

  // ------------------------------------------------------------
  // EVENTOS DE ACIDENTES & HISTÓRICO
  // ------------------------------------------------------------
  async getAccidents(): Promise<AccidentEvent[]> {
    if (supabase) {
      try {
        const { data, error } = await supabase.from("accident_events").select("*").order("timestamp", { ascending: false });
        if (!error && data) {
          const seedAccIds = data.filter(a => isLegacySeedAccident(a)).map(a => a.id);
          if (seedAccIds.length > 0) {
            void supabase.from("accident_events").delete().in("id", seedAccIds);
          }
          const realAccidents = data.filter(a => !isLegacySeedAccident(a));
          const mappedAccidents = realAccidents.map(a => ({
            id: a.id,
            timestamp: Number(a.timestamp),
            employeeId: a.employee_id,
            employeeName: a.employee_name,
            aceleracaoG: a.aceleracao_g,
            picoG: a.pico_g,
            pontuacao: a.pontuacao,
            lat: a.lat,
            lng: a.lng,
            vibracao: a.vibracao,
            som: a.som,
            acknowledged: a.acknowledged,
            acknowledgedBy: a.acknowledged_by,
            acknowledgedAt: a.acknowledged_at
          }));
          saveToStorage("ism_accidents", mappedAccidents);
          return mappedAccidents;
        }
      } catch (e) {
        console.warn("[dataService] Erro ao buscar acidentes do Supabase:", e);
      }
    }
    return getFromStorage<AccidentEvent[]>("ism_accidents", EMPTY_ACCIDENTS);
  },

  async recordAccident(accident: AccidentEvent): Promise<boolean> {
    const accidents = getFromStorage<AccidentEvent[]>("ism_accidents", EMPTY_ACCIDENTS);
    const exists = accidents.some(a => a.id === accident.id);
    const updated = exists
      ? accidents.map(a => (a.id === accident.id ? { ...a, ...accident } : a))
      : [accident, ...accidents.slice(0, 99)];
    saveToStorage("ism_accidents", updated);
    notifyRealtimeListeners("accident_events", exists ? "UPDATE" : "INSERT", accident);

    if (supabase) {
      try {
        await supabase.from("accident_events").upsert({
          id: accident.id,
          timestamp: accident.timestamp,
          employee_id: accident.employeeId,
          employee_name: accident.employeeName,
          aceleracao_g: accident.aceleracaoG,
          pico_g: accident.picoG,
          pontuacao: accident.pontuacao,
          lat: accident.lat,
          lng: accident.lng,
          vibracao: accident.vibracao,
          som: accident.som,
          acknowledged: accident.acknowledged,
          acknowledged_by: accident.acknowledgedBy || null,
          acknowledged_at: accident.acknowledgedAt || null
        }, { onConflict: "id" });
      } catch (e) {
        console.error("[dataService] Erro ao registrar acidente no Supabase:", e);
      }
    }
    return true;
  },

  async acknowledgeAccident(accidentId: string, actorUsername: string): Promise<boolean> {
    const nowIso = new Date().toISOString();
    const accidents = getFromStorage<AccidentEvent[]>("ism_accidents", EMPTY_ACCIDENTS);
    let updatedTarget: AccidentEvent | null = null;
    const updated = accidents.map((a) => {
      if (a.id === accidentId) {
        updatedTarget = {
          ...a,
          acknowledged: true,
          acknowledgedBy: actorUsername,
          acknowledgedAt: nowIso
        };
        return updatedTarget;
      }
      return a;
    });
    saveToStorage("ism_accidents", updated);
    if (updatedTarget) {
      notifyRealtimeListeners("accident_events", "UPDATE", updatedTarget);
    }

    if (supabase) {
      try {
        await supabase
          .from("accident_events")
          .update({
            acknowledged: true,
            acknowledged_by: actorUsername,
            acknowledged_at: nowIso
          })
          .eq("id", accidentId);
      } catch (e) {
        console.warn("[dataService] Erro ao reconhecer acidente no Supabase:", e);
      }
    }

    await this.recordAudit("EMERGENCY_ACK", actorUsername, accidentId, `Acidente ${accidentId} reconhecido pelo operador`);
    return true;
  },

  async deleteAccident(accidentId: string): Promise<boolean> {
    const accidents = getFromStorage<AccidentEvent[]>("ism_accidents", EMPTY_ACCIDENTS).filter(
      (a) => a.id !== accidentId
    );
    saveToStorage("ism_accidents", accidents);
    notifyRealtimeListeners("accident_events", "DELETE", { id: accidentId });

    if (supabase) {
      try {
        await supabase.from("accident_events").delete().eq("id", accidentId);
      } catch (e) {
        console.warn("[dataService] Erro ao excluir acidente no Supabase:", e);
      }
    }
    return true;
  },

  async sendAccidentEmailAlert(
    accident: AccidentEvent,
    customRecipients?: string[]
  ): Promise<{ success: boolean; emailSent: boolean; message: string }> {
    const endpoints = getResendAccidentAlertEndpoints();
    const emailSet = new Set<string>();

    // 1. E-mail informado explicitamente no Pop-up (sob demanda)
    for (const r of customRecipients || []) {
      const clean = (r || "").trim().toLowerCase();
      if (clean && clean.includes("@") && !clean.endsWith("@industrial.com")) {
        emailSet.add(clean);
      }
    }

    // 2. E-mails dos usuários cadastrados como Administradores (MASTER e COMPANY_ADMIN) no LocalStorage
    const localUsers = getFromStorage<UserRecord[]>("ism_users", EMPTY_USERS);
    for (const u of localUsers) {
      const clean = (u.email || "").trim().toLowerCase();
      if (
        u.active !== false &&
        (u.role === "MASTER" || u.role === "COMPANY_ADMIN") &&
        clean &&
        clean.includes("@") &&
        !clean.endsWith("@industrial.com")
      ) {
        emailSet.add(clean);
      }
    }

    // 3. E-mails dos usuários cadastrados como Administradores (MASTER e COMPANY_ADMIN) no Supabase
    if (supabase) {
      try {
        const { data: dbAdmins } = await supabase
          .from("users")
          .select("email, role, active")
          .eq("active", true)
          .in("role", ["MASTER", "COMPANY_ADMIN"]);
        if (Array.isArray(dbAdmins)) {
          for (const u of dbAdmins) {
            const clean = String(u.email || "").trim().toLowerCase();
            if (clean && clean.includes("@") && !clean.endsWith("@industrial.com")) {
              emailSet.add(clean);
            }
          }
        }
      } catch (e) {
        console.warn("[dataService] Aviso ao consultar e-mails de administradores no Supabase:", e);
      }
    }

    const recipients = Array.from(emailSet);

    for (const endpoint of endpoints) {
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ accident, recipients })
        });
        const contentType = res.headers.get("content-type") || "";
        if (contentType.includes("application/json")) {
          const data = await res.json();
          if (res.ok && data.success) {
            return {
              success: true,
              emailSent: Boolean(data.emailSent),
              message: data.message || "Alerta de acidente enviado por e-mail aos Administradores com sucesso!"
            };
          } else if (data.message) {
            return {
              success: false,
              emailSent: false,
              message: data.message
            };
          }
        }
      } catch (e) {
        console.info(`[dataService] Endpoint de alerta de acidente ${endpoint} indisponível:`, e);
      }
    }

    return {
      success: false,
      emailSent: false,
      message: "Servidor de e-mail Resend não acessível no momento. Ocorrência salva no Histórico e no Supabase."
    };
  },

  // ------------------------------------------------------------
  // EXPORTAÇÃO DE LAUDO TÉCNICO PARA A BANCA DE TCC
  // ------------------------------------------------------------
  async generateTechnicalReport() {
    const [helmets, employees, guidelines, accidents, users] = await Promise.all([
      this.getHelmets(),
      this.getEmployees(),
      this.getSafetyGuidelines(),
      this.getAccidents(),
      this.getUsers()
    ]);

    return {
      titulo: "LAUDO TÉCNICO INDUSTRIAL E CONFORMIDADE DE SEGURANÇA (TCC)",
      sistema: "Industrial Safety Monitor - ESP32 IoT Cloud System",
      dataGeracao: new Date().toLocaleString("pt-BR"),
      modoBanco: this.isOnline() ? "Supabase Cloud (PostgreSQL)" : "Armazenamento Local Resiliente",
      estatisticasGerais: {
        totalCapacetes: helmets.length,
        capacetesEmUso: helmets.filter(h => h.status === "IN_USE").length,
        operadoresCadastrados: employees.length,
        operadoresAtivos: employees.filter(e => e.status !== "OFFLINE").length,
        incidentesRegistrados: accidents.length,
        normasAuditadas: guidelines.length
      },
      normasConformidade: guidelines,
      capacetes: helmets,
      funcionarios: employees,
      historicoImpactos: accidents,
      usuariosAutorizados: users.map(u => ({ nome: `${u.firstName} ${u.lastName}`, role: u.role, usuario: u.username, depto: u.department }))
    };
  },

  // ------------------------------------------------------------
  // RECUPERAÇÃO DE SENHA COM OTP — API DEDICADA RESEND (ISOLADA DO NGROK/ESP32)
  // ------------------------------------------------------------
  async requestPasswordReset(email: string): Promise<{ success: boolean; message: string }> {
    const normalizedEmail = email.trim().toLowerCase();

    // Verifica se o usuário já existe no cache local para enviar nome ao template do Resend
    const localUsers = getFromStorage<UserRecord[]>("ism_users", EMPTY_USERS);
    const localMatchedUser = localUsers.find(
      (u) => (u.email || "").trim().toLowerCase() === normalizedEmail && u.active !== false
    );
    const knownUserName = localMatchedUser
      ? `${localMatchedUser.firstName || ""} ${localMatchedUser.lastName || ""}`.trim() || localMatchedUser.username
      : undefined;

    // Utiliza EXCLUSIVAMENTE a API dedicada ao Resend (/api/resend/forgot-password e /api/auth/forgot-password).
    // Jamais utiliza VITE_API_URL (que é dedicada ao túnel ngrok dos sensores ESP32).
    const endpointsToTry = getResendForgotPasswordEndpoints();

    for (const endpoint of endpointsToTry) {
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: normalizedEmail, knownUserName })
        });
        const contentType = res.headers.get("content-type") || "";
        if (contentType.includes("application/json")) {
          const data = await res.json();
          if (res.ok && data.success) {
            if (data.resetToken) {
              try {
                sessionStorage.setItem(`ism_reset_token_${normalizedEmail}`, data.resetToken);
              } catch { }
            }
            if (data.demoOtp) {
              const resets = getFromStorage<any[]>("ism_password_resets", []);
              resets.push({
                email: normalizedEmail,
                code: data.demoOtp,
                expires_at: Date.now() + 10 * 60 * 1000,
                used: false
              });
              saveToStorage("ism_password_resets", resets);
            }
            const log = createAuditLog("PASSWORD_RESET_REQUEST", normalizedEmail, undefined, "Solicitação de código OTP enviada via API dedicada Resend");
            const logs = getFromStorage<SecurityAuditRecord[]>("ism_audit_logs", []);
            logs.unshift(log);
            saveToStorage("ism_audit_logs", logs.slice(0, 100));
            return {
              success: true,
              message: data.message || `Código de verificação enviado para ${normalizedEmail}.`
            };
          } else if (!res.ok && data.message) {
            return { success: false, message: data.message };
          }
        }
      } catch (e) {
        console.info(`[dataService] Endpoint Resend ${endpoint} não acessível no momento:`, e);
      }
    }

    // 2. Contingência autônoma: Supabase Cloud ou Local Storage (garante funcionamento no Vercel e na banca)
    try {
      // Validação rigorosa do formato de e-mail
      if (!isValidEmailStrict(normalizedEmail)) {
        return { success: false, message: "O endereço de e-mail informado possui formato inválido." };
      }

      let userFound = false;
      let userName = "Operador";

      if (isSupabaseConfigured() && supabase) {
        try {
          const { data: dbUsers, error } = await supabase
            .from("users")
            .select("id, username, first_name, last_name, email, active")
            .ilike("email", normalizedEmail);

          if (!error && dbUsers && dbUsers.length > 0 && dbUsers[0].active !== false) {
            userFound = true;
            userName = `${dbUsers[0].first_name || ""} ${dbUsers[0].last_name || ""}`.trim() || dbUsers[0].username;
          }
        } catch (dbErr) {
          console.warn("[dataService] Consulta de usuário no Supabase:", dbErr);
        }
      }

      if (!userFound) {
        const localUsers = getFromStorage<UserRecord[]>("ism_users", EMPTY_USERS);
        const u = localUsers.find(x => x.email.toLowerCase() === normalizedEmail);
        if (u && u.active !== false) {
          userFound = true;
          userName = `${u.firstName} ${u.lastName}`.trim();
        }
      }

      // Verificação explícita: informar caso o e-mail não possua cadastro
      if (!userFound) {
        return {
          success: false,
          message: "O e-mail informado não possui cadastro no sistema. Verifique o endereço ou entre em contato com o administrador."
        };
      }

      // Gerar código numérico de 6 dígitos
      const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
      const hashedCode = await hashPassword(otpCode);
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

      if (isSupabaseConfigured() && supabase) {
        try {
          await supabase.from("password_resets").update({ used: true }).eq("email", normalizedEmail).eq("used", false);
          await supabase.from("password_resets").insert({
            email: normalizedEmail,
            code_hash: hashedCode,
            attempts: 0,
            expires_at: expiresAt,
            used: false
          });
        } catch (e) {
          console.warn("[dataService] Gravação no Supabase password_resets:", e);
        }
      }

      // Armazenar localmente para contingência em modo apresentação
      const resets = getFromStorage<any[]>("ism_password_resets", []);
      resets.forEach(r => { if (r.email === normalizedEmail) r.used = true; });
      resets.push({
        email: normalizedEmail,
        code: otpCode,
        code_hash: hashedCode,
        expires_at: Date.now() + 10 * 60 * 1000,
        used: false
      });
      saveToStorage("ism_password_resets", resets);

      const log = createAuditLog("PASSWORD_RESET_REQUEST", normalizedEmail, undefined, "Solicitação de código OTP gerada");
      const logs = getFromStorage<SecurityAuditRecord[]>("ism_audit_logs", []);
      logs.unshift(log);
      saveToStorage("ism_audit_logs", logs.slice(0, 100));

      // Feedback no console do navegador para demonstração rápida caso e-mail real não esteja configurado
      console.info(
        `%c[INDUSTRIAL SAFETY MONITOR - DEMO OTP]%c\nE-mail: ${normalizedEmail}\nCódigo de Verificação: ${otpCode}\nValidade: 10 minutos`,
        "background: #eab308; color: #000; font-weight: bold; padding: 2px 6px; border-radius: 4px;",
        "color: #eab308; font-weight: bold;"
      );

      return {
        success: true,
        message: "Código de verificação enviado com sucesso para o e-mail cadastrado."
      };
    } catch (fallbackErr) {
      console.error("[dataService] Erro ao processar solicitação de recuperação:", fallbackErr);
      return { success: false, message: "Ocorreu um erro ao processar a solicitação. Tente novamente." };
    }
  },

  async resetPasswordWithOtp(email: string, code: string, newPassword: string): Promise<{ success: boolean; message: string }> {
    const normalizedEmail = email.trim().toLowerCase();
    const cleanCode = code.trim();
    let resetToken = "";
    try {
      resetToken = sessionStorage.getItem(`ism_reset_token_${normalizedEmail}`) || "";
    } catch { }

    // Utiliza EXCLUSIVAMENTE a API dedicada ao Resend (/api/resend/reset-password e /api/auth/reset-password).
    // Jamais utiliza VITE_API_URL (que é dedicada ao túnel ngrok dos sensores ESP32).
    const endpointsToTry = getResendResetPasswordEndpoints();

    // 1. Tentar validar via API Serverless Resend dedicada
    for (const endpoint of endpointsToTry) {
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: normalizedEmail,
            code: cleanCode,
            newPassword,
            resetToken
          })
        });
        const contentType = res.headers.get("content-type") || "";
        if (contentType.includes("application/json")) {
          const data = await res.json();
          if (res.ok && data.success) {
            try {
              sessionStorage.removeItem(`ism_reset_token_${normalizedEmail}`);
            } catch { }

            const log = createAuditLog("PASSWORD_RESET", normalizedEmail, undefined, "Senha redefinida com sucesso via OTP");
            const logs = getFromStorage<SecurityAuditRecord[]>("ism_audit_logs", []);
            logs.unshift(log);
            saveToStorage("ism_audit_logs", logs.slice(0, 100));

            const securePassword = await hashPassword(newPassword);

            // Sincronizar atualização de senha também via cliente Supabase e LocalStorage
            if (isSupabaseConfigured() && supabase) {
              try {
                await supabase
                  .from("users")
                  .update({
                    password: securePassword,
                    last_password_change: new Date().toISOString()
                  })
                  .ilike("email", normalizedEmail);
              } catch { }
            }

            const localUsers = getFromStorage<UserRecord[]>("ism_users", EMPTY_USERS);
            const idx = localUsers.findIndex(u => (u.email || "").trim().toLowerCase() === normalizedEmail);
            if (idx >= 0) {
              localUsers[idx].password = securePassword;
              saveToStorage("ism_users", localUsers);
            }

            return { success: true, message: data.message || "Senha redefinida com sucesso!" };
          } else if (!res.ok && data.message) {
            return { success: false, message: data.message };
          }
        }
      } catch (e) {
        console.info(`[dataService] Endpoint ${endpoint} não acessível:`, e);
      }
    }

    // 2. Validação direta via Supabase ou Local Storage (contingência)
    try {
      let codeValid = false;

      // Consulta Supabase
      if (isSupabaseConfigured() && supabase) {
        try {
          const { data: resets, error } = await supabase
            .from("password_resets")
            .select("*")
            .eq("email", normalizedEmail)
            .eq("used", false)
            .gt("expires_at", new Date().toISOString())
            .order("created_at", { ascending: false })
            .limit(1);

          if (!error && resets && resets.length > 0) {
            const expectedHash1 = await hashPassword(cleanCode);
            let expectedHash2 = "";
            try {
              const encoder = new TextEncoder();
              const salt = "ISM_SAFETY_SALT_2026_SECURE_#";
              const saltData = encoder.encode(`${salt}:${normalizedEmail}:${cleanCode}:${salt}`);
              const hashBuffer = await crypto.subtle.digest("SHA-256", saltData);
              const bytes = new Uint8Array(hashBuffer);
              expectedHash2 = Array.from(bytes).map(b => b.toString(16).padStart(2, "0")).join("");
            } catch { }

            if (resets[0].code_hash === expectedHash1 || resets[0].code_hash === expectedHash2) {
              codeValid = true;
              await supabase.from("password_resets").update({ used: true }).eq("id", resets[0].id);
            }
          }
        } catch (e) {
          console.warn("[dataService] Falha na validação direta pelo Supabase:", e);
        }
      }

      // Consulta Local Storage se ainda não validou
      if (!codeValid) {
        const localResets = getFromStorage<any[]>("ism_password_resets", []);
        const now = Date.now();
        const activeIdx = localResets.findIndex(r =>
          r.email === normalizedEmail &&
          !r.used &&
          r.expires_at > now &&
          (r.code === cleanCode || r.code_hash === cleanCode)
        );

        if (activeIdx >= 0) {
          codeValid = true;
          localResets[activeIdx].used = true;
          saveToStorage("ism_password_resets", localResets);
        }
      }

      if (!codeValid) {
        return { success: false, message: "Código de verificação incorreto ou expirado." };
      }

      const securePassword = await hashPassword(newPassword);

      // Atualizar a senha no banco Supabase
      if (isSupabaseConfigured() && supabase) {
        try {
          await supabase
            .from("users")
            .update({
              password: securePassword,
              last_password_change: new Date().toISOString()
            })
            .ilike("email", normalizedEmail);
        } catch (dbUpErr) {
          console.warn("[dataService] Atualização de senha no Supabase:", dbUpErr);
        }
      }

      // Atualizar no storage local
      const localUsers = getFromStorage<UserRecord[]>("ism_users", EMPTY_USERS);
      const idx = localUsers.findIndex(u => u.email.toLowerCase() === normalizedEmail);
      if (idx >= 0) {
        localUsers[idx].password = securePassword;
        saveToStorage("ism_users", localUsers);
      }

      const log = createAuditLog("PASSWORD_RESET", normalizedEmail, undefined, "Senha redefinida com sucesso");
      const logs = getFromStorage<SecurityAuditRecord[]>("ism_audit_logs", []);
      logs.unshift(log);
      saveToStorage("ism_audit_logs", logs.slice(0, 100));

      return { success: true, message: "Senha redefinida com sucesso! Você já pode entrar com sua nova senha." };
    } catch (err) {
      console.error("[dataService] Erro ao validar código OTP:", err);
      return { success: false, message: "Erro ao processar a validação da senha." };
    }
  },

  // ------------------------------------------------------------
  // CONFIGURAÇÕES GLOBAIS DA APLICAÇÃO (Admin Master / FAQ Forms)
  // ------------------------------------------------------------
  async getAppSetting(key: string, defaultValue: string = ""): Promise<string> {
    // 1. Tentar ler do Supabase se ativo
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from("app_settings")
          .select("value")
          .eq("key", key)
          .maybeSingle();

        if (!error && data && typeof data.value === "string") {
          const local = getFromStorage<Record<string, string>>("ism_app_settings", {});
          local[key] = data.value;
          saveToStorage("ism_app_settings", local);
          return data.value;
        }
      } catch (err) {
        console.warn(`[dataService] Falha ao ler configuração '${key}' do Supabase:`, err);
      }
    }

    // 2. Tentar ler da API de Aplicação/Auth (nunca do túnel ngrok do ESP32)
    try {
      const appApiBase = getResendApiBaseUrl();
      const res = await fetch(`${appApiBase}/api/settings/${encodeURIComponent(key)}`);
      if (res.ok) {
        const json = await res.json();
        if (json && json.success && typeof json.value === "string") {
          const local = getFromStorage<Record<string, string>>("ism_app_settings", {});
          local[key] = json.value;
          saveToStorage("ism_app_settings", local);
          return json.value;
        }
      }
    } catch {
      // Backend REST offline ou indisponível no momento
    }

    // 3. Fallback para LocalStorage resiliente
    const local = getFromStorage<Record<string, string>>("ism_app_settings", {});
    if (local && key in local && typeof local[key] === "string") {
      return local[key];
    }

    return defaultValue;
  },

  async setAppSetting(key: string, value: string, updatedBy: string = "admin"): Promise<boolean> {
    const trimmedValue = value.trim();
    const nowIso = new Date().toISOString();

    // 1. Atualizar LocalStorage imediatamente para feedback instantâneo
    const local = getFromStorage<Record<string, string>>("ism_app_settings", {});
    local[key] = trimmedValue;
    saveToStorage("ism_app_settings", local);

    // Dispara evento local para ouvintes da mesma aba/sessão
    notifyRealtimeListeners("app_settings", "UPDATE", {
      key,
      value: trimmedValue,
      updatedBy,
      updatedAt: nowIso
    });

    // 2. Persistir no Supabase se ativo
    if (supabase) {
      try {
        await supabase.from("app_settings").upsert({
          key,
          value: trimmedValue,
          updated_by: updatedBy,
          updated_at: nowIso
        }, { onConflict: "key" });
      } catch (err) {
        console.warn(`[dataService] Falha ao sincronizar configuração '${key}' com Supabase:`, err);
      }
    }

    // 3. Persistir via Backend REST se ativo
    try {
      await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, value: trimmedValue, updatedBy })
      });
    } catch (err) {
      console.info("[dataService] Backend REST indisponível para salvar configuração, persistido local e/ou Supabase.");
    }

    return true;
  }
};
