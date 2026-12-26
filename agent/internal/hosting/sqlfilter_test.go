package hosting

import (
	"io"
	"strings"
	"testing"
)

func filterSQL(t *testing.T, engine, in string) string {
	t.Helper()
	b, err := io.ReadAll(portableSQL(iotestSmall{strings.NewReader(in)}, engine))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// iotestSmall, parçalı okumayı taklit eder.
type iotestSmall struct{ r io.Reader }

func (s iotestSmall) Read(p []byte) (int, error) { return s.r.Read(p[:min(len(p), 7)]) }

func TestPortableSQLMySQL(t *testing.T) {
	long := "INSERT INTO t VALUES ('" + strings.Repeat("CREATE DEFINER=`a`@`b` ", 10_000) + "');\n"
	in := "/*!50013 DEFINER=`root`@`localhost` SQL SECURITY DEFINER */\n" +
		"CREATE DEFINER=`eski-kul`@`%` PROCEDURE `p`()\n" +
		"/*!50003 CREATE*/ /*!50017 DEFINER=`x`@`localhost`*/ /*!50003 TRIGGER t1 */;;\n" +
		"INSERT INTO t VALUES ('DEFINER=`a`@`b`');\n" + long + "son"
	want := "/*!50013  SQL SECURITY DEFINER */\n" +
		"CREATE  PROCEDURE `p`()\n" +
		"/*!50003 CREATE*/ /*!50017 */ /*!50003 TRIGGER t1 */;;\n" +
		"INSERT INTO t VALUES ('DEFINER=`a`@`b`');\n" + long + "son"
	if got := filterSQL(t, "mysql", in); got != want {
		t.Fatalf("beklenmeyen çıktı:\n%.600s", got)
	}
}

func TestPortableSQLPostgres(t *testing.T) {
	keep := "CREATE TABLE a (x text);\n" +
		"COPY a (x) FROM stdin;\nALTER TABLE b OWNER TO c;\nGRANT ALL ON a TO b;\n\\.\n" +
		"CREATE FUNCTION f() RETURNS void AS $_$\nGRANT ALL ON a TO b;\n$_$ LANGUAGE sql;\n"
	in := "ALTER TABLE public.a OWNER TO crm;\nGRANT SELECT ON TABLE a TO \"rapor kul\";\n" + keep +
		"ALTER FUNCTION f() OWNER TO crm;\nREVOKE ALL ON SCHEMA public FROM PUBLIC;\nCOMMENT ON EXTENSION pg_trgm IS 'x';\n"
	if got := filterSQL(t, "postgres", in); got != keep {
		t.Fatalf("beklenmeyen çıktı:\n%s", got)
	}
}
