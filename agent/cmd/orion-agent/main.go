// Orion Agent: Orion Server Panel'in ayrıcalıklı işlemlerini yürüten yerel servis.
package main

import (
	"context"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"orion/agent/internal/config"
	"orion/agent/internal/hosting"
	"orion/agent/internal/metrics"
	"orion/agent/internal/ops"
	"orion/agent/internal/server"
)

func main() {
	// Ayrıcalıksız yardımcı mod (site kullanıcısı olarak dosya açma/kopyalama).
	if len(os.Args) > 1 && os.Args[1] == hosting.HelperArg {
		os.Exit(hosting.RunHelper(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == hosting.FSHelperArg {
		os.Exit(hosting.RunFSHelper(os.Args[2:]))
	}
	cfgPath := flag.String("config", "/etc/orion/agent.json", "yapılandırma dosyası")
	showVersion := flag.Bool("version", false, "sürümü yazdır")
	flag.Parse()
	if *showVersion {
		fmt.Println(ops.Version)
		return
	}

	log := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	if err := run(*cfgPath, log); err != nil {
		log.Error("agent durdu", "err", err)
		os.Exit(1)
	}
}

func run(cfgPath string, log *slog.Logger) error {
	cfg, err := config.Load(cfgPath)
	if err != nil {
		return err
	}
	if cfg.Dev {
		log.Warn("GELİŞTİRME MODU: ayrıcalıklı işlemler devre dışı, production'da kullanmayın")
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	sampler := metrics.NewSampler(2*time.Second, 30*time.Minute, cfg.DiskPath, log)
	go sampler.Run(ctx)

	reg := ops.NewRegistry()
	deps := &ops.Deps{Config: &cfg, Sampler: sampler}
	ops.RegisterSystem(reg, deps)
	ops.RegisterServices(reg, deps)
	ops.RegisterServiceControl(reg, deps)
	hm := hosting.NewManager(&cfg)
	ops.RegisterHosting(reg, hm)
	ops.RegisterWebsites(reg, hm)
	ops.RegisterFiles(reg, hm)
	ops.RegisterRootFS(reg, hm)
	ops.RegisterDatabases(reg, hm)
	ops.RegisterLogs(reg, hm)
	ops.RegisterBackups(reg, hm)

	srv, err := server.New(&cfg, reg, log)
	if err != nil {
		return err
	}
	srv.HandleBackupDownload(hm.OpenBackup)
	srv.HandleRootDownload(hm.ServeRootDownload)
	ln, err := srv.Listen()
	if err != nil {
		return err
	}
	log.Info("Orion Agent başladı", "version", ops.Version, "listen", cfg.Listen, "ops", len(reg.Names()))

	errCh := make(chan error, 1)
	go func() { errCh <- srv.Serve(ln) }()
	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		log.Info("kapatılıyor")
		return srv.Shutdown(shutdownCtx)
	case err := <-errCh:
		return err
	}
}
