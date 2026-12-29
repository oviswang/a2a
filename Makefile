.PHONY: dev migrate seed-demo test test-isolation test-clients verify-export rollback-demo backup-demo load-test typecheck acceptance evidence-levels check-deps site
DB = $${DATABASE_URL:-$$(bash scripts/pg-local.sh start)}

dev: ## Local service with demo people, on http://127.0.0.1:8787
	@test -f .env || { cp .env.example .env; echo "Created .env; set DATABASE_URL in it"; }
	node apps/service/main.ts
migrate:
	DATABASE_URL="$(DB)" node scripts/migrate.ts up
seed-demo: migrate
	DATABASE_URL="$(DB)" node scripts/seed.ts
typecheck:
	npx tsc --noEmit
check-deps:
	node scripts/check-deps.ts
test: typecheck check-deps
	npm test
test-isolation:
	node --test tests/integration/isolation-db.test.ts tests/integration/access.test.ts tests/integration/cross-module.test.ts tests/integration/identity*.test.ts tests/integration/service*.test.ts tests/integration/core*.test.ts
test-clients:
	node --test --test-concurrency=3 'tests/clients/*.test.ts' 'tests/clients/*.test.mjs'
verify-export:
	node tools/verify-export.mjs reference/fixtures/studio-export.zip studio
	python3 -B reference/acceptance/verify_export.py reference/fixtures/studio-export.zip studio
rollback-demo:
	node scripts/rollback-demo.ts
	node scripts/withdrawn-demo.ts
	node scripts/taken-back-drill.ts
backup-demo:
	node scripts/backup-demo.ts
load-test: ## One local instance held to Render's size, about 20 minutes; prints what reports/load.md is made of
	node scripts/load-test.ts
acceptance: ## Runs everything and appends the result to reports/acceptance.csv
	node scripts/acceptance.ts
evidence-levels: ## How far each client and case is proven, from the records of real people
	node packages/companion-core/probe/matrix.mjs
	node scripts/evidence-levels.ts
site:
	node scripts/build-site.ts production dist/site
