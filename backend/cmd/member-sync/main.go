// Command member-sync is opt-in and runs independently of Worklane's API.
package main

import (
	"context"
	"errors"
	"flag"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/myonku/project-builder/internal/app/memberfeed"
	"github.com/myonku/project-builder/internal/config"
)

func main() {
	once := flag.Bool("once", false, "同步至追平一次后退出")
	managed := flag.Bool("managed", false, "仅使用独立的平台管控登记，允许归属历史订阅")
	flag.Parse()
	cfg, err := config.LoadMemberSync(os.Getenv("APP_CONFIG_FILE"), os.Getenv("APP_ENV_FILE"))
	if err != nil {
		log.Fatal("成员订阅配置读取失败")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	for {
		err = memberfeed.Run(ctx, cfg, *managed, *once)
		if ctx.Err() != nil || err == nil {
			return
		}
		// Never print a connection string, bearer, response body or projection.
		reason := memberfeed.Reason(err)
		if *once {
			log.Fatal(reason)
		}
		wait := 5 * time.Second
		if errors.Is(err, memberfeed.ErrLimited) {
			wait = time.Minute
		}
		log.Printf("%s，%s 后重试", reason, wait)
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}
