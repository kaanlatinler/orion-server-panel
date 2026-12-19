package hosting

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"orion/agent/internal/execx"
)

// MySQL yönetimi. Agent, MySQL'e root olarak Unix socket üzerinden (auth_socket) veya
// MySQLDefaultsFile ile bağlanır. Kullanıcıdan gelen tanımlayıcılar katı desenlerle doğrulanır,
// parolalar SQL dizgesi olarak kaçışlanır; SQL komutları shell'e değil mysql istemcisinin stdin'ine verilir.

var (
	dbNameRe   = regexp.MustCompile(`^[A-Za-z0-9_]{1,64}$`)
	dbUserRe   = regexp.MustCompile(`^[A-Za-z0-9_]{1,32}$`)
	dbHostRe   = regexp.MustCompile(`^(localhost|127\.0\.0\.1|::1|%|[0-9]{1,3}(\.([0-9]{1,3}|%)){0,3}(\.%)?)$`)
	charsetRe  = regexp.MustCompile(`^[a-z0-9_]{1,32}$`)
	collateRe  = regexp.MustCompile(`^[a-z0-9_]{1,64}$`)
	systemDBs  = map[string]bool{"mysql": true, "sys": true, "information_schema": true, "performance_schema": true}
	systemUser = map[string]bool{"root": true, "debian-sys-maint": true, "mysql.sys": true, "mysql.session": true, "mysql.infoschema": true}
)

// DBInfo, veritabanı özetidir.
type DBInfo struct {
	Name      string `json:"name"`
	SizeBytes int64  `json:"sizeBytes"`
	Tables    int    `json:"tables"`
	Protected bool   `json:"protected"`
}

// DBUserInfo, MySQL kullanıcısıdır.
type DBUserInfo struct {
	User      string `json:"user"`
	Host      string `json:"host"`
	Protected bool   `json:"protected"`
}

// DBGrantInfo, kullanıcının veritabanı yetkisidir.
type DBGrantInfo struct {
	User       string   `json:"user"`
	Host       string   `json:"host"`
	Database   string   `json:"database"`
	Privileges []string `json:"privileges"`
}

// DBOverview, db.list sonucudur.
type DBOverview struct {
	Version   string        `json:"version"`
	Databases []DBInfo      `json:"databases"`
	Users     []DBUserInfo  `json:"users"`
	Grants    []DBGrantInfo `json:"grants"`
}

func (m *Manager) dbProtected(name string) bool {
	if systemDBs[strings.ToLower(name)] {
		return true
	}
	for _, p := range m.Cfg.MySQLProtectedDatabases {
		if p == name {
			return true
		}
	}
	return false
}

func (m *Manager) userProtected(user string) bool {
	if systemUser[user] || strings.HasPrefix(user, "mysql.") || strings.HasPrefix(user, "orion_tmp_") {
		return true
	}
	for _, p := range m.Cfg.MySQLProtectedUsers {
		if p == user {
			return true
		}
	}
	return false
}

func (m *Manager) checkDB(name string, write bool) error {
	if !dbNameRe.MatchString(name) {
		return opErr("veritabanı adı yalnızca harf, rakam ve _ içerebilir (en fazla 64 karakter)")
	}
	if write && m.dbProtected(name) {
		return opErr("%s sistem veya panel veritabanıdır; değiştirilemez", name)
	}
	return nil
}

func (m *Manager) checkUser(user, host string) error {
	if !dbUserRe.MatchString(user) {
		return opErr("kullanıcı adı yalnızca harf, rakam ve _ içerebilir (en fazla 32 karakter)")
	}
	if !dbHostRe.MatchString(host) {
		return opErr("geçersiz bağlantı adresi (host): %q", host)
	}
	if m.userProtected(user) {
		return opErr("%s sistem veya panel kullanıcısıdır; değiştirilemez", user)
	}
	return nil
}

// checkPassword, MySQL parolasını doğrular: 8-128 karakter, yazdırılabilir ASCII.
func checkPassword(p string) error {
	if len(p) < 8 || len(p) > 128 {
		return opErr("parola 8-128 karakter olmalı")
	}
	for _, r := range p {
		if r < 0x21 || r > 0x7e {
			return opErr("parola yalnızca boşluksuz, yazdırılabilir ASCII karakterler içerebilir")
		}
	}
	return nil
}

// sqlString, değeri tek tırnaklı SQL dizgesine çevirir (NO_BACKSLASH_ESCAPES kapalı varsayımıyla
// ters bölü ve tırnak kaçışlanır; denetim karakterleri checkPassword ile zaten reddedilir).
func sqlString(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `'`, `\'`)
	return "'" + s + "'"
}

func ident(s string) string { return "`" + s + "`" }

func account(user, host string) string { return sqlString(user) + "@" + sqlString(host) }

// mysqlArgs, istemci bağlantı argümanlarıdır.
func (m *Manager) mysqlArgs(extra ...string) []string {
	args := []string{}
	if m.Cfg.MySQLDefaultsFile != "" {
		args = append(args, "--defaults-extra-file="+m.Cfg.MySQLDefaultsFile)
	}
	return append(args, extra...)
}

// sql, SQL komutlarını root olarak çalıştırır ve sekmeyle ayrılmış satırları döndürür.
func (m *Manager) sql(ctx context.Context, stmt string) ([][]string, error) {
	res, err := execx.RunIO(ctx, 60*time.Second, strings.NewReader("SET SESSION sql_mode = REPLACE(@@sql_mode, 'NO_BACKSLASH_ESCAPES', '');\n"+stmt+"\n"), nil,
		"mysql", m.mysqlArgs("--batch", "--skip-column-names", "--default-character-set=utf8mb4")...)
	if err != nil {
		return nil, opErr("MySQL istemcisi çalıştırılamadı: %v", err)
	}
	if res.ExitCode != 0 {
		return nil, opErr("%s", mysqlError(res.Stderr))
	}
	var rows [][]string
	sc := bufio.NewScanner(strings.NewReader(res.Stdout))
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		if sc.Text() == "" {
			continue
		}
		rows = append(rows, strings.Split(sc.Text(), "\t"))
	}
	return rows, nil
}

// mysqlError, MySQL istemci hatasını sadeleştirir.
func mysqlError(stderr string) string {
	s := strings.TrimSpace(stderr)
	lines := []string{}
	for _, l := range strings.Split(s, "\n") {
		if strings.Contains(l, "Using a password on the command line") || strings.TrimSpace(l) == "" {
			continue
		}
		lines = append(lines, l)
	}
	s = strings.Join(lines, " ")
	switch {
	case strings.Contains(s, "Can't connect to local MySQL server"), strings.Contains(s, "Can't connect to local server"):
		return "MySQL sunucusuna bağlanılamadı. MySQL servisi çalışıyor mu?"
	case strings.Contains(s, "Access denied for user 'root'"):
		return "MySQL root erişimi reddedildi. Agent yapılandırmasında mysqlDefaultsFile ayarlayın."
	case strings.Contains(s, "database exists"):
		return "bu adda bir veritabanı zaten var"
	case strings.Contains(s, "Operation CREATE USER failed"):
		return "bu kullanıcı zaten var"
	case strings.Contains(s, "Operation DROP USER failed"):
		return "kullanıcı bulunamadı"
	case strings.Contains(s, "database doesn't exist"), strings.Contains(s, "Unknown database"):
		return "veritabanı bulunamadı"
	}
	if s == "" {
		return "MySQL komutu başarısız oldu"
	}
	return "MySQL: " + strings.TrimPrefix(s, "ERROR ")
}

// DBList, veritabanlarını, kullanıcıları ve yetkileri listeler.
func (m *Manager) DBList(ctx context.Context) (DBOverview, error) {
	rows, err := m.sql(ctx, `SELECT VERSION();
SELECT '#DB', s.SCHEMA_NAME, COALESCE(SUM(t.DATA_LENGTH + t.INDEX_LENGTH), 0), COUNT(t.TABLE_NAME) FROM information_schema.SCHEMATA s LEFT JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = s.SCHEMA_NAME GROUP BY s.SCHEMA_NAME ORDER BY s.SCHEMA_NAME;
SELECT '#U', User, Host FROM mysql.user ORDER BY User, Host;
SELECT '#G', GRANTEE, TABLE_SCHEMA, PRIVILEGE_TYPE FROM information_schema.SCHEMA_PRIVILEGES ORDER BY GRANTEE, TABLE_SCHEMA;`)
	if err != nil {
		return DBOverview{}, err
	}
	out := DBOverview{Databases: []DBInfo{}, Users: []DBUserInfo{}, Grants: []DBGrantInfo{}}
	grants := map[string]*DBGrantInfo{}
	var order []string
	for _, r := range rows {
		switch {
		case len(r) == 1 && out.Version == "":
			out.Version = r[0]
		case r[0] == "#DB" && len(r) == 4:
			size, _ := strconv.ParseInt(r[2], 10, 64)
			n, _ := strconv.Atoi(r[3])
			out.Databases = append(out.Databases, DBInfo{Name: r[1], SizeBytes: size, Tables: n, Protected: m.dbProtected(r[1])})
		case r[0] == "#U" && len(r) == 3:
			out.Users = append(out.Users, DBUserInfo{User: r[1], Host: r[2], Protected: m.userProtected(r[1])})
		case r[0] == "#G" && len(r) == 4:
			user, host, ok := parseGrantee(r[1])
			if !ok {
				continue
			}
			db := strings.ReplaceAll(r[2], `\_`, "_")
			key := user + "@" + host + "/" + db
			g := grants[key]
			if g == nil {
				g = &DBGrantInfo{User: user, Host: host, Database: db}
				grants[key] = g
				order = append(order, key)
			}
			g.Privileges = append(g.Privileges, r[3])
		}
	}
	for _, k := range order {
		out.Grants = append(out.Grants, *grants[k])
	}
	return out, nil
}

// parseGrantee, "'kullanici'@'host'" biçimini ayrıştırır.
func parseGrantee(s string) (string, string, bool) {
	i := strings.Index(s, "'@'")
	if !strings.HasPrefix(s, "'") || !strings.HasSuffix(s, "'") || i < 0 {
		return "", "", false
	}
	return s[1:i], s[i+3 : len(s)-1], true
}

// DBCreate, veritabanı oluşturur.
func (m *Manager) DBCreate(ctx context.Context, name, charset, collation string) error {
	if err := m.checkDB(name, true); err != nil {
		return err
	}
	if charset == "" {
		charset = "utf8mb4"
	}
	if collation == "" {
		collation = "utf8mb4_unicode_ci"
	}
	if !charsetRe.MatchString(charset) || !collateRe.MatchString(collation) || !strings.HasPrefix(collation, charset+"_") {
		return opErr("geçersiz karakter seti veya karşılaştırma (collation)")
	}
	_, err := m.sql(ctx, fmt.Sprintf("CREATE DATABASE %s CHARACTER SET %s COLLATE %s;", ident(name), charset, collation))
	return err
}

// DBDrop, veritabanını siler.
func (m *Manager) DBDrop(ctx context.Context, name string) error {
	if err := m.checkDB(name, true); err != nil {
		return err
	}
	_, err := m.sql(ctx, fmt.Sprintf("DROP DATABASE %s;", ident(name)))
	return err
}

// DBUserCreate, kullanıcı oluşturur.
func (m *Manager) DBUserCreate(ctx context.Context, user, host, password string) error {
	if err := m.checkUser(user, host); err != nil {
		return err
	}
	if err := checkPassword(password); err != nil {
		return err
	}
	_, err := m.sql(ctx, fmt.Sprintf("CREATE USER %s IDENTIFIED BY %s;", account(user, host), sqlString(password)))
	return err
}

// DBUserDrop, kullanıcıyı siler.
func (m *Manager) DBUserDrop(ctx context.Context, user, host string) error {
	if err := m.checkUser(user, host); err != nil {
		return err
	}
	_, err := m.sql(ctx, fmt.Sprintf("DROP USER %s;", account(user, host)))
	return err
}

// DBUserPassword, kullanıcı parolasını değiştirir.
func (m *Manager) DBUserPassword(ctx context.Context, user, host, password string) error {
	if err := m.checkUser(user, host); err != nil {
		return err
	}
	if err := checkPassword(password); err != nil {
		return err
	}
	_, err := m.sql(ctx, fmt.Sprintf("ALTER USER %s IDENTIFIED BY %s;", account(user, host), sqlString(password)))
	return err
}

var privilegeSets = map[string]string{
	"ALL":  "ALL PRIVILEGES",
	"READ": "SELECT, SHOW VIEW",
}

// DBGrant, kullanıcıya veritabanı yetkisi verir. Önceki yetkiler bu veritabanı için sıfırlanır.
func (m *Manager) DBGrant(ctx context.Context, user, host, db, level string) error {
	if err := m.checkUser(user, host); err != nil {
		return err
	}
	if err := m.checkDB(db, true); err != nil {
		return err
	}
	privs, ok := privilegeSets[level]
	if !ok {
		return opErr("geçersiz yetki düzeyi: %q", level)
	}
	acc := account(user, host)
	// Önce mevcut yetkiler kaldırılır (yoksa hata vermemesi için IF EXISTS ile).
	stmt := fmt.Sprintf("REVOKE IF EXISTS ALL PRIVILEGES ON %s.* FROM %s IGNORE UNKNOWN USER;\nGRANT %s ON %s.* TO %s;", ident(db), acc, privs, ident(db), acc)
	if _, err := m.sql(ctx, stmt); err != nil {
		// MySQL < 8.0.30 "REVOKE IF EXISTS" desteklemez: eski yoldan dene.
		if !strings.Contains(err.Error(), "syntax") {
			return err
		}
		_, _ = m.sql(ctx, fmt.Sprintf("REVOKE ALL PRIVILEGES ON %s.* FROM %s;", ident(db), acc))
		_, err = m.sql(ctx, fmt.Sprintf("GRANT %s ON %s.* TO %s;", privs, ident(db), acc))
		return err
	}
	return nil
}

// DBRevoke, kullanıcının veritabanı yetkilerini kaldırır.
func (m *Manager) DBRevoke(ctx context.Context, user, host, db string) error {
	if err := m.checkUser(user, host); err != nil {
		return err
	}
	if err := m.checkDB(db, true); err != nil {
		return err
	}
	_, err := m.sql(ctx, fmt.Sprintf("REVOKE ALL PRIVILEGES ON %s.* FROM %s;", ident(db), account(user, host)))
	return err
}

// tempFileForAPI, UploadDir içinde API kullanıcısına ait geçici dosya oluşturur.
func (m *Manager) tempFileForAPI(pattern string) (*os.File, error) {
	dir := m.Cfg.UploadDir
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, opErr("geçici dizin oluşturulamadı: %v", err)
	}
	f, err := os.CreateTemp(dir, pattern)
	if err != nil {
		return nil, opErr("geçici dosya oluşturulamadı: %v", err)
	}
	if st, err := os.Stat(dir); err == nil && os.Geteuid() == 0 {
		if uid, gid, ok := statOwner(st); ok {
			_ = f.Chown(uid, gid)
		}
	}
	_ = f.Chmod(0o600)
	return f, nil
}

// DBExport, veritabanını mysqldump ile SQL dosyasına aktarır ve dosya yolunu döndürür (API okuyup siler).
func (m *Manager) DBExport(ctx context.Context, name string) (map[string]any, error) {
	if err := m.checkDB(name, false); err != nil {
		return nil, err
	}
	if systemDBs[strings.ToLower(name)] {
		return nil, opErr("sistem veritabanları dışa aktarılamaz")
	}
	f, err := m.tempFileForAPI("sql-*")
	if err != nil {
		return nil, err
	}
	ok := false
	defer func() {
		f.Close()
		if !ok {
			_ = os.Remove(f.Name())
		}
	}()
	cw := &countWriter{w: f}
	res, err := execx.RunIO(ctx, 2*time.Hour, nil, cw, "mysqldump", m.mysqlArgs(
		"--single-transaction", "--quick", "--routines", "--triggers", "--events",
		"--default-character-set=utf8mb4", "--no-tablespaces", "--hex-blob", "--", name)...)
	if err != nil {
		return nil, opErr("mysqldump çalıştırılamadı: %v", err)
	}
	if res.ExitCode != 0 {
		return nil, opErr("dışa aktarma başarısız: %s", mysqlError(res.Stderr))
	}
	ok = true
	return map[string]any{"file": f.Name(), "size": cw.n, "name": fmt.Sprintf("%s-%s.sql", name, time.Now().Format("20060102-150405"))}, nil
}

// DBImport, SQL dosyasını içe aktarır. Dosya yalnızca hedef veritabanında yetkili, geçici bir MySQL
// kullanıcısıyla çalıştırılır; böylece SQL dosyası başka veritabanlarına veya kullanıcılara dokunamaz.
func (m *Manager) DBImport(ctx context.Context, name, source string) (map[string]any, error) {
	defer func() {
		if CleanUnder(m.Cfg.UploadDir, source) == nil {
			_ = os.Remove(source)
		}
	}()
	if err := m.checkDB(name, true); err != nil {
		return nil, err
	}
	if err := CleanUnder(m.Cfg.UploadDir, source); err != nil || source == m.Cfg.UploadDir {
		return nil, opErr("geçersiz kaynak dosya")
	}
	st, err := os.Lstat(source)
	if err != nil || !st.Mode().IsRegular() {
		return nil, opErr("yüklenen dosya bulunamadı")
	}
	src, err := os.OpenFile(source, os.O_RDONLY|syscallNoFollow, 0)
	if err != nil {
		return nil, opErr("yüklenen dosya açılamadı: %v", err)
	}
	defer src.Close()

	if err := m.importReader(ctx, name, src); err != nil {
		return nil, err
	}
	return map[string]any{"ok": true, "bytes": st.Size()}, nil
}

// importReader, SQL akışını yalnızca hedef veritabanında yetkili geçici bir kullanıcıyla çalıştırır.
func (m *Manager) importReader(ctx context.Context, name string, r io.Reader) error {
	rb := make([]byte, 9)
	_, _ = rand.Read(rb)
	tmpUser := "orion_tmp_" + hex.EncodeToString(rb)[:12]
	pb := make([]byte, 24)
	_, _ = rand.Read(pb)
	tmpPass := hex.EncodeToString(pb)
	acc := account(tmpUser, "localhost")
	if _, err := m.sql(ctx, fmt.Sprintf("CREATE USER %s IDENTIFIED BY %s;\nGRANT ALL PRIVILEGES ON %s.* TO %s;", acc, sqlString(tmpPass), ident(name), acc)); err != nil {
		return err
	}
	defer func() { _, _ = m.sql(context.Background(), fmt.Sprintf("DROP USER IF EXISTS %s;", acc)) }()

	cnf, err := os.CreateTemp("", "orion-mysql-*.cnf")
	if err != nil {
		return opErr("geçici yapılandırma oluşturulamadı: %v", err)
	}
	defer os.Remove(cnf.Name())
	_ = cnf.Chmod(0o600)
	fmt.Fprintf(cnf, "[client]\nuser=%s\npassword=%s\nhost=localhost\n", tmpUser, tmpPass)
	cnf.Close()

	res, err := execx.RunIO(ctx, 2*time.Hour, r, io.Discard, "mysql",
		"--defaults-file="+cnf.Name(), "--default-character-set=utf8mb4", "--binary-mode", "--", name)
	if err != nil {
		return opErr("içe aktarma çalıştırılamadı: %v", err)
	}
	if res.ExitCode != 0 {
		msg := mysqlError(res.Stderr)
		if strings.Contains(msg, "SUPER") || strings.Contains(msg, "SET_USER_ID") || strings.Contains(msg, "DEFINER") {
			msg += " (Dosyadaki DEFINER ifadeleri başka bir kullanıcıya ait olabilir; dökümü --skip-definer ile alın veya DEFINER satırlarını kaldırın.)"
		}
		if strings.Contains(msg, "Access denied") {
			msg += " (İçe aktarılan dosya yalnızca seçilen veritabanını değiştirebilir; USE veya CREATE DATABASE satırlarını kaldırın.)"
		}
		return opErr("içe aktarma başarısız: %s", msg)
	}
	return nil
}
