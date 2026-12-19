package hosting

import (
	"bytes"
	"path/filepath"
	"strings"
	"text/template"
)

// Marker, Orion tarafından üretilen yapılandırma dosyalarının ilk satırıdır.
const Marker = "# Orion Server Panel tarafından yönetilir. Elle yapılan değişiklikler üzerine yazılır."

type templateData struct {
	SiteSpec
	ServerNameList string
	AcmeRoot       string
	LogDir         string
	CertDir        string
	IPv6           bool
}

var siteTmpl = template.Must(template.New("site").Parse(Marker + `
# site: {{.Name}}

server {
    listen 80;
{{- if .IPv6}}
    listen [::]:80;
{{- end}}
    server_name {{.ServerNameList}};

    access_log {{.LogDir}}/access.log;
    error_log {{.LogDir}}/error.log warn;

    location ^~ /.well-known/acme-challenge/ {
        root {{.AcmeRoot}};
        default_type "text/plain";
        try_files $uri =404;
    }
{{- if and .SSL .ForceHTTPS}}

    location / {
        return 301 https://$host$request_uri;
    }
{{- else}}
{{template "body" .}}
{{- end}}
}
{{- if .SSL}}

server {
    listen 443 ssl http2;
{{- if .IPv6}}
    listen [::]:443 ssl http2;
{{- end}}
    server_name {{.ServerNameList}};

    ssl_certificate {{.CertDir}}/fullchain.pem;
    ssl_certificate_key {{.CertDir}}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers off;
    ssl_session_timeout 1d;
    ssl_session_tickets off;
{{- if .HSTS}}
    add_header Strict-Transport-Security "max-age=31536000" always;
{{- end}}

    access_log {{.LogDir}}/access.log;
    error_log {{.LogDir}}/error.log warn;

    location ^~ /.well-known/acme-challenge/ {
        root {{.AcmeRoot}};
        default_type "text/plain";
        try_files $uri =404;
    }
{{template "body" .}}
}
{{- end}}
{{define "body"}}
{{- if .Enabled}}
    root {{.DocumentRoot}};
    index index.html index.htm;
    charset utf-8;

    location / {
        try_files $uri $uri/ =404;
    }

    location ~ /\.(?!well-known) {
        deny all;
    }
{{- else}}
    # Site panelden devre dışı bırakıldı.
    location / {
        default_type text/plain;
        return 503 "Bu site gecici olarak devre disi.\n";
    }
{{- end}}
{{- end}}
`))

// RenderNginx, doğrulanmış bir site tanımından Nginx yapılandırması üretir.
// Çağırmadan önce spec.Validate çağrılmalıdır; burada değerler yalnızca güvenli karakterler içerir.
func RenderNginx(spec SiteSpec, acmeRoot, letsEncryptDir string, ipv6 bool) (string, error) {
	data := templateData{
		SiteSpec:       spec,
		ServerNameList: strings.Join(spec.ServerNames, " "),
		AcmeRoot:       acmeRoot,
		LogDir:         filepath.Join(spec.RootPath, "logs"),
		CertDir:        filepath.Join(letsEncryptDir, "live", spec.Name),
		IPv6:           ipv6,
	}
	var buf bytes.Buffer
	if err := siteTmpl.Execute(&buf, data); err != nil {
		return "", err
	}
	return buf.String(), nil
}
