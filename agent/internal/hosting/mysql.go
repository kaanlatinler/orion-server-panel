package hosting

import (
	"bufio"
	"compress/gzip"
	"context"
	"crypto/rand"
	"crypto/sha256"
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
	systemUser = map[string]bool{"root": true, "debian-sys-maint": true, "mysql": true, "mariadb.sys": true, "mysql.sys": true, "mysql.session": true, "mysql.infoschema": true}
	// Panel dışında oluşturulmuş hesaplarda görülebilen bağlantı adresleri.
	anyHostRe = regexp.MustCompile(`^[A-Za-z0-9._%:/-]{1,255}$`)
)

// validExistingName, panel dışında oluşturulmuş veritabanı/kullanıcı adlarını kabul eder
// ("shop-db" gibi). Değerler her zaman kaçışlanarak SQL'e girer; burada yalnızca denetim
// karakterleri, yol ayırıcılar ve seçenek sanılabilecek ("-" ile başlayan) adlar reddedilir.
func validExistingName(n string, max int) bool {
	if n == "" || len(n) > max || n[0] == '-' || strings.ContainsAny(n, "/\\") || strings.TrimSpace(n) != n {
		return false
	}
	for _, r := range n {
		if r < 0x20 || r == 0x7f || r == 0xfffd {
			return false
		}
	}
	return true
}

// DBInfo, veritabanı özetidir.
type DBInfo struct {
	Name      string `json:"name"`
	SizeBytes int64  `json:"sizeBytes"`
	Tables    int    `json:"tables"`
	Protected bool   `json:"protected"`
	Charset   string `json:"charset"`
	Collation string `json:"collation"`
	// Owner yalnızca PostgreSQL'de doludur.
	Owner string `json:"owner,omitempty"`
}

// DBUserInfo, MySQL kullanıcısıdır.
type DBUserInfo struct {
	User      string `json:"user"`
	Host      string `json:"host"`
	Protected bool   `json:"protected"`
	// Superuser: tüm veritabanlarında tam yetkili (PostgreSQL superuser veya MySQL genel yetki).
	Superuser bool `json:"superuser"`
	// Locked: hesap kilitli veya parola ile giriş kapalı.
	Locked bool `json:"locked"`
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
	Engine  string `json:"engine"`
	Flavor  string `json:"flavor"`
	Version string `json:"version"`
	// Bağlantı bilgileri (parola içermez).
	Port      int           `json:"port"`
	Socket    string        `json:"socket"`
	Listen    string        `json:"listen"`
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
	if !validExistingName(name, 64) {
		return opErr("geçersiz veritabanı adı: %q", name)
	}
	if write && m.dbProtected(name) {
		return opErr("%s sistem veya panel veritabanıdır; değiştirilemez", name)
	}
	return nil
}

func (m *Manager) checkUser(user, host string) error {
	if !validExistingName(user, 80) {
		return opErr("geçersiz kullanıcı adı: %q", user)
	}
	if !anyHostRe.MatchString(host) {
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

func ident(s string) string { return "`" + strings.ReplaceAll(s, "`", "``") + "`" }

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
SHOW VARIABLES WHERE Variable_name IN ('port','socket','bind_address','version_comment');
SELECT '#DB', s.SCHEMA_NAME, COALESCE(SUM(t.DATA_LENGTH + t.INDEX_LENGTH), 0), COUNT(t.TABLE_NAME), s.DEFAULT_CHARACTER_SET_NAME, s.DEFAULT_COLLATION_NAME FROM information_schema.SCHEMATA s LEFT JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = s.SCHEMA_NAME GROUP BY s.SCHEMA_NAME, s.DEFAULT_CHARACTER_SET_NAME, s.DEFAULT_COLLATION_NAME ORDER BY s.SCHEMA_NAME;
SELECT '#U', User, Host FROM mysql.user ORDER BY User, Host;
SELECT '#G', GRANTEE, TABLE_SCHEMA, PRIVILEGE_TYPE FROM information_schema.SCHEMA_PRIVILEGES ORDER BY GRANTEE, TABLE_SCHEMA;
SELECT '#G', GRANTEE, '*', PRIVILEGE_TYPE FROM information_schema.USER_PRIVILEGES WHERE PRIVILEGE_TYPE <> 'USAGE' ORDER BY GRANTEE;`)
	if err != nil {
		return DBOverview{}, err
	}
	out := DBOverview{Engine: "mysql", Flavor: "MySQL", Databases: []DBInfo{}, Users: []DBUserInfo{}, Grants: []DBGrantInfo{}}
	grants := map[string]*DBGrantInfo{}
	var order []string
	for _, r := range rows {
		switch {
		case len(r) == 1 && out.Version == "":
			out.Version = r[0]
			if strings.Contains(strings.ToLower(r[0]), "mariadb") {
				out.Flavor = "MariaDB"
			}
		case len(r) == 2 && r[0] == "port":
			out.Port, _ = strconv.Atoi(r[1])
		case len(r) == 2 && r[0] == "socket":
			out.Socket = r[1]
		case len(r) == 2 && r[0] == "bind_address":
			out.Listen = r[1]
		case r[0] == "#DB" && len(r) == 6:
			size, _ := strconv.ParseInt(r[2], 10, 64)
			n, _ := strconv.Atoi(r[3])
			out.Databases = append(out.Databases, DBInfo{Name: r[1], SizeBytes: size, Tables: n, Protected: m.dbProtected(r[1]), Charset: r[4], Collation: r[5]})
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
		g := *grants[k]
		out.Grants = append(out.Grants, g)
		if g.Database == "*" {
			for i := range out.Users {
				if out.Users[i].User == g.User && out.Users[i].Host == g.Host && contains(g.Privileges, "SELECT") && contains(g.Privileges, "INSERT") {
					out.Users[i].Superuser = true
				}
			}
		}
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
	if !dbNameRe.MatchString(name) {
		return opErr("veritabanı adı yalnızca harf, rakam ve _ içerebilir (en fazla 64 karakter)")
	}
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

// DBAlter, varsayılan karakter setini değiştirir. Mevcut tablolar ve veriler değişmez.
func (m *Manager) DBAlter(ctx context.Context, name, charset, collation string) error {
	if err := m.checkDB(name, true); err != nil {
		return err
	}
	if !charsetRe.MatchString(charset) || !collateRe.MatchString(collation) || !strings.HasPrefix(collation, charset+"_") {
		return opErr("geçersiz karakter seti veya karşılaştırma (collation)")
	}
	_, err := m.sql(ctx, fmt.Sprintf("ALTER DATABASE %s CHARACTER SET %s COLLATE %s;", ident(name), charset, collation))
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
	if !dbUserRe.MatchString(user) {
		return opErr("kullanıcı adı yalnızca harf, rakam ve _ içerebilir (en fazla 32 karakter)")
	}
	if !dbHostRe.MatchString(host) {
		return opErr("geçersiz bağlantı adresi (host): %q", host)
	}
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
	if err := m.revokeDB(ctx, acc, db); err != nil {
		return err
	}
	_, err := m.sql(ctx, fmt.Sprintf("GRANT %s ON %s.* TO %s;", privs, ident(db), acc))
	return err
}

// revokeDB, kullanıcının veritabanındaki yetkilerini kaldırır. Elle verilmiş yetkilerde "_"
// kaçışlı ("a\\_b") yazılmış olabileceğinden iki yazım da denenir; olmayan yetki hata sayılmaz.
func (m *Manager) revokeDB(ctx context.Context, acc, db string) error {
	forms := []string{db}
	if esc := strings.ReplaceAll(strings.ReplaceAll(db, "_", `\_`), "%", `\%`); esc != db {
		forms = append(forms, esc)
	}
	for _, f := range forms {
		if _, err := m.sql(ctx, fmt.Sprintf("REVOKE ALL PRIVILEGES, GRANT OPTION ON %s.* FROM %s;", ident(f), acc)); err != nil && !strings.Contains(err.Error(), "no such grant") {
			// MySQL "ALL PRIVILEGES, GRANT OPTION" yazımını yalnızca genel düzeyde kabul eder.
			if _, err := m.sql(ctx, fmt.Sprintf("REVOKE ALL PRIVILEGES ON %s.* FROM %s;", ident(f), acc)); err != nil && !strings.Contains(err.Error(), "no such grant") {
				return err
			}
		}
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
	return m.revokeDB(ctx, account(user, host), db)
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

// dumpDB, veritabanını SQL olarak w'ye yazar.
func (m *Manager) dumpDB(ctx context.Context, engine, name string, w io.Writer) error {
	if engine == "postgres" {
		return m.pgDump(ctx, name, w)
	}
	res, err := execx.RunIO(ctx, 6*time.Hour, nil, w, "mysqldump", m.mysqlArgs(
		"--single-transaction", "--quick", "--routines", "--triggers", "--events",
		"--default-character-set=utf8mb4", "--no-tablespaces", "--hex-blob", "--", name)...)
	if err != nil {
		return opErr("mysqldump çalıştırılamadı: %v", err)
	}
	if res.ExitCode != 0 {
		return opErr("veritabanı dökümü alınamadı: %s", mysqlError(res.Stderr))
	}
	return nil
}

// maybeGzip, içerik gzip ise açarak okur (".sql.gz" dosyaları).
func maybeGzip(r io.Reader) (io.Reader, error) {
	br := bufio.NewReader(r)
	if b, _ := br.Peek(2); len(b) == 2 && b[0] == 0x1f && b[1] == 0x8b {
		gz, err := gzip.NewReader(br)
		if err != nil {
			return nil, opErr("gzip dosyası bozuk: %v", err)
		}
		return gz, nil
	}
	return br, nil
}

// DBExport, veritabanını mysqldump ile SQL dosyasına aktarır ve dosya yolunu döndürür (API okuyup siler).
func (m *Manager) DBExport(ctx context.Context, engine, name string) (map[string]any, error) {
	if err := m.checkEngineDB(engine, name, false); err != nil {
		return nil, err
	}
	if engine != "postgres" && systemDBs[strings.ToLower(name)] {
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
	if err := m.dumpDB(ctx, engine, name, cw); err != nil {
		return nil, err
	}
	ok = true
	return map[string]any{"file": f.Name(), "size": cw.n, "name": fmt.Sprintf("%s-%s.sql", name, time.Now().Format("20060102-150405"))}, nil
}

// DBImport, SQL dosyasını içe aktarır. Dosya yalnızca hedef veritabanında yetkili, geçici bir MySQL
// kullanıcısıyla çalıştırılır; böylece SQL dosyası başka veritabanlarına veya kullanıcılara dokunamaz.
func (m *Manager) DBImport(ctx context.Context, engine, name, source string) (map[string]any, error) {
	defer func() {
		if CleanUnder(m.Cfg.UploadDir, source) == nil {
			_ = os.Remove(source)
		}
	}()
	if err := m.checkEngineDB(engine, name, true); err != nil {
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

	r, err := maybeGzip(src)
	if err != nil {
		return nil, err
	}
	if engine == "postgres" {
		err = m.pgImport(ctx, name, r)
	} else {
		err = m.importReader(ctx, name, r)
	}
	if err != nil {
		return nil, err
	}
	return map[string]any{"ok": true, "bytes": st.Size()}, nil
}

// releaseImportUser, içe aktarmada kullanılan geçici hesabı siler. Dosya görünüm, tetikleyici, rutin
// veya zamanlanmış görev içeriyorsa bunların sahibi (DEFINER) bu hesaptır; silinirse çalışmazlar.
// O durumda hesap kilitlenir: kimse oturum açamaz, yetkisi de yalnızca o veritabanıyla sınırlıdır.
func (m *Manager) releaseImportUser(user, acc string) {
	ctx := context.Background()
	def := sqlString(user + "@localhost")
	rows, err := m.sql(ctx, "SELECT (SELECT COUNT(*) FROM information_schema.VIEWS WHERE DEFINER="+def+")"+
		"+(SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE DEFINER="+def+")"+
		"+(SELECT COUNT(*) FROM information_schema.ROUTINES WHERE DEFINER="+def+")"+
		"+(SELECT COUNT(*) FROM information_schema.EVENTS WHERE DEFINER="+def+");")
	if err == nil && len(rows) == 1 && len(rows[0]) == 1 && rows[0][0] == "0" {
		_, _ = m.sql(ctx, fmt.Sprintf("DROP USER IF EXISTS %s;", acc))
		return
	}
	_, _ = m.sql(ctx, fmt.Sprintf("ALTER USER %s ACCOUNT LOCK;", acc))
}

// importReader, SQL akışını yalnızca hedef veritabanında yetkili geçici bir kullanıcıyla çalıştırır.
func (m *Manager) importReader(ctx context.Context, name string, r io.Reader) error {
	// Hesap adı veritabanından türetilir: içe aktarılan görünümler için kilitli kalan hesap
	// her içe aktarmada çoğalmaz, yeniden kullanılır.
	sum := sha256.Sum256([]byte(name))
	tmpUser := "orion_tmp_" + hex.EncodeToString(sum[:])[:12]
	pb := make([]byte, 24)
	_, _ = rand.Read(pb)
	tmpPass := hex.EncodeToString(pb)
	acc := account(tmpUser, "localhost")
	r = portableSQL(r, "mysql")
	if _, err := m.sql(ctx, fmt.Sprintf("CREATE USER IF NOT EXISTS %s;\nALTER USER %s IDENTIFIED BY %s ACCOUNT UNLOCK;\nGRANT ALL PRIVILEGES ON %s.* TO %s;", acc, acc, sqlString(tmpPass), ident(name), acc)); err != nil {
		return err
	}
	defer func() { m.releaseImportUser(tmpUser, acc) }()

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
			msg += " (Dosyadaki DEFINER ifadeleri başka bir kullanıcıya ait; bu ifadeleri kaldırıp yeniden deneyin.)"
		}
		if strings.Contains(msg, "Access denied") {
			msg += " (İçe aktarılan dosya yalnızca seçilen veritabanını değiştirebilir; USE veya CREATE DATABASE satırlarını kaldırın.)"
		}
		return opErr("içe aktarma başarısız: %s", msg)
	}
	return nil
}
