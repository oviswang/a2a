FROM node:22.24-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY apps ./apps
COPY packages ./packages
COPY tools ./tools
COPY reference/contracts ./reference/contracts
COPY scripts/migrate.ts ./scripts/migrate.ts
COPY db ./db
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=4s CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT ?? 8787}/healthz`).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# Run `node scripts/migrate.ts up` as a separate step with the table owner's MIGRATE_DATABASE_URL.
CMD ["node", "apps/service/main.ts"]
