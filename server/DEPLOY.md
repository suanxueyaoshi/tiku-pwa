# 已废弃：请用 deploy/README.md

> 本文档是历史 Nginx 方案，已废弃。
>
> 生产部署一律以 **`deploy/README.md` + `deploy/Caddyfile.example` + `deploy/tiku.service`** 为准。
>
> **8787 只监听 127.0.0.1，禁止开放公网；防火墙仅放行 80 / 443。**
>
> PWA 必须部署在域名根目录 `/`，不能放 `/tiku/` 子目录。

旧 Nginx 示例已删除，避免两份配置互相矛盾。

请打开：

```
deploy/README.md
```
