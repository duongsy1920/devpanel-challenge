{{/* vim: set filetype=mustache: */}}
{{/*
Helpers for the hindsight chart. Names, labels and the service account follow DevPanel's
basic-hpa chart; component labels, database settings and validation are specific to Hindsight.
*/}}

{{/*
Expand the name of the chart.
*/}}
{{- define "hindsight.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
Create a default fully qualified app name.
We truncate at 63 chars because some Kubernetes name fields are limited to this (by the DNS naming spec).
If release name contains chart name it will be used as a full name: release "hindsight2" gives
hindsight2-api, hindsight2-pg, ... (the names test-hindsight.ps1 expects).
*/}}
{{- define "hindsight.fullname" -}}
{{- if .Values.fullnameOverride -}}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- $name := default .Chart.Name .Values.nameOverride -}}
{{- if contains $name .Release.Name -}}
{{- .Release.Name | trunc 63 | trimSuffix "-" -}}
{{- else -}}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
Create chart name and version as used by the chart label.
*/}}
{{- define "hindsight.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
Common labels
*/}}
{{- define "hindsight.labels" -}}
helm.sh/chart: {{ include "hindsight.chart" . }}
{{ include "hindsight.selectorLabels" . }}
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- with .Values.additionalLabels }}
{{ toYaml . }}
{{- end }}
{{- end -}}

{{/*
Selector labels
*/}}
{{- define "hindsight.selectorLabels" -}}
app.kubernetes.io/name: {{ include "hindsight.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}

{{/*
Component labels and selector labels. Call with (dict "root" $ "component" "api").
Components: api, control-plane, postgresql. Every pod of the release carries name + instance +
component, never app.kubernetes.io/name=hindsight-pg, which the live "hindsight" release's
NetworkPolicy selects (INVARIANTS I18).
*/}}
{{- define "hindsight.componentLabels" -}}
{{ include "hindsight.labels" .root }}
app.kubernetes.io/component: {{ .component }}
{{- end -}}

{{- define "hindsight.componentSelectorLabels" -}}
{{ include "hindsight.selectorLabels" .root }}
app.kubernetes.io/component: {{ .component }}
{{- end -}}

{{/*
Pod labels: selector labels plus podAdditionalLabels (the schema refuses app.kubernetes.io/* there).
Call with (dict "root" $ "component" "api").
*/}}
{{- define "hindsight.podLabels" -}}
{{ include "hindsight.componentSelectorLabels" . }}
{{- with .root.Values.podAdditionalLabels }}
{{ toYaml . }}
{{- end }}
{{- end -}}

{{/*
Create the name of the service account to use
*/}}
{{- define "hindsight.serviceAccountName" -}}
{{- if .Values.serviceAccount.create -}}
    {{ default (include "hindsight.fullname" .) .Values.serviceAccount.name }}
{{- else -}}
    {{ default "default" .Values.serviceAccount.name }}
{{- end -}}
{{- end -}}

{{/*
Object names per component.
*/}}
{{- define "hindsight.api.fullname" -}}
{{- printf "%s-api" (include "hindsight.fullname" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "hindsight.controlPlane.fullname" -}}
{{- printf "%s-control-plane" (include "hindsight.fullname" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "hindsight.postgresql.fullname" -}}
{{- printf "%s-pg" (include "hindsight.fullname" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{- define "hindsight.tlsSecretName" -}}
{{- default (printf "%s-tls" (include "hindsight.fullname" .)) .Values.ingress.tlsSecretName -}}
{{- end -}}

{{/*
The existing Secret with the LLM key (and, in-cluster, the database password).
*/}}
{{- define "hindsight.secretName" -}}
{{- required "secrets.existingSecret is required: the name of an existing Secret holding the LLM API key (and the database password). Nothing secret goes in values (INVARIANTS I16)." .Values.secrets.existingSecret -}}
{{- end -}}

{{/*
Database connection, whichever mode is on.
*/}}
{{- define "hindsight.db.host" -}}
{{- if .Values.postgresql.enabled -}}
{{- include "hindsight.postgresql.fullname" . -}}
{{- else -}}
{{- .Values.externalDatabase.host -}}
{{- end -}}
{{- end -}}

{{- define "hindsight.db.port" -}}
{{- if .Values.postgresql.enabled -}}
{{- .Values.postgresql.port | int -}}
{{- else -}}
{{- .Values.externalDatabase.port | int -}}
{{- end -}}
{{- end -}}

{{- define "hindsight.db.name" -}}
{{- if .Values.postgresql.enabled -}}
{{- .Values.postgresql.database -}}
{{- else -}}
{{- .Values.externalDatabase.database -}}
{{- end -}}
{{- end -}}

{{- define "hindsight.db.user" -}}
{{- if .Values.postgresql.enabled -}}
{{- .Values.postgresql.user -}}
{{- else -}}
{{- .Values.externalDatabase.user -}}
{{- end -}}
{{- end -}}

{{- define "hindsight.db.secretName" -}}
{{- if .Values.postgresql.enabled -}}
{{- include "hindsight.secretName" . -}}
{{- else -}}
{{- default (include "hindsight.secretName" .) .Values.externalDatabase.existingSecret -}}
{{- end -}}
{{- end -}}

{{- define "hindsight.db.passwordKey" -}}
{{- if .Values.postgresql.enabled -}}
{{- .Values.postgresql.passwordKey -}}
{{- else -}}
{{- .Values.externalDatabase.passwordKey -}}
{{- end -}}
{{- end -}}

{{/*
Database URL for HINDSIGHT_API_DATABASE_URL, the only database setting Hindsight reads.
The password is the $(POSTGRES_PASSWORD) env var (secretKeyRef, defined before this one), expanded
by Kubernetes without URL-encoding: the password must be URL-safe (create-secrets.ps1 generates
[A-Za-z0-9]). Never a literal password here (INVARIANTS I16, render check R4).
*/}}
{{- define "hindsight.databaseUrl" -}}
{{- $url := printf "postgresql://%s:$(POSTGRES_PASSWORD)@%s:%s/%s" (include "hindsight.db.user" .) (include "hindsight.db.host" .) (include "hindsight.db.port" .) (include "hindsight.db.name" .) -}}
{{- if and (not .Values.postgresql.enabled) .Values.externalDatabase.sslMode -}}
{{- $url = printf "%s?sslmode=%s" $url .Values.externalDatabase.sslMode -}}
{{- end -}}
{{- $url -}}
{{- end -}}

{{/*
Settings each install must give, checked once by the api Deployment (always rendered).
*/}}
{{- define "hindsight.validate" -}}
{{- $_ := include "hindsight.secretName" . -}}
{{- if and .Values.postgresql.enabled .Values.externalDatabase.host -}}
{{- fail "Choose one database: postgresql.enabled=true (in-cluster) or externalDatabase.host (managed), not both." -}}
{{- end -}}
{{- if and (not .Values.postgresql.enabled) (not .Values.externalDatabase.host) -}}
{{- fail "No database: set postgresql.enabled=true for the in-cluster PostgreSQL, or externalDatabase.host for a managed one (see README: External database)." -}}
{{- end -}}
{{- if and .Values.ingress.enabled (not .Values.ingress.host) -}}
{{- fail "ingress.host is required when ingress.enabled is true (e.g. hindsight02.devpanel.app)." -}}
{{- end -}}
{{- end -}}
