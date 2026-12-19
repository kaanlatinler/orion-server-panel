package config

import "testing"

func testConfig(t *testing.T) Config {
	t.Helper()
	c := Default()
	c.Token = "0123456789abcdef0123456789abcdef"
	if err := c.validate(); err != nil {
		t.Fatal(err)
	}
	return c
}

func TestServiceAllowlist(t *testing.T) {
	c := testConfig(t)
	allowed := []string{"nginx", "mysql", "php8.3-fpm", "php7.4-fpm", "orion-app-blog"}
	denied := []string{"", "sshd; rm -rf /", "../nginx", "php8.3-fpm --now", "cron", "php83-fpm", "nginx\nmysql", "-nginx"}
	for _, n := range allowed {
		if !c.ServiceAllowed(n) {
			t.Errorf("%q izinli olmalıydı", n)
		}
	}
	for _, n := range denied {
		if c.ServiceAllowed(n) {
			t.Errorf("%q reddedilmeliydi", n)
		}
	}
}

func TestTCPOnlyInDev(t *testing.T) {
	c := Default()
	c.Token = "0123456789abcdef0123456789abcdef"
	c.Listen = "tcp://127.0.0.1:7070"
	if c.validate() == nil {
		t.Fatal("dev olmadan TCP kabul edilmemeli")
	}
	c.Dev = true
	if err := c.validate(); err != nil {
		t.Fatal(err)
	}
	c.Listen = "tcp://0.0.0.0:7070"
	if c.validate() == nil {
		t.Fatal("dış arayüzde dinleme kabul edilmemeli")
	}
}

func TestShortTokenRejected(t *testing.T) {
	c := Default()
	c.Token = "short"
	if c.validate() == nil {
		t.Fatal("kısa token kabul edilmemeli")
	}
}

func TestUnanchoredPatternRejected(t *testing.T) {
	c := Default()
	c.Token = "0123456789abcdef0123456789abcdef"
	c.ServicePatterns = []string{"php.*"}
	if c.validate() == nil {
		t.Fatal("^$ olmadan desen kabul edilmemeli")
	}
}
