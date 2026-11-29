// =============================================================================
// PIPELINE CI/CD + DEVSECOPS (SAST + OWASP/MITRE + APROBACIÓN + DESPLIEGUE AWS)
// Proyecto: Carta Digital — PNK Security (v3.0) | Rama: desarrollo -> qa -> AWS
// =============================================================================
// Credenciales requeridas en Jenkins (Manage Jenkins -> Credentials):
//   1. github-pat-pnk  (Username with password) -> Usuario GitHub + PAT (Contents R/W)
//   2. nvd-api-key     (Secret text) -> API Key gratuita de NVD
//   3. aws-ec2-ssh-key (SSH Username with private key o Secret file .pem) -> Acceso SSH a EC2 destino (SIN AWS CLI en Jenkins)
//
// Herramienta requerida (Manage Jenkins -> Tools -> Dependency-Check):
//   - Name: OWASP-DC (Install automatically from github.com)
//
// Variables globales opcionales (Manage Jenkins -> System -> Global properties):
//   - QA_APPROVER_EMAIL -> Correo destinatario de aprobaciones
//   - DEPLOY_HOSTS      -> IP(s) de las EC2 destino separadas por coma (ej. 3.80.10.20,54.120.30.40)
//   - PUBLIC_APP_URL    -> URL HTTPS de Cloudflare (ej. https://carta-digital.basty46.workers.dev)
//   - ALB_HEALTH_URL    -> URL opcional del ALB (ej. http://pnk-carta-digital-alb-xxx.us-east-1.elb.amazonaws.com)
//
// Umbral de bloqueo automático (Quality Gate):
//   1. Tests ASVS 5.0.0 JUnit: 0 fallos permitidos
//   2. SAST (sast-asvs-scan.js): 0 hallazgos HIGH o CRITICAL
//   3. OWASP Dependency-Check: 0 vulnerabilidades con CVSS >= 7.0 (HIGH/CRITICAL)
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

    parameters {
        booleanParam(
            name: 'EJECUTAR_DESPLIEGUE_AWS',
            defaultValue: true,
            description: 'Invocar scripts/deploy.sh <ambiente> <version> por SSH (sin AWS CLI) tras aprobar'
        )
        string(
            name: 'DEPLOY_HOSTS',
            defaultValue: '',
            description: 'IP(s) de las EC2 destino separadas por coma (opcional si ya existe DEPLOY_HOSTS en Global Properties)'
        )
        string(
            name: 'PUBLIC_APP_URL',
            defaultValue: '',
            description: 'URL pública HTTPS en Cloudflare para verificar versión post-despliegue (opcional si existe en Global Properties)'
        )
    }

    environment {
        DEFAULT_APPROVER_EMAIL = 'basty46@gmail.com'
        GITHUB_REPO            = 'https://github.com/stxtiz/trabajo_desarrollo_seguro'
        PNPM_STORE_DIR         = '/var/lib/jenkins/.pnpm-store'
        ODC_DATA_DIR           = '/var/lib/jenkins/odc-data'
        ODC_FAIL_CVSS          = '7'
    }

    stages {
        stage('1. Analizar Commit') {
            steps {
                script {
                    env.APPROVER_EMAIL        = env.QA_APPROVER_EMAIL?.trim() ?: env.DEFAULT_APPROVER_EMAIL
                    env.COMMIT_SHORT          = sh(script: "git rev-parse --short HEAD", returnStdout: true).trim()
                    env.COMMIT_FULL           = sh(script: "git rev-parse HEAD", returnStdout: true).trim()
                    env.COMMIT_AUTHOR         = sh(script: "git log -1 --pretty=format:'%an <%ae>'", returnStdout: true).trim()
                    env.COMMIT_MSG            = sh(script: "git log -1 --pretty=format:'%s'", returnStdout: true).trim()
                    env.COMMIT_FILES          = sh(script: "git show --stat --format='' HEAD", returnStdout: true).trim()
                    env.COMMIT_URL            = "${env.GITHUB_REPO}/commit/${env.COMMIT_FULL}"
                    env.APROBADOR             = 'Pendiente de revisión'
                    env.APPROVED_AT           = 'Pendiente'
                    env.COMENTARIO_QA         = ''
                    env.DEPLOY_TARGET_SUMMARY = 'Pendiente de aprobación y despliegue'
                    env.GATE_BLOCKED_REASON   = ''
                    env.TESTS_COUNT           = '12 / 12'
                }
                echo "Commit ${env.COMMIT_SHORT} (${env.COMMIT_FULL}) por ${env.COMMIT_AUTHOR}: ${env.COMMIT_MSG}"
                echo "Correo aprobador QA configurado: ${env.APPROVER_EMAIL}"
            }
        }

        stage('2. Sintaxis y Tests ASVS v5.0 (Backend)') {
            steps {
                script {
                    try {
                        sh '''
                            set -e
                            node -v
                            pnpm -v

                            node --check backend/src/server.js
                            node --check backend/src/app.js
                            node --check frontend/src/server.js

                            cd backend
                            pnpm install --frozen-lockfile --store-dir "$PNPM_STORE_DIR"
                            pnpm run test:ci
                        '''
                    } catch (err) {
                        env.GATE_BLOCKED_REASON = 'Fallaron las pruebas automatizadas de seguridad OWASP ASVS v5.0 (JUnit)'
                        env.TESTS_COUNT = 'CON FALLOS'
                        throw err
                    }
                }
            }
            post {
                always {
                    junit allowEmptyResults: true, testResults: 'backend/test-results/*.xml'
                }
            }
        }

        stage('3. Build Frontend (React 19 + Vite)') {
            steps {
                script {
                    try {
                        sh '''
                            set -e
                            cd frontend
                            pnpm install --frozen-lockfile --store-dir "$PNPM_STORE_DIR"
                            pnpm run build
                        '''
                    } catch (err) {
                        env.GATE_BLOCKED_REASON = 'Error de compilación en Front-End React 19 + Vite'
                        throw err
                    }
                }
            }
        }

        stage('4. Análisis de Código (SAST) y Dependencias (OWASP + MITRE)') {
            steps {
                script {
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

                    def gateFailure = null

                    // 4.1 Análisis estático de código fuente (SAST ASVS v5.0)
                    try {
                        sh 'node scripts/jenkins/sast-asvs-scan.js'
                    } catch (err) {
                        env.GATE_BLOCKED_REASON = 'SAST OWASP ASVS v5.0 (se detectaron hallazgos HIGH/CRITICAL en el código)'
                        gateFailure = err
                    }

                    // Publicar resultados SAST SARIF en Warnings Next Generation si está disponible
                    try {
                        if (fileExists('odc-reports/sast-asvs-report.sarif')) {
                            recordIssues(
                                enabledForFailure: true,
                                tools: [sarif(pattern: 'odc-reports/sast-asvs-report.sarif')]
                            )
                        }
                    } catch (ignored) {
                        echo "Aviso: El visor SARIF de Warnings NG no está habilitado; el detalle queda en odc-reports/sast-asvs-report.json."
                    }

                    // 4.2 Análisis de dependencias OWASP Dependency-Check (solo si SAST no bloqueó)
                    if (gateFailure == null) {
                        def baseArgs = """
                            --project "PNK-Carta-Digital"
                            --scan ./backend
                            --scan ./frontend
                            --exclude "**/node_modules/**"
                            --exclude "**/dist/**"
                            --data "${dataDir}"
                            --suppression ./scripts/jenkins/odc-suppressions.xml
                            --nvdApiResultsPerPage 500
                            --nvdApiDelay 1500
                            --nvdMaxRetryCount 10
                            --nvdValidForHours 24
                            --format ALL
                            --out ./odc-reports
                        """.replaceAll(/\s+/, ' ').trim()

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
                    }

                    // Generar informe ejecutivo OWASP + MITRE + SAST (compatible con CSP de Jenkins) y correos HTML
                    sh 'node scripts/jenkins/generate-security-report.js'

                    publishHTML([
                        allowMissing: true,
                        alwaysLinkToLastBuild: true,
                        keepAll: true,
                        reportDir: 'odc-reports',
                        reportFiles: 'informe-owasp-mitre.html',
                        reportName: 'OWASP-MITRE-Report'
                    ])

                    if (gateFailure != null) {
                        error("Pipeline bloqueado por Quality Gate: ${env.GATE_BLOCKED_REASON}")
                    }

                    // Publicar gráficas ODC + Warnings NG y aplicar umbral de bloqueo automático (0 Críticas, 0 Altas / CVSS >= 7.0)
                    try {
                        recordIssues(
                            enabledForFailure: true,
                            tools: [owaspDependencyCheck(pattern: 'odc-reports/dependency-check-report.json')]
                        )
                    } catch (ignored) {
                        echo "Aviso: No se pudo registrar gráfico en Warnings NG."
                    }

                    try {
                        dependencyCheckPublisher(
                            pattern: 'odc-reports/dependency-check-report.xml',
                            stopBuild: true,
                            failedTotalCritical: 1,
                            failedTotalHigh: 1
                        )
                    } catch (err) {
                        env.GATE_BLOCKED_REASON = "OWASP Dependency-Check superó el umbral permitido (CVSS >= ${env.ODC_FAIL_CVSS}.0 / Críticas o Altas)"
                        sh 'node scripts/jenkins/generate-security-report.js'
                        publishHTML([
                            allowMissing: true,
                            alwaysLinkToLastBuild: true,
                            keepAll: true,
                            reportDir: 'odc-reports',
                            reportFiles: 'informe-owasp-mitre.html',
                            reportName: 'OWASP-MITRE-Report'
                        ])
                        throw err
                    }

                    if (currentBuild.result == 'FAILURE') {
                        env.GATE_BLOCKED_REASON = env.GATE_BLOCKED_REASON ?: 'Fallo en análisis de dependencias OWASP Dependency-Check'
                        sh 'node scripts/jenkins/generate-security-report.js'
                        error("Pipeline bloqueado en análisis de seguridad: ${env.GATE_BLOCKED_REASON}")
                    }
                }
            }
        }

        stage('5. Aprobación por Correo para Promover a QA y AWS') {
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
                        message: "¿Aprobar el commit ${env.COMMIT_SHORT} (${env.COMMIT_MSG}) para promoverlo a la rama QA y desplegar en AWS?",
                        ok: 'Aprobar y Desplegar',
                        submitterParameter: 'APROBADOR',
                        parameters: [
                            string(
                                name: 'COMENTARIO_QA',
                                defaultValue: 'Aprobado tras revisión de commit, pruebas ASVS 5.0 y reporte SAST/OWASP/MITRE',
                                description: 'Comentario opcional que quedará registrado en Git, en el informe y en el correo de éxito'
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

                    env.APPROVED_AT = sh(script: "date -u +'%Y-%m-%d %H:%M:%S UTC'", returnStdout: true).trim()

                    // Regenerar informe HTML + adjunto + correos con el usuario aprobador y timestamp reales
                    sh 'node scripts/jenkins/generate-security-report.js'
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
                        git rm -rf --ignore-unmatch frontend backend database infra scripts/deploy.sh
                        git checkout origin/desarrollo -- frontend backend database infra scripts/deploy.sh docker-compose.rds.yml .env.example .gitignore README.md

                        if ! git diff --cached --quiet; then
                            git commit -m "chore(jenkins-qa): aprobado commit ${COMMIT_SHORT} (${COMMIT_FULL}) por ${APROBADOR} - ${COMENTARIO_QA}"
                            git -c credential.helper="$AUTH_HELPER" push origin qa
                            echo "Cambios promovidos exitosamente a la rama qa."
                        else
                            echo "La rama qa ya contiene exactamente los últimos cambios de desarrollo."
                        fi
                    '''
                }
            }
        }

        stage('7. Despliegue Remoto por SSH y Verificación de Versión') {
            when {
                expression { return params.EJECUTAR_DESPLIEGUE_AWS == true }
            }
            steps {
                script {
                    def targetHosts     = (params.DEPLOY_HOSTS ?: env.DEPLOY_HOSTS ?: '').trim()
                    def targetPublicUrl = (params.PUBLIC_APP_URL ?: env.PUBLIC_APP_URL ?: '').trim()
                    def targetAlbUrl    = (env.ALB_HEALTH_URL ?: '').trim()
                    try {
                        def runDeployScript = {
                            withEnv([
                                "DEPLOY_HOSTS=${targetHosts}",
                                "PUBLIC_APP_URL=${targetPublicUrl}",
                                "ALB_HEALTH_URL=${targetAlbUrl}"
                            ]) {
                                sh '''
                                    set -e
                                    chmod +x scripts/deploy.sh
                                    ./scripts/deploy.sh qa "${COMMIT_SHORT}"
                                '''
                            }
                        }

                        // Acepta credencial SSH Username with private key o Secret file (.pem), sin requerir AWS CLI
                        def usedSshCred = false
                        try {
                            withCredentials([sshUserPrivateKey(credentialsId: 'aws-ec2-ssh-key', keyFileVariable: 'SSH_KEY_FILE', usernameVariable: 'DEPLOY_USER')]) {
                                usedSshCred = true
                                runDeployScript()
                            }
                        } catch (hudson.AbortException credErr) {
                            if (usedSshCred) {
                                throw credErr
                            }
                            withCredentials([file(credentialsId: 'aws-ec2-ssh-key', variable: 'SSH_KEY_FILE')]) {
                                runDeployScript()
                            }
                        }

                        env.DEPLOY_TARGET_SUMMARY = "Desplegado por SSH y verificado | Versión=${env.COMMIT_SHORT}" +
                            (targetPublicUrl ? " | Cloudflare=${targetPublicUrl}" : '')
                    } catch (err) {
                        env.GATE_BLOCKED_REASON = "Fallo en script scripts/deploy.sh al desplegar/verificar versión ${env.COMMIT_SHORT}"
                        env.DEPLOY_TARGET_SUMMARY = "ERROR en despliegue (${env.COMMIT_SHORT})"
                        throw err
                    } finally {
                        sh 'node scripts/jenkins/generate-security-report.js'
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
        }
    }

    post {
        success {
            script {
                def bodyHtml = fileExists('odc-reports/email-approved.html')
                    ? readFile(file: 'odc-reports/email-approved.html', encoding: 'UTF-8')
                    : "<p>Commit ${env.COMMIT_SHORT} (${env.COMMIT_FULL}) aprobado por ${env.APROBADOR} y promovido a QA/AWS.</p>"
                emailext(
                    to: "${env.APPROVER_EMAIL}",
                    subject: "[APROBADO -> QA/AWS] Commit ${env.COMMIT_SHORT} | Aprobó: ${env.APROBADOR}",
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
                    : "<p>Commit ${env.COMMIT_SHORT} rechazado o cancelado. NO pasó a QA ni AWS.</p>"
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
                if (fileExists('scripts/jenkins/generate-security-report.js')) {
                    sh 'node scripts/jenkins/generate-security-report.js || true'
                }
                def bodyHtml = fileExists('odc-reports/email-failed.html')
                    ? readFile(file: 'odc-reports/email-failed.html', encoding: 'UTF-8')
                    : "<p>Commit ${env.COMMIT_SHORT} bloqueado: ${env.GATE_BLOCKED_REASON}</p>"
                emailext(
                    to: "${env.APPROVER_EMAIL}",
                    subject: "[BLOQUEADO] Commit ${env.COMMIT_SHORT} detenido antes de QA/AWS",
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
