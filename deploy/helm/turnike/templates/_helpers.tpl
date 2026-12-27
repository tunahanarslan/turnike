{{- define "turnike.selector" -}}
app.kubernetes.io/name: turnike
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "turnike.labels" -}}
{{ include "turnike.selector" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}
