#!/usr/bin/env bash
# =============================================================================
# SCRIPT DE DESPLIEGUE VERSIONADO (INVOCADO POR JENKINS CI/CD — SIN AWS CLI)
# Proyecto: Carta Digital PNK Security (OWASP ASVS v5.0 Nivel 3)
#
# Diseñado para ejecutarse desde un servidor Jenkins independiente del ecosistema
# AWS (requiere únicamente 'ssh' y 'curl', sin AWS CLI ni credenciales IAM).
#
# Uso:
#   ./scripts/deploy.sh <ambiente> <version>
#     <ambiente>: qa | produccion | aws
#     <version> : SHA corto/completo de Git o etiqueta semántica (ej. 7fb47fc)
#
# Variables de entorno requeridas:
#   DEPLOY_HOSTS    : IP(s) o hostname(s) de las EC2 destino separadas por coma o espacio
#                     (ej. "3.80.10.20,54.120.30.40" o la Elastic IP del despliegue)
#   SSH_KEY_FILE    : Ruta al archivo .pem privado (inyectado por Jenkins Credentials)
#
# Variables de entorno opcionales:
#   DEPLOY_USER     : Usuario SSH en las EC2 (por defecto: ubuntu)
#   SSH_PORT        : Puerto SSH (por defecto: 22)
#   PUBLIC_APP_URL  : URL HTTPS pública en Cloudflare (ej. https://carta-digital.basty46.workers.dev)
#   ALB_HEALTH_URL  : URL opcional del ALB (ej. http://pnk-carta-digital-alb-xxx.us-east-1.elb.amazonaws.com)
# =============================================================================
set -euo pipefail

usage() {
  cat <<'EOF'
Uso: ./scripts/deploy.sh <ambiente> <version>

Parámetros obligatorios:
  <ambiente>   Ambiente destino: qa, produccion o aws
  <version>    Identificador de versión / commit SHA (ej. 7fb47fc o 3.0.1)

Variables de entorno requeridas:
  DEPLOY_HOSTS   IP(s) o DNS de las EC2 destino (separadas por coma o espacio)
  SSH_KEY_FILE   Ruta a la llave privada SSH (.pem) inyectada por Jenkins Credentials

Variables opcionales:
  DEPLOY_USER    Usuario SSH (default: ubuntu)
  SSH_PORT       Puerto SSH (default: 22)
  PUBLIC_APP_URL URL HTTPS publicada en Cloudflare para comprobar /api/health y versión
  ALB_HEALTH_URL URL base opcional del Application Load Balancer en AWS

Ejemplo reproducible (valores ficticios, sin AWS CLI):
  DEPLOY_HOSTS="198.51.100.10,198.51.100.11" \
  SSH_KEY_FILE="/tmp/pnk-deploy-key.pem" \
  PUBLIC_APP_URL="https://carta-digital.ejemplo.workers.dev" \
    ./scripts/deploy.sh qa 9f4c2a1

Recursos de AWS que deben existir previamente (aprovisionados con infra/aws/1-desplegar-aws.sh):
  1. VPC y subredes públicas/privadas en 2 AZs (pnk-carta-digital-vpc)
  2. Application Load Balancer (pnk-carta-digital-alb) y Target Group /health
  3. Al menos 2 instancias EC2 Ubuntu con Docker en Auto Scaling Group (2 AZs)
  4. Amazon RDS PostgreSQL 16 Multi-AZ (pnk-carta-digital-postgres) en subredes privadas
EOF
}

if [ "$#" -lt 2 ]; then
  echo "[ERROR] Faltan parámetros obligatorios." >&2
  usage >&2
  exit 2
fi

AMBIENTE="$1"
TARGET_VERSION="$2"

case "$AMBIENTE" in
  qa|produccion|aws)
    ;;
  -h|--help)
    usage
    exit 0
    ;;
  *)
    echo "[ERROR] Ambiente inválido: '$AMBIENTE'. Valores permitidos: qa | produccion | aws." >&2
    exit 2
    ;;
esac

if ! [[ "$TARGET_VERSION" =~ ^[a-zA-Z0-9._-]{3,40}$ ]]; then
  echo "[ERROR] Versión inválida: '$TARGET_VERSION'. Use solo caracteres alfanuméricos, '.', '_' o '-'." >&2
  exit 2
fi

DEPLOY_HOSTS="${DEPLOY_HOSTS:-${AWS_EC2_HOST:-}}"
DEPLOY_USER="${DEPLOY_USER:-ubuntu}"
SSH_PORT="${SSH_PORT:-22}"
SSH_KEY_FILE="${SSH_KEY_FILE:-}"
PUBLIC_APP_URL="${PUBLIC_APP_URL:-}"
ALB_HEALTH_URL="${ALB_HEALTH_URL:-}"

echo "============================================================================="
echo "  PNK Security - Script de Despliegue Remoto SSH (Sin AWS CLI | ASVS v5.0)"
echo "  Ambiente : ${AMBIENTE}"
echo "  Versión  : ${TARGET_VERSION}"
echo "============================================================================="

# 1. Validar herramientas locales (solo ssh y curl, cero dependencias de AWS CLI)
for cmd in ssh curl; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "[ERROR] Herramienta requerida no encontrada en Jenkins: $cmd" >&2
    exit 1
  fi
done

if [ -z "$DEPLOY_HOSTS" ]; then
  echo "[ERROR] No se definió DEPLOY_HOSTS (IP o lista de IPs de las EC2 destino)." >&2
  echo "        Configura DEPLOY_HOSTS en Jenkins (Global Properties o parámetro del Job)." >&2
  exit 1
fi

if [ -z "$SSH_KEY_FILE" ] || [ ! -f "$SSH_KEY_FILE" ]; then
  echo "[ERROR] No se encontró la llave privada SSH en SSH_KEY_FILE." >&2
  echo "        Configura la credencial 'aws-ec2-ssh-key' en Jenkins Credentials." >&2
  exit 1
fi

chmod 600 "$SSH_KEY_FILE" 2>/dev/null || true

# Normalizar lista de hosts (acepta comas o espacios)
HOSTS_NORMALIZED="$(printf '%s' "$DEPLOY_HOSTS" | tr ',' ' ')"
read -r -a TARGET_HOSTS <<< "$HOSTS_NORMALIZED"

if [ "${#TARGET_HOSTS[@]}" -eq 0 ]; then
  echo "[ERROR] DEPLOY_HOSTS no contiene ningún host válido." >&2
  exit 1
fi

TARGET_BRANCH="qa"
if [ "$AMBIENTE" = "produccion" ] || [ "$AMBIENTE" = "aws" ]; then
  TARGET_BRANCH="produccion"
fi

echo "[1/3] Destinos configurados (${#TARGET_HOSTS[@]}): ${TARGET_HOSTS[*]} (usuario: ${DEPLOY_USER}, puerto: ${SSH_PORT})"

# Script remoto idempotente ejecutado por SSH en cada EC2 destino (preserva .env y certs RDS)
read -r -d '' REMOTE_DEPLOY_CMD <<EOF || true
set -euo pipefail
APP_DIR="/opt/carta-digital"
if [ -d "/opt/carta-digital/trabajo_desarrollo_seguro/.git" ]; then
  APP_DIR="/opt/carta-digital/trabajo_desarrollo_seguro"
fi
if [ ! -d "\$APP_DIR/.git" ]; then
  echo "[REMOTE ERROR] No existe repositorio Git en \$APP_DIR" >&2
  exit 1
fi
cd "\$APP_DIR"
if [ ! -f .env ] && [ -f /opt/carta-digital/.env ]; then
  cp /opt/carta-digital/.env .env
  chmod 600 .env
fi

git config remote.origin.fetch "+refs/heads/*:refs/remotes/origin/*"
git fetch origin --prune

if git rev-parse --verify "${TARGET_VERSION}^{commit}" >/dev/null 2>&1; then
  TARGET_REF="${TARGET_VERSION}"
elif git rev-parse --verify "origin/${TARGET_BRANCH}^{commit}" >/dev/null 2>&1; then
  TARGET_REF="origin/${TARGET_BRANCH}"
else
  echo "[REMOTE ERROR] No se encontró la versión ${TARGET_VERSION} ni origin/${TARGET_BRANCH}" >&2
  exit 1
fi

echo "Actualizando código en \$APP_DIR hacia ref \${TARGET_REF}..."
git checkout "\${TARGET_REF}" -- frontend backend database docker-compose.rds.yml .env.example .gitignore

if [ -f .env ]; then
  grep -v '^APP_VERSION=' .env > .env.tmp || true
  printf 'APP_VERSION=%s\n' "${TARGET_VERSION}" >> .env.tmp
  chmod 600 .env.tmp
  mv .env.tmp .env
fi

if [ -f docker-compose.localdb.yml ] && grep -q 'POSTGRES_HOST=db-prod' .env 2>/dev/null; then
  docker compose -f docker-compose.localdb.yml up -d --build --remove-orphans
else
  docker compose -f docker-compose.rds.yml up -d --build --remove-orphans
fi

docker image prune -f >/dev/null 2>&1 || true

for attempt in \$(seq 1 12); do
  BODY="\$(curl -fsS --max-time 5 -H 'Cache-Control: no-cache' "http://127.0.0.1/api/health" 2>/dev/null || true)"
  if [ -n "\$BODY" ] && echo "\$BODY" | grep -q '"status":"healthy"' && echo "\$BODY" | grep -q '"version":"${TARGET_VERSION}"'; then
    echo "Salud local verificada: healthy | version=${TARGET_VERSION} (intento \$attempt)."
    exit 0
  fi
  sleep 5
done
echo "[REMOTE ERROR] El servicio local no respondió /api/health con version=${TARGET_VERSION}." >&2
exit 1
EOF

# 2. Despliegue rolling por SSH (uno a uno para mantener continuidad detrás del balanceador)
echo "[2/3] Desplegando versión '${TARGET_VERSION}' de forma rolling por SSH..."
for host in "${TARGET_HOSTS[@]}"; do
  if ! [[ "$host" =~ ^[a-zA-Z0-9._-]+$ ]]; then
    echo "[ERROR] Host inválido en DEPLOY_HOSTS: '$host'" >&2
    exit 2
  fi
  echo "  -> Actualizando destino ${host}..."
  ssh -i "$SSH_KEY_FILE" \
    -p "$SSH_PORT" \
    -o BatchMode=yes \
    -o StrictHostKeyChecking=accept-new \
    -o ConnectTimeout=15 \
    "${DEPLOY_USER}@${host}" bash -s <<< "$REMOTE_DEPLOY_CMD"
  echo "  [SSH OK] Destino ${host} actualizado a versión ${TARGET_VERSION}."
done

# 3. Verificación post-despliegue de estado y versión publicada (sin caché)
verify_endpoint() {
  local label="$1"
  local url="$2"
  local attempt
  for attempt in $(seq 1 12); do
    local body
    body="$(curl -fsS --max-time 10 -H 'Cache-Control: no-cache' "$url" 2>/dev/null || true)"
    if [ -n "$body" ] && echo "$body" | grep -q '"status":"healthy"' && echo "$body" | grep -q "\"version\":\"${TARGET_VERSION}\""; then
      echo "  [VERIFICADO] ${label} (${url}) -> healthy | version=${TARGET_VERSION}"
      return 0
    fi
    sleep 5
  done
  echo "[ERROR] ${label} (${url}) no respondió healthy con version='${TARGET_VERSION}'." >&2
  return 1
}

echo "[3/3] Comprobando estado del servicio y versión desplegada..."
VERIFIED_ANY="false"

if [ -n "$PUBLIC_APP_URL" ]; then
  verify_endpoint "Cloudflare HTTPS" "${PUBLIC_APP_URL%/}/api/health"
  VERIFIED_ANY="true"
fi

if [ -n "$ALB_HEALTH_URL" ]; then
  verify_endpoint "Balanceador ALB" "${ALB_HEALTH_URL%/}/api/health"
  VERIFIED_ANY="true"
fi

if [ "$VERIFIED_ANY" != "true" ]; then
  verify_endpoint "Destino HTTP directo" "http://${TARGET_HOSTS[0]}/api/health"
fi

echo "============================================================================="
echo "  DESPLIEGUE EXITOSO — Ambiente: ${AMBIENTE} | Versión verificada: ${TARGET_VERSION}"
echo "============================================================================="
