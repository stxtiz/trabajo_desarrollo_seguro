#!/usr/bin/env bash
# =============================================================================
# SCRIPT DE DESPLIEGUE VERSIONADO EN AWS (INVOCADO POR JENKINS CI/CD)
# Proyecto: Carta Digital PNK Security (OWASP ASVS v5.0 Nivel 3)
# Uso: ./scripts/deploy.sh <ambiente> <version>
#   <ambiente>: qa | produccion | aws
#   <version> : SHA corto/completo de Git o etiqueta semántica (ej. a1b2c3d)
#
# Variables de entorno opcionales:
#   AWS_REGION       (por defecto: us-east-1)
#   PROJECT_PREFIX   (por defecto: pnk-carta-digital)
#   PUBLIC_APP_URL   (ej. https://carta-digital.basty46.workers.dev)
#   SSH_KEY_FILE     (ruta a .pem para fallback SSH si SSM no está activo)
#   SKIP_HEALTH_WAIT (solo para pruebas dry-run controladas = false por defecto)
# =============================================================================
set -euo pipefail

usage() {
  cat <<'EOF'
Uso: ./scripts/deploy.sh <ambiente> <version>

Parámetros obligatorios:
  <ambiente>   Ambiente destino: qa, produccion o aws
  <version>    Identificador de versión / commit SHA (ej. 8e3a541 o 3.0.1)

Ejemplo reproducible (valores ficticios):
  PUBLIC_APP_URL="https://carta-digital.ejemplo.workers.dev" \
    ./scripts/deploy.sh qa 9f4c2a1

Recursos de AWS que deben existir previamente (creados con infra/aws/1-desplegar-aws.sh):
  1. VPC y subredes públicas/privadas en 2 AZs (pnk-carta-digital-vpc)
  2. Application Load Balancer (pnk-carta-digital-alb) y Target Group /health
  3. Auto Scaling Group (pnk-carta-digital-asg) con >= 1 instancia EC2 InService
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

AWS_REGION="${AWS_REGION:-us-east-1}"
PROJECT_PREFIX="${PROJECT_PREFIX:-pnk-carta-digital}"
PUBLIC_APP_URL="${PUBLIC_APP_URL:-}"
ALB_NAME="${PROJECT_PREFIX}-alb"
ASG_NAME="${PROJECT_PREFIX}-asg"
RDS_ID="${PROJECT_PREFIX}-postgres"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
DEFAULT_PEM="${REPO_ROOT}/infra/aws/pnk-ec2-deploy-key.pem"
SSH_KEY_FILE="${SSH_KEY_FILE:-$DEFAULT_PEM}"

echo "============================================================================="
echo "  PNK Security - Script de Despliegue AWS (ASVS v5.0 Nivel 3)"
echo "  Ambiente : ${AMBIENTE}"
echo "  Versión  : ${TARGET_VERSION}"
echo "  Región   : ${AWS_REGION}"
echo "============================================================================="

# 1. Validar herramientas locales e identidad IAM de Jenkins en AWS
for cmd in aws curl; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "[ERROR] Herramienta requerida no encontrada en el runner: $cmd" >&2
    exit 1
  fi
done

echo "[1/4] Verificando identidad IAM en AWS (LabInstanceProfile / STS)..."
CALLER_ARN="$(aws sts get-caller-identity --region "$AWS_REGION" --query 'Arn' --output text 2>/dev/null || true)"
if [ -z "$CALLER_ARN" ] || [ "$CALLER_ARN" = "None" ]; then
  echo "[ERROR] No hay credenciales IAM activas para AWS en el nodo Jenkins." >&2
  echo "        Verifica que la EC2 de Jenkins tenga LabInstanceProfile o credenciales STS vigentes." >&2
  exit 1
fi
echo "  Identidad AWS verificada: ${CALLER_ARN}"

# 2. Verificar prerrequisitos obligatorios de infraestructura AWS
echo "[2/4] Verificando recursos previos de AWS (${ALB_NAME}, ${ASG_NAME}, ${RDS_ID})..."

ALB_DNS="$(aws elbv2 describe-load-balancers \
  --region "$AWS_REGION" \
  --names "$ALB_NAME" \
  --query 'LoadBalancers[0].DNSName' \
  --output text 2>/dev/null || true)"

if [ -z "$ALB_DNS" ] || [ "$ALB_DNS" = "None" ]; then
  echo "[ERROR] No existe el Application Load Balancer '${ALB_NAME}' en ${AWS_REGION}." >&2
  echo "        Ejecuta primero infra/aws/1-desplegar-aws.sh para aprovisionar la infraestructura base." >&2
  exit 1
fi
echo "  ALB encontrado      : http://${ALB_DNS}"

INSTANCE_IDS_RAW="$(aws autoscaling describe-auto-scaling-groups \
  --region "$AWS_REGION" \
  --auto-scaling-group-names "$ASG_NAME" \
  --query "AutoScalingGroups[0].Instances[?LifecycleState=='InService'].InstanceId" \
  --output text 2>/dev/null || true)"

read -r -a ASG_INSTANCES <<< "${INSTANCE_IDS_RAW:-}"
if [ "${#ASG_INSTANCES[@]}" -eq 0 ] || [ "${ASG_INSTANCES[0]}" = "None" ]; then
  echo "[ERROR] El Auto Scaling Group '${ASG_NAME}' no tiene instancias en estado InService." >&2
  exit 1
fi
echo "  Instancias ASG (${#ASG_INSTANCES[@]}) : ${ASG_INSTANCES[*]}"

RDS_INFO="$(aws rds describe-db-instances \
  --region "$AWS_REGION" \
  --db-instance-identifier "$RDS_ID" \
  --query 'DBInstances[0].[DBInstanceStatus,MultiAZ,PubliclyAccessible]' \
  --output text 2>/dev/null || true)"
if [ -n "$RDS_INFO" ] && [ "$RDS_INFO" != "None" ]; then
  echo "  Estado RDS          : ${RDS_INFO} (Status / MultiAZ / PubliclyAccessible)"
fi

# Determinar rama objetivo en las EC2 (en producción siempre sincroniza produccion o el commit exacto)
TARGET_BRANCH="qa"
if [ "$AMBIENTE" = "produccion" ] || [ "$AMBIENTE" = "aws" ]; then
  TARGET_BRANCH="produccion"
fi

# Script remoto idempotente ejecutado en cada nodo del ASG (preserva .env y certs RDS)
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
  if curl -fsS "http://127.0.0.1/api/health" >/dev/null 2>&1; then
    echo "Salud local verificada en instancia \$(hostname) (intento \$attempt)."
    exit 0
  fi
  sleep 5
done
echo "[REMOTE ERROR] El servicio local no respondió /api/health tras desplegar." >&2
exit 1
EOF

deploy_via_ssm() {
  local instance_id="$1"
  local ssm_online
  ssm_online="$(aws ssm describe-instance-information \
    --region "$AWS_REGION" \
    --filters "Key=InstanceIds,Values=${instance_id}" \
    --query 'InstanceInformationList[0].PingStatus' \
    --output text 2>/dev/null || true)"

  if [ "$ssm_online" != "Online" ]; then
    return 2
  fi

  local b64_cmd
  b64_cmd="$(printf '%s' "$REMOTE_DEPLOY_CMD" | base64 -w 0 2>/dev/null || printf '%s' "$REMOTE_DEPLOY_CMD" | base64 | tr -d '\n')"
  local cmd_id
  cmd_id="$(aws ssm send-command \
    --region "$AWS_REGION" \
    --instance-ids "$instance_id" \
    --document-name "AWS-RunShellScript" \
    --comment "PNK deploy ${AMBIENTE} ${TARGET_VERSION}" \
    --parameters "commands=[\"echo ${b64_cmd} | base64 -d | bash\"]" \
    --query 'Command.CommandId' \
    --output text)"

  for _ in $(seq 1 48); do
    local status
    status="$(aws ssm get-command-invocation \
      --region "$AWS_REGION" \
      --command-id "$cmd_id" \
      --instance-id "$instance_id" \
      --query 'Status' \
      --output text 2>/dev/null || echo "InProgress")"
    case "$status" in
      Success)
        echo "  [SSM OK] Instancia ${instance_id} actualizada a versión ${TARGET_VERSION}."
        return 0
        ;;
      Failed|Cancelled|TimedOut)
        echo "  [SSM ERROR] Falló actualización en ${instance_id} (estado: ${status})." >&2
        aws ssm get-command-invocation \
          --region "$AWS_REGION" \
          --command-id "$cmd_id" \
          --instance-id "$instance_id" \
          --query 'StandardErrorContent' \
          --output text >&2 || true
        return 1
        ;;
      *)
        sleep 5
        ;;
    esac
  done
  echo "  [SSM ERROR] Timeout esperando respuesta SSM en ${instance_id}." >&2
  return 1
}

deploy_via_ssh() {
  local instance_id="$1"
  if [ ! -f "$SSH_KEY_FILE" ]; then
    echo "[ERROR] No existe llave SSH en '$SSH_KEY_FILE' y la instancia ${instance_id} no está Online en SSM." >&2
    return 1
  fi
  chmod 600 "$SSH_KEY_FILE" 2>/dev/null || true
  local pub_ip
  pub_ip="$(aws ec2 describe-instances \
    --region "$AWS_REGION" \
    --instance-ids "$instance_id" \
    --query 'Reservations[0].Instances[0].PublicIpAddress' \
    --output text 2>/dev/null || true)"
  if [ -z "$pub_ip" ] || [ "$pub_ip" = "None" ]; then
    echo "[ERROR] La instancia ${instance_id} no tiene IP pública para fallback SSH." >&2
    return 1
  fi

  echo "  Desplegando vía SSH (${pub_ip}) en instancia ${instance_id}..."
  ssh -i "$SSH_KEY_FILE" -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 \
    "ubuntu@${pub_ip}" bash -s <<< "$REMOTE_DEPLOY_CMD"
}

# 3. Despliegue rolling sobre cada instancia activa del Auto Scaling Group
echo "[3/4] Desplegando versión '${TARGET_VERSION}' de forma rolling en el ASG (${#ASG_INSTANCES[@]} nodos)..."
for inst_id in "${ASG_INSTANCES[@]}"; do
  echo "  -> Actualizando instancia ${inst_id}..."
  set +e
  deploy_via_ssm "$inst_id"
  ssm_rc=$?
  set -e
  if [ "$ssm_rc" -eq 2 ]; then
    echo "  Instancia ${inst_id} sin agente SSM Online; usando fallback SSH..."
    deploy_via_ssh "$inst_id"
  elif [ "$ssm_rc" -ne 0 ]; then
    exit "$ssm_rc"
  fi
done

# 4. Verificar salud y versión publicada en el Balanceador (ALB) y Cloudflare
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

echo "[4/4] Comprobando estado del servicio y versión desplegada..."
verify_endpoint "ALB AWS" "http://${ALB_DNS}/api/health"

if [ -n "$PUBLIC_APP_URL" ]; then
  CLEAN_PUBLIC_URL="${PUBLIC_APP_URL%/}"
  verify_endpoint "Cloudflare HTTPS" "${CLEAN_PUBLIC_URL}/api/health"
fi

echo "============================================================================="
echo "  DESPLIEGUE EXITOSO — Ambiente: ${AMBIENTE} | Versión verificada: ${TARGET_VERSION}"
echo "============================================================================="
