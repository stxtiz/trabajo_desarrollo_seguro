# Documentación Técnica — Cuarta Entrega Programación Segura (CI3064)
## Proyecto: Carta Digital — PNK Security (v3.0) | OWASP ASVS v5.0.0 Nivel 3

> **Repositorio Git:** `https://github.com/stxtiz/trabajo_desarrollo_seguro`  
> **Ramas del Flujo:** `desarrollo` &rarr; `qa` &rarr; `produccion` (desplegado en AWS + Cloudflare)  
> **Commits de Demostración (Completar tras ejecutar la prueba en Jenkins):**
> - **Commit 1 (Bloqueado por control de seguridad):** `<PEGAR_SHA_COMMIT_BLOQUEADO>` (Build Jenkins `#<N>`)
> - **Commit 2 (Corregido y desplegado en AWS):** `<PEGAR_SHA_COMMIT_CORREGIDO>` (Build Jenkins `#<N+1>`)

---

## 1. Arquitectura Requerida

### 1.1. Diagrama de Arquitectura (Cloudflare + React + Node.js + ALB en 2 AZs + RDS Multi-AZ + Jenkins)

```mermaid
flowchart TB
    User["Usuario Final (Navegador Web)"] -->|"HTTPS TLS 1.3 (Dominio Cloudflare)"| CF["Cloudflare Edge / Worker<br/>(*.workers.dev o Dominio DNS Proxied)<br/>WAF ASVS 5.0 + Cabeceras HSTS/CSP/DENY<br/>EC2_ORIGIN_URL = http://ALB_DNS"]

    subgraph CI["CI/CD Desacoplado (Jenkins Externo + GitHub Actions — Sin AWS CLI)"]
        Jenkins["Servidor Jenkins (desarrollo)<br/>Tests ASVS 5.0 + SAST + OWASP/MITRE<br/>Aprobación Humana -> Promueve a qa"]
        GitHubQA["GitHub Actions (rama qa)<br/>QA Automatizado con IA (qa-ai.yml)<br/>Aprobación Environment -> produccion"]
        GitHubProd["GitHub Actions (rama produccion)<br/>Actualiza Cloudflare + invoca<br/>./scripts/deploy.sh produccion <SHA> por SSH"]
        Jenkins -->|"Push aprobado (PAT)"| GitHubQA
        GitHubQA -->|"Merge aprobado"| GitHubProd
    end

    subgraph AWS["AWS Cloud - VPC 10.20.0.0/16 (pnk-carta-digital-vpc) | Producción us-east-1"]
        IGW["Internet Gateway (IGW)"]
        CF -->|"HTTP Puerto 80 hacia DNS fijo del ALB"| IGW

        subgraph PublicAZ1["Subred Pública AZ-a (10.20.1.0/24)"]
            ALB["Application Load Balancer<br/>(pnk-carta-digital-alb)<br/>Health Check: GET /health"]
            EC2A["EC2 #1 Producción ASG (Ubuntu 24.04)<br/>React 19 Frontend (:80 -> :8080)<br/>Node.js Express API (:3000 interno)"]
        end

        subgraph PublicAZ2["Subred Pública AZ-b (10.20.2.0/24)"]
            EC2B["EC2 #2 Producción ASG (Ubuntu 24.04)<br/>React 19 Frontend (:80 -> :8080)<br/>Node.js Express API (:3000 interno)"]
        end

        IGW --> ALB
        ALB -->|"Balanceo HTTP :80"| EC2A
        ALB -->|"Balanceo HTTP :80"| EC2B
        GitHubProd -.->|"SSH (scripts/deploy.sh)<br/>+ Verificación HTTPS /api/health"| EC2A
        GitHubProd -.->|"SSH (scripts/deploy.sh)<br/>+ Verificación HTTPS /api/health"| EC2B

        subgraph PrivateSubnets["Subredes Privadas Aisladas en 2 AZs (10.20.11.0/24 y 10.20.12.0/24)"]
            RDSPrimary[("Amazon RDS PostgreSQL 16 (Primario AZ-a)<br/>publicly_accessible = false<br/>SG rds_sg: TCP 5432 SOLO desde ec2_sg")]
            RDSStandby[("Amazon RDS Standby Síncrono (AZ-b)<br/>Multi-AZ Activo (multi_az = true)")]
            RDSPrimary <-->|"Replicación síncrona Multi-AZ"| RDSStandby
        end

        EC2A -->|"TCP 5432 + TLS verify-full<br/>(rds-global-bundle.pem)"| RDSPrimary
        EC2B -->|"TCP 5432 + TLS verify-full<br/>(rds-global-bundle.pem)"| RDSPrimary
    end
```

*(Nota sobre servicios externos: este proyecto **no utiliza Supabase**; toda la persistencia transaccional, sesiones de usuario y registro de auditoría viven directamente en **Amazon RDS PostgreSQL 16 Multi-AZ**.)*

### 1.2. React, Node.js y Recorrido de Operación en Base de Datos

- **Interfaz React:** `frontend/src/client/components/ComentariosSection.jsx` (líneas 9–66) captura el comentario del usuario autenticado y llama a `crearComentario()`, que envía la petición a través de `frontend/src/client/services/apiClient.js` (líneas 58–79) usando `fetch()` nativo con las cabeceras `Content-Type: application/json`, `X-CSRF-Token` y `X-Carta-Ref`.
- **Proxy Front-End:** `frontend/src/server.js` (líneas 74–82) reenvía `/api/*` hacia el contenedor interno `backend:3000` dentro de la red Docker privada.
- **API Node.js (Express MVC):**
  1. `backend/src/routes/api.routes.js` (líneas 53 y 73–75) enruta `POST /api/v1/comentarios` pasando por:
     - `rejectRawIdsInQuery` (`backend/src/middlewares/inputValidator.js:23-33`)
     - `sessionMiddleware` (`backend/src/middlewares/sessionMiddleware.js:33-56`)
     - `requireAuth` (`backend/src/middlewares/sessionMiddleware.js:89-94`)
     - `verifyCsrf` (`backend/src/middlewares/sessionMiddleware.js:61-84`)
     - `validateRestauranteRef` (`backend/src/middlewares/inputValidator.js:41-65`)
  2. `ComentarioController.crearComentario` (`backend/src/controllers/ComentarioController.js:20-62`) valida el texto con `validateComentarioText()`, verifica que el restaurante exista y guarda el registro asociándolo a `req.session.usuario_id`.
  3. `ComentarioModel.crear` (`backend/src/models/ComentarioModel.js:18-26`) ejecuta `INSERT INTO comentarios (usuario, comentario, id_restaurante, usuario_id) VALUES ($1, $2, $3, $4)` en PostgreSQL RDS y registra el evento en `auditoria_seguridad`.
  4. Para consulta/eliminación de un comentario específico (`GET` y `DELETE /api/v1/comentarios/:comentarioToken`), `ComentarioController.obtenerComentarioPropio` y `eliminarComentarioPropio` (`backend/src/controllers/ComentarioController.js:68-153`) desencriptan el token opaco `AES-256-CTR + HMAC-SHA256` y aplican **autorización horizontal ASVS V8** (`comentario.usuario_id === req.session.usuario_id`), devolviendo `403 FORBIDDEN_NOT_OWNER` si pertenece a otro usuario del mismo rol.

### 1.3. PostgreSQL y Amazon RDS Multi-AZ

- Definido en `infra/aws/rds.tf` (líneas 18–43) con `multi_az = var.db_multi_az` (`default = true` en `infra/aws/variables.tf:66-70`) sobre `aws_db_subnet_group.postgres` que agrupa las 2 subredes privadas aisladas en 2 Zonas de Disponibilidad (`infra/aws/vpc.tf:104-134`).
- Conexión desde Node.js en `backend/src/config/database.js` (líneas 8–31) mediante `pg.Pool` con `POSTGRES_SSL=true`, `rejectUnauthorized: true` y CA oficial `rds-global-bundle.pem` (`PGSSLMODE=verify-full`).
- Los scripts `infra/aws/1-desplegar-aws.sh` y `2-destruir-aws.sh` detectan automáticamente si ya existe `pnk-carta-digital-postgres`, preguntan `[s/N]` si se desea conservar o eliminar, reutilizan el RDS existente sin pérdida de datos y habilitan `--multi-az` automáticamente si la instancia previa no lo tenía activo.

### 1.4. AWS, Balanceador (ALB) y Seguridad de Red

- **Balanceador:** `aws_lb.main` (`pnk-carta-digital-alb`, `infra/aws/compute_alb_asg.tf:47-92`) distribuido en las 2 subredes públicas (`10.20.1.0/24` y `10.20.2.0/24`), con Health Check `GET /health` cada `30s` (HTTP `200`).
- **Auto Scaling Group:** `aws_autoscaling_group.app` (`min_size = 2`, `desired_capacity = 2`, `max_size = 3`) repartido en 2 Zonas de Disponibilidad.
- **Aislamiento de RDS (`infra/aws/security.tf:96-114`):** `publicly_accessible = false`, tabla de rutas privada sin salida a Internet Gateway (`infra/aws/vpc.tf:118-127`), y `rds_sg` acepta tráfico TCP `5432` **exclusivamente** desde el Security Group de las EC2 (`ec2_sg`). El puerto `3000` del backend tampoco se expone en `alb_sg` ni `ec2_sg`.

### 1.5. Cloudflare y HTTPS

- **Dominio de prueba:** Subdominio fijo `https://carta-digital.basty46.workers.dev` (o dominio propio proxied configurado en `PUBLIC_APP_URL`).
- **Registro / Servicio destino:** El Worker (`cloudflare-worker/worker.js` en rama `produccion`) enruta mediante la variable de runtime `EC2_ORIGIN_URL=http://<ALB_DNS>` hacia el **Application Load Balancer (`pnk-carta-digital-alb`)** en AWS, utilizando proxy de borde Cloudflare.
- **Cifrado y cabeceras:** Del navegador hacia Cloudflare opera **HTTPS TLS 1.3** automático en el borde (con `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` y filtro WAF sobre rutas ocultas como `/.env`, `/.git`, `/wp-admin`). Entre Cloudflare y el origen AWS ALB (listener `:80`), si se usa `*.workers.dev` con HTTP al ALB se documenta que la terminación TLS ocurre en el borde de Cloudflare y se propaga `X-Forwarded-Proto: https`; si se agrega un dominio propio con certificado SSL en el ALB (listener `:443` ACM/Cloudflare Origin CA), configurar modo **SSL/TLS Full (Strict)**.
- **Ruta dinámica sin caché en Node.js:** `GET /api/health` (`backend/src/routes/api.routes.js:23-41`) responde JSON dinámico directo desde Node.js + PostgreSQL (`SELECT 1 AS ok`) con `Cache-Control: no-store, no-cache, must-revalidate, proxy-revalidate` (`backend/src/views/JsonView.js:10`), exponiendo `version` (`APP_VERSION`) y `nodeRef` (identificador hash de la instancia que atendió la solicitud).

---

## 2. Automatización, Umbrales y Credenciales

### 2.1. Etapas del Pipeline (`Jenkinsfile`) y Umbral de Bloqueo

| Etapa Jenkins | Qué ejecuta | Umbral de bloqueo y justificación |
| :--- | :--- | :--- |
| **1. Analizar Commit** | Extrae `COMMIT_SHORT`, `COMMIT_FULL`, autor, mensaje y archivos modificados. | Informativo y trazabilidad. |
| **2. Sintaxis y Tests ASVS v5.0** | `node --check` + `pnpm run test:ci` (`node --test` con salida JUnit XML). | **Bloquea si falla >= 1 prueba (`0` fallos tolerados)**. Garantiza que ningún control de validación, autorización o sesión presente regresiones. |
| **3. Build Frontend** | `pnpm install --frozen-lockfile` + `pnpm run build` (React 19 + Vite). | **Bloquea si falla la compilación**. Impide publicar bundles rotos o dependencias sin lockfile verificado. |
| **4. SAST + OWASP/MITRE** | `scripts/jenkins/sast-asvs-scan.js` (reglas ASVS 1.2.4, 1.2.1, 5.3.3, 6.4.1) + `OWASP-DC` (`dependency-check` con NVD + CWE/CVE) + `generate-security-report.js`. | **Bloquea si SAST detecta >= 1 hallazgo `HIGH`/`CRITICAL` o si Dependency-Check detecta `CVSS >= 7.0` (`failedTotalCritical: 1`, `failedTotalHigh: 1`, `stopBuild: true`)**. Justificación: vulnerabilidades `HIGH`/`CRITICAL` (RCE, SQLi, XSS, secretos expuestos) representan riesgo explotable directo en producción. |
| **5. Aprobación por Correo** | Envía correo HTML con informe adjunto (`informe-owasp-mitre-adjunto.html`) y espera `input` manual capturando `APROBADOR` y `COMENTARIO_QA`. | Compuerta humana obligatoria antes de promover a `qa` y AWS. |
| **6. Promoción a Git `qa`** | Promueve código validado a la rama `qa` manteniendo `qa-ai/` e incluyendo en el mensaje el commit y usuario aprobador. | Dispara QA con IA en GitHub Actions (`qa-ai.yml`). |
| **7. QA con IA (`qa` en GitHub)** | GitHub Actions ejecuta auditoría QA con IA y espera aprobación en GitHub Environment `qa` antes de promover a `produccion`. | Compuerta de QA antes de producción (sin requerir servidor EC2 de QA). |
| **8. Despliegue Producción (`produccion` en GitHub)** | GitHub Actions (`deploy-produccion.yml`) actualiza Cloudflare e invoca `./scripts/deploy.sh produccion <COMMIT_SHORT>` vía SSH sobre las EC2 de producción. | **Bloquea si falla despliegue SSH o `/api/health` no confirma `version == <COMMIT_SHORT>`**. |

### 2.2. Credenciales e Identidad (Separación de Ambientes — Principio de Mínimo Privilegio)

- **Aislamiento total de Jenkins respecto a AWS:** El servidor Jenkins opera **fuera del ecosistema AWS** (sin AWS CLI, sin credenciales IAM y sin acceso SSH a producción). Solo posee `github-pat-pnk` (Contents R/W para promover a `qa`), `nvd-api-key` (NVD) y `smtp-gmail-creds` (correo de aprobaciones) en **Jenkins Credentials Store**.
- **Despliegue restringido a GitHub Actions (`environment: produccion`):** Únicamente el workflow de la rama `produccion` (protegido por aprobación manual en GitHub Environments) recibe los secretos `AWS_EC2_HOST`, `AWS_EC2_USER` y `AWS_EC2_SSH_KEY` para invocar `./scripts/deploy.sh produccion <version>` por SSH hacia las EC2 de producción (sin AWS CLI ni permisos IAM sobre VPC/RDS).
- **Entrega de secretos a Node.js:**
  - Las credenciales de **PostgreSQL RDS**, `PASSWORD_PEPPER` y configuración de producción se generan al aprovisionar AWS (`infra/aws/templates/user_data.sh.tftpl`) con entropía CSPRNG y se guardan exclusivamente en `/opt/carta-digital/.env` con permisos `chmod 600`.
  - Ninguna credencial ni variable privada viaja en Git, en el bundle estático `frontend/dist/` ni en los registros JSON del pipeline (`backend/src/config/logger.js` redacta claves sensibles con `[REDACTED_ASVS5]`).

---

## 3. Guía Reproducible de Despliegue y Rollback (`scripts/deploy.sh`)

### 3.1. Prerrequisitos e Infraestructura Previa en AWS

Antes de invocar `scripts/deploy.sh`, deben existir en AWS (`us-east-1`, ambiente único de producción):
1. VPC con 2 subredes públicas y 2 privadas (`pnk-carta-digital-vpc`).
2. Application Load Balancer (`pnk-carta-digital-alb`) con Target Group en `/health`.
3. Auto Scaling Group (`pnk-carta-digital-asg`) con >= 2 instancias EC2 Ubuntu con Docker y `/opt/carta-digital/.env`.
4. Amazon RDS PostgreSQL 16 Multi-AZ (`pnk-carta-digital-postgres`) en subredes privadas.
5. En GitHub Secrets (`environment: produccion`): `AWS_EC2_HOST` (IP o lista de IPs separadas por coma de producción), `AWS_EC2_USER` (`ubuntu`) y `AWS_EC2_SSH_KEY` (llave privada SSH). Sin AWS CLI.

*(Si la infraestructura base aún no existe en AWS, se aprovisiona desde AWS CloudShell o PC con `./infra/aws/1-desplegar-aws.sh`.)*

### 3.2. Parámetros y Ejemplo de Ejecución (Valores Ficticios)

- **Ruta del script:** `scripts/deploy.sh`
- **Sintaxis:** `./scripts/deploy.sh <ambiente> <version>`
  - `<ambiente>`: `produccion` | `qa` | `aws`
  - `<version>`: código SHA corto de commit o tag válido (`^[a-zA-Z0-9._-]{3,40}$`)

```bash
# Ejemplo reproducible con valores ficticios (sin AWS CLI, igual a como lo invoca GitHub Actions en produccion):
export DEPLOY_HOSTS="198.51.100.10,198.51.100.11"
export DEPLOY_USER="ubuntu"
export SSH_KEY_FILE="/tmp/pnk-ec2-deploy-key.pem"
export PUBLIC_APP_URL="https://carta-digital.ejemplo-equipo.workers.dev"
./scripts/deploy.sh produccion 9f4c2a1
```

### 3.3. Comprobación de Versión Publicada y Rollback

**Verificar versión en línea (sin caché):**
```bash
curl -sS -H "Cache-Control: no-cache" "https://carta-digital.basty46.workers.dev/api/health"
# Respuesta esperada:
# {"ok":true,"requestId":"...","data":{"status":"healthy","service":"pnk-carta-digital-backend","version":"9f4c2a1","nodeRef":"a3f8c912","asvsVersion":"5.0-L3",...}}
```

**Procedimiento de Rollback (volver a la versión anterior):**
1. Identifica el SHA corto de la última versión estable previa en Git (`git log --oneline -n 5`).
2. Ejecuta el mismo script indicando el SHA anterior (o relanza el build de Jenkins con esa versión):
   ```bash
   DEPLOY_HOSTS="198.51.100.10,198.51.100.11" SSH_KEY_FILE="/tmp/pnk-ec2-deploy-key.pem" \
     PUBLIC_APP_URL="https://carta-digital.basty46.workers.dev" \
     ./scripts/deploy.sh produccion 8e3a541
   ```
3. El script conecta por SSH a cada nodo listado en `DEPLOY_HOSTS`, hace `git checkout 8e3a541` manteniendo `.env` y `certs/`, reconstruye los contenedores e inyecta `APP_VERSION=8e3a541`, y valida vía `curl` en `/api/health` que `version` haya vuelto a `8e3a541` (sin usar AWS CLI).

---

## 4. Cómo Ejecutar la Demostración de Bloqueo, Corrección y Continuidad

### 4.1. Bloqueo y Corrección (2 Commits en `desarrollo`)

1. **Commit 1 (Incumple control de seguridad -> Bloqueado):**
   - Introduce temporalmente una línea que viole SAST `ASVS 1.2.4` o `ASVS 5.3.3` (por ejemplo, en `backend/src/controllers/CartaController.js` una consulta `db.query(\`SELECT * FROM cartas WHERE id = ${req.query.id}\`)`) y haz `git push origin desarrollo`.
   - **Resultado observado:** Jenkins ejecuta Stage 1–3 y en **Stage 4** `sast-asvs-scan.js` detecta `[CRITICAL] ASVS-1.2.4-SQLI (CWE-89)`, detiene el pipeline con `exit 1`, **omite Stage 5, 6 (`qa`) y 7 (`scripts/deploy.sh` AWS)**, registra el hallazgo en SARIF/HTML y envía el correo `[BLOQUEADO]`.
   - Guarda el SHA de este commit y el link/log del Build bloqueado para el PDF.
2. **Commit 2 (Corrección -> Aprobado y Desplegado):**
   - Revierte la línea insegura dejando la consulta parametrizada (`$1`), haz commit (`fix(sec): corregir consulta parametrizada ASVS 1.2.4`) y `git push origin desarrollo`.
   - **Resultado observado:** Jenkins pasa todas las etapas (12/12 tests JUnit, 0 hallazgos SAST, 0 CVEs `>= 7.0`), envía correo de aprobación, apruebas en Jenkins (`input`), promueve a `qa`, ejecuta `./scripts/deploy.sh qa <COMMIT_CORTO>` y `curl https://<tu-dominio>/api/health` muestra `"version": "<COMMIT_CORTO>"`.

### 4.2. Prueba de Continuidad en Cloudflare + ALB (Retirar 1 Destino)

Con las 2 EC2 saludables en `pnk-carta-digital-asg`:
1. Inicia solicitudes periódicas cada 1 segundo hacia la ruta dinámica sin caché `/api/health` pasando por Cloudflare:
   ```bash
   # Linux / Git Bash / CloudShell:
   while true; do
     printf '%s ' "$(date -u +%H:%M:%SZ)"
     curl -sS -w "HTTP=%{http_code} time=%{time_total}s " -H "Cache-Control: no-cache" "https://carta-digital.basty46.workers.dev/api/health"
     echo ""
     sleep 1
   done
   ```
   Observa cómo `nodeRef` alterna entre las 2 instancias (`nodeRef` A y `nodeRef` B) con HTTP `200`.
2. En **AWS Console &rarr; EC2 &rarr; Target Groups &rarr; `pnk-carta-digital-tg` &rarr; Targets**, selecciona una instancia y haz clic en **Deregister** (retiro controlado; o detén `frontend-prod` por SSH en una sola EC2).
3. Registra la salida del bucle durante el retiro: el ALB drena conexiones y enruta el 100% del tráfico a la instancia sana restante (`HTTP=200` continuo o micro-ventana medida en segundos hasta el healthcheck).
4. Vuelve a registrar el destino (**Register targets**) o reactiva el contenedor y comprueba que ambos `nodeRef` vuelven a responder `HTTP=200`.

---

## 5. Fichas de Pruebas de Seguridad (OWASP ASVS 5.0.0)

Todas las pruebas están automatizadas en `backend/tests/asvs5-ci3064-security.test.js` y exportan evidencia en `backend/test-results/backend-asvs5-junit.xml`.

### Ficha 1 — Validación en el Servidor (`ASVS 5.0.0 — 2.2.2`)
- **Requisito:** OWASP ASVS 5.0.0 `2.2.2` (validación estricta en servidor de tipos, rangos y longitud).
- **Componente:** `backend/src/controllers/AdminController.js` (`parseItemPayload`, `crearItem`), `backend/src/middlewares/inputValidator.js` (`validateIntRange`).
- **Precondiciones:** Sesión administrativa autenticada con cookie `pnk_sid` y `X-CSRF-Token` válido.
- **Datos de prueba:** Válido: `{ precio: 8900, puntuacion: 5 }`; Fuera de rango: `{ precio: -500 }` y `{ puntuacion: 9 }`.
- **Pasos:** Enviar `POST /api/v1/admin/items` primero con datos válidos y luego con los dos casos fuera de rango; contar sentencias `INSERT INTO items` ejecutadas.
- **Resultado esperado:** El caso válido responde `201` y ejecuta `1 INSERT`; los casos fuera de rango responden `400 INVALID_ITEM_DATA` y `0 INSERT` adicionales.
- **Resultado observado:** `HTTP 201` para válido (`inserts=1`), `HTTP 400 INVALID_ITEM_DATA` para `precio: -500` y `puntuacion: 9` (`inserts` se mantiene en `1`).
- **Estado:** PASS (`backend/tests/asvs5-ci3064-security.test.js`).

### Ficha 2 — Consultas Seguras (`ASVS 5.0.0 — 1.2.4`)
- **Requisito:** OWASP ASVS 5.0.0 `1.2.4` (consultas SQL parametrizadas sin concatenación de entradas).
- **Componente:** `backend/src/models/ComentarioModel.js` (líneas 18–26, `INSERT INTO comentarios ... VALUES ($1, $2, $3, $4)`).
- **Precondiciones:** Usuario autenticado con sesión válida y token CSRF.
- **Datos de prueba:** `"Excelente atencion en O'Higgins — Pisco Sour d'Casa"` (contiene apóstrofos legítimos `'`).
- **Pasos:** Enviar `POST /api/v1/comentarios` con el texto que incluye apóstrofos; inspeccionar SQL y arreglo de parámetros enviados a `db.query`.
- **Resultado esperado:** El comentario se almacena íntegro (`HTTP 201`), la plantilla SQL mantiene `$1..$4` sin interpolar `"O'Higgins"` en la sentencia y el texto llega en `params[1]`.
- **Resultado observado:** `HTTP 201`, SQL exacto con `VALUES ($1, $2, $3, $4)` y `params[1] === "Excelente atencion en O'Higgins — Pisco Sour d'Casa"`.
- **Estado:** PASS (`backend/tests/asvs5-ci3064-security.test.js`).

### Ficha 3 — Autorización Horizontal y Vertical (`ASVS 5.0.0 — V8: 8.2.1 y 8.2.2`)
- **Requisito:** OWASP ASVS 5.0.0 `V8` — requisitos específicos `8.2.1` (denegar por defecto acceso administrativo a otros roles) y `8.2.2` (validar pertenencia/propiedad horizontal del recurso por usuario).
- **Componente:** `backend/src/controllers/ComentarioController.js` (líneas 68–153), `backend/src/middlewares/sessionMiddleware.js` (`requireAdmin`, líneas 99–117).
- **Precondiciones:** Dos cuentas de prueba del mismo rol `user`: `Alondra` (`usuario_id=2`) y `Carlos` (`usuario_id=3`), y un comentario propiedad de `Alondra` referenciado por token opaco `com`.
- **Datos de prueba:** Cookie de sesión de `Alondra`, cookie/CSRF de `Carlos`, token opaco de comentario `101` y token de usuario `2`.
- **Pasos:** (1) `Alondra` realiza `GET /api/v1/comentarios/:token`; (2) `Carlos` realiza `GET` y `DELETE` sobre el mismo token; (3) `Carlos` realiza `DELETE /api/v1/admin/usuarios/:token`.
- **Resultado esperado:** (1) `200 OK` para el dueño; (2) `403 FORBIDDEN_NOT_OWNER` + evento `AUTHZ_OBJECT_OWNER_DENIED` para otro usuario del mismo rol; (3) `403 FORBIDDEN_ADMIN_ONLY` + evento `AUTHZ_ADMIN_DENIED` para acción reservada a `admin`.
- **Resultado observado:** `Alondra` obtiene `200`; `Carlos` recibe `403 FORBIDDEN_NOT_OWNER` en `GET`/`DELETE` (sin eliminar el registro) y `403 FORBIDDEN_ADMIN_ONLY` en la ruta administrativa.
- **Estado:** PASS (`backend/tests/asvs5-ci3064-security.test.js`).

### Ficha 4 — Autenticación y Ciclo de Vida de Sesión (`ASVS 5.0.0 — V6 y V7: 6.3.1, 7.2.1 y 7.3.1`)
- **Requisito:** OWASP ASVS 5.0.0 `V6` (`6.3.1`) y `V7` (`7.2.1` rotación de identificador en autenticación; `7.3.1` invalidación en servidor al cerrar sesión).
- **Componente:** `backend/src/controllers/AuthController.js` (`login`, `logout`), `backend/src/models/SesionModel.js` (`rotarEnLogin`, `eliminar`).
- **Precondiciones:** Usuario `alondra@gmail.com` activo y sesión anónima inicial.
- **Datos de prueba:** Credenciales válidas (`AlondraSegur0!2026#PNK`) y ruta protegida `POST /api/v1/comentarios`.
- **Pasos:** (1) Llamar `POST /api/v1/comentarios` sin autenticar; (2) ejecutar `POST /api/v1/auth/login` verificando rotación de `sid`; (3) repetir `POST /api/v1/comentarios` autenticado; (4) ejecutar `POST /api/v1/auth/logout`; (5) reintentar `POST /api/v1/comentarios` reutilizando la cookie `pnk_sid` anterior.
- **Resultado esperado:** Paso 1: `403 AUTH_REQUIRED`; Paso 2: `200` con `sid` nuevo; Paso 3: `201`; Paso 4: `200` con sesión eliminada; Paso 5: `403 AUTH_REQUIRED`.
- **Resultado observado:** Los 5 pasos respondieron `403 -> 200 (sid rotado) -> 201 -> 200 -> 403 AUTH_REQUIRED`.
- **Estado:** PASS (`backend/tests/asvs5-ci3064-security.test.js`).

### Ficha 5 — Manejo de Errores (`ASVS 5.0.0 — 16.5.1`)
- **Requisito:** OWASP ASVS 5.0.0 `16.5.1` (manejo centralizado de errores sin filtrar trazas, direcciones internas ni credenciales).
- **Componente:** `backend/src/app.js` (líneas 129–146) y `backend/src/views/JsonView.js` (líneas 19–30).
- **Precondiciones:** Cliente realiza petición `GET /api/v1/restaurantes` mientras `db.query` lanza error con URI de conexión sensible.
- **Datos de prueba:** Excepción simulada `FATAL: connection failed to postgres://pnk_prod_user:SuperSecretDbPass!@10.20.11.25:5432/pnk_security`.
- **Pasos:** Interceptar `db.query` para rechazar con el error sensible, ejecutar `GET /api/v1/restaurantes` y revisar cuerpo/cabeceras HTTP y stderr interno.
- **Resultado esperado:** Respuesta controlada `500 INTERNAL_ERROR` con `requestId`, sin rastro de contraseña, IP interna, cadena `postgres://` ni stack trace (`at `), mientras el logger registra internamente `UNHANDLED_API_ERROR`.
- **Resultado observado:** `HTTP 500`, `error.code === "INTERNAL_ERROR"`, `0` filtraciones en body/headers y registro interno capturado.
- **Estado:** PASS (`backend/tests/asvs5-ci3064-security.test.js`).

### Ficha 6 — Registro de Eventos (`ASVS 5.0.0 — 16.3.1`)
- **Requisito:** OWASP ASVS 5.0.0 `16.3.1` (registro de eventos de autenticación exitosos y fallidos con marca temporal, evento y resultado sin revelar secretos).
- **Componente:** `backend/src/controllers/AuthController.js` (líneas 76–113), `backend/src/models/AuditoriaModel.js` y `backend/src/config/logger.js` (líneas 8–43).
- **Precondiciones:** Usuario `carlos@gmail.com` registrado y capturador de salida JSON de `logger`.
- **Datos de prueba:** Login fallido con contraseña incorrecta y login exitoso con contraseña válida.
- **Pasos:** Ejecutar un `POST /api/v1/auth/login` fallido seguido de uno exitoso; inspeccionar los logs JSON emitidos.
- **Resultado esperado:** Eventos `AUTH_LOGIN_FAILED` (`WARN`) y `AUTH_LOGIN_SUCCESS` (`INFO`) con `timestamp`, `requestId` y enmascaramiento `[REDACTED_ASVS5]` para campos sensibles, sin exponer contraseñas en texto plano.
- **Resultado observado:** Ambos eventos JSON emitidos correctamente con marca de tiempo, resultado y redacción verificada; cero contraseñas en los logs.
- **Estado:** PASS (`backend/tests/asvs5-ci3064-security.test.js`).
