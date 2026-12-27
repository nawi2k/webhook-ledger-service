# webhook-ledger-service!!!!!!
Microservicio backend en TypeScript + Express + Zod + Jest + Prisma para recibir webhooks con firma HMAC-SHA256, deduplicar por `eventId`, reintentar con *backoff* exponencial (`DEAD_LETTER`) y liquidar transferencias con doble entrada (`DEBIT` / `CREDIT`).

## Comandos
- `.\node_modules\.bin\tsc --noEmit`
- `npm test`
- `npm run build`
- `docker compose up --build`