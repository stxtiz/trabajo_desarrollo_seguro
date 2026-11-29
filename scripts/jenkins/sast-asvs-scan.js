#!/usr/bin/env node
'use strict';

/**
 * Escáner SAST (Análisis Estático de Código) basado en OWASP ASVS v5.0 & MITRE CWE
 * Proyecto: Carta Digital — PNK Security (v3.0)
 *
 * Evalúa código fuente en backend/src y frontend/src contra patrones inseguros:
 *   - ASVS 1.2.4 / CWE-89  (CRITICAL): Consultas SQL dinámicas / concatenadas en .query()
 *   - ASVS 1.2.1 / CWE-94  (CRITICAL): Ejecución dinámica de código o shell (eval, new Function, exec)
 *   - ASVS 5.3.3 / CWE-79  (HIGH)    : Inserción insegura de HTML en DOM/React (dangerouslySetInnerHTML, innerHTML)
 *   - ASVS 6.4.1 / CWE-798 (CRITICAL): Credenciales o llaves privadas hardcodeadas
 *
 * Umbral de bloqueo: >= 1 hallazgo HIGH o CRITICAL devuelve exit code 1 (bloquea Jenkins).
 * Salidas:
 *   - odc-reports/sast-asvs-report.json
 *   - odc-reports/sast-asvs-report.sarif (SARIF v2.1.0 para Jenkins Warnings NG)
 */

const fs = require('fs');
const path = require('path');

const OUT_DIR = path.resolve(process.env.ODC_REPORTS_DIR || 'odc-reports');
const SCAN_DIRS = (process.env.SAST_SCAN_DIRS || 'backend/src,frontend/src')
  .split(',')
  .map((d) => d.trim())
  .filter(Boolean);

const RULES = [
  {
    id: 'ASVS-1.2.4-SQLI',
    cwe: 'CWE-89',
    severity: 'CRITICAL',
    title: 'Posible Inyección SQL por interpolación o concatenación en consulta .query()',
    help: 'Use consultas parametrizadas ($1, $2, ...) con arreglo de parámetros en pg.Pool/client.query().',
    checkContent: (content) => {
      const matches = [];
      // Detecta db.query(`...${var}...`) o client.query('...' + req...)
      const templateRe = /(?:\bdb|\bclient|\bpool)\.query\s*\(\s*`[^`]*\$\{[^}]+\}[^`]*`/g;
      let m;
      while ((m = templateRe.exec(content)) !== null) {
        matches.push({ index: m.index, snippet: m[0].split('\n')[0].trim().slice(0, 140) });
      }
      const concatRe = /(?:\bdb|\bclient|\bpool)\.query\s*\(\s*['"][^'"]*['"]\s*\+\s*[^,)\n]+/g;
      while ((m = concatRe.exec(content)) !== null) {
        matches.push({ index: m.index, snippet: m[0].split('\n')[0].trim().slice(0, 140) });
      }
      return matches;
    }
  },
  {
    id: 'ASVS-1.2.1-CODE-EXEC',
    cwe: 'CWE-94',
    severity: 'CRITICAL',
    title: 'Ejecución dinámica insegura de código o comandos del sistema',
    help: 'Evite eval(), new Function() y child_process.exec(); use funciones tipadas o execFile con argumentos fijos.',
    checkLine: (line) => {
      if (/\beval\s*\(/.test(line) || /\bnew\s+Function\s*\(/.test(line)) {
        return true;
      }
      if (/child_process\s*\.\s*(?:exec|execSync)\s*\(/.test(line)) {
        return true;
      }
      return false;
    }
  },
  {
    id: 'ASVS-5.3.3-REACT-XSS',
    cwe: 'CWE-79',
    severity: 'HIGH',
    title: 'Renderizado HTML sin escape (riesgo de Cross-Site Scripting / DOM-XSS)',
    help: 'Renderice texto como nodos JSX seguros en React 19 y evite dangerouslySetInnerHTML o innerHTML.',
    checkLine: (line) => /\bdangerouslySetInnerHTML\b/.test(line) || /\.innerHTML\s*=/.test(line)
  },
  {
    id: 'ASVS-6.4.1-HARDCODED-SECRET',
    cwe: 'CWE-798',
    severity: 'CRITICAL',
    title: 'Posible secreto o llave privada hardcodeada en el código fuente',
    help: 'Inyecte secretos únicamente vía variables de entorno o Jenkins/AWS Secrets.',
    checkLine: (line) =>
      /AKIA[0-9A-Z]{16}/.test(line) ||
      /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(line) ||
      /\bghp_[a-zA-Z0-9]{20,}\b/.test(line)
  }
];

function collectFiles(dirPath, list = []) {
  if (!fs.existsSync(dirPath)) return list;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collectFiles(full, list);
    } else if (/\.(?:js|jsx|mjs|cjs)$/i.test(entry.name)) {
      list.push(full);
    }
  }
  return list;
}

function stripCommentsPreserveLines(src) {
  let out = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let inBlockComment = false;
  let inLineComment = false;

  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += '\n';
      }
      i += 1;
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 2;
      } else {
        if (ch === '\n') out += '\n';
        i += 1;
      }
      continue;
    }

    if (!inSingle && !inDouble && !inTemplate) {
      if (ch === '/' && next === '/') {
        inLineComment = true;
        i += 2;
        continue;
      }
      if (ch === '/' && next === '*') {
        inBlockComment = true;
        i += 2;
        continue;
      }
    }

    if (ch === '\\' && (inSingle || inDouble || inTemplate)) {
      out += ch + (next || '');
      i += 2;
      continue;
    }

    if (ch === "'" && !inDouble && !inTemplate) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && !inTemplate) inDouble = !inDouble;
    else if (ch === '`' && !inSingle && !inDouble) inTemplate = !inTemplate;

    out += ch;
    i += 1;
  }

  return out;
}

function lineNumberAt(text, index) {
  return text.slice(0, index).split('\n').length;
}

function scanFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const code = stripCommentsPreserveLines(raw);
  const relPath = path.relative(process.cwd(), filePath).replace(/\\/g, '/');
  const lines = code.split('\n');
  const findings = [];

  for (const rule of RULES) {
    if (typeof rule.checkContent === 'function') {
      const hits = rule.checkContent(code);
      for (const hit of hits) {
        findings.push({
          ruleId: rule.id,
          cwe: rule.cwe,
          severity: rule.severity,
          title: rule.title,
          help: rule.help,
          file: relPath,
          line: lineNumberAt(code, hit.index),
          snippet: hit.snippet
        });
      }
    } else if (typeof rule.checkLine === 'function') {
      for (let idx = 0; idx < lines.length; idx += 1) {
        const lineText = lines[idx];
        if (rule.checkLine(lineText)) {
          findings.push({
            ruleId: rule.id,
            cwe: rule.cwe,
            severity: rule.severity,
            title: rule.title,
            help: rule.help,
            file: relPath,
            line: idx + 1,
            snippet: lineText.trim().slice(0, 140)
          });
        }
      }
    }
  }

  return findings;
}

function buildSarif(findings) {
  const levelMap = { CRITICAL: 'error', HIGH: 'error', MEDIUM: 'warning', LOW: 'note' };
  return {
    $schema: 'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'PNK-ASVS5-SAST',
            informationUri: 'https://owasp.org/www-project-application-security-verification-standard/',
            rules: RULES.map((r) => ({
              id: r.id,
              name: r.id,
              shortDescription: { text: r.title },
              help: { text: r.help },
              properties: {
                tags: ['OWASP-ASVS-5.0', r.cwe, r.severity]
              }
            }))
          }
        },
        results: findings.map((f) => ({
          ruleId: f.ruleId,
          level: levelMap[f.severity] || 'warning',
          message: { text: `[${f.cwe}] ${f.title}: ${f.snippet}` },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: f.file },
                region: { startLine: f.line }
              }
            }
          ]
        }))
      }
    ]
  };
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const allFiles = [];
  for (const dir of SCAN_DIRS) {
    collectFiles(path.resolve(dir), allFiles);
  }

  const findings = [];
  for (const file of allFiles) {
    findings.push(...scanFile(file));
  }

  const counts = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 };
  for (const f of findings) {
    counts[f.severity] = (counts[f.severity] || 0) + 1;
  }

  const blocked = (counts.CRITICAL + counts.HIGH) > 0;
  const report = {
    tool: 'PNK-ASVS5-SAST',
    standard: 'OWASP ASVS v5.0 / MITRE CWE',
    scannedAt: new Date().toISOString(),
    scannedDirs: SCAN_DIRS,
    scannedFiles: allFiles.length,
    rulesEvaluated: RULES.length,
    threshold: 'Bloquea pipeline con >= 1 hallazgo HIGH o CRITICAL',
    counts,
    totalFindings: findings.length,
    blocked,
    findings
  };

  fs.writeFileSync(path.join(OUT_DIR, 'sast-asvs-report.json'), JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(path.join(OUT_DIR, 'sast-asvs-report.sarif'), JSON.stringify(buildSarif(findings), null, 2), 'utf8');

  console.log(
    `[SAST ASVS v5.0] Archivos analizados: ${allFiles.length} | Reglas: ${RULES.length} | Hallazgos: ${findings.length} (Críticas: ${counts.CRITICAL}, Altas: ${counts.HIGH})`
  );

  if (blocked) {
    console.error('[SAST BLOQUEO] Se detectaron hallazgos de severidad HIGH/CRITICAL:');
    for (const f of findings) {
      console.error(`  - [${f.severity}] ${f.ruleId} (${f.cwe}) en ${f.file}:${f.line} -> ${f.snippet}`);
    }
    process.exit(1);
  }

  console.log('[SAST ASVS v5.0] Análisis estático aprobado sin hallazgos HIGH/CRITICAL.');
}

main();
