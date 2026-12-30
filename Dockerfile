FROM node:22.24-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY apps ./apps
COPY packages ./packages
COPY tools ./tools
COPY reference/contracts ./reference/contracts
COPY scripts/migrate.ts scripts/admission.ts scripts/service-login.ts scripts/check-deps.ts scripts/make-jwks.ts ./scripts/
COPY site/agents.json ./site/agents.json
COPY config/dependencies.json ./config/dependencies.json
COPY db ./db
# A dependency without an accepted license or a stated outbound path stops the release here.
RUN node scripts/check-deps.ts
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=4s CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT ?? 8787}/healthz`).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# The service refuses to start on a database that is missing migrations. An operator runs them; see docs/deploy.md.
CMD ["node", "apps/service/main.ts"]
