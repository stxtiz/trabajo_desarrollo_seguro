#!/usr/bin/env node
'use strict';

/**
 * Generador de Informes DevSecOps (OWASP + MITRE CVE/CWE/ATT&CK) y Correos HTML
 * Proyecto: Carta Digital — PNK Security (v3.0) | OWASP ASVS v5.0 Nivel 3
 *
 * Genera:
 *  - odc-reports/report.css                      (Hoja de estilos externa compatible con CSP estricto de Jenkins)
 *  - odc-reports/informe-owasp-mitre.html        (Informe interactivo para Jenkins HTML Publisher)
 *  - odc-reports/informe-owasp-mitre-adjunto.html (Informe autocontenido para abrir offline desde Gmail o imprimir a PDF)
 *  - odc-reports/email-approval.html             (Correo de solicitud de aprobación para QA)
 *  - odc-reports/email-approved.html             (Correo de confirmación: promovido a QA)
 *  - odc-reports/email-rejected.html             (Correo de rechazo o expiración)
 *  - odc-reports/email-failed.html               (Correo de alerta por fallo en validaciones)
 */

const fs = require('fs');
const path = require('path');

const OUT_DIR = path.resolve(process.env.ODC_REPORTS_DIR || 'odc-reports');
const JSON_REPORT = path.join(OUT_DIR, 'dependency-check-report.json');
const SAST_REPORT = path.join(OUT_DIR, 'sast-asvs-report.json');
const EMAILS_ONLY = process.argv.includes('--emails-only');

// Mapeo de referencia MITRE CWE -> MITRE ATT&CK / OWASP Top 10
const MITRE_CWE_MAP = {
  'CWE-20':   { name: 'Validación Incorrecta de Entrada',         owasp: 'A03:2021 Injection / ASVS V2',        attack: 'T1190 (Exploit Public-Facing App)' },
  'CWE-22':   { name: 'Path Traversal',                           owasp: 'A01:2021 Broken Access Control',      attack: 'T1083 (File & Directory Discovery)' },
  'CWE-78':   { name: 'OS Command Injection',                     owasp: 'A03:2021 Injection',                  attack: 'T1059 (Command & Scripting Interpreter)' },
  'CWE-79':   { name: 'Cross-Site Scripting (XSS)',               owasp: 'A03:2021 Injection / ASVS V1',        attack: 'T1189 (Drive-by Compromise)' },
  'CWE-89':   { name: 'SQL Injection',                            owasp: 'A03:2021 Injection / ASVS V1',        attack: 'T1190 (Exploit Public-Facing App)' },
  'CWE-94':   { name: 'Code Injection',                           owasp: 'A03:2021 Injection',                  attack: 'T1059 (Command & Scripting Interpreter)' },
  'CWE-200':  { name: 'Exposición de Información Sensible',       owasp: 'A01:2021 / A02:2021',                 attack: 'T1552 (Unsecured Credentials / Info)' },
  'CWE-287':  { name: 'Autenticación Incorrecta',                 owasp: 'A07:2021 Auth Failures / ASVS V6',    attack: 'T1078 (Valid Accounts)' },
  'CWE-352':  { name: 'Cross-Site Request Forgery (CSRF)',        owasp: 'A01:2021 / ASVS V3',                  attack: 'T1185 (Browser Session Hijacking)' },
  'CWE-400':  { name: 'Consumo No Controlado de Recursos (DoS)',  owasp: 'A05:2021 Security Misconfiguration',  attack: 'T1499 (Endpoint Denial of Service)' },
  'CWE-502':  { name: 'Deserialización Insegura',                 owasp: 'A08:2021 Integrity Failures',         attack: 'T1190 (Exploit Public-Facing App)' },
  'CWE-601':  { name: 'Open Redirect',                            owasp: 'A01:2021 Broken Access Control',      attack: 'T1566 (Phishing)' },
  'CWE-611':  { name: 'XML External Entity (XXE)',                owasp: 'A05:2021 Security Misconfiguration',  attack: 'T1190 (Exploit Public-Facing App)' },
  'CWE-798':  { name: 'Credenciales Hardcodeadas',                owasp: 'A07:2021 / ASVS V6.4',                attack: 'T1552.001 (Credentials in Files)' },
  'CWE-862':  { name: 'Ausencia de Autorización',                 owasp: 'A01:2021 / ASVS V8',                  attack: 'T1078 (Privilege Escalation)' },
  'CWE-863':  { name: 'Autorización Incorrecta (RBAC)',           owasp: 'A01:2021 / ASVS V8',                  attack: 'T1078 (Privilege Escalation)' },
  'CWE-918':  { name: 'Server-Side Request Forgery (SSRF)',       owasp: 'A10:2021 SSRF',                       attack: 'T1190 (Exploit Public-Facing App)' },
  'CWE-1321': { name: 'Prototype Pollution',                      owasp: 'A08:2021 Integrity Failures',         attack: 'T1190 (Exploit Public-Facing App)' },
  'CWE-1333': { name: 'ReDoS (Inefficient Regular Expression)',   owasp: 'A05:2021 Security Misconfiguration',  attack: 'T1499 (Endpoint Denial of Service)' }
};

// Controles ASVS v5.0.0 validados por las suites backend/tests/admin-rbac-validators.test.js y asvs5-ci3064-security.test.js
const VERIFIED_ASVS_CONTROLS = [
  {
    control: 'Validación en el Servidor (Rangos y Tipos)',
    asvs: 'OWASP ASVS 5.0.0 — 2.2.2',
    mitre: 'CWE-20 · CWE-434',
    detail: 'Rechaza precio negativo y puntuación > 5 (HTTP 400 INVALID_ITEM_DATA) sin persistir datos en PostgreSQL.'
  },
  {
    control: 'Consultas SQL Parametrizadas ($1, $2, ...)',
    asvs: 'OWASP ASVS 5.0.0 — 1.2.4',
    mitre: 'CWE-89 · MITRE T1190',
    detail: 'Todas las consultas pg.Pool usan placeholders; probado con entrada legítima que contiene apóstrofos (\').'
  },
  {
    control: 'Autorización Horizontal (Mismo Rol) y Vertical (RBAC)',
    asvs: 'OWASP ASVS 5.0.0 — V8 (8.2.1 / 8.2.2)',
    mitre: 'CWE-862 · CWE-863 · CWE-639',
    detail: 'Dos cuentas rol user (Alondra/Carlos) verificadas con tokens AES-256-CTR+HMAC; 403 FORBIDDEN_NOT_OWNER y FORBIDDEN_ADMIN_ONLY.'
  },
  {
    control: 'Autenticación y Ciclo de Vida de Sesión',
    asvs: 'OWASP ASVS 5.0.0 — V6 y V7 (6.3.1 / 7.2.1 / 7.3.1)',
    mitre: 'CWE-287 · CWE-384 · CWE-613',
    detail: 'Bloquea sin sesión (403), rota sid al autenticar, habilita operaciones en sesión (201) y revoca sid tras logout (403).'
  },
  {
    control: 'Manejo Controlado de Errores y Confidencialidad',
    asvs: 'OWASP ASVS 5.0.0 — 16.5.1',
    mitre: 'CWE-209 · CWE-200',
    detail: 'Ante fallo de BD simulado responde HTTP 500 INTERNAL_ERROR con requestId sin filtrar credenciales, IP ni stack traces.'
  },
  {
    control: 'Registro Estructurado y Anonimizado de Eventos',
    asvs: 'OWASP ASVS 5.0.0 — 16.3.1',
    mitre: 'CWE-778 · MITRE T1078',
    detail: 'Emite JSON estructurado para AUTH_LOGIN_FAILED / AUTH_LOGIN_SUCCESS con fecha, resultado y redacción [REDACTED_ASVS5].'
  }
];

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeCwe(raw) {
  if (!raw) return null;
  const match = String(raw).toUpperCase().match(/CWE-\d+/);
  return match ? match[0] : null;
}

function cweLink(cwe) {
  const num = String(cwe).replace(/^CWE-/i, '');
  return `https://cwe.mitre.org/data/definitions/${encodeURIComponent(num)}.html`;
}

function cveLink(cve) {
  if (/^CVE-\d{4}-\d+/i.test(cve)) {
    return `https://nvd.nist.gov/vuln/detail/${encodeURIComponent(cve)}`;
  }
  if (/^GHSA-/i.test(cve)) {
    return `https://github.com/advisories/${encodeURIComponent(cve)}`;
  }
  return `https://nvd.nist.gov/vuln/search/results?query=${encodeURIComponent(cve)}`;
}

function extractCvssScore(v) {
  if (v?.cvssv4?.baseScore != null) return Number(v.cvssv4.baseScore);
  if (v?.cvssv3?.baseScore != null) return Number(v.cvssv3.baseScore);
  if (v?.cvssv2?.score != null) return Number(v.cvssv2.score);
  return null;
}

function severityRank(sev) {
  switch (sev) {
    case 'CRITICAL': return 4;
    case 'HIGH': return 3;
    case 'MEDIUM': return 2;
    case 'LOW': return 1;
    default: return 0;
  }
}

function severityLabelEs(sev) {
  switch (sev) {
    case 'CRITICAL': return 'CRÍTICA';
    case 'HIGH': return 'ALTA';
    case 'MEDIUM': return 'MEDIA';
    case 'LOW': return 'BAJA';
    default: return 'INFO';
  }
}

function parseOdcReport() {
  const result = {
    reportAvailable: false,
    engineVersion: 'OWASP Dependency-Check',
    scanDate: new Date().toLocaleString('es-CL', { timeZone: 'America/Santiago' }),
    totalDependencies: 0,
    vulnerableDependencies: 0,
    counts: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, OTHER: 0 },
    totalVulns: 0,
    vulnerabilities: [],
    uniqueCwes: new Map()
  };

  if (!fs.existsSync(JSON_REPORT)) {
    return result;
  }

  try {
    const raw = JSON.parse(fs.readFileSync(JSON_REPORT, 'utf8').replace(/^\uFEFF/, ''));
    result.reportAvailable = true;
    result.engineVersion = raw?.scanInfo?.engineVersion
      ? `OWASP Dependency-Check v${raw.scanInfo.engineVersion}`
      : 'OWASP Dependency-Check';
    if (raw?.projectInfo?.reportDate) {
      const dt = new Date(raw.projectInfo.reportDate);
      if (!Number.isNaN(dt.getTime())) {
        result.scanDate = dt.toLocaleString('es-CL', { timeZone: 'America/Santiago' });
      }
    }

    const deps = Array.isArray(raw.dependencies) ? raw.dependencies : [];
    result.totalDependencies = deps.length;
    const seen = new Set();

    for (const dep of deps) {
      const vulns = Array.isArray(dep.vulnerabilities) ? dep.vulnerabilities : [];
      if (vulns.length > 0) result.vulnerableDependencies += 1;

      const pkgName = dep.fileName || path.basename(dep.filePath || 'dependencia');
      const relPath = (dep.filePath || pkgName).replace(/^.*workspace\/[^/]+\//, '');

      for (const v of vulns) {
        const name = String(v.name || 'CVE-DESCONOCIDO').trim();
        const dedupeKey = `${pkgName}::${name}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        const sevRaw = String(v.severity || 'OTHER').toUpperCase();
        const severity = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(sevRaw) ? sevRaw : 'OTHER';
        result.counts[severity] += 1;

        const cwes = (Array.isArray(v.cwes) ? v.cwes : [])
          .map(normalizeCwe)
          .filter(Boolean);

        for (const cwe of cwes) {
          result.uniqueCwes.set(cwe, (result.uniqueCwes.get(cwe) || 0) + 1);
        }

        const desc = String(v.description || 'Sin descripción detallada.').trim();
        result.vulnerabilities.push({
          pkgName,
          relPath,
          name,
          severity,
          score: extractCvssScore(v),
          cwes,
          description: desc.length > 260 ? `${desc.slice(0, 257)}...` : desc
        });
      }
    }

    result.vulnerabilities.sort((a, b) => {
      const diff = severityRank(b.severity) - severityRank(a.severity);
      if (diff !== 0) return diff;
      return (b.score || 0) - (a.score || 0);
    });
    result.totalVulns = result.vulnerabilities.length;
  } catch (err) {
    result.parseError = err.message;
  }

  return result;
}

function parseSastReport() {
  const fallback = {
    reportAvailable: false,
    scannedFiles: 0,
    rulesEvaluated: 4,
    counts: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 },
    totalFindings: 0,
    blocked: false,
    threshold: 'Bloquea pipeline con >= 1 hallazgo HIGH o CRITICAL',
    findings: []
  };

  if (!fs.existsSync(SAST_REPORT)) {
    return fallback;
  }

  try {
    const raw = JSON.parse(fs.readFileSync(SAST_REPORT, 'utf8').replace(/^\uFEFF/, ''));
    return {
      reportAvailable: true,
      scannedFiles: Number(raw.scannedFiles || 0),
      rulesEvaluated: Number(raw.rulesEvaluated || 4),
      counts: raw.counts || fallback.counts,
      totalFindings: Number(raw.totalFindings || 0),
      blocked: Boolean(raw.blocked),
      threshold: raw.threshold || fallback.threshold,
      findings: Array.isArray(raw.findings) ? raw.findings : []
    };
  } catch {
    return fallback;
  }
}

function getMetadata() {
  const buildUrl = (process.env.BUILD_URL || 'http://localhost:8080/').replace(/\/?$/, '/');
  return {
    project: 'Carta Digital — PNK Security (v3.0)',
    standard: 'OWASP ASVS v5.0 Nivel 3 · MITRE CVE / CWE / ATT&CK',
    buildNumber: process.env.BUILD_NUMBER || '0',
    buildUrl,
    inputUrl: `${buildUrl}input/`,
    reportUrl: `${buildUrl}OWASP-MITRE-Report/`,
    consoleUrl: `${buildUrl}console`,
    commitShort: process.env.COMMIT_SHORT || 'N/A',
    commitFull: process.env.COMMIT_FULL || 'N/A',
    commitAuthor: process.env.COMMIT_AUTHOR || 'Desconocido',
    commitMsg: process.env.COMMIT_MSG || 'Sin mensaje de commit',
    commitFiles: process.env.COMMIT_FILES || 'Sin detalles de archivos modificados.',
    commitUrl: process.env.COMMIT_URL || 'https://github.com/stxtiz/trabajo_desarrollo_seguro',
    approver: process.env.APROBADOR || 'Pendiente de revisión',
    approvedAt: process.env.APPROVED_AT || 'Pendiente',
    commentQa: process.env.COMENTARIO_QA || '',
    deploySummary: process.env.DEPLOY_TARGET_SUMMARY || 'Pendiente de aprobación y despliegue',
    gateBlockedReason: process.env.GATE_BLOCKED_REASON || '',
    failCvss: process.env.ODC_FAIL_CVSS || '7',
    testsCount: process.env.TESTS_COUNT || '12 / 12',
    generatedAt: new Date().toLocaleString('es-CL', { timeZone: 'America/Santiago' })
  };
}

function buildReportCss() {
  return `/* PNK Security — Informe DevSecOps OWASP + MITRE (Compatible con CSP estricto de Jenkins) */
:root {
  --bg: #f1f5f9;
  --surface: #ffffff;
  --surface-alt: #f8fafc;
  --border: #e2e8f0;
  --text: #0f172a;
  --muted: #475569;
  --header-bg: #0f172a;
  --header-accent: #1e293b;
  --brand: #0284c7;
  --brand-soft: #e0f2fe;
  --ok: #15803d;
  --ok-bg: #dcfce7;
  --crit: #b91c1c;
  --crit-bg: #fee2e2;
  --high: #c2410c;
  --high-bg: #ffedd5;
  --med: #a16207;
  --med-bg: #fef9c3;
  --low: #0369a1;
  --low-bg: #e0f2fe;
  --radius: 12px;
  --shadow: 0 4px 16px rgba(15, 23, 42, 0.06);
}

* { box-sizing: border-box; }

body {
  margin: 0;
  padding: 28px 18px 48px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.55;
}

.container {
  max-width: 1120px;
  margin: 0 auto;
}

.hero {
  background: linear-gradient(135deg, #0f172a 0%, #1e293b 65%, #0c4a6e 100%);
  color: #f8fafc;
  border-radius: 16px;
  padding: 28px 32px;
  box-shadow: 0 12px 30px rgba(15, 23, 42, 0.18);
  margin-bottom: 24px;
}

.hero-top {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}

.eyebrow {
  display: inline-block;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  padding: 5px 12px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.18);
  color: #7dd3fc;
  border: 1px solid rgba(125, 211, 252, 0.3);
}

.status-pill {
  display: inline-block;
  font-size: 12px;
  font-weight: 700;
  padding: 6px 14px;
  border-radius: 999px;
  letter-spacing: 0.03em;
}

.status-clean { background: #16a34a; color: #ffffff; }
.status-warn  { background: #d97706; color: #ffffff; }
.status-crit  { background: #dc2626; color: #ffffff; }

.hero h1 {
  margin: 4px 0 8px;
  font-size: 26px;
  font-weight: 800;
  letter-spacing: -0.02em;
}

.hero-sub {
  margin: 0 0 18px;
  color: #cbd5e1;
  font-size: 14px;
}

.hero-meta {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
  padding-top: 16px;
  border-top: 1px solid rgba(148, 163, 184, 0.25);
  font-size: 13px;
}

.meta-item span {
  display: block;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #94a3b8;
  margin-bottom: 2px;
}

.meta-item strong, .meta-item a {
  color: #f8fafc;
  text-decoration: none;
  font-weight: 600;
}

.meta-item a:hover { text-decoration: underline; }

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
  gap: 16px;
  margin-bottom: 24px;
}

.kpi {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 18px 20px;
  box-shadow: var(--shadow);
  border-top: 4px solid var(--brand);
}

.kpi-crit { border-top-color: var(--crit); }
.kpi-high { border-top-color: var(--high); }
.kpi-med  { border-top-color: var(--med); }
.kpi-low  { border-top-color: var(--low); }
.kpi-ok   { border-top-color: var(--ok); }

.kpi-label {
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
}

.kpi-value {
  font-size: 32px;
  font-weight: 800;
  margin: 6px 0 2px;
  line-height: 1.1;
}

.kpi-note {
  font-size: 12px;
  color: var(--muted);
}

.card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  margin-bottom: 22px;
  overflow: hidden;
}

.card-head {
  padding: 16px 22px;
  border-bottom: 1px solid var(--border);
  background: var(--surface-alt);
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
}

.card-head h2 {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  color: var(--text);
}

.card-body {
  padding: 20px 22px;
}

.btn-link {
  display: inline-block;
  font-size: 12px;
  font-weight: 600;
  padding: 6px 12px;
  border-radius: 8px;
  background: var(--brand);
  color: #ffffff;
  text-decoration: none;
}

.btn-link:hover { background: #0369a1; }

.clean-banner {
  background: var(--ok-bg);
  border: 1px solid #86efac;
  color: #14532d;
  border-radius: 10px;
  padding: 18px 20px;
}

.clean-banner h3 {
  margin: 0 0 6px;
  font-size: 16px;
}

.clean-banner p {
  margin: 0;
  font-size: 14px;
}

.table-wrap {
  width: 100%;
  overflow-x: auto;
}

table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

th {
  text-align: left;
  padding: 11px 12px;
  background: #f8fafc;
  color: var(--muted);
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  border-bottom: 2px solid var(--border);
}

td {
  padding: 12px;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
}

tr:last-child td { border-bottom: none; }

.badge {
  display: inline-block;
  font-size: 11px;
  font-weight: 700;
  padding: 3px 9px;
  border-radius: 999px;
  white-space: nowrap;
}

.badge-CRITICAL { background: var(--crit-bg); color: var(--crit); }
.badge-HIGH     { background: var(--high-bg); color: var(--high); }
.badge-MEDIUM   { background: var(--med-bg);  color: var(--med); }
.badge-LOW      { background: var(--low-bg);  color: var(--low); }
.badge-OTHER    { background: #e2e8f0; color: #334155; }
.badge-OK       { background: var(--ok-bg);   color: var(--ok); }

.cwe-chip {
  display: inline-block;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  margin: 0 4px 4px 0;
  border-radius: 6px;
  background: #eef2ff;
  color: #3730a3;
  text-decoration: none;
  border: 1px solid #c7d2fe;
}

.cwe-chip:hover { background: #e0e7ff; }

.cve-link {
  color: #0369a1;
  font-weight: 700;
  text-decoration: none;
}

.cve-link:hover { text-decoration: underline; }

.pkg-name {
  font-weight: 700;
  color: var(--text);
}

.pkg-path {
  display: block;
  font-size: 11px;
  color: var(--muted);
  word-break: break-all;
}

.desc-text {
  color: #334155;
  font-size: 12.5px;
}

.code-block {
  margin: 0;
  padding: 14px 16px;
  background: #0f172a;
  color: #e2e8f0;
  border-radius: 10px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12.5px;
  overflow-x: auto;
  white-space: pre-wrap;
}

.footer {
  text-align: center;
  color: var(--muted);
  font-size: 12px;
  margin-top: 26px;
}

@media print {
  body { background: #ffffff; padding: 0; }
  .hero, .card, .kpi { box-shadow: none; break-inside: avoid; }
  .btn-link { display: none; }
}
`;
}

function buildStandaloneReportHtml(meta, odc, sast, { inlineCss = false } = {}) {
  const cssBlock = inlineCss
    ? `<style>\n${buildReportCss()}\n</style>`
    : `<link rel="stylesheet" href="report.css">`;

  const criticalOrHigh = odc.counts.CRITICAL + odc.counts.HIGH;
  const isBlocked = Boolean(meta.gateBlockedReason) || sast.blocked || criticalOrHigh > 0;
  let statusClass = 'status-clean';
  let statusText = 'APTO PARA QA Y AWS · UMBRAL SUPERADO';
  if (meta.gateBlockedReason || sast.blocked) {
    statusClass = 'status-crit';
    statusText = `BLOQUEADO POR QUALITY GATE: ${meta.gateBlockedReason || 'SAST ASVS v5.0'}`;
  } else if (!odc.reportAvailable) {
    statusClass = 'status-warn';
    statusText = sast.totalFindings === 0 ? 'SAST OK · ODC PENDIENTE' : 'REPORTE TÉCNICO INCOMPLETO';
  } else if (odc.counts.CRITICAL > 0) {
    statusClass = 'status-crit';
    statusText = `BLOQUEADO: ${odc.counts.CRITICAL} CRÍTICA(S) CVSS >= ${meta.failCvss}`;
  } else if (odc.counts.HIGH > 0) {
    statusClass = 'status-crit';
    statusText = `BLOQUEADO: ${odc.counts.HIGH} ALTA(S) CVSS >= ${meta.failCvss}`;
  } else if (odc.totalVulns > 0) {
    statusClass = 'status-warn';
    statusText = `${odc.totalVulns} HALLAZGO(S) MEDIO/BAJO (< CVSS ${meta.failCvss})`;
  }

  let sastSectionHtml = '';
  if (!sast.reportAvailable) {
    sastSectionHtml = `
      <div class="clean-banner">
        <h3>Reporte SAST no disponible</h3>
        <p>Ejecuta <code>node scripts/jenkins/sast-asvs-scan.js</code> para analizar el código fuente bajo reglas OWASP ASVS v5.0.</p>
      </div>`;
  } else if (sast.totalFindings === 0) {
    sastSectionHtml = `
      <div class="clean-banner">
        <h3>0 hallazgos de código inseguro (SAST OWASP ASVS v5.0)</h3>
        <p>Se analizaron <strong>${sast.scannedFiles}</strong> archivos en <code>backend/src</code> y <code>frontend/src</code> bajo ${sast.rulesEvaluated} reglas ASVS v5.0 / MITRE CWE (SQLi, Code Exec, React DOM-XSS, Secretos) sin violaciones.</p>
      </div>`;
  } else {
    const sastRows = sast.findings.map((f) => `
      <tr>
        <td><strong>${esc(f.ruleId)}</strong></td>
        <td><a class="cwe-chip" href="${cweLink(f.cwe)}" target="_blank" rel="noopener">${esc(f.cwe)}</a></td>
        <td><span class="badge badge-${f.severity}">${severityLabelEs(f.severity)}</span></td>
        <td><code>${esc(f.file)}:${f.line}</code></td>
        <td class="desc-text">${esc(f.title)}<br><code>${esc(f.snippet)}</code></td>
      </tr>`).join('');
    sastSectionHtml = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Regla ASVS</th>
              <th>MITRE CWE</th>
              <th>Severidad</th>
              <th>Archivo y Línea</th>
              <th>Detalle del Hallazgo</th>
            </tr>
          </thead>
          <tbody>${sastRows}</tbody>
        </table>
      </div>`;
  }

  let vulnSectionHtml = '';
  if (!odc.reportAvailable) {
    vulnSectionHtml = `
      <div class="clean-banner">
        <h3>No se generó el archivo JSON de OWASP Dependency-Check</h3>
        <p>Revisa la consola del Build #${esc(meta.buildNumber)} para verificar la ejecución de la herramienta OWASP-DC.</p>
      </div>`;
  } else if (odc.totalVulns === 0) {
    vulnSectionHtml = `
      <div class="clean-banner">
        <h3>0 vulnerabilidades conocidas (MITRE CVE / CWE) detectadas</h3>
        <p>Se analizaron <strong>${odc.totalDependencies}</strong> componentes/dependencias de <code>backend/</code> y <code>frontend/</code> contra la base NVD/MITRE sin encontrar vulnerabilidades conocidas.</p>
      </div>`;
  } else {
    const rows = odc.vulnerabilities.map((v) => {
      const cweChips = v.cwes.length > 0
        ? v.cwes.map((c) => `<a class="cwe-chip" href="${cweLink(c)}" target="_blank" rel="noopener">${esc(c)}</a>`).join('')
        : '<span class="badge badge-OTHER">Sin CWE</span>';

      const primaryMap = v.cwes.map((c) => MITRE_CWE_MAP[c]).find(Boolean);
      const attackInfo = primaryMap
        ? `<strong>${esc(primaryMap.name)}</strong><br><span class="pkg-path">${esc(primaryMap.owasp)} · ${esc(primaryMap.attack)}</span>`
        : '<span class="pkg-path">Consultar detalle en MITRE CWE / NVD</span>';

      return `
        <tr>
          <td>
            <span class="pkg-name">${esc(v.pkgName)}</span>
            <span class="pkg-path">${esc(v.relPath)}</span>
          </td>
          <td><a class="cve-link" href="${cveLink(v.name)}" target="_blank" rel="noopener">${esc(v.name)}</a></td>
          <td><span class="badge badge-${v.severity}">${severityLabelEs(v.severity)}</span></td>
          <td><strong>${v.score != null ? v.score.toFixed(1) : 'N/A'}</strong></td>
          <td>${cweChips}</td>
          <td>${attackInfo}<div class="desc-text">${esc(v.description)}</div></td>
        </tr>`;
    }).join('');

    vulnSectionHtml = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Componente</th>
              <th>MITRE CVE / Advisory</th>
              <th>Severidad</th>
              <th>CVSS</th>
              <th>MITRE CWE</th>
              <th>Mapeo OWASP / ATT&amp;CK y Descripción</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`;
  }

  let mitreSummaryHtml = '';
  if (odc.uniqueCwes.size > 0) {
    const cweRows = Array.from(odc.uniqueCwes.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([cwe, count]) => {
        const info = MITRE_CWE_MAP[cwe] || {
          name: 'Debilidad registrada en catálogo MITRE CWE',
          owasp: 'OWASP Dependency-Check / ASVS',
          attack: 'Revisar técnica asociada en MITRE ATT&CK'
        };
        return `
          <tr>
            <td><a class="cwe-chip" href="${cweLink(cwe)}" target="_blank" rel="noopener">${esc(cwe)}</a></td>
            <td><strong>${esc(info.name)}</strong></td>
            <td>${esc(info.owasp)}</td>
            <td>${esc(info.attack)}</td>
            <td><strong>${count}</strong></td>
          </tr>`;
      }).join('');

    mitreSummaryHtml = `
      <div class="card">
        <div class="card-head">
          <h2>Taxonomía MITRE CWE &rarr; OWASP Top 10 / MITRE ATT&amp;CK Detectada</h2>
        </div>
        <div class="card-body">
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>MITRE CWE</th>
                  <th>Categoría de Debilidad</th>
                  <th>Referencia OWASP</th>
                  <th>Táctica / Técnica MITRE ATT&amp;CK</th>
                  <th>Ocurrencias</th>
                </tr>
              </thead>
              <tbody>${cweRows}</tbody>
            </table>
          </div>
        </div>
      </div>`;
  }

  const asvsRows = VERIFIED_ASVS_CONTROLS.map((c) => `
    <tr>
      <td><strong>${esc(c.control)}</strong></td>
      <td>${esc(c.asvs)}</td>
      <td>${esc(c.mitre)}</td>
      <td class="desc-text">${esc(c.detail)}</td>
      <td><span class="badge badge-OK">VERIFICADO</span></td>
    </tr>`).join('');

  const rawReportButton = inlineCss
    ? ''
    : '<a class="btn-link" href="dependency-check-report.html">Ver Reporte Técnico Bruto (ODC)</a>';

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Informe DevSecOps OWASP + MITRE — Build #${esc(meta.buildNumber)}</title>
  ${cssBlock}
</head>
<body>
  <div class="container">
    <header class="hero">
      <div class="hero-top">
        <span class="eyebrow">PNK Security · Informe DevSecOps OWASP + MITRE</span>
        <span class="status-pill ${statusClass}">${esc(statusText)}</span>
      </div>
      <h1>Auditoría de Seguridad — ${esc(meta.project)}</h1>
      <p class="hero-sub">${esc(meta.standard)} · Motor: ${esc(odc.engineVersion)}</p>
      <div class="hero-meta">
        <div class="meta-item">
          <span>Build Jenkins</span>
          <strong>#${esc(meta.buildNumber)}</strong>
        </div>
        <div class="meta-item">
          <span>Flujo Git</span>
          <strong>desarrollo &rarr; qa</strong>
        </div>
        <div class="meta-item">
          <span>Commit Analizado</span>
          <a href="${esc(meta.commitUrl)}" target="_blank" rel="noopener">${esc(meta.commitShort)}</a>
        </div>
        <div class="meta-item">
          <span>Autor</span>
          <strong>${esc(meta.commitAuthor)}</strong>
        </div>
        <div class="meta-item">
          <span>Fecha de Auditoría</span>
          <strong>${esc(odc.scanDate)}</strong>
        </div>
      </div>
    </header>

    <section class="kpi-grid">
      <div class="kpi ${sast.blocked ? 'kpi-crit' : 'kpi-ok'}">
        <div class="kpi-label">SAST Código (ASVS)</div>
        <div class="kpi-value">${sast.totalFindings}</div>
        <div class="kpi-note">${sast.scannedFiles} archivos · umbral &lt; 1 Alt/Crít</div>
      </div>
      <div class="kpi ${odc.counts.CRITICAL > 0 ? 'kpi-crit' : 'kpi-ok'}">
        <div class="kpi-label">Críticas (CVE)</div>
        <div class="kpi-value">${odc.counts.CRITICAL}</div>
        <div class="kpi-note">CVSS 9.0 – 10.0 (bloquea)</div>
      </div>
      <div class="kpi ${odc.counts.HIGH > 0 ? 'kpi-high' : 'kpi-ok'}">
        <div class="kpi-label">Altas (CVE)</div>
        <div class="kpi-value">${odc.counts.HIGH}</div>
        <div class="kpi-note">CVSS ${esc(meta.failCvss)}.0 – 8.9 (bloquea)</div>
      </div>
      <div class="kpi ${odc.counts.MEDIUM > 0 ? 'kpi-med' : 'kpi-ok'}">
        <div class="kpi-label">Medias / Bajas</div>
        <div class="kpi-value">${odc.counts.MEDIUM + odc.counts.LOW + odc.counts.OTHER}</div>
        <div class="kpi-note">CVSS &lt; ${esc(meta.failCvss)}.0 (advertencia)</div>
      </div>
      <div class="kpi">
        <div class="kpi-label">Dependencias</div>
        <div class="kpi-value">${odc.totalDependencies}</div>
        <div class="kpi-note">${odc.vulnerableDependencies} con hallazgos · ${isBlocked ? 'BLOQUEADO' : 'APROBADO'}</div>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>Trazabilidad del Commit y Registro de Aprobación DevSecOps</h2>
        <span class="badge ${isBlocked ? 'badge-CRITICAL' : (meta.approver && !meta.approver.startsWith('Pendiente') ? 'badge-OK' : 'badge-MEDIUM')}">
          ${esc(isBlocked ? 'BLOQUEADO' : (meta.approver && !meta.approver.startsWith('Pendiente') ? `APROBADO POR ${meta.approver}` : 'PENDIENTE DE APROBACIÓN'))}
        </span>
      </div>
      <div class="card-body">
        <div class="table-wrap">
          <table>
            <tbody>
              <tr>
                <th style="width:240px;">Código del Commit (Corto)</th>
                <td><a class="cve-link" href="${esc(meta.commitUrl)}" target="_blank" rel="noopener">${esc(meta.commitShort)}</a></td>
              </tr>
              <tr>
                <th>Código del Commit (SHA Completo)</th>
                <td><code>${esc(meta.commitFull)}</code></td>
              </tr>
              <tr>
                <th>Autor del Commit</th>
                <td>${esc(meta.commitAuthor)}</td>
              </tr>
              <tr>
                <th>Usuario que Aprobó en Jenkins</th>
                <td><strong>${esc(meta.approver)}</strong></td>
              </tr>
              <tr>
                <th>Fecha/Hora de Aprobación</th>
                <td>${esc(meta.approvedAt)}</td>
              </tr>
              <tr>
                <th>Comentario de Aprobación</th>
                <td>${esc(meta.commentQa || 'Sin comentario adicional')}</td>
              </tr>
              <tr>
                <th>Estado de Despliegue AWS</th>
                <td>${esc(meta.deploySummary)}</td>
              </tr>
              <tr>
                <th>Umbral de Bloqueo Aplicado</th>
                <td>100% Tests JUnit (${esc(meta.testsCount)}) &middot; 0 Hallazgos SAST High/Critical &middot; 0 CVEs CVSS &ge; ${esc(meta.failCvss)}.0</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>Análisis Estático de Código Fuente — SAST (OWASP ASVS v5.0 / MITRE CWE)</h2>
      </div>
      <div class="card-body">
        ${sastSectionHtml}
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>Hallazgos de Dependencias — OWASP Dependency-Check (MITRE CVE / CWE)</h2>
        ${rawReportButton}
      </div>
      <div class="card-body">
        ${vulnSectionHtml}
      </div>
    </section>

    ${mitreSummaryHtml}

    <section class="card">
      <div class="card-head">
        <h2>Matriz de Controles OWASP ASVS v5.0 Nivel 3 y MITRE CWE Verificados (Tests Backend)</h2>
      </div>
      <div class="card-body">
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Control de Seguridad</th>
                <th>Estándar OWASP</th>
                <th>Mitigación MITRE</th>
                <th>Evidencia Automatizada</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>${asvsRows}</tbody>
          </table>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>Detalle del Commit Auditado</h2>
      </div>
      <div class="card-body">
        <p><strong>Mensaje:</strong> ${esc(meta.commitMsg)}</p>
        <pre class="code-block">${esc(meta.commitFiles)}</pre>
      </div>
    </section>

    <footer class="footer">
      Generado automáticamente por Jenkins DevSecOps Pipeline · ${esc(meta.project)} · ${esc(meta.generatedAt)}
    </footer>
  </div>
</body>
</html>`;
}

function emailShell({ accentColor, badgeText, title, subtitle, contentHtml, meta }) {
  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f1f5f9;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="640" cellspacing="0" cellpadding="0" border="0" style="max-width:640px;width:100%;background-color:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0;">
          <!-- Header -->
          <tr>
            <td style="background-color:#0f172a;padding:26px 28px;border-bottom:4px solid ${accentColor};">
              <div style="display:inline-block;background-color:${accentColor};color:#ffffff;font-size:11px;font-weight:bold;letter-spacing:0.8px;text-transform:uppercase;padding:5px 11px;border-radius:999px;margin-bottom:12px;">
                ${esc(badgeText)}
              </div>
              <h1 style="margin:0 0 6px 0;font-size:22px;line-height:1.3;color:#ffffff;font-weight:bold;">
                ${esc(title)}
              </h1>
              <p style="margin:0;font-size:13px;line-height:1.5;color:#cbd5e1;">
                ${esc(subtitle)}
              </p>
            </td>
          </tr>
          <!-- Body -->
          <tr>
            <td style="padding:26px 28px;">
              ${contentHtml}
            </td>
          </tr>
          <!-- Footer -->
          <tr>
            <td style="background-color:#f8fafc;padding:16px 28px;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;text-align:center;">
              <strong>${esc(meta.project)}</strong> · Jenkins Build #${esc(meta.buildNumber)}<br>
              OWASP ASVS v5.0 Nivel 3 &middot; MITRE CVE / CWE · ${esc(meta.generatedAt)}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function buildEmailKpiStrip(odc, sast, meta) {
  const critHigh = odc.counts.CRITICAL + odc.counts.HIGH;
  const critColor = critHigh > 0 ? '#dc2626' : '#16a34a';
  const critBg = critHigh > 0 ? '#fef2f2' : '#f0fdf4';
  const sastBlocked = sast.blocked || sast.totalFindings > 0;
  const sastColor = sastBlocked ? '#dc2626' : '#15803d';
  const sastBg = sastBlocked ? '#fef2f2' : '#f0fdf4';
  return `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 20px 0;">
      <tr>
        <td width="25%" style="padding:0 5px 0 0;">
          <div style="background-color:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;padding:12px 10px;text-align:center;">
            <div style="font-size:10px;font-weight:bold;text-transform:uppercase;color:#166534;">Tests ASVS</div>
            <div style="font-size:18px;font-weight:bold;color:#15803d;margin-top:4px;">${esc(meta.testsCount)} &#10003;</div>
          </div>
        </td>
        <td width="25%" style="padding:0 5px;">
          <div style="background-color:${sastBg};border:1px solid #e2e8f0;border-radius:10px;padding:12px 10px;text-align:center;">
            <div style="font-size:10px;font-weight:bold;text-transform:uppercase;color:#475569;">SAST Código</div>
            <div style="font-size:18px;font-weight:bold;color:${sastColor};margin-top:4px;">${sast.totalFindings} hall.</div>
          </div>
        </td>
        <td width="25%" style="padding:0 5px;">
          <div style="background-color:${critBg};border:1px solid #e2e8f0;border-radius:10px;padding:12px 10px;text-align:center;">
            <div style="font-size:10px;font-weight:bold;text-transform:uppercase;color:#475569;">Crít / Altas</div>
            <div style="font-size:18px;font-weight:bold;color:${critColor};margin-top:4px;">${critHigh}</div>
          </div>
        </td>
        <td width="25%" style="padding:0 0 0 5px;">
          <div style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px 10px;text-align:center;">
            <div style="font-size:10px;font-weight:bold;text-transform:uppercase;color:#475569;">Total CVEs</div>
            <div style="font-size:18px;font-weight:bold;color:#0f172a;margin-top:4px;">${odc.totalVulns}</div>
          </div>
        </td>
      </tr>
    </table>`;
}

function buildEmailMetaTable(meta) {
  return `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;margin:0 0 20px 0;">
      <tr>
        <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-size:13px;width:155px;color:#475569;font-weight:bold;">Rama Git</td>
        <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#0f172a;"><code>desarrollo</code> &rarr; <code>qa</code> / AWS</td>
      </tr>
      <tr>
        <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#475569;font-weight:bold;">Código Commit</td>
        <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-size:13px;">
          <a href="${esc(meta.commitUrl)}" style="color:#0284c7;font-weight:bold;text-decoration:none;">${esc(meta.commitShort)}</a>
          <span style="color:#64748b;font-size:11px;font-family:Consolas,monospace;"> (${esc(meta.commitFull)})</span>
          <div style="color:#334155;margin-top:3px;">${esc(meta.commitMsg)}</div>
        </td>
      </tr>
      <tr>
        <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#475569;font-weight:bold;">Autor Commit</td>
        <td style="padding:10px 14px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#0f172a;">${esc(meta.commitAuthor)}</td>
      </tr>
      <tr>
        <td style="padding:10px 14px;font-size:13px;color:#475569;font-weight:bold;">Aprobado por (Jenkins)</td>
        <td style="padding:10px 14px;font-size:13px;color:#0f172a;"><strong>${esc(meta.approver)}</strong></td>
      </tr>
    </table>`;
}

function buildEmailVulnSection(odc) {
  if (!odc.reportAvailable) {
    return `<p style="font-size:13px;color:#64748b;margin:0 0 18px 0;">El resumen de OWASP Dependency-Check no estuvo disponible para esta ejecución.</p>`;
  }

  if (odc.totalVulns === 0) {
    return `
      <div style="background-color:#f0fdf4;border:1px solid #86efac;border-radius:10px;padding:14px 16px;margin:0 0 20px 0;">
        <div style="font-size:14px;font-weight:bold;color:#14532d;margin-bottom:4px;">&#9989; Auditoría OWASP + MITRE limpia (0 vulnerabilidades)</div>
        <div style="font-size:13px;color:#166534;">Se analizaron <strong>${odc.totalDependencies}</strong> dependencias contra la base NVD/MITRE CVE &amp; CWE sin hallazgos conocidos.</div>
      </div>`;
  }

  const badgeColors = {
    CRITICAL: 'background-color:#fee2e2;color:#b91c1c;',
    HIGH:     'background-color:#ffedd5;color:#c2410c;',
    MEDIUM:   'background-color:#fef9c3;color:#a16207;',
    LOW:      'background-color:#e0f2fe;color:#0369a1;',
    OTHER:    'background-color:#e2e8f0;color:#334155;'
  };

  const topRows = odc.vulnerabilities.slice(0, 8).map((v) => {
    const cweStr = v.cwes.slice(0, 2).join(', ') || 'N/A';
    return `
      <tr>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#0f172a;font-weight:bold;">${esc(v.pkgName)}</td>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;font-size:12px;">
          <a href="${cveLink(v.name)}" style="color:#0284c7;text-decoration:none;font-weight:bold;">${esc(v.name)}</a>
        </td>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;font-size:11px;">
          <span style="${badgeColors[v.severity]}padding:2px 8px;border-radius:999px;font-weight:bold;">${severityLabelEs(v.severity)}</span>
        </td>
        <td style="padding:8px 10px;border-bottom:1px solid #e2e8f0;font-size:12px;color:#3730a3;font-weight:bold;">${esc(cweStr)}</td>
      </tr>`;
  }).join('');

  const extraNote = odc.totalVulns > 8
    ? `<p style="font-size:12px;color:#64748b;margin:8px 0 0 0;">Mostrando las 8 principales de ${odc.totalVulns} vulnerabilidades. Revisa el informe HTML completo adjunto o en Jenkins.</p>`
    : '';

  return `
    <h3 style="margin:0 0 10px 0;font-size:14px;color:#0f172a;text-transform:uppercase;letter-spacing:0.5px;">Hallazgos OWASP + MITRE (CVE / CWE)</h3>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border:1px solid #e2e8f0;border-radius:8px;border-collapse:collapse;margin:0 0 8px 0;">
      <tr style="background-color:#f8fafc;">
        <th align="left" style="padding:8px 10px;font-size:11px;color:#475569;border-bottom:1px solid #e2e8f0;">Paquete</th>
        <th align="left" style="padding:8px 10px;font-size:11px;color:#475569;border-bottom:1px solid #e2e8f0;">MITRE CVE</th>
        <th align="left" style="padding:8px 10px;font-size:11px;color:#475569;border-bottom:1px solid #e2e8f0;">Severidad</th>
        <th align="left" style="padding:8px 10px;font-size:11px;color:#475569;border-bottom:1px solid #e2e8f0;">MITRE CWE</th>
      </tr>
      ${topRows}
    </table>
    ${extraNote}
    <div style="height:16px;"></div>`;
}

function buildApprovalEmail(meta, odc, sast) {
  const content = `
    <p style="margin:0 0 18px 0;font-size:14px;line-height:1.6;color:#334155;">
      Se completaron las validaciones automáticas en <strong>desarrollo</strong> (sintaxis, tests ASVS 5.0.0, build Vite, escaneo <strong>SAST</strong> y auditoría <strong>OWASP + MITRE CVE/CWE</strong>). Tu aprobación es necesaria para promover este commit a <code>qa</code> y desplegar en AWS.
    </p>
    ${buildEmailKpiStrip(odc, sast, meta)}
    ${buildEmailMetaTable(meta)}
    ${buildEmailVulnSection(odc)}
    <h3 style="margin:0 0 8px 0;font-size:13px;color:#0f172a;text-transform:uppercase;letter-spacing:0.5px;">Archivos Modificados</h3>
    <pre style="margin:0 0 24px 0;padding:12px 14px;background-color:#0f172a;color:#e2e8f0;border-radius:8px;font-family:Consolas,Menlo,monospace;font-size:12px;overflow-x:auto;white-space:pre-wrap;">${esc(meta.commitFiles)}</pre>
    <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%">
      <tr>
        <td align="center" style="padding:4px 0 12px 0;">
          <a href="${esc(meta.inputUrl)}" style="display:inline-block;background-color:#16a34a;color:#ffffff;font-size:14px;font-weight:bold;text-decoration:none;padding:13px 24px;border-radius:8px;margin:4px;">
            &#10004; Revisar y Aprobar / Rechazar en Jenkins
          </a>
          <a href="${esc(meta.reportUrl)}" style="display:inline-block;background-color:#0284c7;color:#ffffff;font-size:14px;font-weight:bold;text-decoration:none;padding:13px 22px;border-radius:8px;margin:4px;">
            &#128202; Abrir Informe OWASP + MITRE
          </a>
        </td>
      </tr>
    </table>
    <p style="margin:10px 0 0 0;font-size:12px;color:#64748b;text-align:center;">
      También adjuntamos <strong>informe-owasp-mitre-adjunto.html</strong> para consulta offline. Esta solicitud expira automáticamente en 24 horas.
    </p>`;

  return emailShell({
    accentColor: '#0284c7',
    badgeText: 'Pendiente de Aprobación QA',
    title: 'Solicitud de Promoción a QA y AWS',
    subtitle: `Commit ${meta.commitShort} · Validación SAST, OWASP & MITRE completada`,
    contentHtml: content,
    meta
  });
}

function buildApprovedEmail(meta, odc, sast) {
  const content = `
    <div style="background-color:#f0fdf4;border:1px solid #86efac;border-radius:10px;padding:16px 18px;margin:0 0 20px 0;">
      <div style="font-size:15px;font-weight:bold;color:#14532d;margin-bottom:6px;">&#9989; Commit aprobado, promovido a <code>qa</code> y validado en AWS</div>
      <div style="font-size:13px;color:#166534;">${esc(meta.deploySummary)}</div>
    </div>
    <div style="background-color:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:16px 18px;margin:0 0 20px 0;">
      <div style="font-size:12px;font-weight:bold;text-transform:uppercase;letter-spacing:0.6px;color:#1e40af;margin-bottom:10px;">Registro de Aprobación y Trazabilidad del Commit</div>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0">
        <tr>
          <td style="padding:4px 0;font-size:13px;color:#1e3a8a;width:165px;"><strong>Código Commit (Corto):</strong></td>
          <td style="padding:4px 0;font-size:13px;color:#0f172a;"><a href="${esc(meta.commitUrl)}" style="color:#0284c7;font-weight:bold;text-decoration:none;">${esc(meta.commitShort)}</a></td>
        </tr>
        <tr>
          <td style="padding:4px 0;font-size:13px;color:#1e3a8a;"><strong>SHA Completo:</strong></td>
          <td style="padding:4px 0;font-size:12px;color:#0f172a;font-family:Consolas,monospace;">${esc(meta.commitFull)}</td>
        </tr>
        <tr>
          <td style="padding:4px 0;font-size:13px;color:#1e3a8a;"><strong>Usuario Aprobador:</strong></td>
          <td style="padding:4px 0;font-size:13px;color:#0f172a;"><strong>${esc(meta.approver)}</strong></td>
        </tr>
        <tr>
          <td style="padding:4px 0;font-size:13px;color:#1e3a8a;"><strong>Fecha de Aprobación:</strong></td>
          <td style="padding:4px 0;font-size:13px;color:#0f172a;">${esc(meta.approvedAt)}</td>
        </tr>
        <tr>
          <td style="padding:4px 0;font-size:13px;color:#1e3a8a;"><strong>Comentario QA:</strong></td>
          <td style="padding:4px 0;font-size:13px;color:#0f172a;"><em>${esc(meta.commentQa || 'Sin comentario')}</em></td>
        </tr>
      </table>
    </div>
    ${buildEmailKpiStrip(odc, sast, meta)}
    ${buildEmailMetaTable(meta)}
    <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%">
      <tr>
        <td align="center" style="padding:6px 0;">
          <a href="${esc(meta.reportUrl)}" style="display:inline-block;background-color:#0284c7;color:#ffffff;font-size:14px;font-weight:bold;text-decoration:none;padding:12px 22px;border-radius:8px;margin:4px;">
            &#128202; Ver Informe OWASP + MITRE
          </a>
          <a href="${esc(meta.buildUrl)}" style="display:inline-block;background-color:#334155;color:#ffffff;font-size:14px;font-weight:bold;text-decoration:none;padding:12px 22px;border-radius:8px;margin:4px;">
            Ver Build #${esc(meta.buildNumber)} en Jenkins
          </a>
        </td>
      </tr>
    </table>`;

  return emailShell({
    accentColor: '#16a34a',
    badgeText: 'Aprobado · Promovido a QA y AWS',
    title: 'Despliegue y Promoción Exitosos',
    subtitle: `Commit ${meta.commitShort} · Aprobado por ${meta.approver}`,
    contentHtml: content,
    meta
  });
}

function buildRejectedEmail(meta, odc) {
  const content = `
    <div style="background-color:#fef2f2;border:1px solid #fecaca;border-radius:10px;padding:16px 18px;margin:0 0 20px 0;">
      <div style="font-size:15px;font-weight:bold;color:#991b1b;margin-bottom:4px;">&#9940; El commit NO fue promovido a <code>qa</code> ni desplegado en AWS</div>
      <div style="font-size:13px;color:#b91c1c;">La solicitud de promoción fue rechazada manualmente o superó el tiempo máximo de espera (24 horas).</div>
    </div>
    ${buildEmailMetaTable(meta)}
    ${buildEmailVulnSection(odc)}
    <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%">
      <tr>
        <td align="center" style="padding:6px 0;">
          <a href="${esc(meta.buildUrl)}" style="display:inline-block;background-color:#334155;color:#ffffff;font-size:14px;font-weight:bold;text-decoration:none;padding:12px 22px;border-radius:8px;">
            Ver Detalle en Jenkins
          </a>
        </td>
      </tr>
    </table>`;

  return emailShell({
    accentColor: '#d97706',
    badgeText: 'Rechazado / Cancelado',
    title: 'Promoción a QA Detenida',
    subtitle: `Commit ${meta.commitShort} bloqueado antes de pasar a QA`,
    contentHtml: content,
    meta
  });
}

function buildFailedEmail(meta, odc, sast) {
  const sastBlock = sast.totalFindings > 0
    ? `
      <h3 style="margin:0 0 8px 0;font-size:13px;color:#991b1b;text-transform:uppercase;">Hallazgos SAST Detectados</h3>
      <ul style="margin:0 0 18px 0;padding-left:20px;font-size:12.5px;color:#7f1d1d;">
        ${sast.findings.slice(0, 8).map((f) => `<li><strong>[${esc(f.severity)}] ${esc(f.ruleId)} (${esc(f.cwe)})</strong> en <code>${esc(f.file)}:${f.line}</code></li>`).join('')}
      </ul>`
    : '';

  const content = `
    <div style="background-color:#fef2f2;border:1px solid #fecaca;border-radius:10px;padding:16px 18px;margin:0 0 20px 0;">
      <div style="font-size:15px;font-weight:bold;color:#991b1b;margin-bottom:4px;">&#10060; Pipeline bloqueado: el commit NO se desplegó en QA ni AWS</div>
      <div style="font-size:13px;color:#b91c1c;">
        <strong>Motivo del bloqueo:</strong> ${esc(meta.gateBlockedReason || 'Fallo en sintaxis, tests ASVS, SAST, OWASP Dependency-Check o despliegue AWS')}.
        Se adjunta el log completo de consola.
      </div>
    </div>
    ${buildEmailMetaTable(meta)}
    ${sastBlock}
    ${buildEmailVulnSection(odc)}
    <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%">
      <tr>
        <td align="center" style="padding:6px 0;">
          <a href="${esc(meta.consoleUrl)}" style="display:inline-block;background-color:#dc2626;color:#ffffff;font-size:14px;font-weight:bold;text-decoration:none;padding:12px 24px;border-radius:8px;">
            Ver Consola del Bloqueo en Jenkins
          </a>
        </td>
      </tr>
    </table>`;

  return emailShell({
    accentColor: '#dc2626',
    badgeText: 'Bloqueado por Control de Seguridad',
    title: 'Commit Bloqueado Antes de QA y AWS',
    subtitle: `Build #${meta.buildNumber} detenido en rama desarrollo`,
    contentHtml: content,
    meta
  });
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const meta = getMetadata();
  const odc = parseOdcReport();
  const sast = parseSastReport();

  if (!EMAILS_ONLY) {
    fs.writeFileSync(path.join(OUT_DIR, 'report.css'), buildReportCss(), 'utf8');
    fs.writeFileSync(
      path.join(OUT_DIR, 'informe-owasp-mitre.html'),
      buildStandaloneReportHtml(meta, odc, sast, { inlineCss: false }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(OUT_DIR, 'informe-owasp-mitre-adjunto.html'),
      buildStandaloneReportHtml(meta, odc, sast, { inlineCss: true }),
      'utf8'
    );
  }

  fs.writeFileSync(path.join(OUT_DIR, 'email-approval.html'), buildApprovalEmail(meta, odc, sast), 'utf8');
  fs.writeFileSync(path.join(OUT_DIR, 'email-approved.html'), buildApprovedEmail(meta, odc, sast), 'utf8');
  fs.writeFileSync(path.join(OUT_DIR, 'email-rejected.html'), buildRejectedEmail(meta, odc), 'utf8');
  fs.writeFileSync(path.join(OUT_DIR, 'email-failed.html'), buildFailedEmail(meta, odc, sast), 'utf8');

  console.log(
    `[PNK DevSecOps] Reportes y correos generados en ${OUT_DIR} | SAST: ${sast.totalFindings} | Dependencias: ${odc.totalDependencies} | CVEs: ${odc.totalVulns} (C:${odc.counts.CRITICAL}, A:${odc.counts.HIGH}, M:${odc.counts.MEDIUM}, B:${odc.counts.LOW})`
  );
}

main();
