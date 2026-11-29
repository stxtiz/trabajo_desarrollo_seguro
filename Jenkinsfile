// =============================================================================
// PIPELINE CI/CD + DEVSECOPS (OWASP + MITRE CVE/CWE + APROBACIÓN POR CORREO)
// Proyecto: Carta Digital — PNK Security (v3.0) | Rama: desarrollo -> qa
// =============================================================================
// Credenciales requeridas en Jenkins (Manage Jenkins -> Credentials):
//   1. github-pat-pnk  (Username with password) -> Usuario GitHub + PAT (permiso Contents R/W)
//   2. nvd-api-key     (Secret text, opcional pero muy recomendada) -> API Key gratuita de NVD
//
// Herramienta requerida (Manage Jenkins -> Tools -> Dependency-Check):
//   - Name: OWASP-DC (Install automatically from github.com)
//
// Variable global opcional (Manage Jenkins -> System -> Global properties -> Environment variables):
//   - QA_APPROVER_EMAIL -> Correo destinatario de aprobaciones (si no existe, usa el valor de abajo)
// =============================================================================

pipeline {
    agent any

    options {
        // Evita acumulación de historial y conflictos de concurrencia sobre la base H2 de OWASP
        buildDiscarder(logRotator(numToKeepStr: '10'))
        disableConcurrentBuilds()
        timestamps()
        timeout(time: 24, unit: 'HOURS')
    }

    environment {
        // Cambia este correo por el tuyo o define QA_APPROVER_EMAIL en Global Properties de Jenkins
        DEFAULT_APPROVER_EMAIL = 'basty46@gmail.com'
        GITHUB_REPO            = 'https://github.com/stxtiz/trabajo_desarrollo_seguro'
        PNPM_STORE_DIR         = '/var/lib/jenkins/.pnpm-store'
        ODC_DATA_DIR           = '/var/lib/jenkins/odc-data'
    }

    stages {
        stage('1. Analizar Commit') {
            steps {
                script {
                    env.APPROVER_EMAIL = env.QA_APPROVER_EMAIL?.trim() ?: env.DEFAULT_APPROVER_EMAIL
                    env.COMMIT_SHORT   = sh(script: "git rev-parse --short HEAD", returnStdout: true).trim()
                    env.COMMIT_FULL    = sh(script: "git rev-parse HEAD", returnStdout: true).trim()
                    env.COMMIT_AUTHOR  = sh(script: "git log -1 --pretty=format:'%an <%ae>'", returnStdout: true).trim()
                    env.COMMIT_MSG     = sh(script: "git log -1 --pretty=format:'%s'", returnStdout: true).trim()
                    env.COMMIT_FILES   = sh(script: "git show --stat --format='' HEAD", returnStdout: true).trim()
                    env.COMMIT_URL     = "${env.GITHUB_REPO}/commit/${env.COMMIT_FULL}"
                    env.OWASP_SUMMARY  = 'Sin ejecutar'
                    env.APROBADOR      = 'Pendiente'
                    env.COMENTARIO_QA  = ''
                }
                echo "Commit ${env.COMMIT_SHORT} por ${env.COMMIT_AUTHOR}: ${env.COMMIT_MSG}"
                echo "Correo aprobador QA configurado: ${env.APPROVER_EMAIL}"
            }
        }

        stage('2. Sintaxis y Tests Backend (ASVS v5.0 / RBAC)') {
            steps {
                sh '''
                    set -e
                    node -v
                    pnpm -v

                    node --check backend/src/server.js
                    node --check backend/src/app.js
                    node --check frontend/src/server.js

                    cd backend
                    pnpm install --frozen-lockfile --store-dir "$PNPM_STORE_DIR"
                    pnpm test
                '''
            }
        }

        stage('3. Build Frontend (React 19 + Vite)') {
            steps {
                sh '''
                    set -e
                    cd frontend
                    pnpm install --frozen-lockfile --store-dir "$PNPM_STORE_DIR"
                    pnpm run build
                '''
            }
        }

        stage('4. Auditoría OWASP Dependency-Check (MITRE CVE / CWE)') {
            steps {
                script {
                    // Asegura directorio persistente para la base NVD (o fallback al workspace si no existe permiso)
                    def dataDir = sh(
                        script: '''
                            if [ -d "$ODC_DATA_DIR" ] && [ -w "$ODC_DATA_DIR" ]; then
                                echo "$ODC_DATA_DIR"
                            else
                                mkdir -p "$WORKSPACE/.odc-data"
                                echo "$WORKSPACE/.odc-data"
                            fi
                        ''',
                        returnStdout: true
                    ).trim()

                    def hasNvdKey = false
                    try {
                        withCredentials([string(credentialsId: 'nvd-api-key', variable: 'NVD_CHECK')]) {
                            hasNvdKey = (NVD_CHECK != null && NVD_CHECK.trim().length() > 0)
                        }
                    } catch (ignored) {
                        hasNvdKey = false
                    }

                    sh 'mkdir -p odc-reports'

                    def baseArgs = """
                        --project "PNK-Carta-Digital"
                        --scan ./backend
                        --scan ./frontend
                        --exclude "**/node_modules/**"
                        --exclude "**/dist/**"
                        --data "${dataDir}"
                        --nvdApiResultsPerPage 500
                        --nvdApiDelay 1500
                        --nvdMaxRetryCount 10
                        --nvdValidForHours 24
                        --format ALL
                        --out ./odc-reports
                    """.replaceAll(/\s+/, ' ').trim()

                    // Aumenta el Heap JVM de OWASP Dependency-Check para evitar OutOfMemoryError en EC2 t3.small
                    withEnv([
                        'JAVA_OPTS=-Xms256m -Xmx1536m',
                        'DEPENDENCY_CHECK_OPTS=-Xms256m -Xmx1536m'
                    ]) {
                        if (hasNvdKey) {
                            withCredentials([string(credentialsId: 'nvd-api-key', variable: 'NVD_API_KEY')]) {
                                dependencyCheck(
                                    odcInstallation: 'OWASP-DC',
                                    additionalArguments: "${baseArgs} --nvdApiKey ${NVD_API_KEY}"
                                )
                            }
                        } else {
                            echo "AVISO: No se encontró la credencial 'nvd-api-key'. Ejecutando OWASP Dependency-Check sin API Key."
                            dependencyCheck(
                                odcInstallation: 'OWASP-DC',
                                additionalArguments: baseArgs
                            )
                        }
                    }

                    // Generar informe ejecutivo OWASP + MITRE (compatible con CSP de Jenkins) y correos HTML
                    sh 'node scripts/jenkins/generate-security-report.js'

                    // Publicar gráficas en Jenkins (OWASP Dependency-Check + Warnings Next Generation + HTML)
                    dependencyCheckPublisher(
                        pattern: 'odc-reports/dependency-check-report.xml'
                    )

                    recordIssues(
                        enabledForFailure: true,
                        tools: [owaspDependencyCheck(pattern: 'odc-reports/dependency-check-report.json')]
                    )

                    publishHTML([
                        allowMissing: true,
                        alwaysLinkToLastBuild: true,
                        keepAll: true,
                        reportDir: 'odc-reports',
                        reportFiles: 'informe-owasp-mitre.html',
                        reportName: 'OWASP-MITRE-Report'
                    ])
                }
            }
        }

        stage('5. Aprobación por Correo para Promover a QA') {
            steps {
                script {
                    def approvalBody = readFile(file: 'odc-reports/email-approval.html', encoding: 'UTF-8')

                    emailext(
                        to: "${env.APPROVER_EMAIL}",
                        subject: "[PENDIENTE QA] Revisar commit ${env.COMMIT_SHORT} - ${env.COMMIT_MSG}",
                        mimeType: 'text/html',
                        body: approvalBody,
                        attachmentsPattern: 'odc-reports/informe-owasp-mitre-adjunto.html'
                    )

                    def decision = input(
                        id: 'AprobarQA',
                        message: "¿Aprobar el commit ${env.COMMIT_SHORT} (${env.COMMIT_MSG}) para promoverlo a la rama QA?",
                        ok: 'Aprobar y Promover a QA',
                        submitterParameter: 'APROBADOR',
                        parameters: [
                            string(
                                name: 'COMENTARIO_QA',
                                defaultValue: 'Aprobado tras revisión de commit y reporte OWASP/MITRE',
                                description: 'Comentario opcional que quedará en el commit de promoción a QA'
                            )
                        ]
                    )

                    if (decision instanceof Map) {
                        env.APROBADOR     = decision['APROBADOR'] ?: 'Revisor'
                        env.COMENTARIO_QA = decision['COMENTARIO_QA'] ?: ''
                    } else {
                        env.APROBADOR     = 'Revisor'
                        env.COMENTARIO_QA = decision ? decision.toString() : ''
                    }

                    // Actualiza plantilla de correo final con el aprobador y comentario reales
                    sh 'node scripts/jenkins/generate-security-report.js --emails-only'
                }
            }
        }

        stage('6. Promover Código Aprobado a Rama QA (Conservando qa-ai)') {
            steps {
                withCredentials([usernamePassword(credentialsId: 'github-pat-pnk', usernameVariable: 'GIT_USER', passwordVariable: 'GIT_PASS')]) {
                    sh '''
                        set -e
                        git config user.name "jenkins-ci[bot]"
                        git config user.email "jenkins-ci@pnk-security.local"

                        # Helper temporal en memoria: nunca escribe el PAT en .git/config ni lo expone en logs
                        AUTH_HELPER='!f() { echo "username=$GIT_USER"; echo "password=$GIT_PASS"; }; f'

                        git -c credential.helper="$AUTH_HELPER" fetch origin \
                            +refs/heads/desarrollo:refs/remotes/origin/desarrollo \
                            +refs/heads/qa:refs/remotes/origin/qa

                        git checkout -B qa origin/qa

                        # Mantiene intacta la carpeta qa-ai/ y workflows propios de la rama qa
                        git rm -rf --ignore-unmatch frontend backend database
                        git checkout origin/desarrollo -- frontend backend database .env.example .gitignore README.md

                        if ! git diff --cached --quiet; then
                            git commit -m "chore(jenkins-qa): aprobado commit ${COMMIT_SHORT} por ${APROBADOR} - ${COMENTARIO_QA}"
                            git -c credential.helper="$AUTH_HELPER" push origin qa
                            echo "Cambios promovidos exitosamente a la rama qa."
                        else
                            echo "La rama qa ya contiene exactamente los últimos cambios de desarrollo."
                        fi
                    '''
                }
            }
        }
    }

    post {
        success {
            script {
                def bodyHtml = fileExists('odc-reports/email-approved.html')
                    ? readFile(file: 'odc-reports/email-approved.html', encoding: 'UTF-8')
                    : "<p>Commit ${env.COMMIT_SHORT} aprobado por ${env.APROBADOR} y promovido a QA.</p>"
                emailext(
                    to: "${env.APPROVER_EMAIL}",
                    subject: "[APROBADO -> QA] Commit ${env.COMMIT_SHORT} promovido a QA",
                    mimeType: 'text/html',
                    body: bodyHtml,
                    attachmentsPattern: 'odc-reports/informe-owasp-mitre-adjunto.html'
                )
            }
        }
        aborted {
            script {
                if (!fileExists('odc-reports/email-rejected.html') && fileExists('scripts/jenkins/generate-security-report.js')) {
                    sh 'node scripts/jenkins/generate-security-report.js --emails-only || true'
                }
                def bodyHtml = fileExists('odc-reports/email-rejected.html')
                    ? readFile(file: 'odc-reports/email-rejected.html', encoding: 'UTF-8')
                    : "<p>Commit ${env.COMMIT_SHORT} rechazado o cancelado. NO pasó a QA.</p>"
                emailext(
                    to: "${env.APPROVER_EMAIL}",
                    subject: "[RECHAZADO / CANCELADO] Commit ${env.COMMIT_SHORT} NO pasó a QA",
                    mimeType: 'text/html',
                    body: bodyHtml
                )
            }
        }
        failure {
            script {
                if (!fileExists('odc-reports/email-failed.html') && fileExists('scripts/jenkins/generate-security-report.js')) {
                    sh 'node scripts/jenkins/generate-security-report.js --emails-only || true'
                }
                def bodyHtml = fileExists('odc-reports/email-failed.html')
                    ? readFile(file: 'odc-reports/email-failed.html', encoding: 'UTF-8')
                    : "<p>Commit ${env.COMMIT_SHORT} falló en las validaciones automáticas.</p>"
                emailext(
                    to: "${env.APPROVER_EMAIL}",
                    subject: "[FALLÓ PIPELINE] Commit ${env.COMMIT_SHORT} bloqueado antes de QA",
                    mimeType: 'text/html',
                    attachLog: true,
                    body: bodyHtml
                )
            }
        }
        cleanup {
            script {
                // cleanup corre SIEMPRE al final (después de enviar los correos en success/aborted/failure)
                try {
                    cleanWs()
                } catch (ignored) {
                    deleteDir()
                }
            }
        }
    }
}
