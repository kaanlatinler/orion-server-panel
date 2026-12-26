package hosting

// PostgreSQL yönetimi. Agent, psql ve pg_dump'ı "postgres" sistem kullanıcısı olarak Unix
// soketi üzerinden (peer) çalıştırır. Kullanıcıdan gelen değerler SQL'e yalnızca kaçışlanarak girer.

import (
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"orion/agent/internal/execx"
)

var (
	pgNameRe   = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,62}$`)
	pgSocketRe = regexp.MustCompile(`^\.s\.PGSQL\.([0-9]{1,5})$`)
)

const pgSep = "\x1f"

var pgSystemDBs = map[string]bool{"postgres": true, "template0": true, "template1": true}

func pgIdent(s string) string  { return `"` + strings.ReplaceAll(s, `"`, `""`) + `"` }
func pgString(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }

func (m *Manager) pgCheckDB(name string, write bool) error {
	if !validExistingName(name, 63) {
		return opErr("geçersiz veritabanı adı: %q", name)
	}
	if pgSystemDBs[name] || (write && contains(m.Cfg.MySQLProtectedDatabases, name)) {
		return opErr("%s sistem veritabanıdır; değiştirilemez", name)
	}
	return nil
}

// checkEngineDB, ada ilişkin denetimi motora göre yapar.
func (m *Manager) checkEngineDB(engine, name string, write bool) error {
	switch engine {
	case "", "mysql":
		return m.checkDB(name, write)
	case "postgres":
		return m.pgCheckDB(name, write)
	}
	return opErr("desteklenmeyen veritabanı türü: %q", engine)
}

func (m *Manager) pgCheckRole(role string) error {
	if !validExistingName(role, 63) {
		return opErr("geçersiz kullanıcı adı: %q", role)
	}
	if role == "postgres" || strings.HasPrefix(role, "pg_") || strings.HasPrefix(role, "orion_tmp_") {
		return opErr("%s sistem kullanıcısıdır; değiştirilemez", role)
	}
	return nil
}

// pgSockets, çalışan PostgreSQL kümelerinin portlarıdır.
func pgSockets() []int {
	var out []int
	entries, _ := os.ReadDir("/var/run/postgresql")
	for _, e := range entries {
		if g := pgSocketRe.FindStringSubmatch(e.Name()); g != nil {
			p, _ := strconv.Atoi(g[1])
			out = append(out, p)
		}
	}
	sort.Ints(out)
	return out
}

// pgRun, istemciyi postgres kullanıcısı olarak çalıştırır.
func (m *Manager) pgRun(ctx context.Context, timeout time.Duration, stdin io.Reader, stdout io.Writer, bin string, args ...string) error {
	exe, err := execx.Resolve(bin)
	if err != nil {
		return opErr("PostgreSQL istemcisi kurulu değil")
	}
	ports := pgSockets()
	if len(ports) == 0 {
		return opErr("PostgreSQL sunucusuna bağlanılamadı. Servis çalışıyor mu?")
	}
	uid, gid := lookupUser("postgres")
	if uid <= 0 {
		return opErr("postgres sistem kullanıcısı bulunamadı")
	}
	errBuf := &limitedBuffer{max: 64 << 10}
	if stdout == nil {
		stdout = io.Discard
	}
	code, err := execx.RunAs(ctx, execx.RunAsOptions{
		Exe: exe, Args: args, Dir: "/", As: execx.Identity{UID: uid, GID: gid}, Timeout: timeout,
		Env:   []string{"PATH=/usr/bin:/bin", "LANG=C.UTF-8", "HOME=/", "PGHOST=/var/run/postgresql", "PGPORT=" + strconv.Itoa(ports[0]), "PGCONNECT_TIMEOUT=10", "PGCLIENTENCODING=UTF8", "PSQLRC=/dev/null"},
		Stdin: stdin, Output: stdout, Stderr: errBuf,
	})
	if err != nil {
		return opErr("%s çalıştırılamadı: %v", bin, err)
	}
	if code != 0 {
		return opErr("%s", pgError(errBuf.String()))
	}
	return nil
}

func pgError(stderr string) string {
	var lines []string
	for _, l := range strings.Split(strings.TrimSpace(stderr), "\n") {
		if i := strings.Index(l, "ERROR:  "); i >= 0 {
			l = l[i+8:]
		} else if strings.HasPrefix(l, "LINE ") || strings.TrimSpace(strings.Trim(l, " ^")) == "" {
			continue // hatalı SQL satırı parola içerebilir
		}
		lines = append(lines, strings.TrimSpace(l))
	}
	s := strings.Join(lines, " ")
	switch {
	case strings.Contains(s, "database") && strings.Contains(s, "already exists"):
		return "bu adda bir veritabanı zaten var"
	case strings.Contains(s, "role") && strings.Contains(s, "already exists"):
		return "bu kullanıcı zaten var"
	case strings.Contains(s, "cannot be dropped because some objects depend on it"):
		return "kullanıcı bazı veritabanlarının veya tabloların sahibi ya da yetkilisi; önce bunları kaldırın veya başka kullanıcıya devredin"
	case strings.Contains(s, "is being accessed by other users"):
		return "veritabanı şu anda kullanılıyor; önce bağlı uygulamayı durdurun"
	case strings.Contains(s, "database") && strings.Contains(s, "does not exist"):
		return "veritabanı bulunamadı"
	case strings.Contains(s, "role") && strings.Contains(s, "does not exist"):
		return "kullanıcı bulunamadı"
	case s == "":
		return "PostgreSQL komutu başarısız oldu"
	}
	if len(s) > 1500 {
		s = s[:1500]
	}
	return "PostgreSQL: " + s
}

// pgQuery, SQL'i db üzerinde çalıştırır ve alanlara ayrılmış satırları döndürür.
func (m *Manager) pgQuery(ctx context.Context, db, stmt string) ([][]string, error) {
	var out limitedBuffer
	out.max = 16 << 20
	// Parola içerebilecek komutlar sunucu günlüğüne yazılmaz.
	pre := "SET standard_conforming_strings = on; SET log_statement = 'none'; SET log_min_duration_statement = -1; SET log_min_error_statement = panic;\n"
	err := m.pgRun(ctx, 10*time.Minute, strings.NewReader(pre+stmt+"\n"), &out, "psql",
		"--no-psqlrc", "--quiet", "--no-align", "--tuples-only", "--field-separator="+pgSep, "--set=ON_ERROR_STOP=1", "--no-password", "--dbname="+pgConn(db))
	if err != nil {
		return nil, err
	}
	var rows [][]string
	for _, l := range strings.Split(out.String(), "\n") {
		if l != "" {
			rows = append(rows, strings.Split(l, pgSep))
		}
	}
	return rows, nil
}

// pgConn, adı bağlantı dizesi olarak yorumlanmayacak biçimde ("dbname='...'") verir.
func pgConn(db string) string {
	return "dbname='" + strings.NewReplacer(`\`, `\\`, `'`, `\'`).Replace(db) + "'"
}

// PGList, PostgreSQL veritabanlarını, rolleri ve yetkileri listeler.
func (m *Manager) PGList(ctx context.Context) (DBOverview, error) {
	out := DBOverview{Engine: "postgres", Flavor: "PostgreSQL", Databases: []DBInfo{}, Users: []DBUserInfo{}, Grants: []DBGrantInfo{}}
	rows, err := m.pgQuery(ctx, "postgres", `SELECT '#V', current_setting('server_version'), current_setting('port'), current_setting('listen_addresses');
SELECT '#DB', datname, pg_database_size(oid), pg_get_userbyid(datdba), pg_encoding_to_char(encoding), datcollate, datallowconn FROM pg_database WHERE NOT datistemplate ORDER BY datname;
SELECT '#U', rolname, rolsuper, (rolvaliduntil IS NOT NULL AND rolvaliduntil < now()) FROM pg_roles WHERE rolcanlogin ORDER BY rolname;
SELECT '#G', r.rolname, d.datname, string_agg(DISTINCT a.privilege_type, ',') FROM pg_database d CROSS JOIN LATERAL aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a JOIN pg_roles r ON r.oid = a.grantee WHERE NOT d.datistemplate GROUP BY 2, 3 ORDER BY 2, 3;`)
	if err != nil {
		return out, err
	}
	out.Socket = "/var/run/postgresql"
	for _, r := range rows {
		switch {
		case r[0] == "#V" && len(r) == 4:
			out.Version, out.Listen = r[1], r[3]
			out.Port, _ = strconv.Atoi(r[2])
		case r[0] == "#DB" && len(r) == 7:
			size, _ := strconv.ParseInt(r[2], 10, 64)
			d := DBInfo{Name: r[1], SizeBytes: size, Tables: -1, Owner: r[3], Charset: r[4], Collation: r[5], Protected: m.pgCheckDB(r[1], true) != nil}
			if r[6] == "t" && len(out.Databases) < 50 {
				if c, err := m.pgQuery(ctx, r[1], "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema');"); err == nil && len(c) == 1 {
					d.Tables, _ = strconv.Atoi(c[0][0])
				}
			}
			out.Databases = append(out.Databases, d)
		case r[0] == "#U" && len(r) == 4:
			out.Users = append(out.Users, DBUserInfo{User: r[1], Host: "", Superuser: r[2] == "t", Locked: r[3] == "t", Protected: m.pgCheckRole(r[1]) != nil})
		case r[0] == "#G" && len(r) == 4:
			out.Grants = append(out.Grants, DBGrantInfo{User: r[1], Database: r[2], Privileges: strings.Split(r[3], ",")})
		}
	}
	return out, nil
}

func (m *Manager) PGCreate(ctx context.Context, name, owner string) error {
	if !pgNameRe.MatchString(name) {
		return opErr("veritabanı adı harf veya _ ile başlamalı; yalnızca harf, rakam ve _ içerebilir (en fazla 63 karakter)")
	}
	if err := m.pgCheckDB(name, true); err != nil {
		return err
	}
	stmt := "CREATE DATABASE " + pgIdent(name) + " ENCODING 'UTF8' TEMPLATE template0"
	if owner != "" {
		if err := m.pgCheckRole(owner); err != nil {
			return err
		}
		stmt += " OWNER " + pgIdent(owner)
	}
	_, err := m.pgQuery(ctx, "postgres", stmt+";")
	return err
}

func (m *Manager) PGDrop(ctx context.Context, name string) error {
	if err := m.pgCheckDB(name, true); err != nil {
		return err
	}
	_, err := m.pgQuery(ctx, "postgres", "DROP DATABASE "+pgIdent(name)+" WITH (FORCE);")
	return err
}

// PGAlter, veritabanının sahibini ve/veya adını değiştirir.
func (m *Manager) PGAlter(ctx context.Context, name, newName, owner string) error {
	if err := m.pgCheckDB(name, true); err != nil {
		return err
	}
	if owner != "" {
		if err := m.pgCheckRole(owner); err != nil {
			return err
		}
		if _, err := m.pgQuery(ctx, "postgres", "ALTER DATABASE "+pgIdent(name)+" OWNER TO "+pgIdent(owner)+";"); err != nil {
			return err
		}
	}
	if newName != "" && newName != name {
		if !pgNameRe.MatchString(newName) || m.pgCheckDB(newName, true) != nil {
			return opErr("geçersiz yeni ad: %q", newName)
		}
		_, err := m.pgQuery(ctx, "postgres", "ALTER DATABASE "+pgIdent(name)+" RENAME TO "+pgIdent(newName)+";")
		return err
	}
	return nil
}

func (m *Manager) PGUserCreate(ctx context.Context, role, password string) error {
	if !pgNameRe.MatchString(role) {
		return opErr("kullanıcı adı harf veya _ ile başlamalı; yalnızca harf, rakam ve _ içerebilir (en fazla 63 karakter)")
	}
	if err := m.pgCheckRole(role); err != nil {
		return err
	}
	if err := checkPassword(password); err != nil {
		return err
	}
	_, err := m.pgQuery(ctx, "postgres", "CREATE ROLE "+pgIdent(role)+" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD "+pgString(password)+";")
	return err
}

func (m *Manager) PGUserPassword(ctx context.Context, role, password string) error {
	if err := m.pgCheckRole(role); err != nil {
		return err
	}
	if err := checkPassword(password); err != nil {
		return err
	}
	_, err := m.pgQuery(ctx, "postgres", "ALTER ROLE "+pgIdent(role)+" PASSWORD "+pgString(password)+";")
	return err
}

// PGUserDrop, rolü siler. Sahip olduğu nesneler varsa PostgreSQL reddeder; nesneler silinmez.
func (m *Manager) PGUserDrop(ctx context.Context, role string) error {
	if err := m.pgCheckRole(role); err != nil {
		return err
	}
	_, err := m.pgQuery(ctx, "postgres", "DROP ROLE "+pgIdent(role)+";")
	return err
}

const pgUserSchemas = "SELECT format(%s, nspname) FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_%%' AND nspname <> 'information_schema' ORDER BY nspname \\gexec\n"

// perSchema, her kullanıcı şeması için komut üretir. tmpl içindeki %I şema adıdır.
func perSchema(tmpl string) string { return fmt.Sprintf(pgUserSchemas, pgString(tmpl)) }

func (m *Manager) pgRevokeSQL(role, db string) string {
	r := strings.ReplaceAll(pgIdent(role), "%", "%%")
	return "REVOKE ALL ON DATABASE " + pgIdent(db) + " FROM " + pgIdent(role) + ";\n" +
		perSchema("REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM "+r) + perSchema("REVOKE ALL ON ALL SEQUENCES IN SCHEMA %I FROM "+r) +
		perSchema("REVOKE ALL ON ALL FUNCTIONS IN SCHEMA %I FROM "+r) + perSchema("REVOKE ALL ON SCHEMA %I FROM "+r)
}

func (m *Manager) pgOwner(ctx context.Context, db string) (string, bool, error) {
	rows, err := m.pgQuery(ctx, "postgres", "SELECT r.rolname, r.rolsuper FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba WHERE d.datname = "+pgString(db)+";")
	if err != nil {
		return "", false, err
	}
	if len(rows) != 1 || len(rows[0]) != 2 {
		return "", false, opErr("veritabanı bulunamadı")
	}
	return rows[0][0], rows[0][1] == "t", nil
}

// PGGrant, role veritabanında tam veya salt okuma yetkisi verir (gelecekte sahibin oluşturacağı tablolar dahil).
func (m *Manager) PGGrant(ctx context.Context, role, db, level string) error {
	if err := m.pgCheckRole(role); err != nil {
		return err
	}
	if err := m.pgCheckDB(db, true); err != nil {
		return err
	}
	owner, _, err := m.pgOwner(ctx, db)
	if err != nil {
		return err
	}
	if owner == role {
		return opErr("%s bu veritabanının sahibi; zaten tam yetkili", role)
	}
	r := strings.ReplaceAll(pgIdent(role), "%", "%%")
	stmt := "BEGIN;\n" + m.pgRevokeSQL(role, db)
	def := "ALTER DEFAULT PRIVILEGES FOR ROLE " + pgIdent(owner)
	stmt += def + " REVOKE ALL ON TABLES FROM " + pgIdent(role) + ";\n" + def + " REVOKE ALL ON SEQUENCES FROM " + pgIdent(role) + ";\n"
	switch level {
	case "ALL":
		stmt += "GRANT ALL ON DATABASE " + pgIdent(db) + " TO " + pgIdent(role) + ";\n" +
			perSchema("GRANT ALL ON SCHEMA %I TO "+r) + perSchema("GRANT ALL ON ALL TABLES IN SCHEMA %I TO "+r) +
			perSchema("GRANT ALL ON ALL SEQUENCES IN SCHEMA %I TO "+r) + perSchema("GRANT ALL ON ALL FUNCTIONS IN SCHEMA %I TO "+r) +
			def + " GRANT ALL ON TABLES TO " + pgIdent(role) + ";\n" + def + " GRANT ALL ON SEQUENCES TO " + pgIdent(role) + ";\n"
	case "READ":
		stmt += "GRANT CONNECT ON DATABASE " + pgIdent(db) + " TO " + pgIdent(role) + ";\n" +
			perSchema("GRANT USAGE ON SCHEMA %I TO "+r) + perSchema("GRANT SELECT ON ALL TABLES IN SCHEMA %I TO "+r) +
			def + " GRANT SELECT ON TABLES TO " + pgIdent(role) + ";\n"
	default:
		return opErr("geçersiz yetki düzeyi: %q", level)
	}
	_, err = m.pgQuery(ctx, db, stmt+"COMMIT;")
	return err
}

func (m *Manager) PGRevoke(ctx context.Context, role, db string) error {
	if err := m.pgCheckRole(role); err != nil {
		return err
	}
	if err := m.pgCheckDB(db, true); err != nil {
		return err
	}
	owner, _, err := m.pgOwner(ctx, db)
	if err != nil {
		return err
	}
	if owner == role {
		return opErr("%s bu veritabanının sahibi; önce sahipliği başka bir kullanıcıya verin", role)
	}
	def := "ALTER DEFAULT PRIVILEGES FOR ROLE " + pgIdent(owner)
	_, err = m.pgQuery(ctx, db, "BEGIN;\n"+m.pgRevokeSQL(role, db)+def+" REVOKE ALL ON TABLES FROM "+pgIdent(role)+";\n"+def+" REVOKE ALL ON SEQUENCES FROM "+pgIdent(role)+";\nCOMMIT;")
	return err
}

func (m *Manager) pgDump(ctx context.Context, name string, w io.Writer) error {
	return m.pgRun(ctx, 6*time.Hour, nil, w, "pg_dump", "--no-password", "--encoding=UTF8", "--dbname="+pgConn(name))
}

func (m *Manager) dbSize(ctx context.Context, engine, name string) int64 {
	var rows [][]string
	var err error
	if engine == "postgres" {
		rows, err = m.pgQuery(ctx, "postgres", "SELECT pg_database_size("+pgString(name)+");")
	} else {
		rows, err = m.sql(ctx, "SELECT COALESCE(SUM(data_length+index_length),0) FROM information_schema.TABLES WHERE table_schema="+sqlString(name)+";")
	}
	if err != nil || len(rows) != 1 {
		return 0
	}
	n, _ := strconv.ParseInt(rows[0][0], 10, 64)
	return n
}

// pgReplace, panelin kendi dökümünü önce yan bir veritabanına yükler, başarılıysa adları değiştirir.
// Böylece döküm bozuksa mevcut veritabanına hiç dokunulmaz.
func (m *Manager) pgReplace(ctx context.Context, name string, r io.Reader) error {
	suffix := randomHex(4)
	tmp, old := "orion_new_"+suffix, "orion_old_"+suffix
	owner := "postgres"
	exists := false
	if o, _, err := m.pgOwner(ctx, name); err == nil {
		owner, exists = o, true
	}
	if _, err := m.pgQuery(ctx, "postgres", "CREATE DATABASE "+pgIdent(tmp)+" ENCODING 'UTF8' TEMPLATE template0 OWNER "+pgIdent(owner)+";"); err != nil {
		return err
	}
	if err := m.pgRun(ctx, 6*time.Hour, r, nil, "psql", "--no-psqlrc", "--quiet", "--set=ON_ERROR_STOP=1", "--no-password", "--dbname="+pgConn(tmp)); err != nil {
		_, _ = m.pgQuery(context.Background(), "postgres", "DROP DATABASE IF EXISTS "+pgIdent(tmp)+" WITH (FORCE);")
		return opErr("geri yükleme başarısız, mevcut veritabanı değişmedi: %v", err)
	}
	if exists {
		// Veritabanı düzeyindeki yetkiler yeni veritabanına taşınır.
		if rows, err := m.pgQuery(ctx, "postgres", "SELECT r.rolname, a.privilege_type FROM pg_database d CROSS JOIN LATERAL aclexplode(d.datacl) a JOIN pg_roles r ON r.oid = a.grantee WHERE d.datname = "+pgString(name)+" AND r.oid <> d.datdba;"); err == nil {
			for _, g := range rows {
				if len(g) == 2 && contains([]string{"CONNECT", "CREATE", "TEMPORARY"}, g[1]) {
					_, _ = m.pgQuery(ctx, "postgres", "GRANT "+g[1]+" ON DATABASE "+pgIdent(tmp)+" TO "+pgIdent(g[0])+";")
				}
			}
		}
		kill := "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = " + pgString(name) + " AND pid <> pg_backend_pid();\n"
		if _, err := m.pgQuery(ctx, "postgres", kill+"ALTER DATABASE "+pgIdent(name)+" RENAME TO "+pgIdent(old)+";"); err != nil {
			_, _ = m.pgQuery(context.Background(), "postgres", "DROP DATABASE IF EXISTS "+pgIdent(tmp)+" WITH (FORCE);")
			return err
		}
	}
	if _, err := m.pgQuery(ctx, "postgres", "ALTER DATABASE "+pgIdent(tmp)+" RENAME TO "+pgIdent(name)+";"); err != nil {
		if exists {
			_, _ = m.pgQuery(context.Background(), "postgres", "ALTER DATABASE "+pgIdent(old)+" RENAME TO "+pgIdent(name)+";")
		}
		return err
	}
	if exists {
		_, _ = m.pgQuery(ctx, "postgres", "DROP DATABASE "+pgIdent(old)+" WITH (FORCE);")
	}
	return nil
}

// pgImport, kullanıcının yüklediği SQL'i çalıştırır. Dosya güvenilmezdir: psql "nobody" sistem
// kullanıcısı olarak ve yalnızca bu veritabanının sahibi yetkisindeki geçici bir rolle çalışır;
// "\!" ile kabuk veya COPY ... PROGRAM ile sunucu komutu çalıştırılamaz.
func (m *Manager) pgImport(ctx context.Context, name string, r io.Reader) error {
	if err := m.pgCheckDB(name, true); err != nil {
		return err
	}
	owner, super, err := m.pgOwner(ctx, name)
	if err != nil {
		return err
	}
	tmp, pass := "orion_tmp_"+randomHex(6), randomHex(24)
	setup := "CREATE ROLE " + pgIdent(tmp) + " LOGIN NOSUPERUSER PASSWORD " + pgString(pass) + " VALID UNTIL 'infinity';\nGRANT ALL ON DATABASE " + pgIdent(name) + " TO " + pgIdent(tmp) + ";\n"
	options := ""
	if !super {
		setup += "GRANT " + pgIdent(owner) + " TO " + pgIdent(tmp) + ";\n"
		options = "-c role=" + strings.NewReplacer(`\`, `\\`, " ", `\ `).Replace(owner)
	}
	defer func() {
		bg := context.Background()
		_, _ = m.pgQuery(bg, name, "REASSIGN OWNED BY "+pgIdent(tmp)+" TO "+pgIdent(owner)+";")
		_, _ = m.pgQuery(bg, name, "DROP OWNED BY "+pgIdent(tmp)+";")
		_, _ = m.pgQuery(bg, "postgres", "DROP ROLE IF EXISTS "+pgIdent(tmp)+";")
	}()
	if _, err := m.pgQuery(ctx, "postgres", setup); err != nil {
		return err
	}
	if super {
		if _, err := m.pgQuery(ctx, name, "GRANT ALL ON SCHEMA public TO "+pgIdent(tmp)+";"); err != nil {
			return err
		}
	}
	exe, err := execx.Resolve("psql")
	if err != nil {
		return opErr("PostgreSQL istemcisi kurulu değil")
	}
	uid, gid := lookupUser("nobody")
	if uid <= 0 {
		return opErr("nobody sistem kullanıcısı bulunamadı")
	}
	ports := pgSockets()
	if len(ports) == 0 {
		return opErr("PostgreSQL sunucusuna bağlanılamadı. Servis çalışıyor mu?")
	}
	errBuf := &limitedBuffer{max: 64 << 10}
	code, err := execx.RunAs(ctx, execx.RunAsOptions{
		Exe: exe, Args: []string{"--no-psqlrc", "--quiet", "--single-transaction", "--set=ON_ERROR_STOP=1", "--no-password", "--dbname=" + pgConn(name)},
		Dir: "/", As: execx.Identity{UID: uid, GID: gid}, Timeout: 2 * time.Hour,
		Env: []string{"PATH=/usr/bin:/bin", "LANG=C.UTF-8", "HOME=/nonexistent", "PGHOST=127.0.0.1", "PGPORT=" + strconv.Itoa(ports[0]),
			"PGUSER=" + tmp, "PGPASSWORD=" + pass, "PGOPTIONS=" + options, "PGCONNECT_TIMEOUT=10", "PGCLIENTENCODING=UTF8"},
		Stdin: portableSQL(r, "postgres"), Output: io.Discard, Stderr: errBuf,
	})
	if err != nil {
		return opErr("içe aktarma çalıştırılamadı: %v", err)
	}
	if code != 0 {
		msg := pgError(errBuf.String())
		if strings.Contains(msg, "must be") || strings.Contains(msg, "permission denied") {
			msg += " (Dökümü pg_dump --no-owner --no-privileges ile alın.)"
		}
		return opErr("içe aktarma başarısız, hiçbir değişiklik yapılmadı: %s", msg)
	}
	return nil
}

// DBEngine, sunucuda bulunan bir veritabanı servisidir.
type DBEngine struct {
	Engine    string `json:"engine"`
	Installed bool   `json:"installed"`
	Running   bool   `json:"running"`
	Service   string `json:"service"`
	Error     string `json:"error,omitempty"`
}

// DBEngines, kurulu veritabanı sunucularını algılar.
func (m *Manager) DBEngines(ctx context.Context) []DBEngine {
	out := []DBEngine{}
	exists := func(patterns ...string) string {
		for _, p := range patterns {
			if g, _ := filepath.Glob(p); len(g) > 0 {
				return g[0]
			}
		}
		return ""
	}
	if bin := exists("/usr/sbin/mariadbd", "/usr/sbin/mysqld", "/usr/local/mysql/bin/mysqld"); bin != "" {
		e := DBEngine{Engine: "mysql", Installed: true, Service: "mysql"}
		if strings.HasSuffix(bin, "mariadbd") {
			e.Service = "mariadb"
		}
		if _, err := m.sql(ctx, "SELECT 1;"); err != nil {
			e.Error = err.Error()
		} else {
			e.Running = true
		}
		out = append(out, e)
	}
	if exists("/usr/lib/postgresql/*/bin/postgres") != "" {
		e := DBEngine{Engine: "postgres", Installed: true, Service: "postgresql"}
		if _, err := m.pgQuery(ctx, "postgres", "SELECT 1;"); err != nil {
			e.Error = err.Error()
		} else {
			e.Running = true
		}
		out = append(out, e)
	}
	return out
}
