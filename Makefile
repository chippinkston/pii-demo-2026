.PHONY: up down reset logs

up:
	docker compose up --build -d

down:
	docker compose down

reset:
	./scripts/reset.sh

logs:
	docker compose logs -f privacy-gateway
